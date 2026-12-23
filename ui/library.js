// RI Music Library: a record shelf (playlists as spines that open into a card), songs grouped by month,
// artist bubbles, favourite stations and a 3D coverflow. Layout idea from YesPlayMusic's shelf; code is new.
(() => {
const L = { tab: 'playlists', sort: 'recent', flow: false, sel: null, ci: 0, n: 150 };
const TABS = [['songs', 'Songs'], ['playlists', 'Playlists'], ['artists', 'Artists'], ['stations', 'Stations'], ['downloads', 'Downloads']];
const hue = s => { let h = 7; for (const c of s) h = (h * 33 + c.charCodeAt(0)) % 360; return h; };
const spineStyle = name => {   // three paper stocks, picked by name: pastel, vivid, deep
  const h = hue(name), k = h % 3;
  return k === 0 ? `--sp:hsl(${h} 55% 80%);--tx:#17171c` : k === 1 ? `--sp:hsl(${h} 62% 46%);--tx:#fff` : `--sp:hsl(${h} 48% 26%);--tx:#fff`;
};
const firstArtist = t => (t.artist || 'Unknown').split(/\s*(?:,|&| feat\.?| ft\.?| x )\s*/i)[0].trim() || 'Unknown';
const coverOf = tracks => (tracks.find(t => t.thumb) || {}).thumb || '';

/* ---------- data ---------- */
function allSongs() {
  const seen = new Map();
  const add = t => { if (t && kindOf(t) === 'music' && !seen.has(t.id)) seen.set(t.id, t); };
  S.liked.map(tr).forEach(add); Object.values(S.plays).forEach(p => add(p.track)); S.playlists.forEach(p => p.tracks.forEach(add));
  return window.RI?.dedupe ? window.RI.dedupe([...seen.values()]) : [...seen.values()];
}
const stamp = t => S.plays[t.id]?.last || 0;
function shelfItems() {
  const items = [], liked = S.liked.map(tr).filter(t => t && kindOf(t) === 'music');
  if (liked.length) items.push({ key: 'liked', name: 'Liked songs', sub: liked.length + ' songs', tracks: liked, cover: coverOf(liked), rank: 1e9 });
  S.playlists.forEach((p, i) => { if (p.tracks.length && plKind(p) !== 'music') return; items.push({ key: 'pl' + i, name: p.name, sub: p.tracks.length + ' songs', tracks: p.tracks, cover: coverOf(p.tracks), rank: i }); });
  const svc = (arr, pre, cmd, extra) => (arr || []).forEach((p, i) => items.push({ key: pre + p.id, name: p.name, sub: p.count ? p.count + ' songs' : 'Playlist', cover: p.image || '', load: { cmd, id: p.id, extra, pre }, rank: 5e8 - i }));
  svc(SP.items, 'sp:', 'spotify_tracks'); svc(SCL.items, 'sc:', 'sc_tracks'); svc(YT.items.filter(p => p.kind === 'any' || p.kind === 'music'), 'yt:', 'yt_tracks');
  for (const k of Object.keys(EXT)) svc(EXT[k].items, 'ex' + k + ':', 'srv_tracks', { kind: k });
  items.sort(L.sort === 'az' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => b.rank - a.rank);
  return items;
}
async function tracksOf(it) {
  if (it.tracks) return it.tracks;
  toast(`Loading ${it.name}…`, 40000);
  let list = await invoke(it.load.cmd, { id: it.load.id, ...(it.load.extra || {}) });
  if (it.load.pre === 'yt:') list = list.map(asMusic);
  it.tracks = list; it.sub = list.length + ' songs'; if (!it.cover) it.cover = coverOf(list); toast(`${list.length} songs`); return list;
}

/* ---------- page ---------- */
function render() {
  const songs = allSongs(), items = shelfItems(), artists = artistMap(songs), stations = S.liked.map(tr).filter(isLive);
  const dls = (window.DLX ? DLX.items : []).filter(d => d.state === 'done').map(d => ({ id: d.id, title: d.title, artist: d.artist, thumb: d.thumb, duration: 0, source: 'local', url: 'direct:file:' + d.path }));
  const counts = { songs: songs.length, playlists: items.length, artists: artists.length, stations: stations.length, downloads: dls.length };
  const h = $('#home');
  h.innerHTML = `<div class="lib">
    <div class="lib-h"><div class="lib-tabs">${TABS.map(([k, n]) => `<button data-tab="${k}" class="${L.tab === k ? 'on' : ''}">${n}<sup>${counts[k].toLocaleString()}</sup></button>`).join('')}</div>
      <div class="lib-tools">${L.tab === 'playlists' ? `<button class="lt ${L.flow ? 'on' : ''}" id="libFlow" title="3D coverflow">${IC('<path d="M3 7l4 2v6l-4 2zM21 7l-4 2v6l4 2z"/><rect x="8" y="5" width="8" height="14" rx="1.5"/>')}</button>` : ''}
      ${L.tab !== 'stations' && L.tab !== 'downloads' ? `<div class="lib-sort"><button data-sort="az" class="${L.sort === 'az' ? 'on' : ''}">Title A–Z</button><button data-sort="recent" class="${L.sort === 'recent' ? 'on' : ''}">${L.tab === 'songs' ? 'Recently played' : 'Newest first'}</button></div>` : ''}</div></div>
    <div class="lib-body" id="libBody"></div></div>`;
  h.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { L.tab = b.dataset.tab; render(); });
  h.querySelectorAll('[data-sort]').forEach(b => b.onclick = () => { L.sort = b.dataset.sort; render(); });
  $('#libFlow')?.addEventListener('click', () => { L.flow = !L.flow; render(); });
  const body = $('#libBody');
  if (L.tab === 'songs') songsView(body, songs); else if (L.tab === 'playlists') (L.flow ? flowView : shelfView)(body, items);
  else if (L.tab === 'artists') artistsView(body, artists); else if (L.tab === 'stations') stationsView(body, stations); else downloadsView(body, dls);
  $('#results').classList.add('hidden'); h.classList.remove('hidden');
}

/* ---------- songs: grouped by month ---------- */
function songsView(body, songs) {
  if (!songs.length) { body.innerHTML = '<div class="empty">No songs yet. Play something and it lands here.</div>'; return; }
  const list = songs.slice().sort(L.sort === 'az' ? (a, b) => a.title.localeCompare(b.title) : (a, b) => stamp(b) - stamp(a));
  ctxLists.lib_songs = list;
  const draw = () => {
    const shown = list.slice(0, L.n);
    body.innerHTML = trackRows(shown, 'lib_songs') + (list.length > L.n ? `<button class="btn ghost" id="libMore">Show ${Math.min(300, list.length - L.n)} more</button>` : '');
    bindRows(body);
    if (L.sort !== 'az') {
      let prev = '';
      body.querySelectorAll('.tr').forEach((row, i) => {
        const ts = stamp(shown[i]), g = ts ? new Date(ts).toLocaleDateString('en', { month: 'long', year: 'numeric' }) : 'Earlier';
        if (g !== prev) { prev = g; row.insertAdjacentHTML('beforebegin', `<h3 class="lib-month">${g}</h3>`); }
      });
    }
    $('#libMore')?.addEventListener('click', () => { L.n += 300; draw(); });
  };
  draw();
}

/* ---------- playlists: the record shelf ---------- */
function shelfView(body, items) {
  if (!items.length) { body.innerHTML = '<div class="empty">No playlists yet. Like songs, import a playlist or connect Spotify / YouTube in Settings.</div>'; return; }
  if (!items.some(i => i.key === L.sel)) L.sel = items[0].key;
  body.innerHTML = `<div class="shelf" id="shelf">${items.map(it => `<div class="spine ${it.key === L.sel ? 'sel' : ''}" data-k="${esc(it.key)}" style="${spineStyle(it.name)}">
      <div class="spine-v"><b>${esc(it.name)}</b><small>${esc(it.sub)}</small></div>${it.cover ? `<img class="spine-img" src="${esc(it.cover)}" alt="" onerror="this.remove()">` : ''}
      <div class="spine-card"><div class="spine-t" ${it.cover ? bg(it.cover) : ''}>${it.cover ? '' : '<span>♪</span>'}</div><h3>${esc(it.name)}</h3><p>${esc(it.sub)}</p>
        <div class="spine-b"><button class="sp-play" title="Play">${I.play}</button><button class="sp-more" title="Open the list">${I.more}</button></div></div></div>`).join('')}</div>`;
  const centre = (el, soft) => { if (!el) return; const a = el.getBoundingClientRect(), b = shelf.getBoundingClientRect(); shelf.scrollBy({ left: a.left + a.width / 2 - b.left - b.width / 2, behavior: soft ? 'smooth' : 'auto' }); };
  const shelf = $('#shelf'), find = k => items.find(i => i.key === k);
  shelf.onclick = async e => {
    const sp = e.target.closest('.spine'); if (!sp) return; const it = find(sp.dataset.k);
    if (!sp.classList.contains('sel')) { shelf.querySelectorAll('.spine').forEach(x => x.classList.toggle('sel', x === sp)); L.sel = it.key; setTimeout(() => centre(sp, true), 60); return; }
    try {
      if (e.target.closest('.sp-play')) { const t = await tracksOf(it); if (t.length) playList(t, 0); else toast('That list is empty'); }
      else if (e.target.closest('.sp-more')) { const t = await tracksOf(it); openList(it.name, t, 'lib:' + it.key, it.key.startsWith('pl') ? +it.key.slice(2) : undefined); }
    } catch (err) { toast(String(err), 7000); }
  };
  centre(shelf.querySelector('.spine.sel'));
}

/* ---------- playlists: 3D coverflow ---------- */
function flowView(body, items) {
  if (!items.length) { body.innerHTML = '<div class="empty">No playlists yet.</div>'; return; }
  let ci = Math.max(0, items.findIndex(i => i.key === L.sel)); L.ci = ci;
  body.innerHTML = `<div class="flow" id="flow" tabindex="0"><div class="flow-stage">${items.map((it, i) => `<div class="flow-i" data-i="${i}"><div class="flow-c" ${it.cover ? bg(it.cover) : `style="${spineStyle(it.name)};background:var(--sp)"`}>${it.cover ? '' : '<span>♪</span>'}</div></div>`).join('')}</div>
    <div class="flow-cap"><h3 id="fcT"></h3><p id="fcS"></p><div class="spine-b"><button class="sp-play" id="fcPlay" title="Play">${I.play}</button><button class="sp-more" id="fcMore" title="Open the list">${I.more}</button></div></div></div>`;
  const els = [...body.querySelectorAll('.flow-i')];
  const lay = () => {
    els.forEach((el, i) => {
      const o = i - ci, a = Math.abs(o), s = Math.sign(o);
      if (a > 7) { el.style.opacity = 0; el.style.pointerEvents = 'none'; return; }
      el.style.pointerEvents = ''; el.style.opacity = 1; el.style.zIndex = 20 - a;
      el.style.transform = o === 0 ? 'translateX(-50%) translateZ(150px)' : `translateX(calc(-50% + ${s * (150 + a * 62)}px)) translateZ(${-a * 50}px) rotateY(${-s * 58}deg)`;
    });
    const it = items[ci]; L.sel = it.key; $('#fcT').textContent = it.name; $('#fcS').textContent = it.sub;
  };
  lay();
  const go = d => { ci = Math.max(0, Math.min(items.length - 1, ci + d)); lay(); };
  const flow = $('#flow');
  flow.onclick = async e => {
    const el = e.target.closest('.flow-i');
    if (el) { const i = +el.dataset.i; if (i !== ci) { ci = i; lay(); return; } }
    try {
      if (el || e.target.closest('#fcPlay')) { const t = await tracksOf(items[ci]); if (t.length) playList(t, 0); }
      else if (e.target.closest('#fcMore')) { const t = await tracksOf(items[ci]); openList(items[ci].name, t, 'lib:' + items[ci].key, items[ci].key.startsWith('pl') ? +items[ci].key.slice(2) : undefined); }
    } catch (err) { toast(String(err), 7000); }
  };
  let wt = 0; flow.onwheel = e => { e.preventDefault(); if (Date.now() - wt < 90) return; wt = Date.now(); go(Math.sign(e.deltaY || e.deltaX)); };
  flow.onkeydown = e => { if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); go(1); } if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); go(-1); } };
  flow.focus({ preventScroll: true });
}

