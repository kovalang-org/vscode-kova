# Kova for VS Code

Install the extension from the [Marketplace](https://marketplace.visualstudio.com/items?itemName=kovalang.vscode-kova), or run `code --install-extension kovalang.vscode-kova`.

[Install Kova 0.4.0](https://kovalang.org) and check that `kova help` lists `lsp`. If you already have Kova, the extension works with 0.3.2 or later. Put `kova` on your PATH or set `kova.path` to the executable’s absolute path in VS Code **User Settings**. A workspace cannot choose the executable.

Open a `.kova` file. In an untrusted workspace you get highlighting only. In a trusted workspace one language server checks all folders in the window, including unsaved edits.

- **Highlighting** that knows Kova: calls that change their value (`->`), `own`, `mut`, `try` and capabilities (`std::Io`) have scopes of their own. It brings no theme: Kova takes the colours of yours.
- **Errors and warnings** as you edit, for the whole package. Choose a quick fix on the light bulb to apply it in the editor.
- **Update N calls to match** on a function signature or a mismatched call, from the light bulb or **Refactor…**. It adds or removes call marks across the package, including unopened files. It leaves declarations alone and reports calls that need a decision. Only calls the checker has diagnosed and resolved are counted. Fixing one error can reveal another.
- **Save** fills in missing `->`, `mut` and `own` when the compiler is sure, then missing local types on a clean check. It formats the result. Only the saved buffer changes. If a check takes too long, the status bar says what was skipped. Errors stay in **Problems**. Save again or use **Fix All** when the check finishes. Typing during a save can also cancel fixes. **Format Document** changes layout only. A save by `files.autoSave: afterDelay` does neither.
- **Run test** above each `test` in the compiler’s outline in a `.test.kova` file. It saves just that file and runs `kova test` for the exact name. Save other changes first if you want them included. See **Output → Kova Tests** for results. Like a development build in the terminal, `kova test` can format files and write missing types.
- **`$kova`**, a problem matcher for your tasks: `{ "type": "shell", "command": "kova test", "problemMatcher": "$kova" }`.

For a multi-file action VS Code normally saves all affected files, including other unsaved edits in them. Set `"files.refactoring.autoSave": false` to review before saving. Undo takes back the workspace edit together in the buffers; use **Save All** to put the undo on disk.

To turn off automatic edits and **Run test**, add these lines to VS Code’s `settings.json`. Each works independently. Merge them with any existing `[kova]` settings and keep your other save actions.

```json
{
  "[kova]": {
    "editor.codeActionsOnSave": { "source.fixAll.kova": "never" },
    "editor.formatOnSave": false,
    "editor.codeLens": false
  }
}
```

If `editor.codeActionsOnSave` is a list, remove `"source.fixAll.kova"` from it instead. To hide the light bulb without losing quick fixes, set `"editor.lightbulb.enabled": "off"`.

Set `kova.target` (for example, `browser-wasm`) to check for another platform. Changing `kova.target` or `kova.path` restarts the server. After updating the compiler in place, run **Kova: Restart Language Server** from the Command Palette.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers building, testing and the grammar's scopes for theme authors.

## License

[MIT](LICENSE)
