// 📱 Phone codes: a member who gave a phone number proves it's theirs with a 6-digit code (texted by Twilio Verify). No phone? They can use their email instead (code sent by email).
// Needs the secrets TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_VERIFY_SID, and the switch in Admin → People. Until both are there, nobody is asked for anything.
const CFG = "phoneverify:cfg", TTL = 600;
const digits = (p) => String(p || "").replace(/\D/g, "");
export const e164 = (p) => { const d = digits(p); return d.length === 10 ? "+1" + d : d.length === 11 && d[0] === "1" ? "+" + d : d.length >= 8 && d.length <= 15 ? "+" + d : ""; };
export const twilioReady = (env) => !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_VERIFY_SID);
let memo = { at: 0, on: false };
const isOn = async (env) => { if (Date.now() - memo.at < 60000) return memo.on; let on = false; try { on = !!JSON.parse((await env.SITE_DATA.get(CFG)) || "{}").on; } catch {} memo = { at: Date.now(), on }; return on; };
export const phoneOk = (u) => !!u.phone && u.phoneOk === e164(u.phone); // changing the number makes it unconfirmed again
export const needsCode = async (env, u) => !!u.phone && !phoneOk(u) && twilioReady(env) && (await isOn(env));

const twilio = async (env, what, body) => {
  const r = await fetch(`${env.TWILIO_BASE || "https://verify.twilio.com"}/v2/Services/${env.TWILIO_VERIFY_SID}/${what}`, { method: "POST", headers: { Authorization: "Basic " + btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`), "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  const j = await r.json().catch(() => ({})); if (!r.ok) console.error("twilio", what, r.status, j.code, j.message); return { ok: r.ok, status: r.status, j };
};
const bump = async (env, key, ttl) => { const n = Number(await env.SITE_DATA.get(key)) || 0; await env.SITE_DATA.put(key, String(n + 1), { expirationTtl: ttl }); return n + 1; };

export async function memberVerifyApi(request, env, path, json, me, d) {
  if (!me) return json({ error: "Not signed in" }, 401);
  let b; try { b = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
  const pend = `pv:${me.id}`, ip = request.headers.get("CF-Connecting-IP") || "x", hour = Math.floor(Date.now() / 3600000);
  if (path.endsWith("/send")) {
    if (!(await needsCode(env, me))) return json({ error: "Nothing to confirm" }, 400);
    if ((await bump(env, `pvu:${me.id}:${hour}`, 3700)) > 5 || (await bump(env, `pvi:${ip}:${hour}`, 3700)) > 15) return json({ error: "Too many codes. Please wait an hour, or message an admin." }, 429);
    if (b.email) {
      const email = d.okEmail(b.email); if (!email) return json({ error: "Please check the email address" }, 400);
      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
      await env.SITE_DATA.put(pend, JSON.stringify({ email, hash: await d.sha256Hex(`${me.id}:${code}`), tries: 0 }), { expirationTtl: TTL });
      const r = await d.sendCode(email, code); if (!r) return json({ error: "The email couldn't be sent. Please try again." }, 502);
      return json({ ok: true, to: email });
    }
    const phone = d.sanitizePhone(b.phone || me.phone), to = e164(phone);
    if (!to) return json({ error: "Please enter the full number, with the area code" }, 400);
    if (!/^\+1[2-9]\d{9}$/.test(to)) return json({ error: "We can only text Canadian and US numbers. Please use your email instead." }, 400); // also stops text-message fraud
    const r = await twilio(env, "Verifications", { To: to, Channel: "sms" });
    if (!r.ok) return json({ error: r.status === 429 ? "Too many codes for this number. Please wait 10 minutes." : r.status === 400 ? "We can't text that number. Check it, or use your email instead." : "The code couldn't be sent. Please try again in a minute." }, 502);
    await env.SITE_DATA.put(pend, JSON.stringify({ phone, to }), { expirationTtl: TTL }); return json({ ok: true, to: phone });
  }
  let p = null; try { p = JSON.parse((await env.SITE_DATA.get(pend)) || "null"); } catch {}
  if (!p) return json({ error: "That code has expired. Send a new one." }, 400);
  const code = digits(b.code); if (code.length !== 6) return json({ error: "Type the 6-digit code" }, 400);
  if (p.email) {
    if (p.tries >= 5) { await env.SITE_DATA.delete(pend); return json({ error: "Too many tries. Send a new code." }, 400); }
    if ((await d.sha256Hex(`${me.id}:${code}`)) !== p.hash) { p.tries++; await env.SITE_DATA.put(pend, JSON.stringify(p), { expirationTtl: TTL }); return json({ error: "That code isn't right. Check it and try again." }, 400); }
    me.email = p.email; me.emailOk = p.email; delete me.phone; delete me.phoneOk; // they chose email over the number they couldn't confirm
  } else {
    const r = await twilio(env, "VerificationCheck", { To: p.to, Code: code });
    if (!r.ok || r.j.status !== "approved") return json({ error: r.status === 404 ? "That code has expired. Send a new one." : "That code isn't right. Check it and try again." }, 400);
    me.phone = p.phone; me.phoneOk = p.to;
  }
  me.phoneOkAt = Date.now(); await d.writeUser(env, me); await env.SITE_DATA.delete(pend);
  return json({ ok: true, phone: me.phone || "", email: me.email || "" });
}

export async function adminVerifyApi(request, env, json, d) {
  if (request.method === "GET") {
    const us = (await d.listAllUsers(env)).filter((u) => u && u.name && !u.archived), withPhone = us.filter((u) => u.phone);
    return json({ ready: twilioReady(env), on: await isOn(env), total: us.length, withPhone: withPhone.length, ok: withPhone.filter(phoneOk).length, todo: withPhone.filter((u) => !phoneOk(u)).map((u) => ({ id: u.id, name: u.name, phone: u.phone, odd: !/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(e164(u.phone)) })).sort((a, b) => b.odd - a.odd || a.name.localeCompare(b.name)) });
  }
  let b; try { b = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
  if (b.userId) { const u = await d.readUser(env, String(b.userId)); if (!u || !e164(u.phone)) return json({ error: "No usable phone number on that profile" }, 404); if (b.ok) { u.phoneOk = e164(u.phone); u.phoneOkAt = Date.now(); } else delete u.phoneOk; await d.writeUser(env, u); return json({ ok: true }); }
  if (b.on && !twilioReady(env)) return json({ error: "Connect Twilio first" }, 400);
  await env.SITE_DATA.put(CFG, JSON.stringify({ on: !!b.on, at: Date.now() })); memo = { at: 0, on: false }; return json({ ok: true, on: !!b.on });
}
