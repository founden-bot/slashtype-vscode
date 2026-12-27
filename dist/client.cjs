/** Shared by the editor and embedded panels. The host owns storage and UI.
 * No session cookies or workspace configuration are needed for app keys. */
function libraryClient(app, origin) {
  const request = (path, options) => fetch(origin + path, { credentials: "omit", cache: "no-store", ...options });
  async function start() {
    const response = await request("/api/apps/pair", {
      method: "POST", body: new URLSearchParams({ app, from: app }),
    });
    if (!response.ok) throw new Error("Cannot start pairing");
    const { code, url, secret } = await response.json();
    if (!code || !secret || !url || new URL(url).origin !== origin || !new URL(url).pathname.startsWith("/app/link/")) {
      throw new Error("Invalid pairing response");
    }
    return { code, secret, url };
  }
  async function poll(pair) {
    const response = await request("/api/apps/pair/poll", {
      method: "POST", body: new URLSearchParams({ secret: pair.secret }),
    });
    if (!response.ok) throw new Error("Cannot check pairing");
    const { state, key } = await response.json();
    if (state === "ready" && typeof key === "string" && key) return { state, key };
    return { state: state === "waiting" ? "waiting" : "expired" };
  }
  const headers = (key) => ({ Authorization: "Bearer " + key });
  async function read(key) {
    const response = await request("/api/v1/snippets", { headers: headers(key) });
    if (response.status === 401) return null;
    if (!response.ok) throw new Error("Cannot read the library");
    const { snippets, plan } = await response.json();
    if (!Array.isArray(snippets) || !plan || typeof plan.personal !== "boolean") throw new Error("Incomplete library");
    return { snippets, personal: plan.personal, limit: plan.personal ? null : plan.free_snippets };
  }
  async function add(key, { keyword, name, text }) {
    const response = await request("/api/v1/snippets", {
      method: "POST", headers: { ...headers(key), "Content-Type": "application/json" },
      body: JSON.stringify({ keyword, name: name || "", text }),
    });
    const data = await response.json();
    return { ok: response.ok, status: response.status, error: data.error };
  }
  // Start with a successful read. Never remove a local item unless the server
  // has confirmed its text. A keyword collision can mean two different replies.
  async function sync(key, own, starters, current) {
    let library = await read(key);
    if (!library || !current()) return { library, confirmed: new Set() };
    const byKeyword = new Map(library.snippets.map(s => [s.keyword, s]));
    const confirmed = new Set();
    let changed = false;
    let room = library.limit == null ? Infinity : library.limit - library.snippets.length;
    for (const local of own) {
      if (!current()) break;
      const same = s => s && s.keyword === local.keyword && s.text === local.text && (s.name || "") === (local.name || "");
      if (starters.some(same)) continue;
      const existing = byKeyword.get(local.keyword);
      if (same(existing)) confirmed.add(local);
      if (existing || room <= 0) continue;
      const result = await add(key, local);
      if (result.ok) {
        changed = true;
        room--;
        confirmed.add(local);
      } else if (result.status !== 409) break;
    }
    if (changed && current()) library = await read(key);
    return { library, confirmed };
  }
  return { start, poll, read, add, sync };
}
module.exports = libraryClient;
