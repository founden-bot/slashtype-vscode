"use strict";
/** Runs inside the real VS Code (run.mjs). Every key goes through X11 (xdotool), so what is tested is what a person gets. */
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdirSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const type = (text) => execFileSync("xdotool", ["type", "--delay", "70", text]);
const press = (key) => execFileSync("xdotool", ["key", key]);
const shot = (name) => {
  mkdirSync(process.env.SHOTS, { recursive: true });
  execFileSync("import", ["-window", "root", join(process.env.SHOTS, `${name}.png`)]);
};

async function sheet(content = "", language = "markdown") {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors").then(undefined, () => {});
  const document = await vscode.workspace.openTextDocument({ content, language });
  const editor = await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
  await wait(700);
  return editor;
}
async function until(what, read, ok, ms = 8000) {
  for (const end = Date.now() + ms; ; await wait(100)) {
    const now = read();
    if (ok(now)) return now;
    if (Date.now() > end) { shot(`failed-${what.replace(/\W+/g, "-")}`); assert.fail(`${what}: ${JSON.stringify(now)}`); }
  }
}

exports.run = async () => {
  const ext = vscode.extensions.getExtension("slashtype.slashtype");
  assert(ext, "the extension is installed");
  await ext.activate();
  console.log(`VS Code ${vscode.version}, Slashtype ${ext.packageJSON.version} from ${ext.extensionPath}`);
  const known = await vscode.commands.getCommands(true);
  for (const c of ext.packageJSON.contributes.commands) assert(known.includes(c.command), `${c.command} is registered`);
  await wait(4000);

  for (const language of ["markdown", "typescript", "python"]) {
    const editor = await sheet("", language);
    type("/pr");
    await wait(1500);
    if (language === "markdown") shot("offers");
    press("Return");
    const text = await until(`/pr in ${language}`, () => editor.document.getText(), (t) => t.includes("## Rollout notes"));
    assert(text.startsWith("## Summary") && !text.includes("/pr") && !text.includes("{date}"), text);
    console.log(`PASS /pr accepted while typing in ${language}`);
  }

  // The picture of the store page and slashtype.co/vscode (media/offers.png): the offers, with what the first one puts in.
  let editor = await sheet("# Release 2.4: billing webhook retries\n\n", "markdown");
  press("ctrl+End");
  type("/");
  await wait(1500);
  await vscode.commands.executeCommand("toggleSuggestionDetails");
  await wait(1200);
  shot("store");
  press("Escape"); press("Escape");

  editor = await sheet("", "plaintext");
  type("see https://example.com/pr now");
  await wait(800);
  assert.equal(editor.document.getText(), "see https://example.com/pr now");
  console.log("PASS an address with /pr in it stays as typed");

  editor = await sheet("Cost $5 {clipboard} for {cursor}you}", "plaintext");
  editor.selection = new vscode.Selection(0, 0, 0, 100);
  void vscode.commands.executeCommand("slashtype.newSnippet");
  await wait(1500); type("/clip"); press("Return");
  await wait(1200); type("Clip"); press("Return");
  await wait(1500);
  await vscode.env.clipboard.writeText("CLIP-42");
  editor = await sheet("", "plaintext");
  type("/clip");
  await wait(1500);
  shot("clip");
  press("Return");
  await until("{clipboard} while typing", () => editor.document.getText(), (t) => t === "Cost $5 CLIP-42 for you}");
  assert.equal(editor.selection.active.character, "Cost $5 CLIP-42 for ".length);
  console.log("PASS a saved selection, {clipboard} and {cursor} while typing");

  editor = await sheet("", "plaintext");
  void vscode.commands.executeCommand("slashtype.insertSnippet");
  await wait(1500); type("/clip"); await wait(500); shot("insert"); press("Return");
  await until("Insert Snippet", () => editor.document.getText(), (t) => t === "Cost $5 CLIP-42 for you}");
  console.log("PASS Insert Snippet");
  console.log("ALL PASSED IN A REAL VS CODE");
};
