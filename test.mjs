/**
 * Verifies Slashtype for VS Code, Cursor & Windsurf:
 *   1. Privacy static audit (never calls workspace.findFiles or workspace.openTextDocument; uses SecretStorage)
 *   2. Core matching tests (ignores URLs & paths like https://x.com/pr and src/review.ts; matches word-start /pr)
 *   3. Mock VS Code host E2E test (activates extension, tests CompletionItemProvider, Insert & New Snippet commands)
 *   4. Built .vsix archive structural verification
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");

// 1. Privacy audit
const extSrc = readFileSync(join(here, "src/extension.js"), "utf8");
for (const forbidden of ["findFiles(", "openTextDocument(", "onDidChangeTextDocument(", "fs.readFile"]) {
  assert(!extSrc.includes(forbidden), `Privacy violation: extension.js must not call ${forbidden}`);
}
assert(extSrc.includes("context.secrets"), "extension.js must store app keys in VS Code SecretStorage");
console.log("PASS privacy static audit");

// 2. Core matching & placeholder tests
const core = require(join(here, "src/core.js"));
assert.equal(core.matchingSnippets("https://slashtype.co/pr", core.STARTERS).matches.length, 0, "must not trigger inside URLs");
assert.equal(core.matchingSnippets("src/components/review", core.STARTERS).matches.length, 0, "must not trigger inside file paths");
assert.equal(core.matchingSnippets("/pr", core.STARTERS).matches.length, 1, "must match /pr at line start");
assert.equal(core.matchingSnippets("Notes: /rev", core.STARTERS).matches.length, 1, "must match /review after space");
const expanded = core.expandPlaceholders("File: {filename} | Clip: {clipboard} | Sel: {selection}", {
  filename: "billing.ts",
  clipboard: "abc",
  selection: "xyz",
});
assert.equal(expanded, "File: billing.ts | Clip: abc | Sel: xyz");
console.log("PASS core matching (URL/path safety) & placeholder tests");

// 3. Mock VS Code host E2E test
const registeredCommands = new Map();
let completionProvider = null;
const edits = [];
const mockVscode = {
  StatusBarAlignment: { Right: 2 },
  CompletionItemKind: { Snippet: 15 },
  ProgressLocation: { Notification: 15 },
  Range: class {
    constructor(sl, sc, el, ec) { Object.assign(this, { sl, sc, el, ec }); }
  },
  CompletionItem: class {
    constructor(label, kind) { this.label = label; this.kind = kind; }
  },
  SnippetString: class {
    constructor() { this.value = ""; }
    appendText(t) { this.value += t.replace(/[\\$}]/g, "\\$&"); return this; }
    appendVariable(name, def) { this.value += "${" + name + ":" + def + "}"; return this; }
    appendTabstop(n) { this.value += "$" + n; return this; }
  },
  MarkdownString: class {
    constructor(value) { this.value = value; }
  },
  Uri: { parse: (u) => ({ toString: () => u }) },
  workspace: {
    getConfiguration: () => ({ get: (_k, def) => def }),
  },
  languages: {
    registerCompletionItemProvider: (_sel, prov) => {
      completionProvider = prov;
      return { dispose() {} };
    },
  },
  commands: {
    registerCommand: (id, fn) => {
      registeredCommands.set(id, fn);
      return { dispose() {} };
    },
    executeCommand: () => {},
  },
  env: {
    clipboard: { readText: async () => "CLIP", writeText: async () => {} },
    openExternal: async () => true,
  },
  window: {
    activeTextEditor: {
      document: { fileName: "/repo/src/billing.ts", getText: () => "selected text" },
      selection: { isEmpty: false },
      edit: async (cb) => { cb({ replace: (_s, txt) => edits.push(txt) }); },
    },
    createStatusBarItem: () => ({ show() {}, dispose() {} }),
    showQuickPick: async (picks) => picks[0],
    showInputBox: async ({ prompt }) => (prompt.includes("Keyword") ? "hello" : "Greeting"),
    showInformationMessage: () => {},
    showWarningMessage: () => {},
    showErrorMessage: () => {},
  },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "vscode") return mockVscode;
  return origLoad.apply(this, arguments);
};
const ext = require(join(here, "dist/extension.js"));
Module._load = origLoad;

const store = new Map();
const secrets = new Map();
const mockContext = {
  subscriptions: [],
  globalState: { get: (k) => store.get(k), update: async (k, v) => { store.set(k, v); } },
  secrets: { get: async (k) => secrets.get(k), store: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } },
};
ext.activate(mockContext);

assert.equal(registeredCommands.size, 6, "expected 6 registered commands");
assert(completionProvider, "expected CompletionItemProvider registered");

const mockDoc = {
  fileName: "/repo/src/billing.ts",
  lineAt: () => ({ text: "  /rev" }),
};
const items = completionProvider.provideCompletionItems(mockDoc, { line: 0, character: 6 });
assert.equal(items.length, 1, "expected 1 completion for '  /rev'");
assert.equal(items[0].label, "/review");
assert(items[0].insertText.value.includes("billing.ts"), "expected {filename} expanded in completion");

await registeredCommands.get("slashtype.insertSnippet")();
assert.equal(edits.length, 1, "expected insertSnippet to edit active document");

await registeredCommands.get("slashtype.newSnippet")();
assert(store.get("slashtype.ownSnippets.v1").some((s) => s.keyword === "/hello" && s.text === "selected text"), "expected selection saved as /hello");

// Pair from the actual command, as the browser returns from a free library
// upgrade. Only this process knows these test snippets.
const oldFetch = globalThis.fetch;
const code = "DEMO-TEST", token = { isCancellationRequested: false };
const origin = "https://slashtype.co";
const pairUrl = origin + "/app/link/example?app=vscode&from=vscode";
const remote = Array.from({ length: 20 }, (_, i) => ({ keyword: "/remote" + i, name: "Test", text: "T" + i }));
let personal = false, uploads = 0, polls = 0, slowRead = null, delayFirst = false;
const notices = [];
mockVscode.window.showInformationMessage = async (msg, ...options) => {
  notices.push(msg);
  if (options.includes("Open browser")) {
    assert(msg.includes(code));
    return "Open browser";
  }
};
mockVscode.window.showWarningMessage = async msg => { notices.push(msg); };
mockVscode.window.showErrorMessage = msg => assert.fail(msg);
mockVscode.window.withProgress = async (opts, callback) => callback({}, token);
mockVscode.env.openExternal = async url => {
  assert.equal(String(url), pairUrl);
  return true;
};
globalThis.fetch = async (url, opts = {}) => {
  const request = new Request(url, opts);
  assert.equal(new URL(request.url).origin, origin);
  assert.equal(request.credentials, "omit");
  if (url.endsWith("/pair")) {
    assert.equal((await request.formData()).get("app"), "vscode");
    return Response.json({ url: pairUrl, code, secret: "f".repeat(64) });
  }
  if (url.endsWith("/poll")) {
    assert.equal((await request.formData()).get("secret"), "f".repeat(64));
    if (++polls === 1) token.isCancellationRequested = true;
    return Response.json({ state: "ready", key: "editor-test" });
  }
  assert.equal(request.headers.get("authorization"), "Bearer editor-test");
  if (request.method === "POST") {
    const row = await request.json();
    assert.equal(row.keyword, "/hello", "starter examples must stay in the editor");
    uploads++;
    remote.push(row);
    return Response.json({ added: row }, { status: 201 });
  }
  if (delayFirst) {
    delayFirst = false;
    await new Promise(resolve => { slowRead = resolve; });
  }
  return Response.json({ snippets: remote, plan: { personal, free_snippets: personal ? null : 20 } });
};
const command = id => registeredCommands.get("slashtype." + id)();
const locals = () => store.get("slashtype.ownSnippets.v1");
await command("connectLibrary");
assert.equal(secrets.size, 0, "a late response cannot connect after cancellation");
token.isCancellationRequested = false;
await command("connectLibrary");
assert.equal(secrets.size, 1);
assert(uploads === 0 && locals().some(s => s.keyword === "/hello"));
assert(notices.some(s => s.includes("library is full")));
personal = true;
remote.push({ keyword: "/hello", name: "Different", text: "Already online" });
await command("syncLibrary");
assert.equal(uploads, 0);
assert(locals().some(s => s.keyword === "/hello" && s.text === "selected text"));
assert(notices.some(s => s.includes("local copy")));
remote.pop();
await command("syncLibrary");
assert.equal(uploads, 1);
assert(!locals().some(s => s.keyword === "/hello"));
assert.equal(remote.at(-1).text, "selected text");
delayFirst = true;
const pending = command("syncLibrary");
while (!slowRead) await new Promise(resolve => setImmediate(resolve));
await command("disconnectLibrary");
slowRead();
await pending;
assert.equal(secrets.size, 0);
assert.equal(notices.at(-1), "Disconnected Slashtype library from this editor.");
globalThis.fetch = oldFetch;
console.log("PASS editor pairing, cancellation, limits, conflicts, upgrade, stale read after disconnect");

for (const d of mockContext.subscriptions) {
  if (d && typeof d.dispose === "function") d.dispose();
}
console.log("PASS mock VS Code host E2E (activation, CompletionItemProvider, Insert & Save Selection)");

// 4. Verify built .vsix archive structure
const vsixPath = join(here, "dist", "Slashtype.vsix");
const names = JSON.parse(
  execFileSync("python3", ["-c", `import zipfile,json; z=zipfile.ZipFile(${JSON.stringify(vsixPath)}); print(json.dumps(z.namelist()))`], { encoding: "utf8" }),
);
for (const reqFile of ["[Content_Types].xml", "extension.vsixmanifest", "extension/package.json", "extension/dist/extension.js", "extension/dist/core.js", "extension/dist/client.cjs", "extension/icon.png", "extension/readme.md", "extension/changelog.md", "extension/LICENSE.txt"]) {
  assert(names.includes(reqFile), `.vsix missing required entry: ${reqFile}`);
}
console.log("PASS .vsix archive audit");
console.log("ALL VSCODE EXTENSION TESTS PASSED");
