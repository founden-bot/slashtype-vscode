/**
 * Tries the packaged extension in a real VS Code, the way a person has it: installs the .vsix, then types into the window
 * with real key presses (real/suite.js). Runs on GitHub's Linux machines (.github/workflows/real.yml):
 *   node real/run.mjs <file.vsix> <stable|1.85.0>
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as electron from "@vscode/test-electron";

const here = dirname(fileURLToPath(import.meta.url));
const [vsix, version] = process.argv.slice(2);
const work = resolve("work");
const [exts, user] = [join(work, "extensions"), join(work, "user")];
mkdirSync(join(user, "User"), { recursive: true });
writeFileSync(join(user, "User/settings.json"), JSON.stringify({
  "workbench.startupEditor": "none", "security.workspace.trust.enabled": false, "update.mode": "none",
  "telemetry.telemetryLevel": "off", "workbench.colorTheme": "Default Light Modern", "window.zoomLevel": 1,
  "workbench.secondarySideBar.defaultVisibility": "hidden", "chat.commandCenter.enabled": false,
}));
const code = await electron.downloadAndUnzipVSCode(version);
const [cli] = electron.resolveCliArgsFromVSCodeExecutablePath(code);
const flags = [`--extensions-dir=${exts}`, `--user-data-dir=${user}`];
const installed = spawnSync(cli, [...flags, "--install-extension", resolve(vsix)], { encoding: "utf8" });
console.log(installed.stdout, installed.stderr);
if (installed.status !== 0) process.exit(1);
await electron.runTests({
  vscodeExecutablePath: code,
  extensionDevelopmentPath: join(here, "driver"),
  extensionTestsPath: join(here, "suite.js"),
  extensionTestsEnv: { SHOTS: resolve("shots") },
  launchArgs: [...flags, "--no-sandbox", "--disable-gpu"],
});
