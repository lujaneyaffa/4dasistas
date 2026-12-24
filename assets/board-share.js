/* Shared by the steps page (index.html) and the badminton page (badminton.html).
   D = { title, asOf, head, icon, file, list:[{ name, steps:<number shown> }], fmt:n=>text } */
// 📸 Share standings: a picture (PNG) or a short animated video with sound (5 → 1, then the podium).
const SS = { cols: ['#ddb862', '#ce8491', '#76220b', '#e5a9b2', '#f7e3e1'], txt: ['#4a2a00', '#fff', '#fff', '#76220b', '#76220b'], med: ['🥇', '🥈', '🥉'], logo: null };
const ssE = { out: t => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3), back: t => { t = Math.min(1, Math.max(0, t)); const c = 1.9; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); } };
function ssLoad(){
  return Promise.all([document.fonts && document.fonts.load ? document.fonts.load('800 40px Outfit').catch(() => {}) : 0, new Promise(res => { if(SS.logo) return res(); const i = new Image(); i.onload = () => { try { const k = document.createElement('canvas'); k.width = i.naturalWidth; k.height = i.naturalHeight; const x = k.getContext('2d'); x.drawImage(i, 0, 0); x.globalCompositeOperation = 'source-in'; x.fillStyle = '#ce8491'; x.fillRect(0, 0, k.width, k.height); SS.logo = k; } catch { SS.logo = i; } res(); }; i.onerror = () => res(); i.src = '/assets/logo-4ds.png'; })]);
}
function ssRR(c, x, y, w, h, r){ c.beginPath(); if(c.roundRect) c.roundRect(x, y, w, h, r); else c.rect(x, y, w, h); }
function ssText(c, s, x, y, size, color, o){ o = o || {}; let sz = size; c.font = (o.w || 800) + ' ' + sz + 'px Outfit,Inter,sans-serif'; if(o.max){ while(c.measureText(s).width > o.max && sz > 12){ sz -= 2; c.font = (o.w || 800) + ' ' + sz + 'px Outfit,Inter,sans-serif'; } } c.textAlign = o.a || 'center'; c.textBaseline = o.b || 'middle'; c.fillStyle = color; c.fillText(s, x, y); }
function ssBg(c, W, H){ const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#fef7f4'); g.addColorStop(.55, '#f9e6e3'); g.addColorStop(1, '#efc9cc'); c.fillStyle = g; c.fillRect(0, 0, W, H); c.save(); c.globalAlpha = .13; c.fillStyle = '#ce8491'; for(let i = 0; i < 40; i++){ const x = (i * 197) % W, y = (i * 331) % H; c.beginPath(); c.arc(x, y, 6 + (i % 5) * 5, 0, 6.3); c.fill(); } c.restore(); }
function ssHeader(c, W, H, D, small){
  const lh = H * (small ? .075 : .09), lw = SS.logo ? lh * SS.logo.width / SS.logo.height : 0;
  if(SS.logo) c.drawImage(SS.logo, (W - lw) / 2, H * .035, lw, lh);
  ssText(c, D.head || 'LEADERBOARD AS OF', W / 2, H * .035 + lh + H * .03, W * .04, '#ce8491', { w: 800 });
  ssText(c, D.asOf, W / 2, H * .035 + lh + H * .07, W * .06, '#76220b', { max: W * .9 });
  ssText(c, (D.icon || '👟') + ' ' + D.title, W / 2, H * .035 + lh + H * .108, W * .036, '#a8505f', { w: 700, max: W * .9 });
}
function ssConfetti(c, W, H, t0, t, n){
  if(t < t0) return; const dt = t - t0, cols = ['#ddb862', '#ce8491', '#fff', '#76220b', '#e5a9b2', '#ffd770', '#a8505f'];
  for(let i = 0; i < n; i++){ const h = k => { const s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return s - Math.floor(s); };
    const life = 3 + h(1) * 2, d = dt - h(2) * 1.2; if(d < 0 || d > life) continue;
    const x = W * (.1 + h(3) * .8) + (h(4) - .5) * W * .5 * d, y = H * .3 + (-h(5) * H * .5) * d + .5 * H * 1.1 * d * d;
    c.save(); c.translate(x, y); c.rotate(d * (3 + h(6) * 6)); c.globalAlpha = Math.min(1, (life - d) / .6); c.fillStyle = cols[i % cols.length]; const s = W * (.012 + h(7) * .014); c.fillRect(-s, -s / 2, s * 2, s); c.restore(); }
}
// the timeline of the video, in seconds
function ssPlan(D){
  const n = Math.min(5, D.list.length), start = [], q = !!D.secs, t0 = q ? 2.9 : 3.5, drum = q ? .8 : 1.3; let t = t0; // D.secs = the short version: the whole video is exactly that long
  for(let k = 0; k < n; k++){ if(k === n - 1) t += drum; start.push(t); t += q ? .85 : 1.8; }
  const pod = (start[n - 1] || t0) + (q ? 1.3 : 2.6);
  return { n, start, t0, pod, drum, cd: (t0 - .5) / 3, gap: q ? .45 : .7, pop: q ? 1.2 : 1.7, total: q ? D.secs - .25 : pod + 7.5 };
}
function ssPodium(c, W, H, D, pt, top, base, hm, gap){
  gap = gap || .7;
  base = base || H * .86; hm = hm || 1; const L = D.list.slice(0, 3), hs = [H * .27 * hm, H * .2 * hm, H * .15 * hm], xs = [W * .5, W * .2, W * .8], cw = W * .27, order = [2, 1, 0];
  ssText(c, '🏆 CONGRATULATIONS!', W / 2, top, W * .068, '#76220b', { max: W * .92 });
  order.forEach((k, j) => { const x = L[k]; if(!x) return; const p = ssE.back((pt - j * gap) / .7); if(pt - j * gap <= 0) return;
    const h = hs[k] * p, cx = xs[k], col = SS.cols[k === 0 ? 0 : k === 1 ? 1 : 2];
    c.save(); if(k === 0){ c.shadowColor = '#ffd770'; c.shadowBlur = 40 + 20 * Math.sin(pt * 5); } ssRR(c, cx - cw / 2, base - h, cw, h, [24, 24, 0, 0]); c.fillStyle = col; c.fill(); c.restore();
    ssText(c, String(k + 1), cx, base - h / 2, W * .12, SS.txt[k], { w: 900 });
    const ty = base - h;
    ssText(c, D.fmt(x.steps), cx, ty - W * .035, W * .042, '#a8505f', { w: 800 });
    ssText(c, x.name, cx, ty - W * .09, W * .05, '#76220b', { max: cw * 1.15 });
    if(k === 0) ssText(c, '👑', cx, ty - W * .17, W * .11 * (1 + .06 * Math.sin(pt * 6)), '#fff'); else ssText(c, SS.med[k], cx, ty - W * .16, W * .08, '#fff'); });
}
// opening of a game night's video: DAY ONE OUT OF 7, games played, players attended
const SS_NUM = ['ZERO', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN', 'ELEVEN', 'TWELVE'];
function ssIntro(c, W, H, D, P, t){
  const I = D.intro, pop = (at, x, y, f) => { const e = ssE.back((t - at) / .45); if(t <= at) return; c.save(); c.translate(x, y); c.scale(e, e); f(); c.restore(); };
  c.save(); c.globalAlpha = Math.min(1, Math.max(0, (P.t0 - t) / .25));
  pop(.05, W / 2, H * .40, () => ssText(c, I.of ? 'DAY ' + (SS_NUM[I.day] || I.day) : 'GAME NIGHT', 0, 0, W * .19, '#76220b', { w: 900, max: W * .9 }));
  if(I.of) pop(.35, W / 2, H * .49, () => ssText(c, 'OUT OF ' + I.of, 0, 0, W * .09, '#ce8491', { w: 900 }));
  [['Games played', I.games, W * .275], ['Players attended', I.players, W * .725]].forEach((b, i) => pop(.7 + i * .25, b[2], H * .68, () => { const w = W * .41, h = H * .17; ssRR(c, -w / 2, -h / 2, w, h, 28); c.fillStyle = i ? '#ce8491' : '#76220b'; c.fill(); ssText(c, String(b[1]), 0, -h * .1, W * .15, '#fff', { w: 900 }); ssText(c, b[0], 0, h * .32, W * .043, '#fff', { w: 700, max: w * .9 }); }));
  c.restore();
}
function ssVideoFrame(c, W, H, D, P, t){
  ssBg(c, W, H); ssHeader(c, W, H, D, true);
  const mid = H * .55;
  if(t < P.t0){
    if(D.intro){ ssIntro(c, W, H, D, P, t); ssFoot(c, W, H); return; }
    const s = Math.floor(t / P.cd), p = t / P.cd - s;
    if(s < 3){ c.save(); c.translate(W / 2, mid); const sc = 1 + .5 * (1 - ssE.out(p * 2)); c.scale(sc, sc); c.globalAlpha = Math.min(1, 1.6 - p); ssText(c, String(3 - s), 0, 0, W * .6, '#ce8491', { w: 900 }); c.restore(); ssText(c, 'Get ready…', W / 2, mid + W * .42, W * .06, '#76220b', { w: 700 }); }
    else { c.save(); c.translate(W / 2, mid); const sc = ssE.back((t - P.cd * 3) / .3); c.scale(sc, sc); ssText(c, "LET'S GO! " + (D.icon || "👟"), 0, 0, W * .15, '#76220b', { max: W * .9 }); c.restore(); }
    return;
  }
  const pt = t - P.pod;
  const rowH = H * .118, gap = H * .014, y0 = H * .27, rw = W * .9, rx = W * .05, n = P.n;
  let sceneA = 1; if(pt > 0) sceneA = Math.max(0, 1 - pt / .5);
  if(sceneA > 0){
    c.save(); c.globalAlpha = sceneA; if(pt > 0) c.translate(0, -ssE.out(pt / .5) * H * .1);
    for(let slot = 0; slot < n; slot++){
      const rank = slot + 1, k = n - rank, ts = t - P.start[k], y = y0 + slot * (rowH + gap), col = SS.cols[Math.min(rank - 1, 4)], tx = SS.txt[Math.min(rank - 1, 4)], x = D.list[slot];
      const lead = rank === 1 && n > 1 && t > P.start[k] - P.drum; if(ts < 0){ c.save(); if(!lead) c.globalAlpha *= .35; ssRR(c, rx, y, rw, rowH, 26); c.fillStyle = '#e5a9b2'; c.fill(); if(lead){ const q = (t - P.start[k] + P.drum) / P.drum; ssText(c, '🥁 And the leader is…', W / 2, y + rowH / 2, W * .06 * (1 + .04 * Math.sin(q * 40)), '#76220b', { max: rw * .9 }); } else ssText(c, '?', W / 2, y + rowH / 2, rowH * .6, '#76220b', { w: 900 }); c.restore(); continue; } // the drum roll sits inside the leader's own box
      const e = ssE.back(ts / .55), off = (1 - e) * W, glow = rank === 1 ? Math.max(0, 1 - ts / 1.4) : 0;
      c.save(); c.translate(off, 0);
      if(rank === 1){ c.shadowColor = '#ffd770'; c.shadowBlur = 50 * (.4 + glow); }
      ssRR(c, rx, y, rw, rowH, 26); c.fillStyle = col; c.fill(); c.shadowBlur = 0;
      c.fillStyle = 'rgba(255,255,255,.22)'; c.beginPath(); c.arc(rx + rowH * .55, y + rowH / 2, rowH * .34, 0, 6.3); c.fill();
      ssText(c, String(rank), rx + rowH * .55, y + rowH / 2 + 2, rowH * .42, tx, { w: 900 });
      const cnt = Math.round(x.steps * ssE.out(ts / 1.0)); c.font = '900 ' + rowH * .36 + 'px Outfit,Inter,sans-serif'; const sw = c.measureText(D.fmt(x.steps)).width;
      ssText(c, x.name, rx + rowH * 1.05, y + rowH / 2, rowH * .36, tx, { a: 'left', max: rw - rowH * 1.5 - sw });
      ssText(c, D.fmt(cnt), rx + rw - rowH * .35, y + rowH / 2, rowH * .36, tx, { a: 'right', w: 900 });
      c.restore();
    }
    c.restore();
    if(t >= P.start[n - 1]) ssConfetti(c, W, H, P.start[n - 1], t, 90);
  }
  if(pt > 0){ c.save(); c.globalAlpha = Math.min(1, pt / .5); ssPodium(c, W, H, D, Math.max(0, pt - .4), H * .3, 0, 0, P.gap); c.restore(); ssConfetti(c, W, H, P.pod + P.pop, t, 140); }
  ssFoot(c, W, H);
}
function ssFoot(c, W, H){ c.save(); c.globalAlpha = .75; ssText(c, '4dasistas.ca', W / 2, H * .965, W * .04, '#76220b', { w: 700 }); c.restore(); }
function ssPoster(c, W, H, D){
  ssBg(c, W, H); ssHeader(c, W, H, D, false);
  const L = D.list; ssPodium(c, W, H, D, 99, H * .31, H * .76, .8);
  const rows = L.slice(3, 8), y0 = H * .8, rh = H * .034;
  rows.forEach((x, i) => { const y = y0 + i * rh; ssText(c, String(i + 4), W * .12, y, rh * .6, '#a8505f', { a: 'left', w: 700 }); ssText(c, x.name, W * .2, y, rh * .62, '#76220b', { a: 'left', max: W * .45 }); ssText(c, D.fmt(x.steps), W * .88, y, rh * .62, '#a8505f', { a: 'right' }); });
  ssText(c, '4dasistas.ca', W / 2, H * .975, W * .035, '#76220b', { w: 700 });
}
function ssSave(blob, name, title){
  const f = new File([blob], name, { type: blob.type });
  if(navigator.canShare && navigator.canShare({ files: [f] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)){ navigator.share({ files: [f], title: title || '4DS leaderboard' }).catch(() => {}); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function boardSharePng(D){
  if(!D || !D.list.length) return;
  await ssLoad(); const cv = document.createElement('canvas'); cv.width = 1080; cv.height = 1350; ssPoster(cv.getContext('2d'), 1080, 1350, D);
  cv.toBlob(b => { if(b) ssSave(b, D.file + '.png', D.title); }, 'image/png');
}
function ssAudio(ac, dest, P, D){
  const t0 = ac.currentTime + .15, tone = (at, f, d, type, v) => { const o = ac.createOscillator(), g = ac.createGain(); o.type = type || 'sine'; o.frequency.value = f; g.gain.setValueAtTime(0.0001, t0 + at); g.gain.exponentialRampToValueAtTime(v || .12, t0 + at + .015); g.gain.exponentialRampToValueAtTime(.0001, t0 + at + d); o.connect(g); g.connect(dest); o.start(t0 + at); o.stop(t0 + at + d + .05); };
  const sweep = (at, f1, f2, d, v) => { const o = ac.createOscillator(), g = ac.createGain(); o.type = 'sawtooth'; o.frequency.setValueAtTime(f1, t0 + at); o.frequency.exponentialRampToValueAtTime(f2, t0 + at + d); g.gain.setValueAtTime(v, t0 + at); g.gain.exponentialRampToValueAtTime(.0001, t0 + at + d); o.connect(g); g.connect(dest); o.start(t0 + at); o.stop(t0 + at + d + .05); };
  if(D.intro) [[.05, 523], [.35, 659], [.7, 784], [.95, 1047]].forEach(x => tone(x[0], x[1], .4, 'square', .08)); else { [0, 1, 2].forEach(i => tone(i * P.cd, 523, .25, 'square', .09)); tone(3 * P.cd, 1047, .5, 'square', .1); }
  const arp = [262, 330, 392, 523, 392, 330, 294, 392], step = 60 / 140 / 2; for(let i = 0, t = P.t0 - .2; t < P.total - .5; i++, t += step){ tone(t, arp[i % arp.length] * (Math.floor(i / 16) % 2 ? 1.122 : 1), step * .9, 'triangle', .035); if(i % 4 === 0) tone(t, (Math.floor(i / 16) % 2 ? 147 : 131), step * 3.4, 'sine', .09); }
  P.start.forEach((s, k) => { sweep(s - .05, 300, 1400, .35, .05); [880, 1175, 1568].forEach((f, j) => tone(s + .1 + j * .09, f, .35, 'triangle', .08)); });
  const ls = P.start[P.n - 1] || P.t0; for(let q = ls - P.drum, v = .03; q < ls; q += .07, v += .004) tone(q, 90 + Math.random() * 25, .09, 'triangle', Math.min(.2, v + .04));
  tone(ls, 130, .9, 'sawtooth', .08); [523, 659, 784, 1047].forEach((f, i) => tone(P.pod + i * .13, f, .5, 'square', .07)); [784, 988, 1175, 1568].forEach(f => tone(P.pod + P.pop, f, 1.4, 'triangle', .1)); [523, 784, 1047].forEach((f, i) => tone(P.pod + P.pop + i * .02, f / 2, 1.6, 'sine', .08));
}
let _ssRec = null;
async function boardShareVideo(D){
  if(!D || !D.list.length || _ssRec) return;
  if(!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream){ alert('This browser can’t make videos. Try Safari or Chrome, or use Save as PNG.'); return; }
  await ssLoad();
  const W = 720, H = 1280, P = ssPlan(D), cv = document.createElement('canvas'); cv.width = W; cv.height = H; const c = cv.getContext('2d');
  const types = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'], mime = types.find(t => MediaRecorder.isTypeSupported(t)) || '';
  const ac = new (window.AudioContext || window.webkitAudioContext)(); await ac.resume(); const dest = ac.createMediaStreamDestination(), master = ac.createGain(); master.gain.value = 1; master.connect(dest); master.connect(ac.destination);
  const stream = cv.captureStream(30); dest.stream.getAudioTracks().forEach(t => stream.addTrack(t));
  const rec = new MediaRecorder(stream, Object.assign(mime ? { mimeType: mime } : {}, { videoBitsPerSecond: 4000000 })), chunks = []; rec.ondataavailable = e => { if(e.data && e.data.size) chunks.push(e.data); };
  const ov = document.createElement('div'); ov.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(254,247,244,.97);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:16px;font-family:Outfit,sans-serif;color:#76220b;text-align:center;';
  cv.style.cssText = 'max-height:70vh;max-width:90vw;border-radius:16px;box-shadow:0 0 40px rgba(255,143,171,.4);'; const msg = document.createElement('div'); msg.style.cssText = 'font-weight:800;font-size:17px;'; const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = '✕ Cancel'; cancel.style.cssText = 'min-height:44px;padding:0 22px;border-radius:999px;border:2px solid #76220b;background:#ce8491;color:#fff;font:800 16px Outfit,sans-serif;cursor:pointer;';
  ov.append(msg, cv, cancel); document.body.appendChild(ov); let stopped = false, raf = 0;
  const done = () => { cancelAnimationFrame(raf); try { ac.close(); } catch {} stream.getTracks().forEach(t => t.stop()); };
  cancel.onclick = () => { stopped = true; try { rec.stop(); } catch {} done(); ov.remove(); _ssRec = null; };
  _ssRec = rec; ssAudio(ac, master, P, D); rec.start(250); const t0 = performance.now();
  const loop = () => { const t = (performance.now() - t0) / 1000; try { ssVideoFrame(c, W, H, D, P, Math.min(t, P.total)); } catch(e){} msg.textContent = '🎬 Making your video… ' + Math.max(0, Math.ceil(P.total - t)) + 's — keep this page open'; if(t >= P.total + (D.secs ? 0 : .3)){ rec.stop(); return; } raf = requestAnimationFrame(loop); };
  rec.onstop = () => { if(stopped) return; done(); const type = (rec.mimeType || mime || 'video/webm').split(';')[0], ext = /mp4/.test(type) ? 'mp4' : 'webm', blob = new Blob(chunks, { type });
    msg.innerHTML = '✅ Your video is ready' + (ext === 'webm' ? '<br><small style="font-weight:600;opacity:.8;">This browser saves .webm (plays everywhere except some old iPhones). Safari or the latest Chrome save .mp4.</small>' : '');
    cancel.textContent = '⬇️ Save video'; cancel.onclick = () => ssSave(blob, D.file + '.' + ext, D.title);
    const x = document.createElement('button'); x.type = 'button'; x.textContent = 'Close'; x.style.cssText = 'color:#76220b;background:none;border:0;font:700 15px Outfit,sans-serif;text-decoration:underline;cursor:pointer;min-height:40px;'; x.onclick = () => { ov.remove(); _ssRec = null; }; ov.appendChild(x); const v = document.createElement('video'); v.src = URL.createObjectURL(blob); v.controls = true; v.playsInline = true; v.style.cssText = cv.style.cssText; cv.replaceWith(v); };
  loop();
}
