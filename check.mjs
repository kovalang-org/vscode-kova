// Checks that the grammar is current and scopes all non-whitespace Kova source: every ```kova block in the topics
// of `kova doc --json`, and every .kova file under each DIR given (`node check.mjs DIR...`; in a git checkout, the
// tracked ones). Only `kova error[...]` blocks, `err_` and `fmt_` files and cases whose expected.txt has an error may use
// invalid scopes. A mark's scope must extend the scope the same text has in the grammar without marks (gen.mjs), so no
// theme sees a difference.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHighlighter } from "shiki";
import { grammar, grammarPath, grammarText, kovaDoc } from "./gen.mjs";

let failures = 0;
const fail = (msg) => {
  failures++;
  if (failures <= 50) console.log(msg);
};

if (readFileSync(grammarPath, "utf8") !== grammarText()) fail("syntaxes/kova.tmLanguage.json is stale: run `node gen.mjs`");

// Each source: `name:line` locates its line `i` at `line + i + 1`.
function* docBlocks() {
  for (const topic of kovaDoc().topics) {
    const lines = topic.body.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const open = lines[i].match(/^( {0,3})(`{3,})\s*(\S*)(.*)$/);
      if (!open) continue;
      const [, indent, fence, lang, info] = open;
      const close = new RegExp(`^ {0,3}${fence}\`*\\s*$`);
      let end = i + 1;
      while (end < lines.length && !close.test(lines[end])) end++;
      if (lang === "kova") {
        const body = lines.slice(i + 1, end).map((l) => l.replace(new RegExp(`^ {0,${indent.length}}`), ""));
        yield { name: `kova doc ${topic.id}`, line: i + 1, text: body.join("\n"), showsError: /^\s*error\b/.test(info) };
      }
      i = end;
    }
  }
}

// Whether `dir` is in a test case of the compiler whose expected output has an error.
const refusals = new Map();
function refused(dir) {
  if (!refusals.has(dir)) {
    const expected = join(dir, "expected.txt");
    const up = dirname(dir);
    refusals.set(dir, existsSync(expected) ? /: error\[/.test(readFileSync(expected, "utf8")) : up !== dir && refused(up));
  }
  return refusals.get(dir);
}

function* kovaFiles(dir) {
  let names;
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--deduplicate", "--", "*.kova"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    names = out.split("\0").filter(Boolean);
  } catch {
    names = readdirSync(dir, { recursive: true }).filter((n) => n.endsWith(".kova") && statSync(join(dir, n)).isFile());
  }
  for (const name of names) {
    const path = join(dir, name);
    if (existsSync(path)) yield { name: path, line: 0, text: readFileSync(path, "utf8"), showsError: /(^|\/)(err|fmt)_/.test(name) || refused(dirname(path)) };
  }
}

// Shiki tokenises only with a theme; this one colours nothing. `plain` is the grammar without marks.
const theme = { name: "scopes", type: "dark", colors: {}, tokenColors: [] };
const json = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const kovaLang = (g) => ({ ...g, name: "kova" });
const diagnostics = { ...json("syntaxes/kova-diagnostics.tmLanguage.json"), name: "kova-diagnostics", embeddedLangs: ["kova"] };
const hl = await createHighlighter({ themes: [theme], langs: [kovaLang(json("syntaxes/kova.tmLanguage.json")), diagnostics, "toml"] });
const plain = await createHighlighter({ themes: [theme], langs: [kovaLang(grammar({ marks: false }))] });
const explain = (h, text, lang = "kova") => h.codeToTokensBase(text, { lang, theme: "scopes", includeExplanation: true });
const tokens = (text) => explain(hl, text);
// Each line's characters, with the innermost scope of each.
const leaves = (lines) => lines.map((line) => line.flatMap((t) => t.explanation ?? []).flatMap((p) => [...p.content].map(() => p.scopes.at(-1).scopeName)));
// A wrong closing fence can leave the next line scoped as text without the file scan failing.
const fencedLines = ['""""', 'let """ ${n} \\n \\${x}', '"""" + """one"""', '"${"""nested"""}"', 'let x = 1'];
const parts = (lines) => tokens(lines.join("\n")).map((line) => line.flatMap((t) => t.explanation ?? []));
const scoped = (scope, lines = fencedLines) => parts(lines).map((line) => line
  .filter((p) => p.scopes.some((s) => s.scopeName === scope))
  .map((p) => p.content).join(""));
const fencedText = scoped("string.quoted.double.fenced.kova");
const fencedExpected = [fencedLines[0], fencedLines[1], '"""""""one"""', '"""nested"""', ''];
if (JSON.stringify(fencedText) !== JSON.stringify(fencedExpected)) fail(`fenced string scopes: ${JSON.stringify(fencedText)}`);
const interpolated = scoped("meta.interpolation.kova");
const interpolationExpected = ['', '${n}', '', '${"""nested"""}', ''];
if (JSON.stringify(interpolated) !== JSON.stringify(interpolationExpected)) fail(`fenced interpolation scopes: ${JSON.stringify(interpolated)}`);
// A raw string is its text: inside it, nothing but the string and its fences.
const rawLines = ['r"C:\\" + r#"say "hi""# + r"${n}\\n"', '"<${r"\\d+"}>"', 'r#"""', '  one """ two \\n ${x}', '"""#', 'let x = 1'];
const rawScopes = ["string.quoted.double.raw.kova", "string.quoted.double.fenced.raw.kova"];
const rawText = rawLines.map((_, i) => rawScopes.map((s) => scoped(s, rawLines)[i]).join(""));
const rawExpected = ['r"C:\\"r#"say "hi""#r"${n}\\n"', 'r"\\d+"', rawLines[2], rawLines[3], rawLines[4], ''];
if (JSON.stringify(rawText) !== JSON.stringify(rawExpected)) fail(`raw string scopes: ${JSON.stringify(rawText)}`);
const rawInside = parts(rawLines).flat().filter((p) => p.scopes.some((s) => rawScopes.includes(s.scopeName)))
  .map((p) => p.scopes.at(-1).scopeName).filter((s) => !rawScopes.includes(s) && !s.startsWith("punctuation.definition.string."));
