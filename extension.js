import { spawn } from "node:child_process";
import { once } from "node:events";
import { basename, dirname } from "node:path";
import * as vscode from "vscode";
import { CloseAction, LanguageClient, LSPErrorCodes } from "vscode-languageclient/node";

const source = { language: "kova", scheme: "file" };
const binary = () => vscode.workspace.getConfiguration("kova").get("path");

// Save participants run in series. Bound the wait here, including transport
// and the queue behind a running check. Cancellation alone needs a round trip.
const saves = new WeakMap();
const saveBudget = 900, formatReserve = 250;

function formatOnSave(scope) {
  const editor = vscode.workspace.getConfiguration("editor", scope);
  const formatter = editor.get("defaultFormatter");
  return editor.get("formatOnSave") && editor.get("formatOnSaveMode") === "file" && (!formatter || formatter === "kovalang.vscode-kova");
}

async function current(document, token, request, step, deadline) {
  const { version } = document;
  for (;;) {
    const cancel = new vscode.CancellationTokenSource();
    let timer, listener, changed, sibling = false;
    const stopped = new Promise((resolve) => {
      const stop = () => { resolve(null); cancel.cancel(); };
      listener = token.onCancellationRequested(stop);
      // A WorkspaceEdit loses its LSP document versions in the converter.
      // A sibling edit may change a signature, but never this file’s layout.
      changed = vscode.workspace.onDidChangeTextDocument((event) => {
        if (!event.contentChanges.length) return;
        if (event.document === document) stop();
        else if (step !== "formatting" && event.document.languageId === "kova") {
          sibling = true;
          stop();
        }
      });
      if (deadline) timer = setTimeout(() => {
        stop();
        vscode.window.setStatusBarMessage(`Kova: skipped ${step} for ${basename(document.fileName)} (timed out)`, 5000);
      }, Math.max(1, deadline - performance.now()));
    });
    try {
      const result = await Promise.race([request(cancel.token), stopped]);
      if (token.isCancellationRequested || document.version !== version) return null;
      // Save All can finish another buffer first. Re-request against the new
      // texts within the original budget, never on typing in this document.
      if (!sibling) return result;
      if (step !== "fixes" || performance.now() >= deadline) return null;
    } finally {
      clearTimeout(timer);
      listener.dispose();
      changed.dispose();
      cancel.dispose();
    }
  }
}

class KovaClient extends LanguageClient {
  constructor(command, outputChannel) {
    super("kova", "Kova", () => this.launch(command), {
      outputChannel,
      documentSelector: [source, { scheme: "file", pattern: "**/{kova.toml,c.h}" }],
      initializationFailedHandler: () => false,
      middleware: {
        // VS Code puts an undo stop between code actions and formatting.
        // Ask for the marked text already formatted, so the second pass is a no-op.
        async sendRequest(type, params, token, next) {
          if (type.method === "textDocument/codeAction" && params.context.only?.some((k) => k.startsWith("source"))) {
            const scope = { uri: vscode.Uri.parse(params.textDocument.uri), languageId: "kova" };
            params.kovaFormat = formatOnSave(scope);
          }
          try {
            return await next(type, params, token);
          } catch (error) {
            // A file watcher can invalidate the package during the request.
            // Retry once only while current() still guards the same buffers.
            if (type.method !== "textDocument/codeAction" || token.isCancellationRequested ||
                error.code !== LSPErrorCodes.ContentModified) throw error;
            return next(type, params, token);
          }
        },
        async provideCodeActions(document, range, context, token, next) {
          const request = (t) => next(document, range, context, t);
          if (!context.only?.contains(vscode.CodeActionKind.SourceFixAll.append("kova"))) {
            return current(document, token, request);
          }
          const save = { deadline: performance.now() + saveBudget };
          saves.set(document, save);
          const combined = client?.initializeResult?.capabilities.experimental?.kovaFormat && formatOnSave(document);
          const actions = await current(document, token, request, "fixes", save.deadline - formatReserve);
          if (combined && actions) {
            // Only skip a second trip for the exact text the worker formatted.
            save.formatted = actions.length ? actions[0].edit?.get(document.uri)?.[0]?.newText : document.getText();
          }
          return actions;
        },
        provideDocumentFormattingEdits(document, options, token, next) {
          const save = saves.get(document);
          saves.delete(document);
          if (save && save.formatted === document.getText()) return [];
          const deadline = save?.deadline ?? performance.now() + saveBudget;
          return current(document, token, (t) => next(document, options, t), "formatting", deadline);
        },
        workspace: {
          configuration: ({ items }) => {
            const target = vscode.workspace.getConfiguration("kova").get("target");
            return items.map(({ section }) => section === "kova" ? { target } : null);
          },
        },
      },
    });
  }

