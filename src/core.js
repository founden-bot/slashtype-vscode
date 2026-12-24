"use strict";

/**
 * Pure snippet matching, placeholder expansion, and local+cloud library helpers for
 * Slashtype for VS Code, Cursor & Windsurf. Zero external dependencies.
 */

const FREE_SNIPPETS = 20;

const STARTERS = [
  {
    keyword: "/pr",
    name: "Pull request summary",
    text: "## Summary\n- \n\n## How I verified ({date})\n- \n\n## Rollout notes\n- ",
    uses: 0,
  },
  {
    keyword: "/review",
    name: "Code review checklist",
    text: "Reviewed `{filename}` on {date}:\n- Edge cases & null handling:\n- Error handling & retries:\n- Tests & verification:",
    uses: 0,
  },
  {
    keyword: "/bug",
    name: "Bug report template",
    text: "**Expected:**\n\n**Actual:**\n\n**Repro steps ({date}):**\n1. \n2. ",
    uses: 0,
  },
  {
    keyword: "/adr",
    name: "Architecture decision record",
    text: "# Decision ({date})\n\n**Context:**\n\n**Decision:**\n\n**Consequences:**\n- ",
    uses: 0,
  },
];

function normalizeKeyword(raw) {
  const k = String(raw || "").trim();
  if (!k || /\s/.test(k)) return "";
  return k[0] === "/" || k[0] === ";" || k[0] === ":" ? k : "/" + k;
}

/**
 * Extracts a candidate trigger token at the end of `linePrefix` only when it starts at
 * beginning-of-line or after whitespace/opening punctuation (so URLs like `https://x.com/pr`
 * and file paths like `src/review.ts` never trigger false snippet completions).
 */
function extractTrigger(linePrefix) {
  const s = String(linePrefix || "");
  const m = /(?:^|[\s(\[{"'>])([/;:]\S*)$/.exec(s);
  if (!m) return null;
  const token = m[1];
  const startColumn = s.length - token.length;
  return { token, startColumn };
}

function matchingSnippets(linePrefix, snippets) {
  const trigger = extractTrigger(linePrefix);
  if (!trigger) return { trigger: null, matches: [] };
  const needle = trigger.token.toLowerCase();
  const list = Array.isArray(snippets) ? snippets : [];
  const matches = list.filter((s) => String(s.keyword || "").toLowerCase().startsWith(needle));
  matches.sort((a, b) => (b.uses || 0) - (a.uses || 0) || String(a.keyword).localeCompare(String(b.keyword)));
  return { trigger, matches };
}

function expandPlaceholders(raw, ctx = {}) {
  const now = ctx.now instanceof Date ? ctx.now : new Date();
  const dateStr = now.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  const timeStr = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const filename = ctx.filename ? String(ctx.filename) : "untitled";
  const clipboard = ctx.clipboard !== undefined && ctx.clipboard !== null ? String(ctx.clipboard) : "";
  const selection = ctx.selection !== undefined && ctx.selection !== null ? String(ctx.selection) : "";
  return String(raw || "")
    .replace(/\{date\}/gi, dateStr)
    .replace(/\{time\}/gi, timeStr)
    .replace(/\{filename\}/gi, filename)
    .replace(/\{clipboard\}/gi, clipboard)
    .replace(/\{selection\}/gi, selection)
    .replace(/\{cursor\}/gi, "");
}

function mergeSnippets(cloudList, localList) {
  const seen = new Set();
  const out = [];
  for (const s of Array.isArray(cloudList) ? cloudList : []) {
    if (!s || !s.keyword) continue;
    seen.add(s.keyword);
    out.push({ keyword: s.keyword, name: s.name || "", text: s.text || "", uses: s.uses || 0, library: true });
  }
  for (const s of Array.isArray(localList) ? localList : []) {
    if (!s || !s.keyword || seen.has(s.keyword)) continue;
    seen.add(s.keyword);
    out.push({ keyword: s.keyword, name: s.name || "", text: s.text || "", uses: s.uses || 0, library: false });
  }
  return out;
}

module.exports = {
  FREE_SNIPPETS,
  STARTERS,
  normalizeKeyword,
  extractTrigger,
  matchingSnippets,
  expandPlaceholders,
  mergeSnippets,
};
