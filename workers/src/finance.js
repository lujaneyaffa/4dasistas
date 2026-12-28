// 💰 Finance (main admin only): what each activity brought in is worked out from the real sign-ups and payments; costs, other income, budgets and goals are typed in by the admin.
// Money is handled in cents. Tables: fin_entries (costs / other income / payouts to organizers), fin_meta (one JSON per activity + "_settings").
const cents = (n) => Math.round((Number(n) || 0) * 100);
const afterStripe = (gross) => Math.max(0, gross - Math.round(gross * 0.029) - 30); // same 2.9% + 30¢ the payer covers on top
const KEY = /^(ev|bm|steps):[\w-]+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const text = (v, n) => String(v == null ? "" : v).replace(/[\x00-\x08\x0b-\x1f\x7f<>]/g, " ").trim().slice(0, n);
let ready = null;
const ensure = (env) => ready || (ready = env.DB.batch([
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fin_entries (id TEXT PRIMARY KEY, kind TEXT NOT NULL, act TEXT, cat TEXT, label TEXT NOT NULL, cents INTEGER NOT NULL, day TEXT NOT NULL, monthly INTEGER NOT NULL DEFAULT 0, until TEXT, planned INTEGER NOT NULL DEFAULT 0, note TEXT, at INTEGER)"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fin_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)"),
]).catch((e) => { ready = null; throw e; }));

export const financeBackup = async (env) => { await ensure(env); return { entries: (await env.DB.prepare("SELECT * FROM fin_entries").all()).results || [], meta: (await env.DB.prepare("SELECT * FROM fin_meta").all()).results || [] }; };

// One person's payment → { state: paid | waiting | owed | free, cents, via }
const payment = (r, due) => {
  if (r.volunteer) return { state: "free", cents: 0, via: "volunteer" };
  if (r.paid) { const got = cents(r.paidAmount); return { state: "paid", at: Number(r.paidAt) || 0, cents: r.paidVia === "stripe" && got ? afterStripe(got) : got || due, via: r.paidVia === "stripe" ? "card" : "e-Transfer / cash" }; }
  if (!due) return null;
  return { state: r.claimedPaid || r.claimed ? "waiting" : "owed", cents: due, via: "" };
};

