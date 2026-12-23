// 🧾 e-Transfer receipts: the screenshot someone uploads when they pay by e-Transfer. They show bank details, so they are kept apart from event photos and only an admin of that event can open them.
let ready = null;
const ensure = (env) => ready || (ready = env.DB.batch([
  env.DB.prepare("CREATE TABLE IF NOT EXISTS pay_receipts (id TEXT PRIMARY KEY, ev TEXT NOT NULL, pid TEXT NOT NULL, ctype TEXT NOT NULL, b64 TEXT NOT NULL, at INTEGER)"),
  env.DB.prepare("CREATE INDEX IF NOT EXISTS pay_receipts_ev ON pay_receipts (ev, pid)"),
]).catch((e) => { ready = null; throw e; }));
const KINDS = [["image/jpeg", /^\/9j\//], ["image/png", /^iVBORw0KGgo/], ["image/webp", /^UklGR/]];

// A picture sent by the browser (data URL) → { ctype, b64 }, or null when it isn't a usable picture. The type is read from the file itself, not from what the browser says.
export const receiptRead = (v) => {
  const m = String(v || "").match(/^data:image\/[a-z]+;base64,([A-Za-z0-9+/]+={0,2})$/); if (!m || m[1].length < 200 || m[1].length > 1900000) return null;
  const k = KINDS.find(([, re]) => re.test(m[1])); return k ? { ctype: k[0], b64: m[1] } : null;
};
export const receiptSave = async (env, ev, pid, r) => {
  await ensure(env); const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO pay_receipts (id, ev, pid, ctype, b64, at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, ev, pid, r.ctype, r.b64, Date.now()).run(); return id;
};
export const receiptMove = async (env, from, to, ev) => { await ensure(env); await env.DB.prepare(`UPDATE pay_receipts SET pid = ? WHERE pid = ?${ev ? " AND ev = ?" : ""}`).bind(...[to, from, ev].filter(Boolean)).run(); };
export const receiptDrop = async (env, pid) => { await ensure(env); await env.DB.prepare("DELETE FROM pay_receipts WHERE pid = ?").bind(pid).run(); }; // when they delete their account
const row = async (env, id) => { if (!id) return null; await ensure(env); return env.DB.prepare("SELECT ev, ctype, b64 FROM pay_receipts WHERE id = ?").bind(String(id)).first(); };
// For emails: the picture as an attachment list (empty if it can't be found, so an email never fails because of it).
export const receiptFiles = async (env, id, name) => {
  try { const r = await row(env, id); return r ? [{ filename: `receipt-${String(name || "e-transfer").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "e-transfer"}.${r.ctype.split("/")[1].replace("jpeg", "jpg")}`, content: r.b64 }] : []; } catch (e) { console.error("receipt attachment", String(e)); return []; }
};
export const receiptResponse = async (env, id, ev) => {
  const r = await row(env, id); if (!r || r.ev !== ev) return null; const bin = atob(r.b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Response(u8, { headers: { "Content-Type": r.ctype, "Content-Disposition": "inline", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
};
