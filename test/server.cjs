#!/usr/bin/env node
// A stdio peer, not a mock of VS Code. Record what actually crosses the process boundary.
const { appendFileSync, existsSync, writeFileSync } = require('node:fs');
const { createMessageConnection, StreamMessageReader, StreamMessageWriter } = require('vscode-jsonrpc/node');
const record = (data) => appendFileSync(process.env.KOVA_TEST_LOG, JSON.stringify(data) + '\n');
record({ args: process.argv.slice(2) });
if (process.argv[2] === 'test') process.exit(0);
if (process.argv[2] !== 'lsp' || existsSync(process.env.KOVA_TEST_LOG + '.old')) {
  console.error('unknown command');
  process.exit(2);
}
const rpc = createMessageConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
const documents = new Map();
let hung = false;
rpc.onRequest('initialize', ({ workspaceFolders }) => {
  hung = existsSync(process.env.KOVA_TEST_LOG + '.hang');
  record({ workspaceFolders, pid: process.pid });
  if (hung) return new Promise(() => {});
  return { capabilities: { textDocumentSync: { openClose: true, change: 1, save: true },
    documentSymbolProvider: true, documentFormattingProvider: true, codeActionProvider: { codeActionKinds: ['quickfix', 'source.fixAll.kova'] } } };
});
rpc.onNotification('initialized', async () => {
  const settings = await rpc.sendRequest('workspace/configuration', { items: [{ section: 'kova' }] });
  record({ settings });
});
const range = (line, character, length) => ({ start: { line, character }, end: { line, character: character + length } });
function update({ uri, version }, text) {
  record({ uri, text });
  const crashed = process.env.KOVA_TEST_LOG + '.crashed';
  if (text === 'crash once' && !existsSync(crashed)) {
    writeFileSync(crashed, '');
    process.exit(1);
  }
  documents.set(uri, text);
  const column = text.split('\n')[1]?.indexOf('+');
  const diagnostics = [];
  if (column >= 0) diagnostics.push({ source: 'kova', code: 'string-join', message: 'join\nfix: write `"é${s}"`', range: range(1, column, 0) });
  if (text.includes('nme = 3')) diagnostics.push({ source: 'kova', code: 'manifest-key', message: 'unknown key', range: range(0, 0, 1) });
  rpc.sendNotification('textDocument/publishDiagnostics', { uri, version, diagnostics });
}
rpc.onNotification('textDocument/didOpen', ({ textDocument }) => update(textDocument, textDocument.text));
rpc.onNotification('textDocument/didChange', ({ textDocument, contentChanges }) => update(textDocument, contentChanges[0].text));
rpc.onRequest('textDocument/documentSymbol', ({ textDocument: { uri } }) => {
  if (!uri.endsWith('.test.kova')) return [];
  const labels = uri.endsWith('first.test.kova') ? ['first'] : uri.endsWith('quotes.test.kova') ? ['${call("hi")}', String.raw`say \" {`, 'C:\\']
    : ['costs ${workspaceFolder}; &', 'say "hi"', 'two\nlines'];
  return labels.map((label, i) => ({ kind: 12, name: `test "${label}"`,
    range: range(i + 1, 0, 9), selectionRange: range(i + 1, 5, 3) }));
});
rpc.onRequest('textDocument/formatting', async ({ textDocument: { uri } }) => {
  const text = documents.get(uri);
  record({ format: uri });
  if (uri.endsWith('/layout.kova')) await new Promise((resolve) => setTimeout(resolve, 340));
  const newText = text.replace('( s:String )String', '(s: String) String').replace(/^  return/m, '    return')
    .replace('(n:u32)u32{', '(n: u32) u32 {').replace('n*', 'n * ');
  return text === newText ? [] : [{ range: { start: { line: 0, character: 0 }, end: { line: text.split('\n').length - 1, character: 0 } }, newText }];
});
rpc.onRequest('textDocument/codeAction', async ({ textDocument: { uri }, context }) => {
  if (context.only?.includes('source.fixAll.kova')) {
    if (uri.endsWith('/drop.kova')) process.exit(1);
    if (!uri.endsWith('/slow.kova')) return [];
    record({ fixing: uri });
    await new Promise((resolve) => setTimeout(resolve, 400));
    return [{ title: 'Replace', kind: 'source.fixAll.kova',
      edit: { changes: { [uri]: [{ range: range(0, 0, 3), newText: 'stale' }] } } }];
  }
  return [{ title: 'Interpolate', kind: 'quickfix',
    edit: { changes: { [uri]: [{ range: range(1, 11, 7), newText: '"é${s}"' }] } } }];
});
rpc.onRequest('shutdown', () => null);
rpc.onNotification('exit', () => setTimeout(() => process.exit(0), 350));
process.stdin.on('end', () => setTimeout(() => process.exit(0), hung ? 5000 : 350));
rpc.listen();
