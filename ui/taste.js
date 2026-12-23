/* RI taste engine: learns what you replay, like and skip, then builds an endless "For you" stream.
   Idea: your favourite songs are seeds. Each seed's YouTube Music radio is a list of similar songs. A song that shows up in
   several radios, sits near the top of them, and is by an artist you already love scores high. Songs you skip or just heard score low. */
(() => {
  const DAY = 864e5, HALF = 45 * DAY;                              // a play counts half as much after 45 days
  S.skips ||= {}; S.taste ||= { tracks: [], ts: 0 };
  const artistOf = t => (t.artist || '').split(/,|&|\bfeat\.?|\bft\.?|\bx\b/i)[0].trim().toLowerCase();
  const vidOf = t => { const m = (t.url || '').match(/[?&]v=([\w-]{11})/); return m ? m[1] : /^ytm:/.test(t.id) ? t.id.slice(4) : null; };
  const isMusic = t => kindOf(t) === 'music';

  function profile() {
    const now = Date.now(), liked = new Set(S.liked), w = new Map(), art = new Map();
    for (const [id, p] of Object.entries(S.plays)) {
      const t = p.track; if (!t || !isMusic(t)) continue;
      const age = p.last ? now - p.last : 20 * DAY;
      let x = Math.pow(Math.max(p.count, 0), .8) * Math.pow(.5, age / HALF) + (liked.has(id) ? 3 : 0) - (S.skips[id] || 0) * 1.5;
      if (x <= 0) continue; w.set(id, x); const a = artistOf(t); if (a) art.set(a, (art.get(a) || 0) + x);
    }
    S.liked.forEach(id => { const t = S.plays[id]?.track; if (t && !w.has(id) && isMusic(t)) { w.set(id, 3); const a = artistOf(t); if (a) art.set(a, (art.get(a) || 0) + 3); } });
    const maxA = Math.max(1, ...art.values()); return { w, art, maxA };
  }
  const pickWeighted = (items, wf, n) => {                           // weighted random without replacement
    const pool = items.slice(), out = [];
    while (out.length < n && pool.length) { let sum = 0; pool.forEach(x => sum += wf(x)); let r = Math.random() * sum, i = 0; for (; i < pool.length - 1; i++) { r -= wf(pool[i]); if (r <= 0) break; } out.push(pool.splice(i, 1)[0]); }
    return out;
  };
  async function build(n = 24, base = null, opt = {}) {
    const P = profile(); if (!P.w.size && !base && !(S.libCache && S.libCache.seeds.length)) return [];
    const entries = [...P.w.entries()].map(([id, x]) => ({ t: S.plays[id].track, x })).filter(e => vidOf(e.t));
    const perArtist = new Map(); let seeds = pickWeighted(entries, e => e.x, 14).filter(e => { const a = artistOf(e.t), c = perArtist.get(a) || 0; perArtist.set(a, c + 1); return c < 2; }).slice(0, 5);
    { const seen = new Set(seeds.map(x => x.t.id)), avg = seeds.length ? seeds.reduce((a, x) => a + x.x, 0) / seeds.length : 2;   // what you played most recently shows where your mood is now
      for (const t of S.history) { if (seeds.length >= 7) break; if (isMusic(t) && vidOf(t) && !seen.has(t.id) && !seeds.some(x => artistOf(x.t) === artistOf(t))) { seen.add(t.id); seeds.push({ t, x: avg }); } } }
    { const avg = seeds.length ? seeds.reduce((a, x) => a + x.x, 0) / seeds.length : 2, ls = window.RI?.libSeeds ? await window.RI.libSeeds(opt.fresh ? 5 : 3) : [];   // your Spotify / YouTube likes count as taste too
      ls.forEach(t => { if (!seeds.some(x => artistOf(x.t) === artistOf(t) && seeds.length > 5)) seeds.push({ t, x: Math.max(avg, 2) }); }); }
    if (base && vidOf(base)) seeds.unshift({ t: base, x: Math.max(2, ...seeds.map(s => s.x)) * 1.5 });
    const radios = await Promise.all(seeds.map(s => invoke('ytm_radio', { videoId: vidOf(s.t) }).then(l => ({ s, l })).catch(() => ({ s, l: [] }))));
    const known = opt.fresh && window.RI?.known ? window.RI.known() : null, keyOf = window.RI?.key || (t => t.id);
    const recent = new Set(S.history.slice(0, 30).map(t => t.id)), inQ = new Set(queue.map(t => t.id)), cand = new Map();
    for (const { s, l } of radios) l.forEach((t, r) => {
      if (!isMusic(t) || inQ.has(t.id) || (cur && t.id === cur.id)) return;
      if (known && known.has(keyOf(t))) return;                                  // Discover: only songs you do not have yet
      const c = cand.get(t.id) || { t, score: 0, seeds: 0 }; c.score += s.x / (1 + r * .08); c.seeds++; cand.set(t.id, c);
    });
    for (const c of cand.values()) {
      const a = artistOf(c.t), aff = (P.art.get(a) || 0) / P.maxA;
      c.score *= (1 + .6 * aff) * (1 + .25 * (c.seeds - 1));                    // artists you love, songs several of your favourites agree on
      if (S.skips[c.t.id]) c.score *= .2; if (recent.has(c.t.id)) c.score *= .25;
      if (!S.plays[c.t.id]) c.score *= 1.15;                                     // a little push toward new songs
    }
    let picks = pickWeighted([...cand.values()], c => c.score, n * 2).map(c => c.t);
    const fam = opt.fresh ? [] : pickWeighted(entries.filter(e => !inQ.has(e.t.id) && !recent.has(e.t.id)), e => e.x, Math.ceil(n * .25)).map(e => e.t);   // ~1 in 4 is something you already know
    const mixed = []; picks.slice(0, n - fam.length).forEach((t, i) => { mixed.push(t); if (i % 3 === 2 && fam.length) mixed.push(fam.shift()); }); mixed.push(...fam);
    const cnt = new Map(), capped = mixed.filter(t => { const a = artistOf(t), c = cnt.get(a) || 0; cnt.set(a, c + 1); return c < (opt.fresh ? 2 : 3); });   // at most 3 songs per artist (2 in Discover)
    const out = []; const rest = capped.slice();                                  // never the same artist twice in a row
    while (rest.length && out.length < n) { const last = out.length ? artistOf(out[out.length - 1]) : ''; let i = rest.findIndex(t => artistOf(t) !== last); if (i < 0) i = 0; out.push(rest.splice(i, 1)[0]); }
    return out;
  }
  let busy = null;
  async function refresh(force) {
    if (busy) return busy;
    if (!force && S.taste.tracks.length && Date.now() - S.taste.ts < 6 * 3600e3) return S.taste.tracks;
    busy = build(18).then(l => { if (l.length) { S.taste = { tracks: l.map(t => ({ id: t.id, title: t.title, artist: t.artist, duration: t.duration, thumb: t.thumb, source: t.source, url: t.url })), ts: Date.now() }; save(); const h = $('#home'); if (h && !h.classList.contains('hidden')) renderHome(); } return l; }).catch(() => []).finally(() => { busy = null; });
    return busy;
  }
  // learn: when you last played a song, and which ones you skip right away
  hooks.onBegin.push(t => { const p = S.plays[t.id]; if (p) p.last = Date.now(); });
  const _next = window.next; window.next = next = function () {
    const a = au(), t = cur;
    if (t && !isLive(t) && !rt(t).failed && a.duration > 60 && a.currentTime < 25 && !a.ended && S.plays[t.id]) { S.skips[t.id] = (S.skips[t.id] || 0) + 1 }
    return _next();
  };
  Object.assign(window.RI = window.RI || {}, { taste: (n, base, opt) => build(n, base, opt), tasteCached: () => S.taste.tracks, tasteRefresh: refresh });
  setTimeout(() => refresh(false), 6000);
})();
