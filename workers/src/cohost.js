// 🤝 The live sign-up list for people hosting an event WITH 4DS: a private link per event (made / replaced / switched off by the main admin). Look only: nothing here can change a sign-up.
// The link and the emails that asked for updates live in their own tables, never on the event, so they can't show up in any public event data or get copied to another event.
// h = helpers handed over by worker.js.
import { regMail, rmBox, rmList, rmBtn } from "./regmail.js";
let ready = null;
const ensure = (env) => ready || (ready = env.DB.batch([
  env.DB.prepare("CREATE TABLE IF NOT EXISTS cohost_links (ev TEXT PRIMARY KEY, tok TEXT NOT NULL UNIQUE, contacts INTEGER NOT NULL DEFAULT 1, at INTEGER, seen INTEGER)"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS cohost_mail (id TEXT PRIMARY KEY, ev TEXT NOT NULL, email TEXT NOT NULL, ok INTEGER NOT NULL DEFAULT 0, at INTEGER, UNIQUE (ev, email))"),
]).catch((e) => { ready = null; throw e; }));
const TOK = /^[a-f0-9]{32}$/, MAX_MAIL = 10;
const newTok = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, "0")).join("");
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const site = (env) => env.SITE_ORIGIN || "https://4dasistas.ca";
const money = (n) => `$${Number(n).toFixed(2).replace(/\.00$/, "")}`;
const answerText = (f, v) => Array.isArray(v) ? v.join(", ") : v && typeof v === "object" ? String(v.address || "") : /^data:image\//.test(String(v)) ? "Signed" : f.type === "agree" ? (v ? "Agreed" : "") : v === undefined || v === null ? "" : String(v);
const answerRows = (h, ev, answers) => ((h.calWithComment(ev.form) || {}).fields || []).map((f) => [h.calPlain(f.label), answerText(f, (answers || {})[f.id])]).filter((x) => x[1].trim() !== "");
const linkOf = async (env, ev) => { await ensure(env); return env.DB.prepare("SELECT ev, tok, contacts, at, seen FROM cohost_links WHERE ev = ?").bind(ev).first(); };

// Only collabs have this link: two or more clubs hosting, or an outside organization (same rule as calIsCollab in index.html). If an event stops being a collab, its link stops opening.
export const isCollab = (ev) => {
  const hosts = ev.hosts || [], hid = new Set(hosts.filter((x) => x.club && x.hide).map((x) => x.club)), clubs = (Array.isArray(ev.clubIds) && ev.clubIds.length ? ev.clubIds : [ev.clubId]).filter((c) => c && !hid.has(c));
  return new Set(clubs).size > 1 || hosts.some((x) => !x.club && String(x.name || "").trim() && !/^\s*@?(4\s*da\s*sistas|4ds)(\.ca)?\s*$/i.test(x.name));
};

// How someone paid, in plain words. tone: ok (paid), wait (needs a check), no (nothing yet)
const payOf = (ev, r, total) => {
  if (!(ev.form && ev.form.payment) || total === 0) return null;
  if (r.volunteer) return { tone: "ok", text: "Volunteer, no fee" };
  if (r.paid) return { tone: "ok", text: r.paidVia === "stripe" ? "Paid by card" : r.receipt ? "Paid by e-Transfer" : "Paid", at: Number(r.paidAt) || 0 };
  if (r.status === "unpaid") return { tone: "no", text: "Card payment not finished" };
  if (r.receipt) return { tone: "wait", text: "e-Transfer receipt sent, 4DS still has to confirm it", at: Number(r.claimedPaid) || 0 };
  if (r.claimedPaid) return { tone: "wait", text: "Says they sent an e-Transfer, 4DS still has to confirm it", at: Number(r.claimedPaid) || 0 };
  return { tone: "no", text: "Not paid yet" };
};
const STATUS = { going: "Going", waitlist: "Waitlist", pending: "Waiting for approval", unpaid: "Not finished", cancelled: "Cancelled", declined: "Declined" };

