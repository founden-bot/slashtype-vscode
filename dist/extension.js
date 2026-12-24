"use strict";

/**
 * Slashtype for VS Code, Cursor & Windsurf.
 *
 * Privacy contract:
 * - Never scans workspaces or reads unopened files.
 * - Inline completion checks only the current line up to the cursor for /keyword triggers.
 * - Reads selected text only when the user explicitly runs "Save Selection or New Snippet".
 * - Reads the clipboard only when an inserted snippet explicitly contains {clipboard}.
 * - Stores the Slashtype read-and-add app key in VS Code's OS-backed SecretStorage (never settings.json).
 */

const path = require("node:path");
const vscode = require("vscode");
const {
  FREE_SNIPPETS,
  STARTERS,
  normalizeKeyword,
  matchingSnippets,
  expandPlaceholders,
  mergeSnippets,
} = require("./core");

const STORAGE_OWN = "slashtype.ownSnippets.v1";
const SECRET_KEY = "slashtype.appKey.v1";
const SYNC_INTERVAL_MS = 15 * 60 * 1000;

function apiBase() {
  const cfg = vscode.workspace.getConfiguration("slashtype");
  return String(cfg.get("apiBase") || "https://slashtype.co").replace(/\/+$/, "");
}

function inlineEnabled() {
  const cfg = vscode.workspace.getConfiguration("slashtype");
  return cfg.get("enableInlineCompletion", true) !== false;
}

