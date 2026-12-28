// Writes syntaxes/kova.tmLanguage.json. The reserved words, span units and raw strings' `r` and `#` come from
// `kova doc --json`, so a word added or renamed in the compiler reaches the grammar on the next run; `check.mjs` fails
// while the file is stale. Only the colour a word gets is chosen here (`categories`); a reserved word missing from it
// is `keyword.other`.
//
// Kova's marks, what a reviewer looks for on a line, get scopes of their own: `try`, `panic` and `unreachable`, the
// modes `mut` and `own`, the `->` of a call that may change its receiver, a capability (`std::Io`, `std::Cpu`) and the
// parameter that holds one, and `.clone(`. Each is its unmarked scope with a suffix (`keyword.control` →
// `keyword.control.try`), so a theme that knows nothing of them colours Kova as before, and one that does can pick
// them out. `grammar({ marks: false })` is the grammar without them; `check.mjs` holds the two to that rule.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
export const grammarPath = here("syntaxes/kova.tmLanguage.json");

const categories = {
  "keyword.control.try": "try",
  "keyword.control.panic": "panic unreachable",
  "keyword.control": "if else match for in break continue return become taskgroup spawn lock hold yield",
  "storage.type": "fn iterator let var const struct enum interface implements extends import test",
  "storage.modifier.mode": "mut own",
  "storage.modifier": "pub export packed indirect unsafe",
  "constant.language": "true false null",
  "entity.name.type": "Self",
  "keyword.operator.as": "as",
  "support.function.builtin": "debug_print",
};
// Number types are names, not reserved words; the parser holds the same list (`castType`).
const primitives = "i8 i16 i32 i64 u8 u16 u32 u64 isize usize f32 f64 bool".split(" ");

const die = (msg) => {
  console.error(msg);
  process.exit(1);
};

// `kova doc --json` of `$KOVA`, else of the `kova` on the PATH.
const kova = process.env.KOVA || "kova";
let doc;
export function kovaDoc() {
  try {
    doc ??= JSON.parse(execFileSync(kova, ["doc", "--json"], { encoding: "utf8", maxBuffer: 1 << 28 }));
  } catch (e) {
    die(`\`${kova} doc --json\` failed: ${e.message}\nset $KOVA to a kova binary, or put kova on the PATH`);
  }
  return doc;
}