/* ---------- artists ---------- */
function artistMap(songs) {
  const m = new Map();
  for (const t of songs) { const a = firstArtist(t); (m.get(a) || m.set(a, []).get(a)).push(t); }
  const arr = [...m.entries()].map(([name, tracks]) => ({ name, tracks, cover: coverOf(tracks) }));
  arr.sort(L.sort === 'az' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => b.tracks.length - a.tracks.length);
  return arr;
}
function artistsView(body, artists) {
  if (!artists.length) { body.innerHTML = '<div class="empty">No artists yet.</div>'; return; }
  const shown = artists.slice(0, 150);
  body.innerHTML = `<div class="bubbles">${shown.map((a, i) => `<div class="art-b rise" style="--i:${Math.min(i, 16)}" data-i="${i}"><div class="bub" ${a.cover ? bg(a.cover) : ''}>${a.cover ? '' : '<span>' + esc(a.name[0] || '?') + '</span>'}</div><b>${esc(a.name)}</b><small>${a.tracks.length} song${a.tracks.length > 1 ? 's' : ''}</small></div>`).join('')}</div>`;
  body.querySelectorAll('.art-b').forEach(el => el.onclick = () => { const a = shown[+el.dataset.i]; openList(a.name, a.tracks, 'artist:' + a.name); });
}