function activate(context) {
  let own = loadOwn(context);
  let cloud = null; // { personal: boolean, snippets: [...] }
  let syncTimer = null;

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = "slashtype.insertSnippet";
  statusBar.tooltip = "Slashtype: Insert or search snippets";
  context.subscriptions.push(statusBar);

  function allSnippets() {
    return mergeSnippets(cloud && cloud.snippets ? cloud.snippets : [], own);
  }

  function updateStatusBar() {
    const count = allSnippets().length;
    statusBar.text = cloud ? `$(zap) Slashtype (${count})` : `$(zap) Slashtype`;
    statusBar.show();
  }

  function loadOwn(ctx) {
    const saved = ctx.globalState.get(STORAGE_OWN);
    if (Array.isArray(saved)) return saved;
    const seeded = STARTERS.map((s) => ({ keyword: s.keyword, name: s.name, text: s.text, uses: 0 }));
    ctx.globalState.update(STORAGE_OWN, seeded);
    return seeded;
  }

  async function saveOwn(next) {
    own = next;
    await context.globalState.update(STORAGE_OWN, own);
    updateStatusBar();
  }

  async function fetchCloudLibrary(silent = true) {
    const key = await context.secrets.get(SECRET_KEY);
    if (!key) {
      cloud = null;
      updateStatusBar();
      return "none";
    }
    try {
      const res = await fetch(`${apiBase()}/api/v1/snippets`, {
        headers: { Authorization: `Bearer ${key}` },
      });
      if (res.status === 401) {
        await context.secrets.delete(SECRET_KEY);
        cloud = null;
        updateStatusBar();
        if (!silent) vscode.window.showWarningMessage("Slashtype library key was revoked. Run 'Slashtype: Connect Library' to reconnect.");
        return "revoked";
      }
      if (!res.ok) return "error";
      const data = await res.json();
      cloud = {
        personal: Boolean(data && data.personal),
        snippets: Array.isArray(data && data.snippets) ? data.snippets : [],
      };
      updateStatusBar();
      return "ok";
    } catch (_e) {
      return "error";
    }
  }

  async function migrateOwnToCloud(key) {
    if (!own.length) return;
    const remaining = [];
    for (const s of own) {
      try {
        const res = await fetch(`${apiBase()}/api/v1/snippets`, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify({ keyword: s.keyword, name: s.name || "", text: s.text }),
        });
        if (!res.ok && res.status !== 409) remaining.push(s);
      } catch (_e) {
        remaining.push(s);
      }
    }
    await saveOwn(remaining);
  }

  async function resolveText(raw, editor) {
    const needsClipboard = /\{clipboard\}/i.test(raw);
    const clipboard = needsClipboard ? await vscode.env.clipboard.readText() : "";
    const doc = editor && editor.document;
    const filename = doc && doc.fileName ? path.basename(doc.fileName) : "untitled";
    const selection = editor && editor.selection && !editor.selection.isEmpty && doc ? doc.getText(editor.selection) : "";
    return expandPlaceholders(raw, { filename, clipboard, selection });
  }

  /** A snippet accepted while typing. The clipboard and the cursor's place are left to the editor, which fills them in when
   *  the snippet goes in: a list of offers is made at every "/", and none of them may read the clipboard. */
  function asTyped(raw, filename) {
    const snippet = new vscode.SnippetString();
    let placed = false;
    for (const part of String(raw || "").split(/(\{clipboard\}|\{cursor\})/i)) {
      const token = part.toLowerCase();
      if (token === "{clipboard}") snippet.appendVariable("CLIPBOARD", "");
      else if (token !== "{cursor}") snippet.appendText(expandPlaceholders(part, { filename }));
      else if (!placed) {
        snippet.appendTabstop(0);
        placed = true;
      }
    }
    return snippet;
  }

  // 1. Inline /keyword CompletionItemProvider across all files
  const completionProvider = vscode.languages.registerCompletionItemProvider(
    { scheme: "*" },
    {
      provideCompletionItems(document, position) {
        if (!inlineEnabled()) return undefined;
        const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
        const { trigger, matches } = matchingSnippets(linePrefix, allSnippets());
        if (!trigger || !matches.length) return undefined;
        const replaceRange = new vscode.Range(position.line, trigger.startColumn, position.line, position.character);
        const filename = document.fileName ? path.basename(document.fileName) : "untitled";
        return matches.slice(0, 40).map((s) => {
          const item = new vscode.CompletionItem(s.keyword, vscode.CompletionItemKind.Snippet);
          item.detail = s.name ? `Slashtype · ${s.name}` : "Slashtype snippet";
          const expanded = expandPlaceholders(s.text, { filename, clipboard: "{clipboard}" });
          item.insertText = asTyped(s.text, filename);
          item.range = replaceRange;
          item.filterText = s.keyword;
          item.documentation = new vscode.MarkdownString("```\n" + expanded.slice(0, 400) + "\n```");
          return item;
        });
      },
    },
    "/",
    ";",
    ":",
  );
  context.subscriptions.push(completionProvider);

  // 2. Command: Insert Snippet (QuickPick)
  context.subscriptions.push(
    vscode.commands.registerCommand("slashtype.insertSnippet", async () => {
      const items = allSnippets();
      if (!items.length) {
        vscode.window.showInformationMessage("No Slashtype snippets yet. Run 'Slashtype: Save Selection or New Snippet' to add one.");
        return;
      }
      const picks = items.map((s) => ({
        label: s.keyword,
        description: s.name || "",
        detail: s.text.replace(/\s+/g, " ").trim().slice(0, 120),
        snippet: s,
      }));
      const picked = await vscode.window.showQuickPick(picks, {
        placeHolder: "Search Slashtype /keyword, name, or text...",
        matchOnDescription: true,
        matchOnDetail: true,
      });
      if (!picked) return;
      const editor = vscode.window.activeTextEditor;
      const text = await resolveText(picked.snippet.text, editor);
      if (editor) {
        await editor.edit((eb) => eb.replace(editor.selection, text));
      } else {
        await vscode.env.clipboard.writeText(text);
        vscode.window.showInformationMessage(`Copied ${picked.snippet.keyword} to clipboard.`);
      }
    }),
  );

  // 3. Command: Save Selection or New Snippet
  context.subscriptions.push(
    vscode.commands.registerCommand("slashtype.newSnippet", async () => {
      const editor = vscode.window.activeTextEditor;
      const selected = editor && !editor.selection.isEmpty ? editor.document.getText(editor.selection) : "";
      const text = selected || (await vscode.window.showInputBox({ prompt: "Snippet text", placeHolder: "Type the text to expand..." }));
      if (!text || !text.trim()) return;
      const rawKw = await vscode.window.showInputBox({
        prompt: "Keyword (spaces not allowed; '/' added automatically)",
        placeHolder: "/review",
      });
      const keyword = normalizeKeyword(rawKw);
      if (!keyword) {
        vscode.window.showWarningMessage("Enter a valid keyword without spaces (for example /review).");
        return;
      }
      const name = (await vscode.window.showInputBox({ prompt: "Short name (optional)", placeHolder: "Code review checklist" })) || "";

      const key = await context.secrets.get(SECRET_KEY);
      if (key) {
        try {
          const res = await fetch(`${apiBase()}/api/v1/snippets`, {
            method: "POST",
            headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
            body: JSON.stringify({ keyword, name: name.trim(), text }),
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) {
            vscode.window.showWarningMessage(body.error || "Could not save snippet to your Slashtype library.");
            return;
          }
          await fetchCloudLibrary(true);
          vscode.window.showInformationMessage(`Saved ${keyword} to your Slashtype library.`);
          return;
        } catch (_e) {
          vscode.window.showErrorMessage("Could not reach slashtype.co to save snippet.");
          return;
        }
      }

      if (own.some((s) => s.keyword === keyword)) {
        vscode.window.showWarningMessage(`A local snippet with keyword ${keyword} already exists.`);
        return;
      }
      if (own.length >= FREE_SNIPPETS) {
        const choice = await vscode.window.showWarningMessage(
          `Free local limit reached (${FREE_SNIPPETS} snippets). Connect a Personal ($39 once) or Team ($240/yr) Slashtype library for unlimited snippets.`,
          "Connect Library",
        );
        if (choice === "Connect Library") vscode.commands.executeCommand("slashtype.connectLibrary");
        return;
      }
      await saveOwn([...own, { keyword, name: name.trim(), text, uses: 0 }]);
      vscode.window.showInformationMessage(`Saved ${keyword} locally (${own.length}/${FREE_SNIPPETS} free).`);
    }),
  );

  // 4. Command: Connect Library (1-click browser pairing via /api/apps/pair)
  context.subscriptions.push(
    vscode.commands.registerCommand("slashtype.connectLibrary", async () => {
      try {
        const fd = new FormData();
        fd.set("app", "vscode");
        fd.set("from", "vscode");
        const res = await fetch(`${apiBase()}/api/apps/pair`, { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok || !data.code || !data.claim) {
          vscode.window.showErrorMessage("Could not start Slashtype pairing. Please try again.");
          return;
        }
        const pairUrl = data.url || `${apiBase()}/app/link/${encodeURIComponent(data.code)}?app=vscode&from=vscode`;
        await vscode.env.openExternal(vscode.Uri.parse(pairUrl));

        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Slashtype: approve pairing code ${data.code} in your browser...`,
            cancellable: true,
          },
          async (_progress, token) => {
            for (let i = 0; i < 120; i++) {
              if (token.isCancellationRequested) return;
              await new Promise((r) => setTimeout(r, 2500));
              if (token.isCancellationRequested) return;
              try {
                const pr = await fetch(`${apiBase()}/api/apps/pair/poll`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ secret: data.claim }),
                });
                const pd = await pr.json();
                if (pd && pd.key) {
                  await context.secrets.store(SECRET_KEY, pd.key);
                  await migrateOwnToCloud(pd.key);
                  await fetchCloudLibrary(true);
                  vscode.window.showInformationMessage(`Connected Slashtype library (${allSnippets().length} snippets synced).`);
                  return;
                }
              } catch (_e) {}
            }
            vscode.window.showWarningMessage("Slashtype pairing timed out. Run 'Slashtype: Connect Library' to try again.");
          },
        );
      } catch (_e) {
        vscode.window.showErrorMessage("Could not reach slashtype.co to start pairing.");
      }
    }),
  );

  // 5. Command: Sync Library Now
  context.subscriptions.push(
    vscode.commands.registerCommand("slashtype.syncLibrary", async () => {
      const state = await fetchCloudLibrary(false);
      if (state === "ok") vscode.window.showInformationMessage(`Slashtype synced (${allSnippets().length} snippets).`);
      else if (state === "none") vscode.window.showInformationMessage("No Slashtype library connected. Run 'Slashtype: Connect Library' to sync across devices.");
      else if (state === "error") vscode.window.showWarningMessage("Could not reach slashtype.co right now.");
    }),
  );

  // 6. Command: Disconnect Library
  context.subscriptions.push(
    vscode.commands.registerCommand("slashtype.disconnectLibrary", async () => {
      await context.secrets.delete(SECRET_KEY);
      cloud = null;
      updateStatusBar();
      vscode.window.showInformationMessage("Disconnected Slashtype library from this editor.");
    }),
  );

  // 7. Command: Open Web Library
  context.subscriptions.push(
    vscode.commands.registerCommand("slashtype.openLibrary", async () => {
      await vscode.env.openExternal(vscode.Uri.parse(`${apiBase()}/app?utm_source=vscode`));
    }),
  );

  updateStatusBar();
  fetchCloudLibrary(true);
  syncTimer = setInterval(() => {
    fetchCloudLibrary(true);
  }, SYNC_INTERVAL_MS);
  context.subscriptions.push({ dispose: () => clearInterval(syncTimer) });
}

function deactivate() {}

module.exports = { activate, deactivate };