function syntax() {
  const { reserved_words: words, span_units: units, raw_string: raw } = kovaDoc().syntax ?? {};
  if (!Array.isArray(words) || !Array.isArray(units) || !raw?.prefix || !raw?.hash)
    die(`${kova} is too old: \`kova doc --json\` has no \`syntax\` with \`raw_string\`; set $KOVA to a newer kova`);
  return { words, units, raw };
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const alt = (words) => `\\b(?:${[...words].sort((a, b) => b.length - a.length || a.localeCompare(b)).join("|")})\\b`;

// A call's type arguments, `<u32, List<Order>>`, nested three deep, as a lookahead's part:
// against the name, as the formatter writes them, where it spaces a comparison, `a < b`.
const typeArgs = "<(?![\\s=])(?:[^<>()]|<(?:[^<>()]|<[^<>()]*>)*>)*>";

// The suffixes that name a mark, and the scope a mark has without them.
const markSuffix = /\.(?:try|panic|mode|mutating|capability|clone)(?=\.kova$)/;
// A capability type, `Io` or `Cpu`, with or without `std::`.
const capability = "\\b(?:(std)(::))?(Io|Cpu)\\b(?!::)";

export function grammar({ marks = true } = {}) {
  const { words, units, raw } = syntax();
  // A new mark's scope, or without marks the scope it extends. (Marks the grammar had before this rule, the
  // `->` of a mutating call, are written out.)
  const mark = (scope) => (marks ? scope : scope.replace(markSuffix, ""));
  const placed = new Set();
  const keywordRules = Object.entries(categories).map(([scope, list]) => {
    const mine = list.split(" ").filter((w) => words.includes(w));
    mine.forEach((w) => placed.add(w));
    return { match: alt(mine), name: mark(`${scope}.kova`) };
  });
  const rest = words.filter((w) => !placed.has(w));
  if (rest.length) keywordRules.push({ match: alt(rest), name: "keyword.other.kova" });

  // Both fences share escapes and interpolation with the ordinary string. A longer
  // opening run can contain shorter runs; the closing run ends with the same fence.
  const string = {
    begin: '"',
    end: '"|$',
    name: "string.quoted.double.kova",
    beginCaptures: { 0: { name: "punctuation.definition.string.begin.kova" } },
    endCaptures: { 0: { name: "punctuation.definition.string.end.kova" } },
    patterns: [{ include: "#escape" }, { include: "#interpolation" }],
  };
  // `r"…"`, `r#"say "hi""#`, and over lines `r"""` … `"""` (`r#"""` … `"""#`): the `r` ends no name, the
  // closing quotes carry the opening's `#`s, and nothing inside is an escape or `${…}`.
  const rawOpen = `\\b${escapeRegex(raw.prefix)}((?:${escapeRegex(raw.hash)})*)`;
  const rawString = { ...string, begin: `${rawOpen}"`, end: '"\\1|$', name: "string.quoted.double.raw.kova", patterns: [] };

  return {
    name: "Kova",
    scopeName: "source.kova",
    fileTypes: ["kova"],
    patterns: [{ include: "#code" }],
    repository: {
      code: {
        patterns: [
          { include: "#comment" },
          { include: "#mark" },
          { include: "#test-name" },
          { include: "#raw-fenced-string" },
          { include: "#raw-string" },
          { include: "#fenced-string" },
          { include: "#string" },
          { include: "#char" },
          { include: "#import" },
          // `c` and `js` name calling conventions here, not reserved words. A callback type can occur mid-line.
          { match: "\\bc(?=\\s+(?:fn|struct|const)\\b)", name: "storage.modifier.kova" },
          { match: "\\bjs(?=\\s+fn\\b)", name: "storage.modifier.kova" },
          { include: "#fn-head" },
          { match: "(?:^\\s*|(?<=pub )|(?<=export ))\\btype(?=\\s+\\w+)", name: "storage.type.kova" },
          { include: "#keyword" },
          { include: "#number" },
          { include: "#mutating-call" },
          ...(marks ? [{ include: "#capability" }] : []),
          { include: "#namespace" },
          { include: "#type" },
          ...(marks ? [{ include: "#clone" }] : []),
          { include: "#call" },
          { include: "#operator" },
          { include: "#punctuation" },
          { include: "#identifier" },
          { match: "\\S", name: "invalid.illegal.character.kova" },
        ],
      },
      comment: {
        match: "(//).*$",
        name: "comment.line.double-slash.kova",
        captures: { 1: { name: "punctuation.definition.comment.kova" } },
      },
      // Declaration marks, e.g. `#also_mut` and `#must_use`.
      mark: {
        match: "(#)([a-z_]\\w*)",
        name: "meta.decorator.kova",
        captures: { 1: { name: "punctuation.definition.decorator.kova" }, 2: { name: "entity.name.function.decorator.kova" } },
      },
      "raw-fenced-string": { ...rawString, begin: `${rawOpen}"""`, end: '"""\\1', name: "string.quoted.double.fenced.raw.kova" },
      "raw-string": rawString,
      "fenced-string": { ...string, begin: '("{3,})', end: '\\1(?!")', name: "string.quoted.double.fenced.kova" },
      string,
      // `test "costs ${5}" {`: a test's name is its text; `${…}` in it is no code.
      "test-name": {
        begin: '\\b(test)\\s+(?="(?!""))',
        end: "(?<=\")|$",
        beginCaptures: { 1: { name: "storage.type.kova" } },
        patterns: [{ ...string, patterns: [{ include: "#escape" }] }],
      },
      char: {
        begin: "'",
        end: "'|$",
        name: "string.quoted.single.kova",
        beginCaptures: { 0: { name: "punctuation.definition.string.begin.kova" } },
        endCaptures: { 0: { name: "punctuation.definition.string.end.kova" } },
        patterns: [{ include: "#escape" }],
      },
      escape: {
        patterns: [
          { match: "\\\\(?:[nrt0\\\\\"'$]|x[0-9A-Fa-f]{2}|u\\{[0-9A-Fa-f]{1,6}\\})", name: "constant.character.escape.kova" },
          { match: "\\\\.", name: "invalid.illegal.escape.kova" },
        ],
      },
      // As the lexer reads it: `${` to its matching `}`, code inside, so a string in it (with its own `${…}`),
      // a character and braces nest; the options start at the first `:` outside brackets. A `${` that is
      // not closed on its line runs to the line's end.
      interpolation: {
        begin: '\\$\\{(?=.*\\})',
        end: "\\}|$",
        name: "meta.interpolation.kova",
        contentName: "source.kova.embedded",
        beginCaptures: { 0: { name: "punctuation.definition.template-expression.begin.kova" } },
        endCaptures: { 0: { name: "punctuation.definition.template-expression.end.kova" } },
        patterns: [{ include: "#brackets" }, { include: "#format-spec" }, { include: "#code" }],
      },
      // `{…}`, `(…)` and `[…]` inside `${…}`: a `:` in them is the value's, not the options'.
      brackets: {
        patterns: ["{:}", "(:)", "[:]"].map((pair) => ({
          begin: `\\${pair[0]}`,
          end: `\\${pair[2]}|$`,
          patterns: [{ include: "#brackets" }, { include: "#code" }],
        })),
      },
      // `${n:>6}`, `${mode:#o}`, `${s:"^6}`.
      "format-spec": {
        match: "(?<!:)(:)(?!:)([^}]*)",
        captures: { 1: { name: "punctuation.separator.format.kova" }, 2: { name: "constant.other.format-spec.kova" } },
      },
      import: {
        begin: "\\b(import)\\b",
        end: "$",
        beginCaptures: { 1: { name: "storage.type.kova" } },
        patterns: [
          { include: "#comment" },
          { match: "\\bas\\b", name: "keyword.operator.as.kova" },
          { match: "\\b[A-Za-z_]\\w*\\b", name: "entity.name.namespace.kova" },
          { match: "::", name: "punctuation.separator.namespace.kova" },
          { include: "#code" },
        ],
      },
      // From `fn` or `iterator` to the body's `{`, or the end of a line for a signature with no body, or the `)`
      // `,` `=` after a function type. The name defined is a function; names before a `:` in its parentheses are
      // parameters.
      "fn-head": {
        begin: "\\b(fn|iterator)\\b",
        end: "(?=[{})=])|(?=,\\s*[a-z_]\\w*\\s*:(?!:))|$",
        beginCaptures: { 1: { name: "storage.type.function.kova" } },
        name: "meta.function.kova",
        patterns: [
          { include: "#comment" },
          { include: "#parameters" },
          {
            match: "\\b([A-Z]\\w*)(\\.)([a-z_]\\w*)(?=\\s*[(<])",
            captures: {
              1: { name: "entity.name.type.kova" },
              2: { name: "punctuation.accessor.kova" },
              3: { name: "entity.name.function.kova" },
            },
          },
          {
            match: "(?<=\\))(?:(->)|(\\.))([a-z_]\\w*)(?=\\s*[(<])",
            captures: {
              1: { name: "keyword.operator.arrow.mutating.kova" },
              2: { name: "punctuation.accessor.kova" },
              3: { name: "entity.name.function.kova" },
            },
          },
          { match: "\\b[a-z_]\\w*(?=\\s*[(<])", name: "entity.name.function.kova" },
          { include: "#code" },
        ],
      },
      parameters: {
        begin: "\\(",
        end: "\\)",
        beginCaptures: { 0: { name: "punctuation.section.parens.begin.kova" } },
        endCaptures: { 0: { name: "punctuation.section.parens.end.kova" } },
        patterns: [
          { include: "#comment" },
          // A parameter that holds a capability: `io: std::Io`, `cpu: own Cpu`.
          ...(marks ? [{
            match: `\\b([a-z_]\\w*)\\s*(:)(?!:)(?=\\s*(?:(?:mut|own)\\s+)?${capability})`,
            captures: { 1: { name: "variable.parameter.capability.kova" }, 2: { name: "punctuation.separator.colon.kova" } },
          }] : []),
          {
            match: "\\b([a-z_]\\w*)\\s*(:)(?!:)",
            captures: { 1: { name: "variable.parameter.kova" }, 2: { name: "punctuation.separator.colon.kova" } },
          },
          { include: "#code" },
        ],
      },
      keyword: { patterns: keywordRules },
      number: {
        patterns: [
          {
            match: `\\b(\\d[\\d_]*(?:\\.\\d[\\d_]*)?)(${units.join("|")})\\b`,
            captures: { 1: { name: "constant.numeric.decimal.kova" }, 2: { name: "keyword.other.unit.kova" } },
          },
          { match: "\\b0[xob][0-9A-Fa-f_]+\\b", name: "constant.numeric.integer.kova" },
          { match: "\\b\\d[\\d_]*(?:\\.\\d[\\d_]*)?(?:[eE][+-]?\\d[\\d_]*)?\\b", name: "constant.numeric.decimal.kova" },
          // What the lexer still reads as one number, as `12ab`: its parser names the fix.
          { match: "\\b\\d\\w*", name: "constant.numeric.kova" },
        ],
      },
      // `c->push(x)`: a call that may change `c`; `a->reserve<User>()` with its type arguments.
      "mutating-call": {
        match: "(->)\\s*([a-z_]\\w*)(?=\\s*\\(|" + typeArgs + "\\s*\\()",
        captures: { 1: { name: "keyword.operator.arrow.mutating.kova" }, 2: { name: "entity.name.function.mutating.kova" } },
      },
      capability: {
        match: capability,
        captures: {
          1: { name: "entity.name.namespace.capability.kova" },
          2: { name: "punctuation.separator.namespace.capability.kova" },
          3: { name: "entity.name.type.capability.kova" },
        },
      },
      // `x.clone()`: a copy, where a move would do without one.
      clone: { match: "(?<=\\.)clone(?=\\s*\\()", name: "entity.name.function.call.clone.kova" },
      namespace: {
        match: "\\b([a-z_]\\w*)(::)",
        captures: { 1: { name: "entity.name.namespace.kova" }, 2: { name: "punctuation.separator.namespace.kova" } },
      },
      type: {
        patterns: [
          { match: alt(primitives), name: "support.type.primitive.kova" },
          { match: "\\b[A-Z][A-Z0-9_]+\\b", name: "constant.other.kova" },
          { match: "\\b[A-Z]\\w*\\b", name: "entity.name.type.kova" },
        ],
      },
      // `f(x)`, and `json::deserialize<Order>(text)` with its type arguments.
      call: { match: "\\b[a-z_]\\w*(?=\\s*\\(|" + typeArgs + "\\s*\\()", name: "entity.name.function.call.kova" },
      operator: {
        patterns: [
          // `->` has no use but a call that may change its receiver: a bare one (`->`, `x->f` in prose) is that.
          { match: "->", name: mark("keyword.operator.arrow.mutating.kova") },
          { match: "=>", name: "keyword.operator.arrow.kova" },
          { match: "\\.\\.[<=]|\\.\\.\\.?", name: "keyword.operator.range.kova" },
          { match: "\\.\\*", name: "keyword.operator.dereference.kova" },
          // `List<u64>`: a `<` or `>` against a name is a type's bracket; the formatter spaces a comparison.
          { match: "(?<=\\w)<(?=[\\w?\\[])|(?<=[\\w>\\]?])>(?!=)", name: "punctuation.definition.typeparameters.kova" },
          { match: "[+\\-*]%=?", name: "keyword.operator.arithmetic.wrapping.kova" },
          { match: "==|!=|<=|>=", name: "keyword.operator.comparison.kova" },
          { match: "<<=|>>=|[+\\-*/%&|^]=", name: "keyword.operator.assignment.compound.kova" },
          { match: "&&|\\|\\|", name: "keyword.operator.logical.kova" },
          { match: "=", name: "keyword.operator.assignment.kova" },
          // `cp >> 6`, spaced as the formatter writes it; `>>` against a name closes two type brackets.
          { match: "<<|>>|[<>]|[&|^~]", name: "keyword.operator.kova" },
          { match: "\\+\\+|--|\\*\\*|[+\\-*/%]", name: "keyword.operator.arithmetic.kova" },
          { match: "\\?\\?|[!?]", name: "keyword.operator.kova" },
        ],
      },
      punctuation: {
        patterns: [
          { match: "::", name: "punctuation.separator.namespace.kova" },
          { match: ",", name: "punctuation.separator.comma.kova" },
          { match: ";", name: "invalid.illegal.semicolon.kova" },
          { match: ":", name: "punctuation.separator.colon.kova" },
          { match: "\\.", name: "punctuation.accessor.kova" },
          { match: "[{}]", name: "punctuation.section.braces.kova" },
          { match: "[()]", name: "punctuation.section.parens.kova" },
          { match: "[\\[\\]]", name: "punctuation.section.brackets.kova" },
        ],
      },
      identifier: { match: "\\b[a-z_]\\w*\\b", name: "variable.other.kova" },
    },
  };
}

export const grammarText = () => JSON.stringify(grammar(), null, 2) + "\n";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(grammarPath, grammarText());
  console.log(`wrote ${grammarPath}`);
}