/* ---------- downloads (offline) ---------- */
function downloadsView(body, dls) {
  const running = (window.DLX ? DLX.items : []).filter(d => d.state === 'running').length, failed = (window.DLX ? DLX.items : []).filter(d => d.state === 'error');
  if (!dls.length && !running && !failed.length) { body.innerHTML = '<div class="empty">Nothing downloaded yet. Use ⋯ on a song → Download for offline, or the ⇩ button in Now Playing. Downloaded songs play with no internet.</div>'; return; }
  ctxLists.lib_dl = dls;
  body.innerHTML = (running ? `<div class="sub" style="margin:10px 4px">Downloading ${running} song${running > 1 ? 's' : ''}…</div>` : '') + (dls.length ? trackRows(dls, 'lib_dl') : '')
    + (failed.length ? `<div class="sub" style="margin:16px 4px 4px">Failed</div>` + failed.map(d => `<div class="it" data-retry="${esc(d.id)}" style="padding:8px 4px;cursor:pointer;color:var(--fg2)">${esc(d.title)} · ${esc(d.err || 'error')} <b style="color:var(--accent)">retry</b></div>`).join('') : '');
  bindRows(body);
  body.querySelectorAll('.tr').forEach((row, i) => { const src = row.querySelector('.src'); if (src) src.textContent = 'offline'; });
  body.querySelectorAll('[data-retry]').forEach(el => el.onclick = () => { const d = DLX.get(el.dataset.retry); if (d) DLX.start({ id: d.id, title: d.title, artist: d.artist, thumb: d.thumb, url: d.url }); });
}
const refreshIfDl = () => { if (L.tab === 'downloads' && window.VIEW === 'library' && MODE() === 'music') render(); };

/* ---------- stations ---------- */
function stationsView(body, st) {
  if (!st.length) { body.innerHTML = '<div class="empty">Heart a radio station in Radio mode and it shows up here.</div>'; return; }
  ctxLists.lib_st = st;
  body.innerHTML = `<div class="row wrap">${st.map((t, i) => `<div class="card rise ${cur && cur.id === t.id ? 'now' : ''}" style="--i:${Math.min(i, 14)}" data-l="lib_st" data-i="${i}"><div class="cv" ${t.thumb ? bg(t.thumb) : ''}><span class="hole"></span></div><div class="n">${esc(t.title)}</div><div class="s">${esc(t.artist)}</div></div>`).join('')}</div>`;
  body.querySelectorAll('.card[data-l]').forEach(c => c.onclick = () => playList(ctxLists.lib_st, +c.dataset.i));
}

window.LIB = { render, state: L, refreshIfDl };
})();
