// Runs inside VS Code (test/run.mjs), against the stub or the installed compiler.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";

const app = () => vscode.workspace.workspaceFolders[0].uri.fsPath;

const found = (document) => vscode.languages.getDiagnostics(document.uri).filter((d) => d.source === "kova");

// Waits until `get` gives a value.
async function until(what, get) {
  for (let i = 0; i < 200; i++) {
    const value = await get();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`no ${what} after 10 s`);
}

async function open(name, text) {
  const path = join(app(), name);
  writeFileSync(path, "");
  const document = await vscode.workspace.openTextDocument(path);
  const editor = await vscode.window.showTextDocument(document);
  await editor.edit((e) => e.insert(new vscode.Position(0, 0), text));
  return document;
}

const log = () => readFileSync(process.env.KOVA_TEST_LOG, "utf8").trim().split("\n").map(JSON.parse);
async function upgrade() {
  assert.notEqual(vscode.workspace.getConfiguration("kova").get("path"), "workspace-binary");
  await until("first attempt", () => existsSync(process.env.KOVA_TEST_LOG));
  assert.deepEqual(log(), [{ args: ["lsp"] }]);
  unlinkSync(process.env.KOVA_TEST_LOG + ".old");
  await vscode.commands.executeCommand("kova.restart");
  assert.equal(log().filter((e) => e.args).length, 2);
}
const tests = {
  async "Run test uses only Kova’s outline on first open and while editing"() {
    const fake = vscode.languages.registerDocumentSymbolProvider("kova", {
      provideDocumentSymbols() {
        const r = new vscode.Range(0, 0, 0, 1);
        return [new vscode.DocumentSymbol('test "unrelated"', "", vscode.SymbolKind.Function, r, r)];
      },
    });
    try {
      const doc = await open("../other/first.test.kova", 'test "first" {}\n');
      for (let i = 0; i < 3; i++) {
        const lenses = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", doc.uri);
        assert.deepEqual(lenses.map((l) => l.command.arguments[1]), ["first"]);
        await vscode.window.activeTextEditor.edit((e) => e.insert(new vscode.Position(1, 0), "// hello\n"));
      }
    } finally {
      fake.dispose();
    }
  },
  async "an unsaved edit shows a diagnostic and its fix"() {
    const document = await open("src/shout.kova", 'pub fn shout( s:String )String {\n  return "é" + s\n}\n');
    assert.equal(document.languageId, "kova");
    const diagnostic = await until("string-join diagnostic", () => found(document).find((d) => d.code === "string-join"));
    assert.match(diagnostic.message, /\n(?:fix: )?write `"é\$\{s\}"`/);
    assert.equal(document.offsetAt(diagnostic.range.start), document.getText().indexOf("+"));
    assert.equal(readFileSync(document.fileName, "utf8"), "");
  },
  async "Format Document leaves the file on disk alone"() {
    const document = vscode.window.activeTextEditor.document;
    await vscode.commands.executeCommand("editor.action.formatDocument");
    assert.equal(document.getText(), 'pub fn shout(s: String) String {\n    return "é" + s\n}\n');
    assert.equal(readFileSync(document.fileName, "utf8"), "");
    await document.save();
  },
  async "the quick fix applies the fix and clears the error"() {
    const document = vscode.window.activeTextEditor.document;
    const d = await until("updated diagnostic", () => found(document).find((d) =>
      d.code === "string-join" && document.offsetAt(d.range.start) === document.getText().indexOf("+")));
    const actions = await vscode.commands.executeCommand("vscode.executeCodeActionProvider", document.uri, d.range);
    const action = actions.find((a) => a.edit);
    assert.ok(action, `only ${actions.map((a) => a.title)}`);
    assert.ok(await vscode.workspace.applyEdit(action.edit));
    await until("clean file", () => !found(document).length && document.getText().includes('return "é${s}"'));
    assert.ok(document.isDirty);
    assert.ok(readFileSync(document.fileName, "utf8").includes("+"));
    await document.save();
  },
  async "saving while typing (autosave after a delay) leaves the text alone"() {
    const files = vscode.workspace.getConfiguration("files");
    await files.update("autoSaveDelay", 100, vscode.ConfigurationTarget.Global);
    await files.update("autoSave", "afterDelay", vscode.ConfigurationTarget.Global);
    const document = await open("src/thrice.kova", "pub fn thrice(n:u32)u32{\n    return n*3\n}\n");
    await until("save", () => !document.isDirty);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(readFileSync(document.fileName, "utf8"), "pub fn thrice(n:u32)u32{\n    return n*3\n}\n");
    if (process.env.KOVA_TEST_MODE === "stub") assert.ok(!log().some((e) => e.format === document.uri.toString()));
    await files.update("autoSave", "off", vscode.ConfigurationTarget.Global);
  },
  async "an explicit save formats the buffer and the saved file"() {
    const document = await open("src/twice.kova", "pub fn twice(n:u32)u32{\n    return n*2\n}\n");
    await vscode.commands.executeCommand("workbench.action.files.save");
    const expected = "pub fn twice(n: u32) u32 {\n    return n * 2\n}\n";
    assert.equal(readFileSync(document.fileName, "utf8"), expected);
    assert.equal(document.getText(), expected);
  },
  async "unsaved files in separate roots both report errors"() {
    const text = 'pub fn greet(s: String) String {\n    return "é" + s\n}\n';
    const first = await open("src/greet.kova", text);
    const second = await open("../other/greet.kova", text);
    await until("both diagnostics", () => [first, second].every((doc) => found(doc).some((d) => d.code === "string-join")));
    assert.ok(first.isDirty && second.isDirty);
  },
  async "an error in the manifest shows in kova.toml"() {
    const document = await vscode.workspace.openTextDocument(join(app(), "kova.toml"));
    const editor = await vscode.window.showTextDocument(document);
    await editor.edit((e) => e.insert(new vscode.Position(document.lineCount, 0), "nme = 3\n"));
    assert.equal((await until("diagnostic", () => found(document).length && found(document)))[0].code, "manifest-key");
  },
};
const realTests = {
  async "one save fills in marks then formats, one undo restores both"() {
    const text = "fn grow(xs: mut List<u32>) {\n    xs.push(1)\n}\nfn run(){\nvar xs = List<u32>.new()\ngrow(xs)\n}\n";
    const document = await open("../other/marks.kova", text);
    await vscode.commands.executeCommand("workbench.action.files.save");
    const saved = readFileSync(document.fileName, "utf8");
    assert.equal(saved, document.getText());
    assert.match(saved, /xs->push\(1\)/);
    assert.match(saved, /\n    grow\(mut xs\)/);
    await vscode.commands.executeCommand("undo");
    assert.equal(document.getText(), text);
    await vscode.commands.executeCommand("redo");
    assert.equal(document.getText(), saved);
  },
  async "the language override can disable just the fixes"() {
    const document = await open("../other/opt.kova", "fn add(xs: mut List<u32>){\nxs.push(1)\n}\n");
    const editor = vscode.workspace.getConfiguration("editor", document);
    const setting = "codeActionsOnSave";
    try {
      await editor.update(setting, { "source.fixAll.kova": "never" }, vscode.ConfigurationTarget.Workspace, true);
      await document.save();
      assert.match(document.getText(), /\n    xs\.push/);
    } finally {
      await editor.update(setting, undefined, vscode.ConfigurationTarget.Workspace, true);
    }
  },
  async "fixing without formatting preserves the writer's layout"() {
    const text = "fn add(xs: mut List<u32>){xs.push(1)}\n";
    const doc = await open("../other/unformatted.kova", text);
    const editor = vscode.workspace.getConfiguration("editor", doc);
    try {
      await editor.update("formatOnSave", false, vscode.ConfigurationTarget.Workspace, true);
      await doc.save();
      assert.equal(doc.getText(), text.replace("xs.", "xs->"));
    } finally {
      await editor.update("formatOnSave", undefined, vscode.ConfigurationTarget.Workspace, true);
    }
  },
  async "random typing through repeated saves loses no characters"() {
    const doc = await open("../other/typing.kova", "// abc\n");
    const editor = vscode.window.activeTextEditor;
    let expected = doc.getText(), seed = 137;
    const random = (max) => (seed = (seed * 16807) % 2147483647) % max;
    const saves = [];
    for (let i = 0; i < 25; i++) {
      if (i % 3 === 0) saves.push(doc.save());
      await new Promise((r) => setTimeout(r, random(38)));
      const pos = 3 + random(expected.length - 3);
      const char = "abcdé"[random(5)];
      assert.ok(await editor.edit((edit) => edit.insert(doc.positionAt(pos), char)));
      expected = expected.slice(0, pos) + char + expected.slice(pos);
      assert.equal(doc.getText(), expected);
    }
    await Promise.all(saves);
    await doc.save();
    assert.equal(readFileSync(doc.fileName, "utf8"), expected);
  },
  async "signature and call offer one package edit, including an unopened file"() {
    const root = join(app(), "../other/library");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "kova.toml"), 'name = "library"\nversion = "0.1.0"\n');
    const other = join(root, "src/b.kova");
    const caller = "pub fn another(xs: mut List<u32>) {\n    grow(xs)\n}\n";
    writeFileSync(other, caller);
    const dirtyText = caller.replace("another", "unsaved");
    const dirty = await open("../other/library/src/c.kova", dirtyText);
    const text = "pub fn grow(xs: mut List<u32>) {\n    xs->push(1)\n}\n\npub fn run(xs: mut List<u32>) {\n    grow(xs)\n}\n\npub fn stuck(xs: List<u32>) {\n    grow(xs)\n}\n";
    const document = await open("../other/library/src/a.kova", text);
    await until("missing mut", () => found(document).some((d) => d.code === "missing-mut"));
    const editor = vscode.window.activeTextEditor;
    const signature = new vscode.Position(0, 17);
    editor.selection = new vscode.Selection(signature, signature);
    const actions = (at, kind) => vscode.commands.executeCommand("vscode.executeCodeActionProvider",
      document.uri, new vscode.Range(at, at), kind);
    for (const [at, kind] of [[signature, "quickfix"], [new vscode.Position(5, 6), "quickfix"], [signature, "refactor.rewrite"]]) {
      const list = await actions(at, kind);
      const action = list.find((a) => a.title.startsWith("Update "));
      assert.ok(action, `${kind} at ${at.line}: ${list.map((a) => a.title)}`);
      assert.match(action.title, /^Update 3 calls to match .*1 left/);
      assert.equal(action.kind.value, kind);
      assert.equal(action.edit.size, 3);
    }
    const opened = () => vscode.workspace.textDocuments.find((d) => d.fileName === other);
    assert.equal(opened(), undefined);
    await vscode.commands.executeCommand("editor.action.codeAction", { kind: "refactor.rewrite", apply: "first" });
    await until("changed caller", () => document.getText().includes("grow(mut xs)"));
    assert.equal(document.getText(), text.replace("grow(xs)", "grow(mut xs)"));
    assert.equal((opened()?.getText() ?? readFileSync(other, "utf8")), caller.replace("grow(xs)", "grow(mut xs)"));
    assert.equal(dirty.getText(), dirtyText.replace("grow(xs)", "grow(mut xs)"));
    // Applying a code action resolves before VS Code's refactoring saves finish.
    await until("all files saved", () => !document.isDirty && !dirty.isDirty && readFileSync(other, "utf8").includes("grow(mut xs)"));
    await vscode.commands.executeCommand("undo");
    assert.equal(document.getText(), text);
    assert.equal(opened().getText(), caller);
    assert.equal(dirty.getText(), dirtyText);
    assert.ok(document.isDirty && opened().isDirty);
    assert.equal(readFileSync(other, "utf8"), caller.replace("grow(xs)", "grow(mut xs)"));
  },
  async "test names come from the outline, not text inside a fence"() {
    const document = await open("../other/outline.test.kova", [
      'test r#"say "hi""# {}', 'test """', '    two', '    lines', '    """ {',
      '    let example = """', 'test "example" {}', '"""', '}',
    ].join("\n"));
    const lenses = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", document.uri);
    assert.deepEqual(lenses.map((l) => l.command.arguments[1]), ['say "hi"', "two\nlines"]);
  },
  async "real test selection in src, cmd and a standalone file"() {
    mkdirSync(join(app(), "cmd/demo"), { recursive: true });
    writeFileSync(join(app(), "cmd/demo/main.kova"), "fn main() {}\n");
    for (const dir of ["src", "cmd/demo", "../other"]) {
      const label = String.raw`say \"hi\" ` + '${workspaceFolder}';
      const document = await open(`${dir}/x.test.kova`, `test "${label}" {}\ntest "${label} too" { panic("wrong test") }\n`);
      const [lens] = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", document.uri);
      assert.equal(await vscode.commands.executeCommand(lens.command.command, ...lens.command.arguments), 0, dir);
    }
  },
  async "a conflicting disk edit is not overwritten on save"() {
    const doc = await open("../other/conflict.kova", "// dirty\n");
    const disk = "// longer edit on disk\n";
    writeFileSync(doc.fileName, disk);
    assert.equal(await doc.save(), false);
    assert.equal(doc.getText(), "// dirty\n");
    assert.equal(readFileSync(doc.fileName, "utf8"), disk);
    await vscode.commands.executeCommand("workbench.action.files.revert");
  },
  async "Save All fixes two unsaved files and preserves broken text"() {
    const root = join(app(), "../other/pair");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "kova.toml"), 'name = "pair"\nversion = "0.1.0"\n');
    const a = await open("../other/pair/src/one.kova", "fn a(xs: mut List<u32>){xs.push(1)}\n");
    const b = await open("../other/pair/src/two.kova", "fn b(xs: mut List<u32>){xs.push(2)}\n");
    await vscode.workspace.saveAll();
    for (const [i, doc] of [a, b].entries()) {
      assert.ok(doc.getText().includes(`xs->push(${i + 1})`), doc.getText());
      assert.equal(readFileSync(doc.fileName, "utf8"), doc.getText());
    }
    const text = 'fn broken(\n// 💡';
    const doc = await open("../other/broken.kova", text);
    await doc.save();
    assert.equal(readFileSync(doc.fileName, "utf8"), text);
  },
};
async function hangOnStart() {
  const hang = process.env.KOVA_TEST_LOG + ".hang";
  const before = log().filter((e) => e.pid).length;
  writeFileSync(hang, "");
  const pending = vscode.commands.executeCommand("kova.restart");
  const pid = await until("pending initialize", () => log().filter((e) => e.pid)[before]?.pid);
  unlinkSync(hang);
  return { pending, pid };
}
const stubTests = {
  async "one server sees both folders, the target setting and unsaved headers"() {
    const header = await open("../other/c.h", "// dirty");
    await until("header sync", () => log().some((e) => e.uri === header.uri.toString() && e.text === "// dirty"));
    assert.equal(log().filter((e) => e.workspaceFolders).length, 1);
    assert.equal(log().find((e) => e.workspaceFolders).workspaceFolders.length, 2);
    assert.deepEqual(log().find((e) => e.settings).settings, [{ target: null }]);
    const previous = log().find((e) => e.workspaceFolders).pid;
    const target = "browser-wasm";
    await vscode.workspace.getConfiguration("kova").update("target", target, vscode.ConfigurationTarget.Workspace);
    await until("new target", () => log().some((e) => e.settings?.[0].target === target));
    assert.throws(() => process.kill(previous, 0), { code: "ESRCH" });
  },
  async "typing during save discards a late fix"() {
    const document = await open("src/slow.kova", "old");
    const pending = document.save();
    await until("save request", () => log().some((e) => e.fixing === document.uri.toString()));
    await vscode.window.activeTextEditor.edit((e) => e.insert(new vscode.Position(0, 0), "new "));
    await pending;
    await new Promise((r) => setTimeout(r, 450));
    assert.equal(document.getText(), "new old");
  },
  async "a server crash during a save leaves the current text intact"() {
    const doc = await open("src/drop.kova", "// unsaved 💡\n");
    const attempts = log().filter((e) => e.pid).length;
    await doc.save();
    assert.equal(readFileSync(doc.fileName, "utf8"), "// unsaved 💡\n");
    await until("replacement after save", () => log().filter((e) => e.pid).length > attempts);
    await until("document reopened", () => log().filter((e) => e.uri === doc.uri.toString()).length >= 2);
  },
  async "a slow Format Document is not limited to a save budget"() {
    const doc = await open("src/layout.kova", "fn a( s:String )String {}\n");
    await vscode.commands.executeCommand("editor.action.formatDocument");
    assert.equal(doc.getText(), "fn a(s: String) String {}\n");
  },
  async "Run test passes the exact file and label as arguments"() {
    const other = await open("../other/notes.txt", "do not save");
    const text = [
      '// test "comment" {}', 'test "costs ${workspaceFolder}; &" {}', 'test r#"say "hi""# {}',
      'test """', '  two', '  lines', '  """ {', '    let example = """', '    test "example" {}', '    """', '}',
    ];
    const document = await open("src/x.test.kova", text.join("\n"));
    const lenses = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", document.uri);
    assert.deepEqual(lenses.map((l) => l.range.start.line), [1, 2, 3]);
    assert.ok(lenses.every((l) => l.command.title === "Run test"));
    assert.deepEqual(lenses.map((l) => l.command.arguments[1]), ["costs ${workspaceFolder}; &", 'say "hi"', "two\nlines"]);
    const { command, arguments: args } = lenses[0].command;
    await vscode.commands.executeCommand(command, ...args);
    assert.equal(readFileSync(document.fileName, "utf8"), document.getText());
    assert.ok(other.isDirty, "saved unrelated file");
    assert.deepEqual(log().find((e) => e.args?.[0] === "test").args, ["test", document.fileName, "--name=costs ${workspaceFolder}; &"]);
  },
  async "after a crash the server sees unsaved text again"() {
    await open("src/crash.kova", "crash once");
    await until("restart", () => log().filter((e) => e.text === "crash once").length === 2);
  },
  async "a setting change supersedes a hung start"() {
    const { pending, pid } = await hangOnStart();
    await vscode.workspace.getConfiguration("kova").update("target", "linux-x86_64", vscode.ConfigurationTarget.Workspace);
    await until("replacement", () => log().some((e) => e.settings?.[0].target === "linux-x86_64"));
    await pending;
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  },
  async "quotes in escapes and interpolation belong to the name"() {
    const names = ['${call("hi")}', String.raw`say \" {`];
    const text = ['test "unfinished', ...names.map((name) => `test "${name}" {}`), String.raw`test r"C:\" {}`];
    const document = await open("src/quotes.test.kova", text.join("\n"));
    const lenses = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", document.uri);
    assert.deepEqual(lenses.map((lens) => lens.command.arguments[1]), [...names, "C:\\"]);
  },
  async "a silent compiler times out even without another restart"() {
    const { pending, pid } = await hangOnStart();
    await until("exit", () => {
      try { process.kill(pid, 0); } catch (error) { return error.code === "ESRCH"; }
    });
    await pending;
  },
  async "closing the window during initialize"() {
    await hangOnStart();
  },
};
const trustTests = {
  async "an untrusted workspace cannot select or start a compiler"() {
    assert.equal(vscode.workspace.isTrusted, false);
    assert.equal(vscode.workspace.getConfiguration("kova").get("path"), "kova");
    await open("src/a.kova", "fn");
    assert.ok(!existsSync(process.env.KOVA_TEST_LOG));
    assert.ok(!(await vscode.commands.getCommands()).includes("kova.runTest"));
  },
};
export async function run() {
  const say = (line) => appendFileSync(process.env.KOVA_TEST_REPORT, `${line}\n`);
  await vscode.extensions.getExtension("kovalang.vscode-kova").activate();
  let failed = 0;
  const suites = {
    untrusted: trustTests,
    stub: { "an old compiler is tried once and can be replaced": upgrade, ...tests, ...stubTests },
    real: { ...tests, ...realTests },
  };
  for (const [name, test] of Object.entries(suites[process.env.KOVA_TEST_MODE])) {
    try {
      await test();
      say(`pass  ${name}`);
    } catch (e) {
      failed++;
      say(`FAIL  ${name}\n${e.stack}`);
    }
  }
  say(failed ? `${failed} failed` : "ok: the editor");
  if (failed) throw new Error(`${failed} failed`);
}