const listFor = async (env, ev, contacts, h) => {
  const map = (await h.readForm(env, ev.id)) || {}, rs = ev.rsvps || [], byId = new Map(rs.map((r) => [r.id, r]));
  const ids = [...new Set([...Object.keys(map), ...rs.map((r) => r.id)])], phones = new Map(), mails = new Map(), needPhone = !!(ev.form && ev.form.needPhone);
  const bare = (id) => !((map[id] || {}).contact || (map[id] || {}).email || (byId.get(id) || {}).email); // a member who signed up with one tap: use what's on their profile
  if (contacts) await Promise.all(ids.filter((id) => !String(id).startsWith("g:") && byId.has(id) && (needPhone || bare(id))).slice(0, 200).map(async (id) => { const u = await h.readUser(env, id).catch(() => null); if (!u) return; const em = h.okEmail(u.email); if (em && bare(id)) mails.set(id, em); if (u.phone && (needPhone || (bare(id) && !em))) phones.set(id, u.phone); }));
  const people = ids.map((id) => {
    const f = map[id] || {}, r = byId.get(id) || {}, status = r.status || "cancelled", total = f.total ?? (r.due ?? null), typed = String(f.contact || "");
    const add = ((ev.form && ev.form.payment && ev.form.payment.addons) || []), extras = (f.addons || []).map((a) => /^tip:/.test(a) ? `Tip ${money(a.slice(4))}` : (add.find((x) => x.id === a) || {}).label || "").filter(Boolean);
    return { name: f.name || r.name || "", at: f.at || r.at || 0, status, statusText: STATUS[status] || status, ...(f.cancelledAt && !r.status ? { cancelledAt: f.cancelledAt } : {}), ...(f.editedAt ? { editedAt: f.editedAt } : {}), ...(r.added ? { added: true } : {}),
      pay: status === "cancelled" && !r.id ? null : payOf(ev, r, total), total, extras, ...(contacts ? { email: f.email || r.email || (typed.includes("@") ? typed : "") || mails.get(id) || "", phone: phones.get(id) || (typed.includes("@") ? "" : typed) } : {}), answers: answerRows(h, ev, f.answers) };
  }).sort((a, b) => b.at - a.at);
  const going = people.filter((p) => p.status === "going"), fee = going.filter((p) => p.total > 0 && !(p.pay && p.pay.text.startsWith("Volunteer")));
  const sum = (l) => Math.round(l.reduce((t, p) => t + p.total, 0) * 100) / 100;
  return { people, going: going.length, waitlist: people.filter((p) => p.status === "waitlist").length, capacity: Number(ev.capacity) || 0, money: fee.length ? { due: sum(fee), paid: sum(fee.filter((p) => p.pay && p.pay.tone === "ok")) } : null };
};

const mailTo = async (env, h, to, subject, html) => { const r = await h.postResend(env, { from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [to], subject, html, reply_to: "admin@4dasistas.ca" }); if (!r.ok) throw new Error(`Resend ${r.status} ${(await r.text()).slice(0, 200)}`); };

// Someone just signed up: tell every co-host who asked to know. s = { name, contact, answers, total, extras, pay }
export const cohostNotify = (env, ctx, ev, s, h) => {
  if (env.__capture || !env.DB || !env.RESEND_API_KEY || !isCollab(ev)) return;
  ctx.waitUntil((async () => {
    await ensure(env);
    const link = await linkOf(env, ev.id); if (!link) return;
    const list = (await env.DB.prepare("SELECT id, email FROM cohost_mail WHERE ev = ? AND ok = 1").bind(ev.id).all()).results || []; if (!list.length) return;
    const url = `${site(env)}/cohost/${link.tok}`, when = h.calWhen(ev), qa = answerRows(h, ev, s.answers);
    const facts = [["Event", ev.title + (when ? ` · ${when}` : "")], ...(link.contacts && s.contact ? [["Contact", s.contact]] : []), ...(s.total > 0 ? [["Total", money(s.total)]] : []), ...(s.extras && s.extras.length ? [["Add-ons", s.extras.join(", ")]] : []), ...(s.pay ? [["Payment", s.pay]] : [])];
    for (const m of list) {
      const html = regMail(site(env), { icon: "going", heading: `${esc(s.name)} ${s.ask ? "asked to join" : "signed up"}`, preheader: esc(ev.title), intro: `New sign-up for <strong>${esc(ev.title)}</strong>.`,
        body: rmBox("", facts.map(([k, v]) => `<strong>${k}:</strong> ${esc(v)}`).join("<br>")) + rmList("Their answers", qa.map(([q, a]) => [esc(q), esc(a)])), buttons: rmBtn(url, "See everyone who signed up"),
        footer: `You asked for an email each time someone signs up. <a href="${url}?stop=${m.id}" style="color:#76220b">Stop these emails</a>.` });
      await mailTo(env, h, m.email, `${s.ask ? "Request" : "Sign-up"}: ${s.name} → ${ev.title}`.slice(0, 150), html).catch((e) => console.error("co-host email", String(e)));
    }
  })().catch((e) => console.error("co-host notify", String(e))));
};

