/* ⚖️ Fair games for the Championship: used by the schedule page (index.html) and the live court (badminton.html).
   A game is { a:[id,id], b:[id,id], as, bs, t:ms, n:game number, d:'YYYY-MM-DD', plan:true if it is only planned }. Team a = winners when saved. */
window.BmFair = (function(){
  var has = function(l, x){ return l.indexOf(x) > -1; };
  var pair = function(t, x, y){ return t.length === 2 && has(t, x) && has(t, y); };
  var both = function(g){ return g.a.concat(g.b); };
  /* strength from real scores only: how many points each player is worth, worked out from who won by how much, with and against whom */
  function rate(G){
    var P = G.filter(function(g){ return !g.plan && g.a.length === 2 && g.b.length === 2; }), r = {}, n = {}, k, i;
    P.forEach(function(g){ both(g).forEach(function(p){ r[p] = 0; n[p] = (n[p] || 0) + 1; }); });
    var sum = function(t){ return t.reduce(function(s, p){ return s + (r[p] || 0); }, 0); };
    for(i = 0; i < 80; i++) for(k in r){ var s = 0; P.forEach(function(g){ var inA = has(g.a, k), inB = has(g.b, k); if(!inA && !inB) return; var x = inA ? 1 : -1; s += x * ((g.as - g.bs) - (sum(g.a) - sum(g.b)) + x * r[k]); }); r[k] = s / (n[k] + 2.5); }
    return r;
  }
  function gap(t, r){ return (r[t[0]] || 0) + (r[t[1]] || 0) - (r[t[2]] || 0) - (r[t[3]] || 0); }
  function ctx(o){ // o: { G, day, nm(id), away:[ids] }
    if(!o.r) o.r = rate(o.G);
    if(!o.T){ o.T = o.G.filter(function(g){ return g.d === o.day; }).sort(function(x, y){ return (x.n || 0) - (y.n || 0); }); o.c = {}; o.T.forEach(function(g){ both(g).forEach(function(p){ o.c[p] = (o.c[p] || 0) + 1; }); }); }
    return o;
  }
  var time = function(ms){ return new Date(ms).toLocaleTimeString('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', minute: '2-digit' }).replace(/\./g, ''); };
  function src(g, o){
    var N = function(t){ return t.map(o.nm).join(' & '); }, day = g.d === o.day ? '' : new Date(g.d + 'T12:00:00Z').toLocaleDateString('en-CA', { timeZone: 'UTC', month: 'short', day: 'numeric' }) + ', ';
    if(g.plan) return day + 'Game ' + g.n + ' (planned): ' + N(g.a) + ' vs ' + N(g.b);
    return day + (g.n ? 'Game ' + g.n + ', ' : '') + 'saved ' + time(g.t) + ': ' + N(g.a) + ' beat ' + N(g.b) + ' ' + g.as + '–' + g.bs;
  }
  /* all games these two were partners in, on any night */
  function duo(o, m){ return o.G.filter(function(g){ return pair(g.a, m[0], m[1]) || pair(g.b, m[0], m[1]); }); }
  /* who p has never been partners with yet, out of the people here */
  function fresh(o, p){ return (o.pool || []).filter(function(q){ return q !== p && !has(o.away || [], q) && !duo(o, [p, q]).length; }); }
  /* how one-sided their games together were: used to pick the fairest repeat when there are no new pairs left */
  function lop(o, m){ return Math.max.apply(null, duo(o, m).map(function(g){ return g.plan ? 5 : g.as - g.bs; }).concat([0])); }
  /* plain reasons for a game's teams, for the fact sheet */
  function explain(t, o){
    ctx(o); var N = o.nm, A = t.slice(0, 2), B = t.slice(2), out = [], day = function(g){ return g.d === o.day ? 'earlier that night' : new Date(g.d + 'T12:00:00Z').toLocaleDateString('en-CA', { timeZone: 'UTC', month: 'short', day: 'numeric' }); };
    [A, B].forEach(function(m){ var L = duo(o, m), w = N(m[0]) + ' & ' + N(m[1]); if(!L.length){ out.push('🤝 ' + w + ': never played together before'); return; }
      var l = L[L.length - 1], f0 = fresh(o, m[0]), f1 = fresh(o, m[1]), who = !f0.length ? m[0] : !f1.length ? m[1] : null;
      out.push('🔁 ' + w + ': together ' + (L.length === 1 ? 'once' : L.length + ' times') + ' before (' + day(l) + (l.plan ? ', planned' : pair(l.a, m[0], m[1]) ? ', won ' + l.as + '–' + l.bs : ', lost ' + l.bs + '–' + l.as) + '). ' + (who ? N(who) + ' has already played with everyone here' : 'New pairs are running out, so repeats are shared out evenly')); });
    var nw = []; A.forEach(function(x){ B.forEach(function(y){ if(!o.G.some(function(g){ return (has(g.a, x) && has(g.b, y)) || (has(g.b, x) && has(g.a, y)); })) nw.push(N(x) + ' vs ' + N(y)); }); });
    out.push(nw.length ? '⚔️ First time against each other: ' + nw.join(', ') : '⚔️ They have all played against each other before');
    var known = {}; o.G.forEach(function(g){ if(!g.plan) both(g).forEach(function(p){ known[p] = 1; }); }); var un = t.filter(function(p){ return !known[p]; }), d = Math.round(Math.abs(gap(t, o.r)));
    out.push('⚖️ ' + (d <= 3 ? 'Should be very even' : d < 8 ? 'Fairly even, about ' + d + ' points apart' : 'Could be one-sided, about ' + d + ' points apart') + ' (a guess from the scores so far' + (un.length ? '; ' + un.map(N).join(' and ') + ' ha' + (un.length > 1 ? 've' : 's') + ' no scores yet' : '') + ')');
    var l1 = o.T[o.T.length - 1], again = l1 ? t.filter(function(p){ return has(both(l1), p); }) : []; if(l1) out.push('😮‍💨 ' + (again.length ? again.map(N).join(' and ') + ' play' + (again.length === 1 ? 's' : '') + ' two in a row, the rest had a break' : 'Everyone had a break before this one'));
    return out;
  }
  /* everything worth knowing before these four play. red = are you sure?, amber = good to know */
  function check(t, o){
    ctx(o); var out = [], N = o.nm, A = t.slice(0, 2), B = t.slice(2), add = function(red, x, s, old){ out.push({ red: red, old: !!old, x: x, s: (s || []).map(function(g){ return src(g, o); }) }); };
    if(t.length < 4 || t.some(function(x){ return !x; })) return out;
    t.forEach(function(p){ if(has(o.away || [], p)) add(true, N(p) + ' is marked as left / not here'); });
    var same = o.G.filter(function(g){ return (pair(g.a, A[0], A[1]) && pair(g.b, B[0], B[1])) || (pair(g.b, A[0], A[1]) && pair(g.a, B[0], B[1])); });
    if(same.length) add(same.some(function(g){ return g.d === o.day; }), 'These exact teams already played each other', same);
    else [A, B].forEach(function(m){ var L = duo(o, m); if(!L.length) return; var tn = L.some(function(g){ return g.d === o.day; }), f0 = fresh(o, m[0]), f1 = fresh(o, m[1]); /* a repeat is fine only once both have run out of new people */
      add(tn || !!(f0.length && f1.length), N(m[0]) + ' & ' + N(m[1]) + ' already played together' + (f0.length && f1.length ? '. Never together yet: ' + N(m[0]) + ' with ' + f0.slice(0, 3).map(N).join(' or ') + ', ' + N(m[1]) + ' with ' + f1.slice(0, 3).map(N).join(' or ') : ' (no new pairs left for ' + (f0.length ? N(m[1]) : f1.length ? N(m[0]) : 'either of them') + ')'), L, !tn); });
    var d = gap(t, o.r);
    if(Math.abs(d) >= 8){ var S = d > 0 ? A : B, W = d > 0 ? B : A, big = o.G.filter(function(g){ return !g.plan && g.as - g.bs >= 7 && (g.a.some(function(p){ return has(S, p); }) || g.b.some(function(p){ return has(W, p); })) && !g.a.some(function(p){ return has(W, p); }); }).sort(function(x, y){ return (y.as - y.bs) - (x.as - x.bs); }).slice(0, 3);
      add(true, 'Probably one-sided: ' + S.map(N).join(' & ') + ' could win by about ' + Math.min(18, Math.round(Math.abs(d))) + ' points (a guess from ' + o.G.filter(function(g){ return !g.plan; }).length + ' saved games)', big); }
    if(!same.length){ var four = o.T.filter(function(g){ return both(g).every(function(p){ return has(t, p); }); }); if(four.length) add(four.length > 1, 'The same four players already shared the court ' + (four.length > 1 ? four.length + ' times' : 'once') + ' tonight', four); }
    var l1 = o.T[o.T.length - 1], l2 = o.T[o.T.length - 2], l3 = t.filter(function(p){ return l1 && l2 && has(both(l1), p) && has(both(l2), p); });
    if(l3.length) add(true, l3.map(N).join(', ').replace(/, ([^,]*)$/, ' and $1') + ' would play 3 games in a row with no rest');
    var min = Math.min.apply(null, (o.pool || Object.keys(o.c)).filter(function(p){ return !has(o.away || [], p); }).map(function(p){ return o.c[p] || 0; }).concat([99])), lots = t.filter(function(p){ return (o.c[p] || 0) >= min + 2; });
    if(lots.length && min < 99) add(false, lots.map(function(p){ return N(p) + ' has played ' + o.c[p]; }).join(', ') + ' while someone here has only played ' + min);
    return out;
  }
  function cost(t, o){
    var c = 0, l1 = o.T[o.T.length - 1], l2 = o.T[o.T.length - 2], A = t.slice(0, 2), B = t.slice(2);
    t.forEach(function(p){ c += (o.c[p] || 0) * 6; if(l1 && has(both(l1), p)) c += l2 && has(both(l2), p) ? 14 : 3; });
    o.G.forEach(function(g){ var w = g.d === o.day ? 1 : .35; [A, B].forEach(function(m){ if(pair(g.a, m[0], m[1]) || pair(g.b, m[0], m[1])) c += w === 1 ? 32 : 22; }); A.forEach(function(x){ B.forEach(function(y){ if((has(g.a, x) && has(g.b, y)) || (has(g.b, x) && has(g.a, y))) c += 1.5 * w; }); }); if(w === 1 && both(g).every(function(p){ return has(t, p); })) c += 7; });
    [A, B].forEach(function(m){ c += lop(o, m) * .8; }); /* if a pair has to repeat: the one with the closest game first */
    return c + Math.pow(Math.abs(gap(t, o.r)), 1.35);
  }
  var SPLIT = [[0, 1, 2, 3], [0, 2, 1, 3], [0, 3, 1, 2]];
  /* the best next games. keep = players who must stay in it (someone left: fill the gap around them) */
  function suggest(o, k){
    ctx(o); var P = o.pool.filter(function(p){ return p && !has(o.away || [], p); }), L = [], a, b, c, d;
    for(a = 0; a < P.length; a++) for(b = a + 1; b < P.length; b++) for(c = b + 1; c < P.length; c++) for(d = c + 1; d < P.length; d++){ var f = [P[a], P[b], P[c], P[d]]; if(o.keep && !o.keep.every(function(p){ return has(f, p); })) continue; var best = SPLIT.map(function(s){ var t = s.map(function(i){ return f[i]; }); return { t: t, c: cost(t, o) }; }).sort(function(x, y){ return x.c - y.c; })[0]; L.push(best); }
    L.sort(function(x, y){ return x.c - y.c; });
    return L.slice(0, k || 3).map(function(x){ var g = Math.round(Math.abs(gap(x.t, o.r))), iss = check(x.t, o), fr = [x.t.slice(0, 2), x.t.slice(2)].filter(function(m){ return !duo(o, m).length; }), l1 = o.T[o.T.length - 1], rest = x.t.filter(function(p){ return !l1 || !has(both(l1), p); }).length;
      return { t: x.t, why: [fr.length ? fr.map(function(m){ return m.map(o.nm).join(' & '); }).join(' and ') + ' never played together' : 'no new pairs left: fairest repeat', g <= 3 ? 'very even' : g < 8 ? 'fairly even' : 'a bit one-sided', rest === 4 ? 'all rested' : rest + ' of 4 rested'], red: iss.some(function(i){ return i.red; }) }; });
  }
  /* someone can't play: work out ALL the games still to come again, together, for the people who are here.
     o: { N: number of games, pool: [ids here], fixed: { gameIndex: [4 ids] } (played or on court, never changed), orig: [[ids]], G: games on other nights, season: { id: games this season } }
     Order of importance: everyone plays the same number of games, nobody 3 in a row, no partner twice, new partners first, even teams, short waits. */
  function plan(o, ms){
    var P = o.pool.slice(), id = P.slice(), n = P.length, i, j, k; if(n < 4) return null;
    for(k in o.fixed) o.fixed[k].forEach(function(p){ if(!has(id, p)) id.push(p); });
    o.G.forEach(function(g){ both(g).forEach(function(p){ if(!has(id, p)) id.push(p); }); });
    var M = id.length, ix = {}, r = rate(o.G), R = id.map(function(p){ return r[p] || 0; }), was = id.map(function(){ return 0; }), opp = [], lp = [], all = (1 << n) - 1; id.forEach(function(p, q){ ix[p] = q; });
    for(i = 0; i < M; i++){ opp.push([]); lp.push([]); for(j = 0; j < M; j++){ opp[i].push(0); lp[i].push(0); } }
    o.G.forEach(function(g){ var a = g.a.map(function(p){ return ix[p]; }), b = g.b.map(function(p){ return ix[p]; }), m = g.plan ? 5 : g.as - g.bs; [a, b].forEach(function(t){ if(t.length === 2){ was[t[0]] |= 1 << t[1]; was[t[1]] |= 1 << t[0]; lp[t[0]][t[1]] = lp[t[1]][t[0]] = Math.max(lp[t[0]][t[1]], m); } }); a.forEach(function(x){ b.forEach(function(y){ opp[x][y]++; opp[y][x]++; }); }); });
    var se = P.map(function(p){ return (o.season && o.season[p]) || 0; }), av = se.reduce(function(x, y){ return x + y; }, 0) / n, free = [], S = [], keep = [];
    for(i = 0; i < o.N; i++){ var f = o.fixed[i]; keep.push(((o.orig && o.orig[i]) || []).reduce(function(m, p){ return p in ix ? m | (1 << ix[p]) : m; }, 0)); if(f){ S.push(f.map(function(p){ return ix[p]; })); } else { free.push(i); S.push(null); } }
    if(!free.length) return null;
    var cost = function(S){
      var c = 0, tn = was.slice(), nt = [], cnt = [], last = [], run = [], op = {}, fours = [], q, g, t, m1 = 0, a, b, x, y, z; for(q = 0; q < M; q++){ nt.push(0); cnt.push(0); last.push(-1); run.push(0); }
      for(g = 0; g < S.length; g++){ t = S[g]; var fx = !!o.fixed[g], mask = 0;
        for(q = 0; q < 4; q++){ x = t[q]; mask |= 1 << x; cnt[x]++; run[x] = last[x] === g - 1 && g ? run[x] + 1 : 1; if(!fx){ if(run[x] > 2) c += 200; else if(run[x] === 2) c += 3; if(last[x] >= 0 && g - last[x] > 2) c += 6 * (g - last[x] - 2); if(last[x] < 0 && g > 3) c += 4 * (g - 3); if(!(keep[g] & (1 << x))) c += .6; } last[x] = g; }
        for(q = 0; q < 4; q += 2){ a = t[q]; b = t[q + 1]; if(!fx){ if(nt[a] & (1 << b)) c += 110; else if(tn[a] & (1 << b)) c += ((all & ~tn[a] & ~(1 << a)) && (all & ~tn[b] & ~(1 << b)) ? 60 : 8) + lp[a][b] * .5; } }
        for(q = 0; q < 4; q += 2){ a = t[q]; b = t[q + 1]; nt[a] |= 1 << b; nt[b] |= 1 << a; tn[a] |= 1 << b; tn[b] |= 1 << a; }
        for(x = 0; x < 2; x++) for(y = 2; y < 4; y++){ z = t[x] < t[y] ? t[x] * 32 + t[y] : t[y] * 32 + t[x]; if(!fx) c += (op[z] || 0) * 2 + opp[t[x]][t[y]] * .5; op[z] = (op[z] || 0) + 1; }
        if(!fx){ var d = Math.abs(R[t[0]] + R[t[1]] - R[t[2]] - R[t[3]]); c += Math.pow(d, 1.35) * .6 + (d >= 7.9 ? 60 : 0); for(z = 0, q = 0; q < fours.length; q++) if(fours[q] === mask) z++; c += z > 1 ? 80 : z * 10; }
        fours.push(mask); }
      for(q = 0; q < n; q++) c += cnt[q] * cnt[q] * 40 + cnt[q] * (se[q] - av) * .8;
      return c; };
    var rnd = function(m){ return Math.floor(Math.random() * m); }, best = null, bc = Infinity, end = Date.now() + (ms || 500), tries = 0;
    while(tries < 3 || Date.now() < end){ if(++tries > 40) break;
      var cur = S.map(function(t){ if(t) return t.slice(); var l = P.map(function(_, q){ return q; }), u = []; while(u.length < 4) u.push(l.splice(rnd(l.length), 1)[0]); return u; }), cc = cost(cur), T = 60, STEP = 6000, s;
      for(s = 0; s < STEP; s++, T = 60 * Math.pow(.008, s / STEP)){ var g = free[rnd(free.length)], w = Math.random(), h, A = cur[g], B, x, y, old;
        if(w < .5 && n > 4){ do { x = rnd(n); } while(A.indexOf(x) > -1); y = rnd(4); old = A[y]; A[y] = x; var c1 = cost(cur); if(c1 <= cc || Math.random() < Math.exp((cc - c1) / T)) cc = c1; else A[y] = old; }
        else if(w < .7){ x = rnd(2); y = 2 + rnd(2); old = A[x]; A[x] = A[y]; A[y] = old; c1 = cost(cur); if(c1 <= cc || Math.random() < Math.exp((cc - c1) / T)) cc = c1; else { old = A[x]; A[x] = A[y]; A[y] = old; } }
        else { h = free[rnd(free.length)]; if(h === g) continue; B = cur[h]; if(w < .85){ cur[g] = B; cur[h] = A; c1 = cost(cur); if(c1 <= cc || Math.random() < Math.exp((cc - c1) / T)) cc = c1; else { cur[g] = A; cur[h] = B; } }
          else { x = rnd(4); y = rnd(4); if(A.indexOf(B[y]) > -1 || B.indexOf(A[x]) > -1) continue; old = A[x]; A[x] = B[y]; B[y] = old; c1 = cost(cur); if(c1 <= cc || Math.random() < Math.exp((cc - c1) / T)) cc = c1; else { old = A[x]; A[x] = B[y]; B[y] = old; } } }
        if(cc < bc - 1e-9){ bc = cc; best = cur.map(function(t){ return t.slice(); }); } } }
    return best.map(function(t){ return t.map(function(q){ return id[q]; }); });
  }
  return { rate: rate, explain: explain, check: check, suggest: suggest, plan: plan, src: src };
})();