  // stop() only works after initialize, and resolves before the process exits.
  // Own the child through both gaps, including the client's automatic restarts.
  async launch(command) {
    this.child?.kill("SIGKILL");
    await this.exited;
    if (client !== this) throw new Error("Start cancelled");
    const child = spawn(command, ["lsp"]);
    this.child = child;
    const timeout = setTimeout(() => {
      if (!this.isRunning()) child.kill("SIGKILL");
    }, 5000);
    this.exited = new Promise((resolve) => child.once("close", () => {
      clearTimeout(timeout);
      resolve();
    }));
    await once(child, "spawn");
    return child;
  }

  async closeServer() {
    if (this.isRunning()) await this.dispose(1000).catch((error) => this.outputChannel.error(error));
    else this.child?.kill("SIGKILL");
    const timeout = setTimeout(() => this.child?.kill("SIGKILL"), 500);
    await this.exited;
    clearTimeout(timeout);
  }

  // An old compiler exits before initialize. Don't restart it or show the
  // client's generic connection errors as well as the remedy below.
  createDefaultErrorHandler() {
    const handler = super.createDefaultErrorHandler();
    return {
      error: (...args) => handler.error(...args),
      closed: () => this.isRunning() ? handler.closed() : { action: CloseAction.DoNotRestart, handled: true },
    };
  }

  error(message, data, notify) {
    super.error(message, data, this.isRunning() ? notify : false);
  }
}

const lensesChanged = new vscode.EventEmitter();
let client, starting, stopping, generation = 0;

async function replace(outputChannel) {
  const request = ++generation;
  if (client) {
    stopping = client.closeServer();
    client = undefined;
  }
  await stopping;
  if (request !== generation || !outputChannel) return;
  const command = binary();
  const next = new KovaClient(command, outputChannel);
  client = next;
  try {
    await next.start();
    lensesChanged.fire();
  } catch {
    if (client !== next) return;
    next.child?.kill("SIGKILL");
    const message = `Could not start \`${command} lsp\`. Install or update Kova to a version with \`kova lsp\`, or set \`kova.path\`.`;
    vscode.window.showErrorMessage(message, "Install Kova", "Open Settings").then((choice) => {
      if (choice === "Open Settings") vscode.commands.executeCommand("workbench.action.openSettings", "kova.path");
      if (choice === "Install Kova") vscode.env.openExternal(vscode.Uri.parse("https://kovalang.org"));
    });
  }
}

export function activate(context) {
  if (vscode.workspace.isTrusted) enable(context);
  else context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => enable(context)));
}

function enable(context) {
  const log = vscode.window.createOutputChannel("Kova", { log: true });
  const tests = vscode.window.createOutputChannel("Kova Tests");
  const restart = () => (starting = replace(log));
  context.subscriptions.push(
    log, tests, lensesChanged,
    vscode.workspace.onDidSaveTextDocument((document) => saves.delete(document)),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("kova.path") || event.affectsConfiguration("kova.target")) return restart();
    }),
    vscode.commands.registerCommand("kova.restart", restart),
    vscode.languages.registerCodeLensProvider({ ...source, pattern: "**/*.test.kova" }, { provideCodeLenses, onDidChangeCodeLenses: lensesChanged.event }),
    vscode.commands.registerCommand("kova.runTest", (uri, name) => runTest(tests, uri, name)),
  );
  void restart();
}

export function deactivate() {
  for (const child of running) child.kill();
  return replace();
}

async function provideCodeLenses(document, token) {
  await starting;
  const server = client;
  if (!server?.isRunning()) return [];
  const { version, uri } = document;
  const outline = server.getFeature("textDocument/documentSymbol").getProvider(document);
  const symbols = await outline?.provideDocumentSymbols(document, token);
  if (token.isCancellationRequested || version !== document.version || client !== server) return [];
  const lenses = [];
  for (const symbol of symbols ?? []) {
    const { kind, name } = symbol;
    if (kind !== vscode.SymbolKind.Function || !name.startsWith('test "') || !name.endsWith('"')) continue;
    const range = symbol.selectionRange ?? symbol.location.range;
    lenses.push(new vscode.CodeLens(range, {
      title: "Run test", command: "kova.runTest", arguments: [uri, name.slice(6, -1)],
    }));
  }
  return lenses;
}

// VS Code tasks substitute ${...} even in ProcessExecution arguments and can
// save unrelated editors. Give the compiler the literal label from the file.
const running = new Set();
async function runTest(output, uri, name) {
  const document = await vscode.workspace.openTextDocument(uri);
  if (document.isDirty && !await document.save()) return;
  output.show(true);
  output.appendLine(`Testing ${name} in ${uri.fsPath}`);
  return vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification, title: "Running Kova test", cancellable: true,
  }, async (_, token) => {
    const child = spawn(binary(), ["test", uri.fsPath, `--name=${name}`], { cwd: dirname(uri.fsPath) });
    running.add(child);
    const cancel = token.onCancellationRequested(() => child.kill());
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8").on("data", (text) => output.append(text));
    }
    try {
      const [status] = await once(child, "close");
      return status;
    } catch (error) {
      output.appendLine(error.message);
    } finally {
      cancel.dispose();
      running.delete(child);
    }
  });
}