// Public side: /api/cohost/<token>
export const cohostApi = async (request, env, path, json, h) => {
  const m = path.match(/^\/api\/cohost\/([^/]+)(?:\/(email|confirm|stop))?\/?$/), off = () => json({ error: "This link isn't on any more. Ask the organizer at 4DS for a new one.", off: true }, 404);
  if (!m || !TOK.test(m[1])) return off();
  await ensure(env);
  const link = await env.DB.prepare("SELECT ev, tok, contacts, seen FROM cohost_links WHERE tok = ?").bind(m[1]).first(); if (!link) return off();
  const ev = (await h.readClubCal(env)).find((e) => e.id === link.ev); if (!ev || !isCollab(ev)) return off();
  if (!m[2] && request.method === "GET") {
    if (Date.now() - (link.seen || 0) > 10 * 60000) await env.DB.prepare("UPDATE cohost_links SET seen = ? WHERE ev = ?").bind(Date.now(), ev.id).run().catch(() => {});
    return json({ event: { title: ev.title, when: ev.tbd ? "Date to be announced" : h.calWhen(ev), time: ev.time || "", place: ev.place || "", url: `/form/${encodeURIComponent(ev.slug || ev.id)}` }, contacts: !!link.contacts, ...(await listFor(env, ev, !!link.contacts, h)), now: Date.now() });
  }
  if (!m[2] || request.method !== "POST") return json({ error: "Not allowed" }, 405);
  if (!h.rateOk) return json({ error: "Slow down a little and try again in a minute." }, 429);
  let b = {}; try { b = (await request.json()) || {}; } catch {}
  if (m[2] === "email") {
    const email = h.okEmail(b.email); if (!email) return json({ error: "That email doesn't look right. Please check it." }, 400);
    if (!env.RESEND_API_KEY) return json({ error: "Emails aren't available right now." }, 503);
    await env.DB.prepare("DELETE FROM cohost_mail WHERE ev = ? AND ok = 0 AND at < ?").bind(ev.id, Date.now() - 2 * 864e5).run(); // never confirmed
    const have = (await env.DB.prepare("SELECT id, email, ok, at FROM cohost_mail WHERE ev = ?").bind(ev.id).all()).results || [], old = have.find((x) => x.email === email);
    if (old && old.ok) return json({ ok: true, already: true });
    if (old && Date.now() - old.at < 60000) return json({ ok: true });
    if (!old && have.length >= MAX_MAIL) return json({ error: `Only ${MAX_MAIL} emails can be added to one event.` }, 400);
    const id = old ? old.id : newTok();
    try {
      await mailTo(env, h, email, `Turn on sign-up emails: ${ev.title}`.slice(0, 150), regMail(site(env), { icon: "reminder", heading: "One last tap", preheader: esc(ev.title), intro: `Tap the button to get an email each time someone signs up for <strong>${esc(ev.title)}</strong>.`, buttons: rmBtn(`${site(env)}/cohost/${link.tok}?yes=${id}`, "Yes, email me"), footer: "Didn't ask for this? Ignore this email and nothing will be sent." }));
    } catch (e) { console.error("co-host confirm email", String(e)); return json({ error: "We couldn't send to that email. Please check it and try again." }, 502); }
    await env.DB.prepare("INSERT INTO cohost_mail (id, ev, email, ok, at) VALUES (?, ?, ?, 0, ?) ON CONFLICT(ev, email) DO UPDATE SET at = excluded.at").bind(id, ev.id, email, Date.now()).run();
    return json({ ok: true });
  }
  const id = String(b.id || ""); if (!TOK.test(id)) return json({ error: "That button didn't work. Please open it from the email again." }, 400);
  const row = await env.DB.prepare("SELECT email FROM cohost_mail WHERE id = ? AND ev = ?").bind(id, ev.id).first();
  if (m[2] === "stop") { await env.DB.prepare("DELETE FROM cohost_mail WHERE id = ? AND ev = ?").bind(id, ev.id).run(); return json({ ok: true }); }
  if (!row) return json({ error: "That button has expired. Please add your email again." }, 404);
  await env.DB.prepare("UPDATE cohost_mail SET ok = 1 WHERE id = ? AND ev = ?").bind(id, ev.id).run();
  return json({ ok: true, email: row.email });
};