const tipOf = (ids) => { const t = (Array.isArray(ids) ? ids : []).map(String).find((x) => /^tip:/.test(x)); return t ? cents(t.slice(4)) : 0; };
async function activities(env, d, meta) {
  const out = [];
  // an amount the admin typed for someone replaces the worked-out one (and counts as paid if there was no fee to begin with)
  const typed = (key, people) => { const A = (meta[key] || {}).amounts || {}; for (const p of people) if (A[p.id] !== undefined) { p.was = p.cents; p.cents = A[p.id]; p.typed = true; if (!p.state && p.cents > 0) { p.state = "paid"; p.via = "e-Transfer / cash"; } else if (p.state === "free" && p.cents > 0) p.state = "paid"; } };
  const add = (key, icon, title, date, people, tipTo) => { typed(key, people); const sum = (s) => people.filter((p) => p.state === s).reduce((t, p) => t + p.cents, 0);
    out.push({ key, icon, title, date, going: people.length, paid: sum("paid"), waiting: sum("waiting"), owed: sum("owed"), paidCount: people.filter((p) => p.state === "paid").length, people: people.sort((a, b) => a.name.localeCompare(b.name)), tips: people.filter((p) => p.state === "paid").reduce((t, p) => t + Math.min(p.tip || 0, p.cents), 0), tipTo: tipTo || "", priced: people.some((p) => p.cents > 0) }); };
  // everything is fetched side by side, and only the sign-up forms that involve money are opened
  const [cal, lgs, userRows, stepsOk] = await Promise.all([d.readClubCal(env), d.leagues(env), d.userNames(), d.stepsEnsure(env).catch(() => false)]);
  const evs = cal.filter((e) => e && !e.tbd && DAY.test(e.date || "") && e.kind !== "idea"), paysFor = (e) => !!(e.form && (e.form.payment || d.calPriced(e.form)));
  const docs = await d.docsMany(env, evs.filter(paysFor).map((e) => `calform:${e.id}`));
  const leagues = new Map();
  for (const e of evs) {
    const hasPay = paysFor(e), anyPaid = (e.rsvps || []).some((r) => Number(r.paidAmount) > 0);
    if (e.bmLeague && !hasPay && !anyPaid) { const l = leagues.get(e.bmLeague) || { first: e.date, title: e.title }; if (e.date < l.first) l.first = e.date; leagues.set(e.bmLeague, l); continue; } // weekly game nights count as one activity
    let answers = {}; const people = []; if (hasPay) { const raw = docs.get(`calform:${e.id}`); try { answers = raw ? JSON.parse(raw) : raw === undefined ? await d.readForm(env, e.id) : {}; } catch {} }
    for (const r of e.rsvps || []) {
      if (!["going", "pending"].includes(r.status) && !r.paid) continue;
      const a = answers[r.id] || {}, t = a.total != null ? Number(a.total) : hasPay ? d.calAddonSelection(e.form, a.addons, a.answers, d.calBaseOf(e.form, answers[r.id], r.at)).total : null;
      people.push({ id: r.id, name: String(r.name || "Guest"), ...(payment(r, cents(t)) || { state: "", cents: 0 }), tip: tipOf(a.addons), receipt: r.receipt || "" });
    }
    add("ev:" + e.id, "🗓️", e.title, e.date, people, ((e.form || {}).payment || {}).tipTo);
  }
  const names = new Map(lgs.map((l) => [l.id, l.name]));
  for (const [id, l] of leagues) add("bm:" + id, "🏸", id === "main" ? "Thursday Rallies" : names.get(id) || l.title, l.first, []);
  try {
    if (stepsOk) for (const r of await d.readStepRounds(env)) {
      const fee = cents(String(((r.form || {}).payment || {}).amount || "").replace(/[^0-9.]/g, "")), people = [], who = new Map(userRows.map((u) => [u.id, u.name]));
      for (const x of (await env.DB.prepare("SELECT user_id, pay FROM step_participants WHERE round_id = ?").bind(r.id).all()).results || []) { let p = null; try { p = JSON.parse(x.pay || "null"); } catch {} people.push({ id: x.user_id, name: who.get(x.user_id) || "Member", ...(payment(p || {}, p && p.total != null ? cents(p.total) : fee) || { state: "", cents: 0 }), tip: tipOf(p && p.addons), receipt: (p && p.receipt) || "" }); }
      add("steps:" + r.id, "👟", "Steps: " + (r.title || "challenge"), r.start, people, ((r.form || {}).payment || {}).tipTo);
    }
  } catch (e) { console.error("finance steps", e); }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

export async function financeApi(request, env, path, json, d) {
  if (!env.DB) return json({ error: "The database isn't connected" }, 503);
  await ensure(env);
  const M = request.method, sub = path.replace(/^\/api\/admin\/finance\/?/, "").replace(/\/$/, "");
  if (!sub && M === "GET") {
    const [mr, er] = await Promise.all([env.DB.prepare("SELECT k, v FROM fin_meta").all(), env.DB.prepare("SELECT * FROM fin_entries ORDER BY day DESC, at DESC").all()]);
    const meta = {}; for (const r of mr.results || []) { try { meta[r.k] = JSON.parse(r.v); } catch {} }
    const settings = meta._settings || {}; delete meta._settings;
    return json({ activities: await activities(env, d, meta), entries: er.results || [], meta, settings });
  }
  if (sub.startsWith("entry/") && M === "DELETE") { await env.DB.prepare("DELETE FROM fin_entries WHERE id = ?").bind(decodeURIComponent(sub.slice(6))).run(); return json({ ok: true }); }
  let b; try { b = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
  if (sub === "entry" && M === "POST") {
    const e = { id: /^[\w-]{6,40}$/.test(String(b.id || "")) ? b.id : crypto.randomUUID(), kind: ["income", "payout"].includes(b.kind) ? b.kind : "cost", act: text(b.act, 80), cat: text(b.cat, 40) || "Other", label: text(b.label, 120), cents: cents(b.amount), day: String(b.day || ""), monthly: b.monthly ? 1 : 0, until: DAY.test(String(b.until || "")) ? b.until : "", planned: b.planned ? 1 : 0, note: text(b.note, 300), at: Date.now() };
    if (!e.label) return json({ error: "Write what it was for" }, 400);
    if (!(e.cents > 0) || e.cents > 100000000) return json({ error: "Enter an amount above $0" }, 400);
    if (!DAY.test(e.day)) return json({ error: "Pick a date" }, 400);
    await env.DB.prepare("INSERT OR REPLACE INTO fin_entries (id, kind, act, cat, label, cents, day, monthly, until, planned, note, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").bind(e.id, e.kind, e.act, e.cat, e.label, e.cents, e.day, e.monthly, e.until, e.planned, e.note, e.at).run();
    return json({ entry: e });
  }
  if (sub === "amount" && M === "PUT") { // what one person paid (or owes). An empty amount goes back to the worked-out one
    const key = text(b.key, 80), id = String(b.id || "").slice(0, 80); if (!KEY.test(key) || !/^[\w:.-]+$/.test(id)) return json({ error: "Unknown person" }, 400);
    const row = await env.DB.prepare("SELECT v FROM fin_meta WHERE k = ?").bind(key).first(), m = row ? JSON.parse(row.v) : {}, blank = b.amount === "" || b.amount == null, c = cents(b.amount);
    if (!blank && (!Number.isFinite(Number(b.amount)) || c < 0 || c > 10000000)) return json({ error: "Enter an amount of $0 or more" }, 400);
    m.amounts = { ...(m.amounts || {}) }; if (blank) delete m.amounts[id]; else m.amounts[id] = c;
    await env.DB.prepare("INSERT OR REPLACE INTO fin_meta (k, v) VALUES (?, ?)").bind(key, JSON.stringify(m)).run(); return json({ ok: true });
  }
  if (sub === "archive" && M === "POST") { // hides activities in Finance only (the calendar and sign-ups are untouched)
    const keys = (Array.isArray(b.keys) ? b.keys : []).map((k) => text(k, 80)).filter((k) => KEY.test(k)).slice(0, 500), on = b.on !== false;
    if (keys.length) await env.DB.batch(keys.map((k) => env.DB.prepare("INSERT INTO fin_meta (k, v) VALUES (?1, json_object('archived', ?2)) ON CONFLICT(k) DO UPDATE SET v = json_set(v, '$.archived', ?2)").bind(k, on ? 1 : 0)));
    return json({ ok: true });
  }
  if (sub === "profit" && M === "PUT") { // who an activity's profit goes to: any number of people, each a fixed amount or a percent. 4DS keeps the rest (keep = the part she typed for 4DS, if any)
    const key = text(b.key, 80); if (!KEY.test(key)) return json({ error: "Unknown activity" }, 400);
    const split = [], seen = new Set();
    for (const x of (Array.isArray(b.split) ? b.split : []).slice(0, 30)) {
      const n = text(x && x.n, 60), t = x && x.t === "pct" ? "pct" : "amt", v = t === "pct" ? Math.round(Number(x.v) * 100) / 100 : Math.round(Number(x && x.v));
      if (!n) return json({ error: "Type a name for each person" }, 400);
      if (seen.has(n.toLowerCase())) return json({ error: `${n} is in the list twice` }, 400); seen.add(n.toLowerCase());
      if (!(v > 0) || v > (t === "pct" ? 100 : 100000000)) return json({ error: `Type how much ${n} gets` }, 400);
      split.push({ n, t, v });
    }
    if (split.reduce((t, x) => t + (x.t === "pct" ? x.v : 0), 0) > 100) return json({ error: "The percents add up to more than 100%" }, 400);
    const k = b.keep === null || b.keep === undefined || b.keep === "" ? null : Math.round(Number(b.keep)), keep = split.length && Number.isFinite(k) && k >= 0 ? k : null;
    await env.DB.prepare("INSERT INTO fin_meta (k, v) VALUES (?1, json_object('split', json(?2), 'keep', ?3, 'org', '')) ON CONFLICT(k) DO UPDATE SET v = json_set(v, '$.split', json(?2), '$.keep', ?3, '$.org', '')").bind(key, JSON.stringify(split), keep).run();
    return json({ split, keep, org: "" });
  }
  if (sub === "settings" && M === "PUT") {
    const budgets = {}; for (const [y, m] of Object.entries(b.budgets || {}).slice(0, 20)) if (/^\d{4}$/.test(y)) { budgets[y] = {}; for (const [c, n] of Object.entries(m || {}).slice(0, 40)) if (cents(n) > 0) budgets[y][text(c, 40)] = cents(n); }
    const v = { budgets, cats: [...new Set((Array.isArray(b.cats) ? b.cats : []).map((c) => text(c, 40)).filter(Boolean))].slice(0, 30) };
    await env.DB.prepare("INSERT OR REPLACE INTO fin_meta (k, v) VALUES ('_settings', ?)").bind(JSON.stringify(v)).run(); return json({ settings: v });
  }
  return json({ error: "Not found" }, 404);
}
