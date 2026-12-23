/* RI Discover: one song = one key (title + first artist, with "(feat…)", "- Remastered", "[Official]" etc. stripped), so the same song from
   Spotify, YouTube and your own playlists is recognised as the same. Used to (1) keep duplicates out of playlists and lists and
   (2) build a "Discover" list of songs you do NOT have yet, steered by your taste (Spotify + YouTube likes, replays, skips). */
(() => {
  const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/\s+(feat|ft|featuring)\b\.?.*$/, ' ')
    .replace(/\s-\s.*?(remaster|version|edit|live|mix|radio|extended|official|audio|video|lyric|session|mono|stereo).*$/, ' ')
    .replace(/\b(official|lyrics?|audio|video|hd|hq|remastered|remaster|topic|vevo)\b/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const key = t => { const a = norm((t.artist || '').split(/,|&|\bfeat\.?|\bft\.?|\bx\b/i)[0]), n = norm(t.title); return n ? n + '|' + a : ''; };
  const dedupe = (list, seen = new Set()) => list.filter(t => { const k = key(t); if (!k) return true; if (seen.has(k)) return false; seen.add(k); return true; });
  const vidOf = t => { const m = (t.url || '').match(/[?&]v=([\w-]{11})/); return m ? m[1] : /^ytm:/.test(t.id || '') ? t.id.slice(4) : null; };
  const isMusic = t => kindOf(t) === 'music';

  S.libCache ||= { ts: 0, keys: [], seeds: [] };
  // every song you already have: local likes/playlists/history, plus Spotify + YouTube likes and playlists (cached)
  function known() {
    const k = new Set(S.libCache.keys);
    S.liked.map(tr).forEach(t => t && k.add(key(t))); S.playlists.forEach(p => p.tracks.forEach(t => k.add(key(t))));
    Object.values(S.plays).forEach(p => p.track && k.add(key(p.track))); S.history.forEach(t => k.add(key(t)));
    (S.disliked ? Object.keys(S.disliked) : []).forEach(id => { const t = S.plays[id]?.track; if (t) k.add(key(t)); });
    k.delete(''); return k;
  }
  let syncing = null;
  function syncLib(force) {
    if (syncing) return syncing;
    if (!force && Date.now() - S.libCache.ts < 12 * 3600e3 && S.libCache.keys.length) return Promise.resolve();
    syncing = (async () => {
      const all = [], liked = [];
      try { if (SP.signed_in) { const l = await invoke('spotify_tracks', { id: 'liked' }); liked.push(...l); } } catch {}
      try { if (YT.signed_in) { const l = await invoke('yt_tracks', { id: 'LM' }); liked.push(...l); } } catch {}
      all.push(...liked);
      for (const p of (SP.items || []).filter(p => p.id !== 'liked').slice(0, 12)) { try { all.push(...await invoke('spotify_tracks', { id: p.id })); } catch {} }
      for (const p of (YT.items || []).filter(p => p.id !== 'LM' && (p.kind === 'any' || p.kind === 'music')).slice(0, 8)) { try { all.push(...await invoke('yt_tracks', { id: p.id })); } catch {} }
      if (!all.length) return;
      const keys = new Set(); all.forEach(t => keys.add(key(t))); keys.delete('');
      const seen = new Set(), seeds = liked.filter(t => { const k = key(t); if (!k || seen.has(k)) return false; seen.add(k); return true; }).map(t => ({ title: t.title, artist: t.artist, url: /[?&]v=/.test(t.url || '') ? t.url : '', thumb: t.thumb || '' }));
      window.__libItems = liked.filter(t => isMusic(t)).map(t => ({ id: t.id, url: t.url, duration: t.duration }));      // for the library pass below
      S.libCache = { ts: Date.now(), keys: [...keys], seeds }; save();
    })().catch(() => {}).finally(() => { syncing = null; });
    return syncing;
  }
  // a few of your liked songs (any service) as starting points for the taste engine; resolved to YouTube Music once, then remembered
  async function libSeeds(n = 4) {
    const pool = S.libCache.seeds || []; if (!pool.length) return [];
    const pick = []; const used = new Set();
    while (pick.length < Math.min(n, pool.length)) { const i = Math.random() * pool.length | 0; if (!used.has(i)) { used.add(i); pick.push(pool[i]); } }
    const need = pick.filter(s => !s.url);
    if (need.length) { try { const r = await invoke('match_tracks', { queries: need.map(s => `${(s.artist || '').split(',')[0]} ${s.title}`.trim()), durations: need.map(() => 0) }); r.forEach((m, i) => { if (m && m.url) { need[i].url = m.url; need[i].thumb ||= m.thumb || ''; } }); save(); } catch {} }
    return pick.filter(s => /[?&]v=/.test(s.url || '')).map(s => ({ id: 'seed:' + key(s), title: s.title, artist: s.artist, url: s.url, thumb: s.thumb, source: 'ytmusic' }));
  }

  S.disc ||= { tracks: [], ts: 0 };
  let busy = null;
  function discover(force) {
    if (busy) return busy;
    if (!force && S.disc.tracks.length && Date.now() - S.disc.ts < 12 * 3600e3) return Promise.resolve(S.disc.tracks);
    busy = (async () => {
      document.body.classList.add('discBusy');
      await syncLib(false);
      const list = await RI.taste(40, null, { fresh: true });
      const fresh = dedupe(list.filter(t => isMusic(t))).slice(0, 24);
      if (fresh.length) { S.disc = { tracks: fresh.map(t => ({ id: t.id, title: t.title, artist: t.artist, duration: t.duration, thumb: t.thumb, source: t.source, url: t.url })), ts: Date.now() }; save(); }
      return S.disc.tracks;
    })().catch(() => S.disc.tracks).finally(() => { busy = null; document.body.classList.remove('discBusy'); const h = $('#home'); if (h && !h.classList.contains('hidden') && !(window.VIEW === 'library')) renderHome(); });
    return busy;
  }
  /* Listen again: a fresh pick of songs you played before, chosen every time the app opens (stays the same while you use it; the Shuffle button re-rolls).
     Likes and replays raise a song's chance, songs you skip or played in the last hours are left out. */
  let _again = null;
  function again(reroll) {
    const bad = id => S.disliked?.[id] || S.hiddenHist?.[id] && !S.liked.includes(id);
    if (!reroll && _again) return _again.filter(t => !bad(t.id));
    const old = new Set((_again || []).map(t => t.id)), now = Date.now(), recentIds = new Set(S.history.slice(0, 15).map(t => t.id));
    const cand = Object.values(S.plays).filter(p => p.track && isMusic(p.track) && p.count >= 1 && !recentIds.has(p.track.id) && !old.has(p.track.id) && !bad(p.track.id)).map(p => {
      const days = p.last ? (now - p.last) / 864e5 : 30; let w = Math.pow(Math.max(p.count, 1), .7) * (days > 2 ? 1.2 : .3);
      if (S.liked.includes(p.track.id)) w *= 1.8; if (S.skips?.[p.track.id]) w *= Math.pow(.4, S.skips[p.track.id]); return { t: p.track, w };
    });
    const out = [], per = new Map(); let pool = cand.slice();
    while (out.length < 14 && pool.length) {
      let sum = 0; pool.forEach(c => sum += c.w); let r = Math.random() * sum, i = 0; for (; i < pool.length - 1; i++) { r -= pool[i].w; if (r <= 0) break; }
      const c = pool.splice(i, 1)[0], a = (c.t.artist || '').split(',')[0].trim().toLowerCase(), n = per.get(a) || 0;
      if (n >= 2) continue; per.set(a, n + 1); out.push(c.t);
    }
    if (out.length || !_again) _again = out; return _again;
  }
  // n songs you played before (weighted like the Listen again row), none of the excluded ids; for mixing into the up-next queue
  function relisten(n, exclude) {
    const ex = exclude || new Set(), now = Date.now(), recentIds = new Set(S.history.slice(0, 15).map(t => t.id));
    const bad = id => S.disliked?.[id] || (S.hiddenHist?.[id] && !S.liked.includes(id));
    const cand = Object.values(S.plays).filter(p => p.track && isMusic(p.track) && p.count >= 1 && !ex.has(p.track.id) && !recentIds.has(p.track.id) && !bad(p.track.id)).map(p => {
      const days = p.last ? (now - p.last) / 864e5 : 30; let w = Math.pow(Math.max(p.count, 1), .7) * (days > 2 ? 1.2 : .3);
      if (S.liked.includes(p.track.id)) w *= 1.8; if (S.skips?.[p.track.id]) w *= Math.pow(.4, S.skips[p.track.id]); return { t: p.track, w };
    });
    const out = [], per = new Map(); let pool = cand.slice();
    while (out.length < n && pool.length) {
      let sum = 0; pool.forEach(c => sum += c.w); let r = Math.random() * sum, i = 0; for (; i < pool.length - 1; i++) { r -= pool[i].w; if (r <= 0) break; }
      const c = pool.splice(i, 1)[0], a = (c.t.artist || '').split(',')[0].trim().toLowerCase(), k = per.get(a) || 0;
      if (k >= 2) continue; per.set(a, k + 1); out.push(c.t);
    }
    return out;
  }
  /* Your YouTube Music history (signed-in account) joins "Recently played" and teaches the taste engine, so what you listen to there counts too. */
  // id -> YouTube Music's own verdict ("" = not music), remembered so each video is asked about once
  const mflags = (() => { try { return JSON.parse(localStorage.getItem('ri.mflags') || '{}'); } catch { return {}; } })();
  async function classify(ids) {
    const need = [...new Set(ids)].filter(v => !(v in mflags));
    for (let i = 0; i < need.length; i += 40) {
      const b = need.slice(i, i + 40);
      try { const r = await invoke('yt_music_types', { ids: b }); b.forEach((v, j) => { if (r[j] !== '?') mflags[v] = r[j]; }); } catch { break; }
    }
    try { localStorage.setItem('ri.mflags', JSON.stringify(mflags)); } catch {}
    return v => mflags[v] === undefined ? null : !!mflags[v] && !/PODCAST/.test(mflags[v]);   // true song, false video, null unknown
  }
  const vid = t => t.id.split(':')[1];
  async function importYtm(force) {
    if (!YT.signed_in) return 0;
    const last = +localStorage.getItem('ri.ytmh') || 0; if (!force && Date.now() - last < 2 * 3600e3) return 0;
    let list; try { list = await invoke('yt_tracks', { id: 'HIST' }); } catch (e) { invoke('log', { msg: 'youtube history: ' + e }).catch(() => {}); return 0; }
    // Songs go to the Music side, everything else (wrestling, talks, vlogs) stays on the Video side
    const ext = Object.values(S.plays).filter(p => p.ext && p.track).map(p => p.track);   // what an earlier import put in, sorted again now
    const isSong = await classify([...list.map(vid), ...ext.filter(t => /^ytm:/.test(t.id)).map(vid)]);
    let added = 0, moved = 0; const now = Date.now();
    for (const t of ext) {                                           // fix earlier imports that were videos filed as songs
      if (!/^ytm:/.test(t.id) || isSong(vid(t)) !== false) continue;
      const p = S.plays[t.id]; delete S.plays[t.id]; moved++;
      const v = { ...t, id: 'youtube:' + vid(t), source: 'youtube', url: 'https://www.youtube.com/watch?v=' + vid(t) }; if (!S.plays[v.id]) S.plays[v.id] = { track: v, count: 1, last: p.last, ext: 1 };
    }
    list.forEach((raw, i) => {
      const song = isSong(vid(raw)); if (song === null) return;     // unknown right now: try again next time
      const t = song ? asMusic(raw) : raw, at = now - 60000 - i * 240000, p = S.plays[t.id];
      if (p) { if (p.ext && at > (p.last || 0)) p.last = at; return; }
      S.plays[t.id] = { track: { id: t.id, title: t.title, artist: t.artist, duration: t.duration, thumb: t.thumb, source: t.source, url: t.url }, count: 1, last: at, ext: 1 }; added++;
    });
    localStorage.setItem('ri.ytmh', String(Date.now())); if (added || moved) { save(); if (!_again || _again.length < 8) again(true); renderHomeSoon(); }
    return { total: list.length, added, moved, songs: list.filter(t => isSong(vid(t))).length };
  }
  // Library pass (asked for by the user): every liked song gets its start saved on disk, slowly, in the background. The Rust worker spaces the
  // lookups out, stays inside a budget, pauses when YouTube pushes back, and always lets a click or the up-next songs go first. Songs that are
  // already done are skipped at once, so repeating the pass costs nothing.
  async function walkLibrary() {
    if (!(window.__libItems || []).length) {                         // the cached library sync does not carry the songs themselves: fetch the liked lists now
      const all = [];
      try { if (SP.signed_in) all.push(...await invoke('spotify_tracks', { id: 'liked' })); } catch {}
      try { if (YT.signed_in) all.push(...(await invoke('yt_tracks', { id: 'LM' })).map(asMusic)); } catch {}
      window.__libItems = all.filter(t => isMusic(t)).map(t => ({ id: t.id, url: t.url, duration: t.duration }));
    }
    const l = (window.__libItems || []).filter(t => t.url);
    for (let i = 0; i < l.length; i += 300) prepSubmit(l.slice(i, i + 300), 1, false, false);
    return l.length;
  }
  Object.assign(window.RI = window.RI || {}, { key, dedupe, known, libSeeds, discover, syncLib, again, importYtm, relisten, walkLibrary });
  setTimeout(walkLibrary, 50000); setInterval(walkLibrary, 3600e3);
  setTimeout(() => { importYtm(false); }, 9000); setInterval(() => importYtm(false), 30 * 60e3);
  setTimeout(() => syncLib(false).then(() => discover(false)), 5000);
})();
