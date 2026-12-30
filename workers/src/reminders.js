// ⏰ Reminder emails for 4DS events: one about 3 days before, one on the day. Nothing goes out by itself: each one waits on the admin's Submissions page until they tap Send or Skip.
// What's waiting is worked out from the events, so a moved date or a cancelled event sorts itself out. The table only remembers what was decided (uid = "") and who was already emailed (one row per person, so nobody can get it twice).
// h = helpers handed over by worker.js.
let ready = null;
const ensure = (env) => ready || (ready = env.DB.prepare("CREATE TABLE IF NOT EXISTS rem_mail (ev TEXT NOT NULL, kind TEXT NOT NULL, day TEXT NOT NULL, uid TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (ev, kind, day, uid))").run().catch((e) => { ready = null; throw e; }));
const NOTE = "~note", nap = (ms) => new Promise((r) => setTimeout(r, ms));
const plus = (day, n) => new Date(Date.parse(day + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const daysTo = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000);
const going = (ev) => (ev.rsvps || []).filter((r) => r.status === "going" && r.id);
const inWords = (n) => (n <= 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`);

// The event dates that are due a reminder right now (decided or not). "soon" = 1 to 3 days away, "day" = today and not started yet.
const due = async (env, h) => {
  const today = h.today(), last = plus(today, 3), out = [];
  for (const ev of h.calEach(await h.readClubCal(env))) {
    if (ev.tbd || !ev.date || ev.date < today || ev.date > last || !going(ev).length) continue;
    const kind = ev.date === today ? "day" : "soon", sm = h.startMin(ev.time);
    if (kind === "day" && ev.time && sm != null && h.nowMin() >= sm) continue;
    out.push({ ev, kind, day: ev.date, days: daysTo(today, ev.date) });
  }
  return out.sort((a, b) => a.day.localeCompare(b.day));
};
const heads = async (env, today) => new Map(((await env.DB.prepare("SELECT ev, kind, day, status FROM rem_mail WHERE uid = '' AND day >= ?").bind(today).all()).results || []).map((r) => [`${r.ev}|${r.kind}|${r.day}`, r.status]));
const waiting = async (env, h) => { await ensure(env); const st = await heads(env, h.today()); return (await due(env, h)).map((c) => ({ ...c, status: st.get(`${c.ev.id}|${c.kind}|${c.day}`) || "" })).filter((c) => !c.status || c.status === "sending"); };

const words = (c) => {
  const w = inWords(c.days), t = c.ev.title;
  return { subject: `${w[0].toUpperCase() + w.slice(1)}: ${t}`, message: c.kind === "day" ? `Salam {name},\n\n${t} is today! We can't wait to see you.` : `Salam {name},\n\nA friendly reminder that ${t} is ${w}. We can't wait to see you!` };
};

// Emails the next few people. Each person is claimed in the table before their email goes out.
const step = async (env, h, c, n) => {
  const key = [c.ev.id, c.kind, c.day], ppl = going(c.ev);
  const rows = async () => new Map(((await env.DB.prepare("SELECT uid, status FROM rem_mail WHERE ev = ? AND kind = ? AND day = ? AND uid != ''").bind(...key).all()).results || []).map((r) => [r.uid, r.status]));
  const had = await rows(), todo = ppl.filter((r) => !had.has(r.id)).slice(0, n), map = todo.length ? (await h.readForm(env, c.ev.id)) || {} : {}, w = words(c);
  for (const r of todo) {
    const claim = await env.DB.prepare("INSERT OR IGNORE INTO rem_mail (ev, kind, day, uid, status, at) VALUES (?, ?, ?, ?, 'trying', ?)").bind(...key, r.id, Date.now()).run();
    if (!(claim.meta && claim.meta.changes > 0)) continue;
    let res = "failed"; try { res = await h.mail(env, c.ev, r, map[r.id], w); } catch (e) { console.error("event reminder", String((e && e.message) || e)); }
    await env.DB.prepare("UPDATE rem_mail SET status = ? WHERE ev = ? AND kind = ? AND day = ? AND uid = ?").bind(res, ...key, r.id).run();
    if (res !== "noemail") await nap(550); // the email service takes about 2 a second
  }
  const now = await rows(), of = (s) => ppl.filter((r) => s.includes(now.get(r.id))), left = ppl.filter((r) => !now.has(r.id)).length;
  await env.DB.prepare("UPDATE rem_mail SET status = ?, at = ? WHERE ev = ? AND kind = ? AND day = ? AND uid = ''").bind(left ? "sending" : "sent", Date.now(), ...key).run();
  return { total: ppl.length, left, sent: of(["sent"]).length, noEmail: of(["noemail"]).map((r) => r.name || "Someone"), failed: of(["failed"]).map((r) => r.name || "Someone") };
};

// GET = the cards. POST { ev, day, kind, action: send | skip | unskip | preview }. "send" does a few people per call; the page calls again until `left` is 0 (the cron finishes it if the page is closed).
export const remindersApi = async (request, env, json, h) => {
  if (!env.DB) return json({ items: [] });
  if (request.method === "GET") return json({ items: (await waiting(env, h)).map((c) => ({ ev: c.ev.id, day: c.day, kind: c.kind, days: c.days, title: c.ev.title, when: h.when(c.ev), time: c.ev.time || "", n: going(c.ev).length, sending: c.status === "sending" })) });
  if (request.method !== "POST") return json({ error: "Not allowed" }, 405);
  let b = {}; try { b = (await request.json()) || {}; } catch {}
  await ensure(env);
  const key = [String(b.ev || ""), String(b.kind || ""), String(b.day || "")];
  if (b.action === "unskip") { await env.DB.prepare("DELETE FROM rem_mail WHERE ev = ? AND kind = ? AND day = ? AND uid = '' AND status = 'skipped'").bind(...key).run(); return json({ ok: true }); }
  const c = (await due(env, h)).find((x) => x.ev.id === key[0] && x.kind === key[1] && x.day === key[2]);
  if (!c) return json({ error: "This reminder isn't needed any more. The event started, moved, or nobody is going." }, 409);
  if (b.action === "preview") return json({ ...(await h.preview(env, c.ev, going(c.ev)[0], ((await h.readForm(env, c.ev.id)) || {})[going(c.ev)[0].id], words(c))) });
  if (b.action !== "skip" && b.action !== "send") return json({ error: "Pick send or skip" }, 400);
  await env.DB.prepare("INSERT OR IGNORE INTO rem_mail (ev, kind, day, uid, status, at) VALUES (?, ?, ?, '', ?, ?)").bind(...key, b.action === "skip" ? "skipped" : "sending", Date.now()).run();
  const st = ((await env.DB.prepare("SELECT status FROM rem_mail WHERE ev = ? AND kind = ? AND day = ? AND uid = ''").bind(...key).first()) || {}).status;
  if (b.action === "skip") return st === "skipped" ? json({ ok: true }) : json({ error: "This one was already sent." }, 409);
  if (st === "skipped") return json({ error: "This one was skipped." }, 409);
  return json({ ok: true, ...(await step(env, h, c, 4)) });
};

// Every 5 minutes: finish a send whose page was closed half way. At 8 am: one email to the main admin if new reminders are waiting.
export const remindersCron = async (env, h) => {
  if (!env.DB) return; await ensure(env);
  const today = h.today(), stuck = (await env.DB.prepare("SELECT ev, kind, day FROM rem_mail WHERE uid = '' AND status = 'sending' AND at < ? AND day >= ? LIMIT 1").bind(Date.now() - 120000, today).all()).results || [];
  for (const s of stuck) { const c = (await due(env, h)).find((x) => x.ev.id === s.ev && x.kind === s.kind && x.day === s.day); if (c) await step(env, h, c, 6); else await env.DB.prepare("UPDATE rem_mail SET status = 'sent' WHERE ev = ? AND kind = ? AND day = ? AND uid = ''").bind(s.ev, s.kind, s.day).run(); }
  if (Math.floor(h.nowMin() / 60) !== 8) return;
  await env.DB.prepare("DELETE FROM rem_mail WHERE day < ?").bind(plus(today, -30)).run();
  const fresh = [];
  for (const c of await waiting(env, h)) { if (c.status) continue; const r = await env.DB.prepare("INSERT OR IGNORE INTO rem_mail (ev, kind, day, uid, status, at) VALUES (?, ?, ?, ?, 'note', ?)").bind(c.ev.id, c.kind, c.day, NOTE, Date.now()).run(); if (r.meta && r.meta.changes > 0) fresh.push(c); }
  if (fresh.length) await h.tell(env, fresh.map((c) => ({ title: c.ev.title, when: inWords(c.days), n: going(c.ev).length })));
};
