# Contributing

```sh
npm ci
node gen.mjs             # rewrites the grammar from `kova doc --json`
node check.mjs [DIR...]  # the grammar is current; Kova code in `kova doc` and .kova files under DIR highlight cleanly
npm test                 # the bundled extension in headless VS Code with a temporary profile
npm run package          # vscode-kova-VERSION.vsix; `code --install-extension` it to try it
```

The grammar tools use `$KOVA` or `kova` on the PATH. `npm test` runs against a stub and, if that compiler lists `lsp` in its help, the real server. Set `$CODE` to the VS Code executable; otherwise the tests use `/usr/share/code/code` if present or download VS Code through `@vscode/test-electron`. Both tests and packaging bundle `extension.js` and the language client into `dist/extension.cjs`.

Other tools (Shiki, Sublime Text, `bat`) read the grammars, so their paths do not move:

- `syntaxes/kova.tmLanguage.json`: the grammar of Kova source.
- `syntaxes/kova-diagnostics.tmLanguage.json`: `kova`'s errors, its quoted source lines as Kova.

- The grammar is generated: the reserved words, span units (`5s`) and raw strings' `r` and `#` come from `kova doc --json`, so a renamed keyword reaches the grammar on the next `node gen.mjs`. A word's colour is chosen in `gen.mjs` (`categories`); a new reserved word left out of it is `keyword.other`. Edit `gen.mjs`, never the JSON.
- `check.mjs` fails on text no rule scopes, on text the grammar calls invalid outside `kova error[...]` blocks, `err_` and `fmt_` files and cases whose `expected.txt` has an error, and on a mark whose scope doesn't extend the scope the same text has without marks (below). Run it on a compiler checkout after a change to the compiler's lexer or to `gen.mjs`.
- What the grammar knows that a generic one doesn't: `c` and `js` are words of a declaration (`export c fn`, `c struct`, `import js`) and ordinary names elsewhere; `->` is a call that may change its value; names before `:` in a function's parentheses are parameters; a `<` or `>` against a name is a type's bracket, as the formatter spaces a comparison; `${…}` is code to its matching `}`, as the lexer reads it, so a string, a character and braces inside it nest; a number's unit (`5s`, `200ms`) is a unit; a raw string (`r"\d+"`, `r#"say "hi""#`, `r"""` over lines) is text to the quote with as many `#`s as it opened with, no escape or `${…}` in it, scoped `string.quoted.double.raw` (over lines `string.quoted.double.fenced.raw`).
- Kova's marks, what a reviewer looks for on a line, have scopes of their own, each its ordinary scope with a suffix, so a theme that doesn't know them colours Kova as it would without them and one that does can pick them out:

  | Mark | Scope |
  |---|---|
  | `try` | `keyword.control.try` |
  | `panic`, `unreachable` | `keyword.control.panic` |
  | `mut`, `own` | `storage.modifier.mode` |
  | `->` | `keyword.operator.arrow.mutating` (`=>` is `keyword.operator.arrow`) |
  | `Io`, `Cpu`, and `std::` before them | `entity.name.type.capability`, `entity.name.namespace.capability`, `punctuation.separator.namespace.capability` |
  | a parameter of a capability type, `io: std::Io` | `variable.parameter.capability` |
  | `.clone(` | `entity.name.function.call.clone` |
