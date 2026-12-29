// 🍲 The potluck list on a 4DS event: people add their name and what they're bringing. Only people who opened the event with its secret link (and the main admin) see it.
// On by itself when the title says "potluck" (typos included); the event editor can force it on or off (ev.potluck true / false).
// Each dish is its own row, so two people adding at the same moment never overwrite each other. h = helpers handed over by worker.js.
let ready = null;
const ensure = (env) => ready || (ready = env.DB.prepare("CREATE TABLE IF NOT EXISTS cal_potluck (id TEXT PRIMARY KEY, ev TEXT NOT NULL, uid TEXT, name TEXT NOT NULL, item TEXT NOT NULL, at INTEGER NOT NULL, edited INTEGER)").run()
  .then(() => env.DB.prepare("CREATE INDEX IF NOT EXISTS cal_potluck_ev ON cal_potluck (ev, at)").run()).catch((e) => { ready = null; throw e; }));
const MAX_EVENT = 200, MAX_EACH = 10;
// Keep in step with calPotTitle in index.html. "potlcuk" / "ptoluck" = the same 7 letters in another order.
export const potluckTitle = (t) => /pot[\s-]?lu?c?k/i.test(String(t || "")) || String(t || "").toLowerCase().split(/[^a-z]+/).some((w) => [...w.replace(/s$/, "")].sort().join("") === "ckloptu");
export const potluckOn = (ev) => (typeof ev.potluck === "boolean" ? ev.potluck : potluckTitle(ev.title));
export const potluckDrop = async (env, evId) => { if (!env.DB) return; await ensure(env); await env.DB.prepare("DELETE FROM cal_potluck WHERE ev = ?").bind(evId).run(); };
export const potluckForget = async (env, uid) => { await ensure(env); await env.DB.prepare("DELETE FROM cal_potluck WHERE uid = ?").bind(uid).run(); }; // someone deleted their account
export const potluckMove = async (env, from, to) => { await ensure(env); await env.DB.prepare("UPDATE cal_potluck SET uid = ? WHERE uid = ?").bind(to, from).run(); }; // two accounts became one

// who = { uid, admin, ok, link } (ok = opened with the secret link; link = that link, for the main admin only)
export const potluckApi = async (request, ev, env, who, json, h) => {
  const M = request.method;
  if (!potluckOn(ev)) return json({ error: "This event has no potluck list" }, 404);
  if (!who.ok && !who.admin) return json({ error: "Only people with the potluck link can open this list", locked: true }, 403);
  await ensure(env);
  const past = !ev.tbd && h.lastDay(ev) < h.today();
  const list = async (extra) => {
    const rows = (await env.DB.prepare("SELECT id, uid, name, item, at, edited FROM cal_potluck WHERE ev = ? ORDER BY at, id").bind(ev.id).all()).results || [];
    return json({ ok: true, past, admin: !!who.admin, ...(who.admin && who.link ? { link: who.link } : {}), items: rows.map((r) => ({ id: r.id, name: r.name, item: r.item, at: r.at, edited: r.edited || 0, ...(who.uid && r.uid === who.uid ? { mine: true } : {}) })), ...(extra || {}) });
  };
  if (M === "GET") return list();
  if (!["POST", "PUT", "DELETE"].includes(M)) return json({ error: "Not allowed" }, 405);
  if (!h.rateOk()) return json({ error: "Slow down a little, try again in a minute" }, 429);
  let b = {}; try { b = (await request.json()) || {}; } catch {}
  const name = h.cleanName(b.name), item = h.clean(b.item, 160);
  const bad = () => name.length < 2 ? "Add your name" : item.length < 2 ? "Add what you're bringing" : /https?:|www\./i.test(name + " " + item) ? "Links can't be added to the list" : "";
  if (M === "POST") {
    if (past) return json({ error: "This event has already happened" }, 400);
    if (bad()) return json({ error: bad() }, 400);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN uid = ? THEN 1 ELSE 0 END) AS mine FROM cal_potluck WHERE ev = ?").bind(who.uid || "-", ev.id).first();
    if (n.n >= MAX_EVENT) return json({ error: "The list is full" }, 400);
    if (who.uid && n.mine >= MAX_EACH) return json({ error: `You already added ${MAX_EACH} dishes` }, 400);
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    await env.DB.prepare("INSERT INTO cal_potluck (id, ev, uid, name, item, at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, ev.id, who.uid || null, name, item, Date.now()).run();
    return list({ added: id, ...(who.uid ? {} : { tok: await h.token(ev.id, id) }) }); // no account: this private code lets the same phone edit it later
  }
  const row = await env.DB.prepare("SELECT id, uid, name, item FROM cal_potluck WHERE id = ? AND ev = ?").bind(String(b.id || ""), ev.id).first();
  if (!row) return json({ error: "That one isn't on the list any more" }, 404);
  const own = !!(who.uid && row.uid === who.uid) || (!row.uid && !!b.tok && h.same(b.tok, await h.token(ev.id, row.id)));
  if (M === "DELETE") {
    if (!own && !who.admin) return json({ error: "You can only remove your own" }, 403);
    if (past && !who.admin) return json({ error: "This event has already happened" }, 400);
    await env.DB.prepare("DELETE FROM cal_potluck WHERE id = ?").bind(row.id).run();
    return list();
  }
  if (!own) return json({ error: "You can only edit your own" }, 403);
  if (past) return json({ error: "This event has already happened" }, 400);
  if (bad()) return json({ error: bad() }, 400);
  if (name !== row.name || item !== row.item) await env.DB.prepare("UPDATE cal_potluck SET name = ?, item = ?, edited = ? WHERE id = ?").bind(name, item, Date.now(), row.id).run(); // nothing changed = not "edited"
  return list();
};