if (rawInside.length) fail(`scopes inside a raw string: ${[...new Set(rawInside)].join(", ")}`);

// Text the file scan can't judge: each part must be one token with this scope.
const scopeCases = [
  ...["export c fn app_x()", "export c const APP_OK: i32 = 0", "export c struct Point {}",
    "c fn visit()", "c struct Item {}", "fn each(f: c fn(i32) i32) {}"].map((line) => [line, "c", "storage.modifier.kova"]),
  ["export js fn add(x: i32) i32 { return x }", "js", "storage.modifier.kova"],
  ["import js", "js", "entity.name.namespace.kova"],
  ["#also_mut", "also_mut", "entity.name.function.decorator.kova"],
  ['test "in `${…}`" {', "in `${…}`", "string.quoted.double.kova"],
  ['test "in `${…}`" {', "{", "punctuation.section.braces.kova"],
  ['test """in ${1}""" {', "1", "constant.numeric.decimal.kova"],
  ["let c = js", "c", "variable.other.kova"],
  ["let c = js", "js", "variable.other.kova"],
  ["let m = (cp >> 6) & 0x3F", ">>", "keyword.operator.kova"],
  ["let a: List<List<u8>> = b", ">", "punctuation.definition.typeparameters.kova"],
  ["let d = last ?? 0", "??", "keyword.operator.kova"],
  ["fn f(io: std::Io, cpu: Cpu) void {", "io", "variable.parameter.capability.kova"],
  ["fn f(io: std::Io, cpu: Cpu) void {", "Io", "entity.name.type.capability.kova"],
  ["fn f(io: std::Io, cpu: Cpu) void {", "Cpu", "entity.name.type.capability.kova"],
  ["let n = try q->pop(own job).clone()", "try", "keyword.control.try.kova"],
  ["let n = try q->pop(own job).clone()", "->", "keyword.operator.arrow.mutating.kova"],
  ["let n = try q->pop(own job).clone()", "own", "storage.modifier.mode.kova"],
  ["let n = try q->pop(own job).clone()", "clone", "entity.name.function.call.clone.kova"],
  ["fn f(xs: mut List<u8>) void { unreachable }", "mut", "storage.modifier.mode.kova"],
  ["fn f(xs: mut List<u8>) void { unreachable }", "unreachable", "keyword.control.panic.kova"],
  ["match x { 1 => panic(\"no\") }", "=>", "keyword.operator.arrow.kova"],
  ["match x { 1 => panic(\"no\") }", "panic", "keyword.control.panic.kova"],
  ["`->` changes it", "->", "keyword.operator.arrow.mutating.kova"],
  // Manifests stay TOML. Diagnostic codes need no keyword list.
  ['targets = ["linux-x86_64", "browser-wasm"]', "targets", "variable.other.key.toml", "toml"],
  ["src/app.kova:1:1: error[export-habit]: choose a caller", "export-habit", "markup.code.diagnostic", "kova-diagnostics"],
];
for (const [line, part, scope, lang] of scopeCases) {
  const got = explain(hl, line, lang)[0].flatMap((t) => t.explanation ?? []).filter((p) => p.content.trim() === part);
  if (!got.length || got.some((p) => p.scopes.at(-1).scopeName !== scope)) fail(`\`${part}\` in \`${line}\` is not ${scope}`);
}

let blocks = 0;
let files = 0;
// A scope with a mark's suffix extends the one the text has without marks: `entity.name.type.capability.kova` where it
// was `entity.name.type.kova`. Anything else must be unchanged.
const extendsScope = (now, was) => now === was || now.startsWith(`${was.replace(/\.kova$/, "")}.`);
let marked = 0;
const check = ({ name, line: first, text, showsError }) => {
  const was = leaves(explain(plain, text));
  const now = tokens(text);
  leaves(now).forEach((line, i) => line.forEach((scope, k) => {
    if (scope !== was[i][k]) marked++;
    if (!extendsScope(scope, was[i][k])) fail(`${name}:${first + i + 1}:${k + 1}: ${scope} does not extend ${was[i][k]}, the scope without marks`);
  }));
  now.forEach((line, i) => {
    for (const token of line) {
      for (const part of token.explanation ?? []) {
        const scopes = part.scopes.map((s) => s.scopeName);
        const where = `${name}:${first + i + 1}: ${JSON.stringify(part.content)}`;
        if (scopes.length === 1 && part.content.trim()) fail(`${where} has no scope`);
        else if (!showsError && scopes.some((s) => s.startsWith("invalid"))) fail(`${where} is ${scopes.at(-1)}`);
      }
    }
  });
};
for (const block of docBlocks()) blocks++, check(block);
for (const dir of process.argv.slice(2)) for (const file of kovaFiles(dir)) files++, check(file);
const what = `${blocks} doc blocks and ${files} files, ${marked} characters of marks`;
console.log(failures ? `${failures} problems in ${what}` : `ok: ${what}`);
process.exit(failures ? 1 : 0);