// Switches the link off and forgets the emails (also when the event is deleted)
export const cohostDrop = async (env, evId) => { await ensure(env); await env.DB.batch([env.DB.prepare("DELETE FROM cohost_links WHERE ev = ?").bind(evId), env.DB.prepare("DELETE FROM cohost_mail WHERE ev = ?").bind(evId)]); };

// Admin side (main admin only): see, make, replace or switch off an event's link
export const cohostAdmin = async (request, env, ev, json) => {
  await ensure(env);
  const drop = () => cohostDrop(env, ev.id);
  if (request.method === "POST") {
    let b = {}; try { b = (await request.json()) || {}; } catch {}
    const cur = await linkOf(env, ev.id);
    if ((b.action === "make" || b.action === "new") && !isCollab(ev)) return json({ error: "This link is only for collabs. Add the other club or organization under Hosts, press Save, then try again." }, 400);
    if (b.action === "make") { if (!cur) await env.DB.prepare("INSERT OR IGNORE INTO cohost_links (ev, tok, contacts, at) VALUES (?, ?, 1, ?)").bind(ev.id, newTok(), Date.now()).run(); }
    else if (b.action === "new") { await drop(); await env.DB.prepare("INSERT INTO cohost_links (ev, tok, contacts, at) VALUES (?, ?, ?, ?)").bind(ev.id, newTok(), cur ? cur.contacts : 1, Date.now()).run(); }
    else if (b.action === "off") await drop();
    else if (b.action === "contacts") await env.DB.prepare("UPDATE cohost_links SET contacts = ? WHERE ev = ?").bind(b.on ? 1 : 0, ev.id).run();
    else if (b.action === "remove") await env.DB.prepare("DELETE FROM cohost_mail WHERE ev = ? AND id = ?").bind(ev.id, String(b.id || "")).run();
    else return json({ error: "Unknown action" }, 400);
  } else if (request.method !== "GET") return json({ error: "Not allowed" }, 405);
  const l = await linkOf(env, ev.id);
  return json({ link: l ? `${site(env)}/cohost/${l.tok}` : "", contacts: !!(l && l.contacts), seen: (l && l.seen) || 0, emails: l ? ((await env.DB.prepare("SELECT id, email, ok FROM cohost_mail WHERE ev = ? ORDER BY at").bind(ev.id).all()).results || []).map((x) => ({ id: x.id, email: x.email, on: !!x.ok })) : [] });
};

