// Run the bundled extension in a fresh profile, never in the developer's editor.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runTests } from "@vscode/test-electron";

const here = fileURLToPath(new URL("..", import.meta.url));
const kova = process.env.KOVA || "kova";
const stub = join(here, "test/server.cjs");
async function test(mode) {
  console.log(`Testing ${mode}`);
  const dir = mkdtempSync(join(tmpdir(), "vscode-kova-"));
  const app = join(dir, "app");
  const report = join(dir, "report");
  const profile = join(dir, "profile");
  const workspace = join(dir, "test.code-workspace");
  let output = "";
  const capture = { write: (chunk) => { output += chunk; } };
  try {
    if (mode === "real") execFileSync(kova, ["init", app]);
    else {
      mkdirSync(join(app, "src"), { recursive: true });
      writeFileSync(join(app, "kova.toml"), "");
    }
    if (mode === "stub") writeFileSync(join(dir, "log.old"), "");
    mkdirSync(join(dir, "other"));
    mkdirSync(join(profile, "User"), { recursive: true });
    writeFileSync(join(profile, "User/settings.json"), JSON.stringify({
      "security.workspace.trust.startupPrompt": "never", "telemetry.telemetryLevel": "off",
      "kova.path": mode === "untrusted" ? undefined : mode === "real" ? kova : stub,
    }));
    writeFileSync(workspace, JSON.stringify({ folders: [{ path: "app" }, { path: "other" }],
      settings: { "kova.path": mode === "untrusted" ? stub : "workspace-binary" } }));
    await runTests({
      stdout: capture, stderr: capture,
      vscodeExecutablePath: process.env.CODE || (existsSync("/usr/share/code/code") ? "/usr/share/code/code" : undefined),
      extensionDevelopmentPath: here,
      extensionTestsPath: join(here, "test/editor.js"),
      extensionTestsEnv: { KOVA_TEST_REPORT: report, KOVA_TEST_LOG: join(dir, "log"), KOVA_TEST_MODE: mode },
      enableWorkspaceTrust: mode === "untrusted",
      launchArgs: [workspace, "--ozone-platform=headless", "--disable-gpu", "--disable-extensions",
        `--user-data-dir=${profile}`, `--extensions-dir=${join(dir, "extensions")}`],
    });
    if (!readFileSync(report, "utf8").endsWith("ok: the editor\n")) throw new Error("Tests did not finish");
    if (mode === "stub") {
      const records = readFileSync(join(dir, "log"), "utf8").trim().split("\n").map(JSON.parse);
      for (const { pid } of records) {
        if (pid) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, `Server ${pid} survived the window`);
      }
    }
  } catch (error) {
    console.error(output);
    if (existsSync(join(dir, "log"))) console.log(readFileSync(join(dir, "log"), "utf8").slice(0, 1800));
    throw error;
  } finally {
    if (existsSync(report)) process.stdout.write(readFileSync(report, "utf8"));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

await test("stub");
await test("untrusted");
const help = spawnSync(kova, ["help"], { encoding: "utf8" });
if (/\blsp\b/.test(help.stdout)) await test("real");
else console.log(`Skipping real server: ${kova} help does not list lsp`);