// The page itself. It holds no names: everything is fetched with the token in its address.
export const cohostPage = () => new Response(PAGE, { headers: { "Content-Type": "text/html; charset=UTF-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff" } });
const PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex,nofollow"><title>Live sign-ups · 4DASISTAS</title>
<meta property="og:title" content="Live sign-up list"><meta property="og:description" content="A private page for the people hosting this event."><meta property="og:image" content="https://4dasistas.ca/assets/og-4ds.png">
<link rel="icon" href="/app-icon.svg"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700;800&display=swap">
<style>
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:#fef7f4;color:#373d3b;font:400 16px/1.5 Outfit,"Avenir Next",Avenir,"Helvetica Neue",Arial,sans-serif;overflow-wrap:anywhere;-webkit-text-size-adjust:100%}
header{background:linear-gradient(to bottom,#daa3ac 25%,#e6bfc4 55%,#f5dfdd 80%,#fef7f4);padding:calc(20px + env(safe-area-inset-top,0px)) 16px 34px;text-align:center}
header img{width:78px;height:auto;display:block;margin:0 auto}
main{max-width:720px;margin:-8px auto 0;padding:0 14px 40px}
h1{margin:0;font-size:29px;line-height:1.15;font-weight:800;color:#76220b;text-align:center;text-wrap:balance}
.sub{margin:6px 0 16px;text-align:center;color:#6b5c5a}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:0 0 12px}
.stat,.card{background:#fff;border:2px solid #f2d8d7;border-radius:20px}
.stat{padding:12px 10px;text-align:center;font-size:14px;color:#6b5c5a}.stat b{display:block;font-size:26px;line-height:1.15;font-weight:800;color:#76220b}
.card{padding:14px 16px;margin:0 0 12px}
.card h2{margin:0 0 2px;font-size:18px;color:#76220b}.card p{margin:0 0 10px}
form{display:flex;gap:8px;flex-wrap:wrap}
input{flex:1 1 210px;min-width:0;padding:11px 14px;border-radius:14px;border:2px solid #76220b;background:#fff;color:inherit;font:inherit;font-size:16px}
button,.btn{min-height:44px;padding:9px 20px;border-radius:999px;border:2px solid #76220b;background:#76220b;color:#fff;font:inherit;font-weight:700;cursor:pointer}
button.lt{background:#fff;color:#76220b}button:disabled{opacity:.6;cursor:default}
button:focus-visible,summary:focus-visible,input:focus-visible,a:focus-visible{outline:3px solid #ce8491;outline-offset:2px}
.msg{margin:8px 0 0!important;font-weight:600}.msg:empty{display:none}.bad{color:#b3261e}.good{color:#2a7a4a}
.bar{display:flex;gap:8px;margin:0 0 6px}.bar input{flex:1 1 auto}.bar button{flex:none}
.live{margin:0 2px 10px;font-size:14px;color:#6b5c5a}.dot{display:inline-block;width:9px;height:9px;border-radius:50%;background:#2a7a4a;margin-right:6px}.stale .dot{background:#b3261e}
details{background:#fff;border:2px solid #f2d8d7;border-radius:20px;margin:0 0 10px}details.new{border-color:#ce8491}
summary{list-style:none;cursor:pointer;padding:13px 44px 13px 16px;position:relative;border-radius:18px}summary::-webkit-details-marker{display:none}
summary:after{content:"";position:absolute;right:20px;top:23px;width:9px;height:9px;border:solid #76220b;border-width:0 2.5px 2.5px 0;transform:rotate(45deg)}details[open] summary:after{transform:rotate(225deg);top:28px}
.nm{font-size:17px;font-weight:700;color:#76220b}.tm{font-size:14px;color:#6b5c5a}
.pills{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.pill{padding:3px 11px;border-radius:999px;font-size:13px;font-weight:700;background:#f2d8d7;color:#76220b}
.pill.ok{background:#e2f2e7;color:#1f6239}.pill.wait{background:#fdf0cc;color:#6b4e00}.pill.no{background:#fbe3e1;color:#96201a}
dl{margin:0;padding:2px 16px 12px}dl div{padding:9px 0;border-top:1px solid #f2d8d7}dt{font-size:13px;line-height:1.4;color:#6b5c5a;white-space:pre-line}dd{margin:1px 0 0;font-weight:600;white-space:pre-line}
a{color:#76220b;font-weight:700}.empty{text-align:center;padding:26px 16px;color:#6b5c5a}
.foot{text-align:center;font-size:14px;color:#6b5c5a;margin:22px 0 0}
</style></head><body>
<header><a href="https://4dasistas.ca" aria-label="4DASISTAS"><img src="/assets/logo-4ds.png" alt="4DASISTAS"></a></header>
<main>
<h1 id="title">Loading sign-ups…</h1><p class="sub" id="sub"></p>
<div class="card" id="note" role="status" hidden></div>
<div id="all" hidden>
<div class="stats" id="stats"></div>
<div class="card" id="mail"><h2>Want an email when someone signs up?</h2><p>It's optional. You can stop the emails any time.</p>
<form id="mf" novalidate><input id="em" type="email" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false" maxlength="120" placeholder="Your email" aria-label="Your email"><button id="mgo">Email me</button><button type="button" class="lt" id="mno">No thanks</button></form><p class="msg" id="mm" role="status"></p></div>
<button type="button" class="lt" id="mshow" style="display:block;margin:0 auto 12px" hidden>Get emails for new sign-ups</button>
<div class="bar"><input id="q" type="search" placeholder="Search names or answers" aria-label="Search names or answers" autocomplete="off"><button type="button" class="lt" id="open">Open all</button></div>
<p class="live" id="live"><span class="dot"></span><span id="lt"></span></p>
<div id="list"></div></div>
<p class="foot" id="foot" hidden>You can look but not change anything here. Please keep this link private, since it shows people's details.</p>
</main>
<script>
(function(){
var tok = location.pathname.split('/')[2] || '', api = '/api/cohost/' + encodeURIComponent(tok), $ = function(i){ return document.getElementById(i); };
var data = null, opened = {}, known = null, fresh = {}, lastOk = 0, dead = false;
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return '&#' + c.charCodeAt(0) + ';'; }); }
function mem(k, v){ try { if(v === undefined) return localStorage.getItem('cohost:' + k + ':' + tok); localStorage.setItem('cohost:' + k + ':' + tok, v); } catch(e){ return null; } }
function when(t){ return new Date(t).toLocaleString('en-CA', { timeZone:'America/Toronto', weekday:'short', month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }); }
function money(n){ return '$' + Number(n).toFixed(2).replace(/\\.00$/, ''); }
function key(p){ return p.at + '|' + p.name; }
function row(k, v){ return v ? '<div><dt>' + esc(k) + '</dt><dd>' + v + '</dd></div>' : ''; }
function stat(n, l){ return '<div class="stat"><b>' + esc(n) + '</b>' + esc(l) + '</div>'; }
function person(p){
  var k = key(p), pay = p.pay, cx = p.status === 'cancelled' || p.status === 'declined';
  return '<details data-k="' + esc(k) + '"' + (opened[k] ? ' open' : '') + (fresh[k] ? ' class="new"' : '') + '><summary><span class="nm">' + esc(p.name || 'No name') + '</span><br><span class="tm">' + (p.added ? 'Added by 4DS ' : 'Signed up ') + esc(p.at ? when(p.at) : '') + '</span><span class="pills">'
    + (fresh[k] ? '<span class="pill">New</span>' : '') + '<span class="pill' + (p.status === 'going' ? ' ok' : cx ? ' no' : ' wait') + '">' + esc(p.statusText) + '</span>' + (pay ? '<span class="pill ' + pay.tone + '">' + esc(pay.tone === 'wait' ? 'e-Transfer to confirm' : pay.text) + '</span>' : '') + '</span></summary><dl>'
    + row('How they paid', pay ? esc(pay.text) + (pay.at ? ' <span class="tm">(' + esc(when(pay.at)) + ')</span>' : '') : '') + row('Total', p.total > 0 ? esc(money(p.total)) : '') + row('Add-ons', esc((p.extras || []).join(', ')))
    + row('Email', p.email ? '<a href="mailto:' + esc(p.email) + '">' + esc(p.email) + '</a>' : '') + row('Phone', p.phone ? '<a href="tel:' + esc(String(p.phone).replace(/[^0-9+]/g, '')) + '">' + esc(p.phone) + '</a>' : '')
    + (p.answers || []).map(function(a){ return row(a[0], esc(a[1])); }).join('') + row('Changed their answers', p.editedAt ? esc(when(p.editedAt)) : '') + row('Cancelled', p.cancelledAt ? esc(when(p.cancelledAt)) : '')
    + (p.answers && p.answers.length ? '' : '<div><dt>No questions were answered.</dt></div>') + '</dl></details>';
}
function list(){
  var q = $('q').value.trim().toLowerCase(), l = data.people.filter(function(p){ return !q || [p.name, p.email, p.phone, p.statusText, p.pay && p.pay.text].concat((p.answers || []).map(function(a){ return a[1]; })).join(' ').toLowerCase().indexOf(q) > -1; });
  $('list').innerHTML = l.length ? l.map(person).join('') : '<div class="card empty">' + (q ? 'Nobody matches that search.' : 'Nobody has signed up yet. New sign-ups show up here by themselves.') + '</div>';
  label();
}
function label(){ var d = [].slice.call(document.querySelectorAll('#list details')); $('open').textContent = d.length && d.every(function(x){ return x.open; }) ? 'Close all' : 'Open all'; }
function paint(){
  var e = data.event; document.title = 'Sign-ups: ' + e.title; $('title').textContent = e.title; $('sub').textContent = [e.when, e.time, e.place].filter(Boolean).join(' · ');
  $('stats').innerHTML = stat(data.capacity ? data.going + ' of ' + data.capacity : data.going, 'going') + (data.waitlist ? stat(data.waitlist, 'on the waitlist') : '') + (data.money ? stat(money(data.money.paid) + ' of ' + money(data.money.due), 'paid') : '');
  $('all').hidden = $('foot').hidden = false; list(); live();
}
function live(){ if(!lastOk) return; var s = Math.round((Date.now() - lastOk) / 1000), old = s > 100; $('live').className = old ? 'live stale' : 'live'; $('lt').textContent = old ? 'Not updating right now. Check your internet.' : 'Live. New sign-ups appear by themselves.'; }
function say(t, bad){ var n = $('note'); n.hidden = !t; n.textContent = t || ''; n.className = 'card ' + (bad ? 'bad' : 'good'); }
function post(what, body){ return fetch(api + '/' + what, { method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(body) }).then(function(r){ return r.json().catch(function(){ return {}; }).then(function(j){ if(!r.ok) throw new Error(j.error || 'Something went wrong. Please try again.'); return j; }); }); }
function load(){
  if(dead) return Promise.resolve();
  return fetch(api, { cache:'no-store' }).then(function(r){ return r.json().then(function(j){
    if(j.off){ dead = true; data = null; $('all').hidden = $('foot').hidden = true; $('title').textContent = 'This link is off'; $('sub').textContent = j.error; $('note').hidden = true; return; }
    if(!r.ok) throw new Error(j.error);
    if(known) j.people.forEach(function(p){ if(!known[key(p)]) fresh[key(p)] = 1; });
    known = {}; j.people.forEach(function(p){ known[key(p)] = 1; });
    var same = data && JSON.stringify([data.event, data.people, data.money, data.capacity]) === JSON.stringify([j.event, j.people, j.money, j.capacity]); data = j; lastOk = Date.now(); if(same) live(); else paint();
  }); }).catch(function(){ if(!data){ $('title').textContent = "The list didn't load"; $('sub').textContent = 'Check your internet. It will try again by itself.'; } live(); });
}
function mailUi(){ var m = mem('mail'); $('mail').hidden = !!m; $('mshow').hidden = m !== 'no'; }
$('mf').addEventListener('submit', function(e){ e.preventDefault(); var v = $('em').value.trim(), m = $('mm'), b = $('mgo'); if(!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]{2,}$/.test(v)){ m.className = 'msg bad'; m.textContent = 'Please type your full email.'; $('em').focus(); return; }
  b.disabled = true; m.className = 'msg'; m.textContent = 'Sending…';
  post('email', { email:v }).then(function(j){ m.className = 'msg good'; m.textContent = j.already ? v + ' already gets these emails.' : 'Almost done. We sent an email to ' + v + '. Tap the button in it to turn the emails on.'; if(j.already) mem('mail', 'yes'); }).catch(function(x){ m.className = 'msg bad'; m.textContent = x.message; }).then(function(){ b.disabled = false; }); });
$('mno').addEventListener('click', function(){ mem('mail', 'no'); mailUi(); });
$('mshow').addEventListener('click', function(){ $('mail').hidden = false; $('mshow').hidden = true; $('em').focus(); });
$('q').addEventListener('input', function(){ if(data) list(); });
$('open').addEventListener('click', function(){ var d = [].slice.call(document.querySelectorAll('#list details')), on = !d.every(function(x){ return x.open; }); d.forEach(function(x){ x.open = on; }); });
$('list').addEventListener('toggle', function(e){ var k = e.target.getAttribute('data-k'); if(!k) return; if(e.target.open) opened[k] = 1; else delete opened[k]; label(); }, true);
var p = new URLSearchParams(location.search), yes = p.get('yes'), stop = p.get('stop'); if(yes || stop) history.replaceState(null, '', location.pathname);
mailUi();
if(yes) post('confirm', { id:yes }).then(function(j){ mem('mail', 'yes'); mailUi(); say("You're set. " + j.email + ' gets an email each time someone signs up.'); }).catch(function(x){ say(x.message, true); });
if(stop) post('stop', { id:stop }).then(function(){ mem('mail', 'no'); mailUi(); say("Done. You won't get these emails any more."); }).catch(function(x){ say(x.message, true); });
load(); setInterval(function(){ if(document.visibilityState === 'visible') load(); }, 30000);
document.addEventListener('visibilitychange', function(){ if(document.visibilityState === 'visible') load(); });
})();
</script></body></html>`;
