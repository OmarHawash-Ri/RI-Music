// RI Music front end: one screen, no tabs.
const T = window.__TAURI__;
const invoke = T ? T.core.invoke : async () => { throw new Error('Run inside RI Music'); };
const $ = s => document.querySelector(s);

const hooks = { beforePlay: [], onBegin: [], onState: [], onTime: [] };
const players = [new Audio(), new Audio()];
players.forEach(p => { p.preload = 'auto'; p.preservesPitch = true; });
let ap = 0; const au = () => players[ap];

let S = { history: [], plays: {}, playlists: [], liked: [], vol: 80, fx: { cross: 0, sb: true, speed: 1 } };
let queue = [], qi = -1, cur = null, shuffle = false, repeat = false;
let lyr = [], lyrSynced = false, lyrIdx = -1, segs = [], fading = false, fadeT = null, sleepT = null;
let SPD = { on: false, bad: new Set() };   // Spotify direct streaming (Premium, via librespot): songs come from Spotify itself, no YouTube lookup
let SP = { signed_in: false, items: [] }, YT = { signed_in: false, items: [] }, SCL = { signed_in: false, items: [] };
const EXT = { local: { items: [] }, subsonic: { items: [] }, jellyfin: { items: [] }, plex: { items: [] } };
const EXLABEL = { local: 'Local files', subsonic: 'Navidrome', jellyfin: 'Jellyfin', plex: 'Plex' };
const MODE = () => S.mode || 'music';
// slider 0-100 -> element volume; the natural curve gives finer steps when quiet, like ears hear it
const VOL = (v = S.vol) => { const x = v / 100; return S.fx?.curve ? x * x : x; };
const kindOf = t => t.source === 'radio' ? 'radio' : t.source === 'youtube' ? 'video' : 'music';
const isLive = t => !!t && t.source === 'radio';
const finiteDur = a => a.duration > 0 && isFinite(a.duration);
const inMode = t => kindOf(t) === MODE();
const plKind = p => p.mode || (p.tracks.filter(t => kindOf(t) === 'music').length >= p.tracks.length / 2 ? 'music' : 'video');
function asMusic(t) { if (t.source !== 'youtube') return t; const v = t.id.split(':')[1]; return { ...t, id: 'ytm:' + v, source: 'ytmusic', url: 'https://music.youtube.com/watch?v=' + v }; }

/* ---------- one icon set for the whole app (Lucide-style strokes) ---------- */
const IC = (inner, fill) => `<svg viewBox="0 0 24 24" fill="${fill ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
const I = {
  play: IC('<polygon points="6 3 20 12 6 21 6 3"/>', true),
  pause: IC('<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>', true),
  prev: IC('<polygon points="19 20 9 12 19 4 19 20"/><line x1="5" x2="5" y1="19" y2="5"/>', true),
  next: IC('<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/>', true),
  shuffle: IC('<path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/><path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/><path d="m18 14 4 4-4 4"/>'),
  repeat: IC('<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>'),
  heart: on => IC('<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>', on),
  more: IC('<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>'),
  queue: IC('<path d="M21 15V6"/><path d="M18.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"/><path d="M12 12H3"/><path d="M16 6H3"/><path d="M12 18H3"/>'),
  lyrics: IC('<path d="M14 14a2 2 0 0 0 2-2V8h-2"/><path d="M8 14a2 2 0 0 0 2-2V8H8"/><path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/>'),
  infinity: IC('<path d="M6 16c5 0 7-8 12-8a4 4 0 0 1 0 8c-5 0-7-8-12-8a4 4 0 1 0 0 8"/>'),
  volLow: IC('<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/>'),
  volHigh: IC('<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.364 18.364a9 9 0 0 0 0-12.728"/>'),
  close: IC('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'),
  mini: IC('<path d="M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10c0 1.1.9 2 2 2h4"/><rect width="10" height="7" x="12" y="13" rx="2"/>'),
  expand: IC('<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>'),
  shrink: IC('<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>'),
  video: IC('<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>'),
};
const paintIcons = () => document.querySelectorAll('[data-ic]').forEach(el => { const k = el.dataset.ic; el.innerHTML = typeof I[k] === 'function' ? I[k](false) : I[k]; });
const setHeart = (el, on) => { el.innerHTML = I.heart(on); el.classList.toggle('on', on); };
paintIcons(); setHeart($('#likeBtn'), false);

/* ---------- Music / Video mode ---------- */
function paintMode() {
  const m = MODE(); document.body.dataset.mode = m;
  document.querySelectorAll('#modeSeg button').forEach(b => b.classList.toggle('on', b.dataset.m === m));
  $('#q').placeholder = m === 'music' ? 'Search songs, artists…' : m === 'radio' ? 'Search stations, genres, cities…' : 'Search videos…';
  window.SHELL?.paint?.();
}
function setMode(m) {
  S.mode = m; save(); paintMode(); window.RI?.onMode?.(m);
  const q = $('#q').value.trim(); q ? doSearch(q) : renderHome();
}
$('#modeSeg').onclick = e => { const b = e.target.closest('button'); if (b && b.dataset.m !== MODE()) setMode(b.dataset.m); };

/* ---------- storage ---------- */
// Notes about a song that only matter while the app runs (retries, errors). They used to sit on the song itself and got saved with the library,
// so a song that failed once was treated as 'already retried' for good.
const RT = new Map(); const rt = t => { let r = RT.get(t.id); if (!r) RT.set(t.id, r = {}); return r; };
let saveT;
const save = () => { clearTimeout(saveT); saveT = setTimeout(() => { const run = () => invoke('save_state', { data: JSON.stringify(S) }).catch(() => {}); window.requestIdleCallback ? requestIdleCallback(run, { timeout: 4000 }) : run(); }, 1500); };
async function load() {
  try { const d = JSON.parse(await invoke('load_state')); Object.assign(S, d); S.fx = Object.assign({ cross: 0, sb: true, speed: 1 }, d.fx);
    const old = ['_wd', '_retried', '_abortRetry', '_errN', '_failed', '_errs'], cl = t => { if (t) for (const k of old) delete t[k]; };
    (S.playlists || []).forEach(p => p.tracks?.forEach(cl)); Object.values(S.plays || {}).forEach(p => cl(p.track)); (S.history || []).forEach(cl); } catch {}
  $('#vol').value = S.vol; fill($('#vol')); players.forEach(p => p.volume = VOL());
  document.body.classList.add('paused');
  paintMode(); renderHome();
  window.RI?.init?.();
  try { const st = await invoke('spotify_status'); SP.signed_in = st.signed_in; SP.cid = st.client_id; $('.sdot').classList.toggle('on', st.signed_in); if (st.signed_in) refreshSpotify(); } catch {}
}

/* ---------- helpers ---------- */
const esc = s => (s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = s => { s = Math.max(0, s | 0); return (s / 60 | 0) + ':' + String(s % 60).padStart(2, '0'); };
const fill = el => el.style.setProperty('--p', (el.value - el.min) / (el.max - el.min) * 100 + '%');
const clean = s => (s || '').replace(/\s*[\(\[][^\)\]]*(official|video|audio|lyric|visuali[sz]er|hd|hq|4k|remaster)[^\)\]]*[\)\]]/gi, '').replace(/\s*\|.*$/, '').trim();
function toast(m, ms = 2400) { const t = $('#toast'); t.textContent = m; t.classList.remove('hidden'); t.style.animation = 'none'; t.offsetWidth; t.style.animation = ''; clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), ms); }
const tr = id => S.plays[id]?.track;
const bgt = u => bg(u || 'ri.png');
const bg = u => u ? `style="background-image:url('${esc(u)}')"` : '';
function pop(html, x, y) { const p = $('#pop'); p.innerHTML = html; p.classList.remove('hidden'); p.style.left = Math.max(10, Math.min(x, innerWidth - p.offsetWidth - 12)) + 'px'; p.style.top = Math.max(10, Math.min(y, innerHeight - p.offsetHeight - 12)) + 'px'; return p; }
const unpop = () => $('#pop').classList.add('hidden');
const below = el => { const b = el.getBoundingClientRect(); return [b.right - 300, b.bottom + 8]; };
document.addEventListener('mousedown', e => { if (!e.target.closest('#pop') && !e.target.closest('[data-pop]')) unpop(); });

/* ---------- colour from artwork -> aurora ---------- */
const hue2 = h => `hsl(${h | 0} 85% 58%)`;
function setAurora(h1, h2, h3) { const r = document.documentElement.style; r.setProperty('--c1', hue2(h1)); r.setProperty('--c2', hue2(h2)); r.setProperty('--c3', hue2(h3)); }
function hashHue(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
function paletteFrom(url, fallbackKey) {
  if (window.RI?.fixed?.()) return;
  const fb = () => { const h = hashHue(fallbackKey || 'ri'); setAurora(h, h + 70, h + 150); };
  if (!url) return fb();
  const im = new Image(); im.crossOrigin = 'anonymous';
  im.onload = () => {
    try {
      const c = document.createElement('canvas'); c.width = c.height = 20; const x = c.getContext('2d'); x.drawImage(im, 0, 0, 20, 20);
      const d = x.getImageData(0, 0, 20, 20).data, bins = new Array(12).fill(0);
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), df = mx - mn;
        if (df < .12 || mx < .2) continue;
        let h = mx === r ? ((g - b) / df) % 6 : mx === g ? (b - r) / df + 2 : (r - g) / df + 4; h = (h * 60 + 360) % 360;
        bins[(h / 30) | 0] += df * mx;
      }
      const order = bins.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]);
      if (!order[0][0]) return fb();
      const pick = []; for (const [v, i] of order) { if (v > 0 && pick.every(p => Math.min(Math.abs(p - i), 12 - Math.abs(p - i)) >= 2)) pick.push(i); if (pick.length === 3) break; }
      const h0 = pick[0] * 30 + 15; while (pick.length < 3) pick.push(((h0 + pick.length * 80) % 360 / 30) | 0);
      setAurora(pick[0] * 30 + 15, pick[1] * 30 + 15, pick[2] * 30 + 15);
    } catch { fb(); }
  };
  im.onerror = fb; im.src = url;
}

/* ---------- views ---------- */
let ctxLists = {};
const eqBars = '<div class="eq"><b></b><b></b><b></b></div>';
function trackRows(list, ctx) {
  return `<div class="tracks">${list.map((t, i) => `
    <div class="tr rise ${cur && cur.id === t.id ? 'on' : ''}" style="--i:${Math.min(i, 14)}" data-i="${i}" data-ctx="${ctx}">
      <div class="im"><img loading="lazy" src="${esc(t.thumb || 'ri.png')}" onerror="this.src='ri.png'">${eqBars}</div>
      <div style="min-width:0"><div class="tt">${esc(t.title)}</div><div class="aa">${esc(t.artist)}<span class="src">${t.source}</span>${ctx === 'hist' && S.plays[t.id]?.last ? `<span class="ago">${ago(S.plays[t.id].last)}</span>` : ''}</div></div>
      <div class="d">${t.duration ? fmt(t.duration) : ''}</div>
      <button class="more" title="More">⋯</button>
    </div>`).join('')}</div>`;
}
function bindRows(root) {
  root.querySelectorAll('.tr').forEach(r => {
    const list = ctxLists[r.dataset.ctx], i = +r.dataset.i;
    r._t = list && list[i]; if (r._t && r.dataset.ctx !== 'hist') peekIO.observe(r);
    r.onclick = e => { if (e.target.closest('.more')) return; playList(list, i); };
    r.querySelector('.more').onclick = e => { e.stopPropagation(); trackMenu(list[i], e.clientX, e.clientY, { key: r.dataset.ctx }); };
    r.oncontextmenu = e => { e.preventDefault(); e.stopPropagation(); trackMenu(list[i], e.clientX, e.clientY, { key: r.dataset.ctx }); };
  });
}
const thumbs = (arr, n = 4) => { const a = arr.filter(t => t.thumb).slice(0, n); return (a.length ? a : arr.slice(0, 1)).map(t => `<div ${bgt(t.thumb)}></div>`).join(''); };
const vidCard = (t, i, l, sub, anim = i) => `<div class="card vid rise ${cur && cur.id === t.id ? 'now' : ''}" style="--i:${anim}" data-l="${l}" data-i="${i}"><div class="vth" ${bgt(t.thumb)}>${t.duration ? `<span class="dur">${fmt(t.duration)}</span>` : ''}</div><div class="n">${esc(t.title)}</div><div class="s">${esc(sub ?? t.artist)}</div></div>`;
const discCard = (t, i, l, sub, anim = i) => `<div class="card rise ${cur && cur.id === t.id ? 'now' : ''}" style="--i:${anim}" data-l="${l}" data-i="${i}"><div class="cv" ${bgt(t.thumb)}><span class="hole"></span></div><div class="n">${esc(t.title)}</div><div class="s">${esc(sub ?? t.artist)}</div></div>`;

const ago = ms => { if (!ms) return ''; const m = (Date.now() - ms) / 60000; return m < 1 ? 'just now' : m < 60 ? Math.round(m) + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : m < 2880 ? 'yesterday' : Math.round(m / 1440) + ' days ago'; };
// everything you played, newest first: songs played here plus what was imported from your YouTube Music history (one entry per song)
function recentList() {
  const seen = new Set(), all = []; let i = 0;
  for (const t of S.history) { if (!t || seen.has(t.id)) continue; seen.add(t.id); all.push([t, S.plays[t.id]?.last || Date.now() - (++i) * 6e4]); }
  for (const p of Object.values(S.plays)) { const t = p.track; if (t && p.last && !seen.has(t.id) && p.ext) { seen.add(t.id); all.push([t, p.last]); } }
  return all.sort((a, b) => b[1] - a[1]).map(x => x[0]).filter(t => !S.hiddenHist?.[t.id]);
}
window.recentList = recentList;
function removeTrack(t, how, ctx) {
  const id = t.id;
  if (how === 'pl') { const pl = S.playlists[ctx.plIdx]; if (pl) pl.tracks = pl.tracks.filter(x => x.id !== id); }
  if (how === 'liked') { S.liked = S.liked.filter(x => x !== id); }
  if (how === 'hist') { S.history = S.history.filter(x => x.id !== id); (S.hiddenHist ||= {})[id] = 1; }
  if (how === 'all') { S.liked = S.liked.filter(x => x !== id); S.playlists.forEach(p => p.tracks = p.tracks.filter(x => x.id !== id)); S.history = S.history.filter(x => x.id !== id); (S.hiddenHist ||= {})[id] = 1; delete S.plays[id]; if (S.taste) S.taste.tracks = S.taste.tracks.filter(x => x.id !== id); if (S.disc) S.disc.tracks = S.disc.tracks.filter(x => x.id !== id); }
  save(); if (ctx?.key && ctxLists[ctx.key]) ctxLists[ctx.key] = ctxLists[ctx.key].filter(x => x.id !== id);
  const res = $('#results'); if (!res.classList.contains('hidden')) { const row = [...res.querySelectorAll('.tr')].find(r => r.querySelector('.tt')?.textContent === t.title); if (row) row.remove(); }
  renderHomeSoon(); toast(how === 'all' ? `Deleted "${t.title}" from your library` : how === 'hist' ? 'Removed from recently played' : how === 'liked' ? 'Removed from liked' : 'Removed from playlist');
}
let rhT = 0; const renderHomeSoon = () => { clearTimeout(rhT); rhT = setTimeout(() => { if (!$('#home').classList.contains('hidden')) renderHome(); }, 60); };
function openHistory() { const list = recentList().filter(inMode).slice(0, 300); openList('Recently played', list, 'hist'); }

function renderHome() {
  window.SHELL?.paint?.();
  if (MODE() === 'radio' && window.RADIO) return RADIO.home();
  if (MODE() === 'music' && window.VIEW === 'library' && window.LIB) return LIB.render();
  const m = MODE(), music = m === 'music';
  const recent = recentList().filter(inMode).slice(0, 20);
  const again = music ? (window.RI?.again?.() || []) : [];
  const top = Object.values(S.plays).filter(p => p.count > 1 && inMode(p.track)).sort((a, b) => b.count - a.count).slice(0, 20).map(p => p.track);
  const liked = S.liked.map(tr).filter(t => t && inMode(t));
  const pls = S.playlists.map((p, i) => [p, i]).filter(([p]) => !p.tracks.length || plKind(p) === m);
  const h = new Date().getHours();
  const hello = h < 5 ? 'Late night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  const jump = recent.length ? [] : liked.slice().sort(() => Math.random() - .5).slice(0, 14);
  const disc = music ? (S.disc?.tracks || []).filter(t => !S.history.slice(0, 2).some(h => h.id === t.id)).slice(0, 20) : [];
  const mine = music ? (window.RI?.tasteCached?.() || []).filter(t => !S.history.slice(0, 3).some(h => h.id === t.id)).slice(0, 14) : [];
  ctxLists = { recent, top, liked, jump, mine, disc, again };
  setTimeout(() => warm([...recent.slice(0, 5), ...disc.slice(0, 4), ...mine.slice(0, 4), ...top.slice(0, 4), ...jump.slice(0, 3)], 16), 1200);
  const svc = (items, attr, title, sub) => items.length ? `<h2>${title} <small>${sub}</small></h2><div class="row">${items.map(p => `<div class="card pl sp ${music ? '' : 'vid'} rise" style="--i:${p._i}" ${attr}="${esc(p.id)}" data-i="${p._i}"><div class="${music ? 'cv' : 'vth'}" ${bg(p.image)}>${p.image ? '' : '<div style="display:grid;place-items:center;font-size:40px;grid-column:span 2;grid-row:span 2">♪</div>'}</div><div class="n">${esc(p.name)}</div><div class="s">${p.count ? p.count + ' songs' : 'tap to open'}</div></div>`).join('')}</div>` : '';
  const sub = (arr, ok) => arr.map((p, i) => ({ ...p, _i: i })).filter(ok);
  let html = `<h1 class="rise">${hello}</h1><div class="sub rise" style="--i:1">${music ? 'Everything you play, replay and love. No ads, ever.' : 'Watch YouTube without ads. Clean, in your own player.'}</div>`;
  const feat = music ? (cur && inMode(cur) ? cur : recent[0]) : null;
  if (feat) html += `<div class="feat rise" style="--i:2;background-image:url('${esc(feat.thumb || 'ri.png')}')" data-feat="1"><div><small>${cur && cur.id === feat.id ? 'Now playing' : 'Continue listening'}</small><b>${esc(feat.title)}</b><span>${esc(feat.artist)}</span><i class="go2">${cur && cur.id === feat.id ? 'Open player' : '▶ Play'}</i></div></div>`;
  if (again.length) html += `<h2 class="rise disc-h" style="--i:2">Listen again <small>songs you played before, picked fresh each time you open RI</small><button class="discbtn" id="againRef" title="Pick different songs">↻ Shuffle</button></h2><div class="row">${again.map((t, i) => discCard(t, i, 'again', S.plays[t.id]?.last ? ago(S.plays[t.id].last) + ' · ' + t.artist : undefined, i + 3)).join('')}</div>`;
  if (recent.length) html += `<h2 class="rise disc-h" style="--i:2">${music ? 'Recently played' : 'Recently watched'}<button class="discbtn" id="seeHist">See all ›</button></h2><div class="row">${recent.map((t, i) => (music ? discCard : vidCard)(t, i, 'recent', S.plays[t.id]?.last ? ago(S.plays[t.id].last) + ' · ' + t.artist : undefined, i + 3)).join('')}</div>`;
  if (jump.length) html += `<h2 class="rise" style="--i:2">Jump back in <small>from your liked songs</small></h2><div class="row">${jump.map((t, i) => discCard(t, i, 'jump', undefined, i + 3)).join('')}</div>`;
  if (top.length) html += `<h2>${music ? 'On repeat' : 'Watched most'} <small>your most replayed</small></h2><div class="row">${top.map((t, i) => (music ? discCard : vidCard)(t, i, 'top', `${S.plays[t.id].count} plays · ${t.artist}`)).join('')}</div>`;
  if (music) html += `<h2 class="rise disc-h" style="--i:2">Discover <small>new songs picked from your taste, none you already have</small><button class="discbtn" id="discRef" title="Find new songs">↻ Refresh</button>${disc.length ? '<button class="discbtn" id="discSave" title="Save as a playlist">＋ Save</button>' : ''}</h2>${disc.length ? `<div class="row">${disc.map((t, i) => discCard(t, i, 'disc', undefined, i + 3)).join('')}</div>` : `<div class="empty">${S.libCache?.seeds?.length || Object.keys(S.plays).length ? 'Finding songs you will like…' : 'Play or like a few songs and I will start suggesting new ones.'}</div>`}`;
  if (mine.length) html += `<h2 class="rise" style="--i:2">Made for you <small>from what you replay &amp; like</small></h2><div class="row">${mine.map((t, i) => discCard(t, i, 'mine', undefined, i + 3)).join('')}</div>`;
  html += `<h2>Playlists</h2><div class="row">
    ${liked.length ? `<div class="card pl ${music ? '' : 'vid'} rise" data-pl="liked"><div class="${music ? 'cv' : 'vth'}">${thumbs(liked)}</div><div class="n">${music ? 'Liked songs' : 'Liked videos'}</div><div class="s">${liked.length} ${music ? 'songs' : 'videos'}</div></div>` : ''}
    ${pls.map(([p, i]) => `<div class="card pl ${music ? '' : 'vid'} rise" style="--i:${i + 1}" data-pl="${i}"><div class="${music ? 'cv' : 'vth'}">${thumbs(p.tracks)}</div><div class="n">${esc(p.name)}</div><div class="s">${p.tracks.length} ${music ? 'songs' : 'videos'}</div></div>`).join('')}
    <div class="card pl new rise" data-pl="new"><div class="cv">＋</div><div class="n">New playlist</div></div></div>`;
  if (music) html += svc(sub(SP.items, () => true), 'data-sp', 'Your Spotify', 'plays ad-free through RI') + svc(sub(SCL.items, () => true), 'data-sc', 'Your SoundCloud', 'likes &amp; playlists');
  if (music) for (const k of Object.keys(EXT)) html += svc(sub(EXT[k].items, () => true), 'data-ex-' + k, EXLABEL[k], k === 'local' ? 'folders on this computer' : 'your server');
  html += svc(sub(YT.items, p => p.kind === 'any' || p.kind === m), 'data-yt', music ? 'Your YouTube Music' : 'Your YouTube', music ? 'liked music &amp; playlists' : 'likes, watch later &amp; playlists');
  if (!recent.length) {
    const chips = music ? ['Lo-fi beats', 'Top hits', 'Daft Punk', 'Study focus', 'Arabic chill', 'Gym energy', 'Jazz night'] : ['Wrestling highlights', 'Tech reviews', 'Documentaries', 'Funny clips', 'Football goals', 'Tutorials'];
    html += `<div class="welcome rise" style="--i:3"><img src="ri.png" alt=""><div><b>${music ? 'Start your first record' : 'Find something to watch'}</b><p>${music ? 'Pick a vibe or search above. Everything you play lands on this screen as a disc.' : 'Videos play here with no ads. Pick a topic or search above.'}</p>
    <div class="chips">${chips.map(q => `<button class="chip" data-q="${q}">${q}</button>`).join('')}</div></div></div>`;
  }
  const home = $('#home'); home.innerHTML = html;
  const open = async (kind, p, cmd, key, extra) => {
    toast(`Loading ${p.name}…`, 40000);
    try { let list = await invoke(cmd, { id: p.id, ...(extra || {}) }); if (kind === 'yt' && (music || p.id === 'LM')) list = list.map(asMusic); toast(`${list.length} ${music ? 'songs' : 'videos'}`); openList(p.name, list, key + p.id); } catch (e) { toast(`${kind}: ${e}`, 8000); }
  };
  home.querySelector('.feat')?.addEventListener('click', () => { if (cur && feat && cur.id === feat.id) window.RI?.openNP?.(); else playList([feat, ...recent.filter(t => t.id !== feat.id)], 0); });
  home.querySelectorAll('.chip[data-q]').forEach(c => c.onclick = () => { qEl.value = c.dataset.q; $('#clearq').classList.remove('hidden'); doSearch(c.dataset.q); });
  { const ar = $('#againRef'); if (ar) ar.onclick = () => { window.RI.again(true); renderHome(); }; const sh = $('#seeHist'); if (sh) sh.onclick = openHistory; }
  { const rb = $('#discRef'); if (rb) rb.onclick = () => { if (document.body.classList.contains('discBusy')) return; toast('Finding new songs for you…', 2500); window.RI?.discover?.(true).then(l => toast(l.length ? `${l.length} new songs` : 'Nothing new right now, try again in a bit')); };
    const sb = $('#discSave'); if (sb) sb.onclick = () => { const l = (S.disc?.tracks || []).slice(); if (!l.length) return; const pl = { name: 'Discover ' + new Date().toLocaleDateString(), tracks: window.RI.dedupe(l) }; S.playlists.push(pl); save(); toast(`Saved ${pl.tracks.length} songs as "${pl.name}"`); renderHome(); } }
  home.querySelectorAll('.card[data-l]').forEach(c => c.onclick = () => playList(ctxLists[c.dataset.l], +c.dataset.i));
  home.querySelectorAll('.card[data-pl]').forEach(c => c.onclick = () => {
    const k = c.dataset.pl; if (k === 'new') return newPlaylist();
    k === 'liked' ? openList(music ? 'Liked songs' : 'Liked videos', liked, 'liked') : openList(S.playlists[k].name, S.playlists[k].tracks, 'pl' + k, +k);
  });
  home.querySelectorAll('.card[data-sp]').forEach(c => c.onclick = () => open('spotify', SP.items[+c.dataset.i], 'spotify_tracks', 'sp'));
  home.querySelectorAll('.card[data-sc]').forEach(c => c.onclick = () => open('soundcloud', SCL.items[+c.dataset.i], 'sc_tracks', 'sc'));
  for (const k of Object.keys(EXT)) home.querySelectorAll('.card[data-ex-' + k + ']').forEach(c => c.onclick = () => open(k, EXT[k].items[+c.dataset.i], 'srv_tracks', 'ex' + k, { kind: k }));
  home.querySelectorAll('.card[data-yt]').forEach(c => c.onclick = () => open('yt', YT.items[+c.dataset.i], 'yt_tracks', 'yt'));
  $('#results').classList.add('hidden'); home.classList.remove('hidden');
}

function openList(name, list, key, plIdx) {
  { const before = list.length, clean = window.RI?.dedupe ? window.RI.dedupe(list) : list;   // same song twice (Spotify + YouTube, two albums) shows once
    if (clean.length < before) { if (plIdx !== undefined) S.playlists[plIdx].tracks = clean, save(); list = clean; toast(`Removed ${before - clean.length} duplicate${before - clean.length > 1 ? 's' : ''}`); } }
  ctxLists[key] = list;
  const r = $('#results');
  r.innerHTML = `<button class="back" id="back">‹ Home</button>
    <div class="hero rise"><div class="card pl" style="flex:none;cursor:default"><div class="cv">${thumbs(list)}</div></div>
    <div><h1>${esc(name)}</h1><div class="sub">${list.length} songs</div>
    <button class="btn" id="playAll">▶ Play</button><button class="btn ghost" id="shufAll">⤮ Shuffle</button>${key === 'hist' ? '<button class="btn ghost" id="clrHist">Clear history</button>' : ''}${plIdx !== undefined ? '<button class="btn ghost" id="delPl">Delete</button>' : ''}</div></div>
    ${list.length ? trackRows(list, key) : '<div class="empty">Empty. Use ⋯ on any song to add it here.</div>'}`;
  bindRows(r);
  $('#back').onclick = () => { r.classList.add('hidden'); renderHome(); };
  $('#playAll').onclick = () => list.length && playList(list, 0);
  $('#shufAll').onclick = () => { if (list.length) { shuffle = true; $('#shuffleBtn').classList.add('on'); playList(list, Math.random() * list.length | 0); } };
  if (key === 'hist') $('#clrHist').onclick = () => { S.hiddenHist ||= {}; list.forEach(t => S.hiddenHist[t.id] = 1); S.history = []; save(); r.classList.add('hidden'); renderHome(); toast('Recently played cleared'); };
  if (plIdx !== undefined) $('#delPl').onclick = () => { S.playlists.splice(plIdx, 1); save(); r.classList.add('hidden'); renderHome(); };
  $('#home').classList.add('hidden'); r.classList.remove('hidden'); $('#main').scrollTop = 0;
  window.lastList = list;
  warm(list, 14);
  const paintArt = () => { r.querySelectorAll('.tr').forEach(row => { const t = list[+row.dataset.i], im = row.querySelector('img'); if (t && t.thumb && im && im.getAttribute('src') !== t.thumb) im.src = t.thumb; }); const cv = r.querySelector('.hero .cv'); if (cv) cv.innerHTML = thumbs(list); };
  // Spotify's own album art arrives in a blink (their oEmbed, 8 at a time) long before the YouTube matching finishes
  { const need = list.filter(t => !t.thumb && /^sp:/.test(t.id)); let n = 0, paintT = 0;
    const lane = async () => { while (n < need.length) { const t = need[n++]; try { const u = await window.RI.spotifyArt(t.id.slice(3)); if (u) { t.thumb = u; clearTimeout(paintT); paintT = setTimeout(paintArt, 120); } } catch {} } };
    for (let i = 0; i < 8; i++) lane(); }
  (async () => { for (let k = 0; k < 4; k++) { if (!list.some(t => /^ytsearch/.test(t.url || ''))) break; while (matching) await new Promise(x => setTimeout(x, 200)); await prematch(list); paintArt(); if (k === 0) list.slice(0, 8).forEach(t => getUrl(t).catch(() => {})); } })();
}

/* ---------- search ---------- */
let sTok = 0;
async function doSearch(q) {
  q = q.trim(); if (!q) { $('#results').classList.add('hidden'); renderHome(); return; }
  window.SHELL?.closePanels?.();   // results must not hide behind the player or Settings
  if (MODE() === 'radio' && window.RADIO) return RADIO.search(q);
  const tok = ++sTok, r = $('#results');
  $('#home').classList.add('hidden'); r.classList.remove('hidden');
  r.innerHTML = `<h1>${esc(q)}</h1><div class="sub">${MODE() === 'music' ? 'Searching YouTube Music and SoundCloud…' : 'Searching YouTube videos…'}</div><div class="spin-l"></div>`;
  try {
    const list = await invoke('search', { query: q, mode: MODE() });
    if (tok !== sTok) return;
    ctxLists.search = list;
    r.innerHTML = `<h1>${esc(q)}</h1><div class="sub">${list.length} ${MODE() === 'music' ? 'songs' : 'videos'}</div>` + (list.length ? trackRows(list, 'search') : '<div class="empty">No results.</div>');
    bindRows(r); $('#main').scrollTop = 0;
  } catch (e) { r.innerHTML = `<div class="empty">Search failed: ${esc(String(e))}</div>`; }
}
const qEl = $('#q');
qEl.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(qEl.value); if (e.key === 'Escape') { qEl.value = ''; qEl.blur(); doSearch(''); } });
qEl.addEventListener('input', () => $('#clearq').classList.toggle('hidden', !qEl.value));
$('#clearq').onclick = e => { e.preventDefault(); qEl.value = ''; $('#clearq').classList.add('hidden'); doSearch(''); };

/* ---------- playback core ---------- */
const urlCache = new Map(), urlMeta = new Map(); let resolving = 0; const rq = []; let warmGen = 0;
// Stream addresses are remembered on disk until they expire, so a song played or warmed earlier starts at once, even after a restart.
const urlStore = (() => { try { return JSON.parse(localStorage.getItem('ri.urls') || '{}'); } catch { return {}; } })();
let urlStoreT = 0; const saveUrls = () => { clearTimeout(urlStoreT); urlStoreT = setTimeout(() => { const now = Date.now() / 1000, ks = Object.keys(urlStore).filter(k => urlStore[k][1] < now); ks.forEach(k => delete urlStore[k]); const all = Object.keys(urlStore); if (all.length > 500) all.slice(0, all.length - 500).forEach(k => delete urlStore[k]); try { localStorage.setItem('ri.urls', JSON.stringify(urlStore)); } catch {} }, 1500); };
const rememberUrl = (id, proxied) => { try { const m = /[?&]u=([^&]+)/.exec(proxied); if (!m) return; const raw = decodeURIComponent(m[1]); if (!/googlevideo\.com/.test(raw)) return; const e = /[?&]expire=(\d+)/.exec(raw); delete urlStore[id]; urlStore[id] = [raw, (e ? +e[1] : Date.now() / 1000 + 10800) - 900]; saveUrls(); } catch {} };
const dropUrl = id => { urlCache.delete(id); if (urlStore[id]) { delete urlStore[id]; saveUrls(); } };
// At most 3 background resolves at once; the track you actually clicked jumps the queue.
const spOk = () => SPD.on && !(SPD.pause > Date.now());
function getUrl(t, urgent, gen, nodl, yt) {      // yt = skip Spotify, take the YouTube match
  if (!isLive(t) && window.DLX?.path(t.id)) return invoke('stream_info', { url: 'direct:file:' + DLX.path(t.id) }).then(r => r.url);   // downloaded: plays from disk, no internet
  if (isLive(t)) return rt(t).retried && !t.hls ? Promise.resolve(t.url) : invoke('radio_play', { url: t.url, hls: !!t.hls });   // second try: straight to the station   // live streams: never cached or preloaded
  if (!yt && urlCache.has(t.id)) {
    const meta = urlMeta.get(t.id);
    if (urgent && meta && !meta.done && !meta.urgent) {              // this song is waiting in the background queue: start it right now instead, first answer wins
      meta.urgent = true; const old = urlCache.get(t.id);
      const fast = invoke('stream_info', { url: t.url, quality: S.fx.aq || 'std', urgent: true }).then(r => { if (r.page && /^ytsearch/.test(t.url)) applyUrl(t.id, r.page); rememberUrl(t.id, r.url); return r.url; });
      const p = Promise.race([old, fast]); urlCache.set(t.id, p); return p;
    }
    return urlCache.get(t.id);
  }
  if (!yt && spOk() && /^sp:[0-9A-Za-z]{22}$/.test(t.id) && !SPD.bad.has(t.id)) {   // straight from Spotify; if Spotify refuses this song, play the YouTube match instead
    // Spotify gets a short head start; if it has not answered by then YouTube starts too and the first one ready plays. (Waiting for Spotify alone cost up to 8 s.)
    const sp = invoke('sp_direct_url', { id: t.id.slice(3) }).catch(e => { SPD.bad.add(t.id); if (/audio key/i.test(String(e))) { SPD.pause = Date.now() + 30 * 60e3; alog('Spotify refuses audio keys for this account right now: direct streaming paused for 30 min'); } alog('spotify direct failed for "' + t.title + '": ' + e + ' (using YouTube)'); throw e; });
    const other = new Promise((res, rej) => { let on = false; const go = () => { if (!on) { on = true; getUrl(t, urgent, undefined, nodl, true).then(res, rej); } }; sp.then(() => { on = true; }, go); setTimeout(go, 700); });
    const p = Promise.any([sp, other]).catch(e => { dropUrl(t.id); throw e?.errors?.[1] || e; }); urlCache.set(t.id, p); return p;
  }
  const st = urlStore[t.id];
  if (st && st[1] > Date.now() / 1000) { const p = invoke('stream_info', { url: 'direct:' + st[0] }).then(r => r.url).catch(() => { dropUrl(t.id); return getUrl(t, urgent); }); urlCache.set(t.id, p); return p; }
  const p = new Promise((res, rej) => {
    const run = () => { if (gen !== undefined && !(typeof gen === 'function' ? gen() : gen === warmGen)) { const n = rq.shift(); if (n) n(); return rej(new Error('stale')); } resolving++; invoke('stream_info', { url: t.url, quality: S.fx.aq || 'std', urgent: !!urgent, nodl: !!nodl }).then(r => { if (r.page && /^ytsearch/.test(t.url)) applyUrl(t.id, r.page); rememberUrl(t.id, r.url); res(r.url); }, rej).finally(() => { resolving--; const n = rq.shift(); if (n) n(); }); };
    urgent || resolving < 3 ? run() : rq.push(run);   // background work takes at most 3 lanes: a click always jumps the line
  }).catch(e => { dropUrl(t.id); throw e; });
  { const meta = { urgent: !!urgent, done: false }; urlMeta.set(t.id, meta); p.then(() => { meta.done = true; }, () => { meta.done = true; }); }
  urlCache.set(t.id, p); return p;
}
// Everything that prepares songs goes to the Rust background worker (store.rs): it matches, looks up and saves the start of each song on disk, at its own gentle pace.
const prepIn = t => ({ id: t.id, url: t.url || '', dur: t.duration || 0 });
const prepOk = t => t && !isLive(t) && kindOf(t) === 'music' && !S.disliked?.[t.id] && t.url && !/soundcloud\.com|^direct:/.test(t.url);
function prepSubmit(list, prio, full, replace) { const l = (list || []).filter(prepOk).map(prepIn); if (l.length) invoke('prep_submit', { items: l, prio, full: !!full, quality: S.fx.aq || 'std', replace: !!replace }).catch(() => {}); }
window.prepSubmit = prepSubmit;
function warm(list, n = 12) { prepSubmit((list || []).slice(0, n), 4, false, true); }
window.warm = warm;
// Rows scrolling into view get their song matched and its stream address looked up (no audio download), a moment before you can click them.
const peekQ = new Set(); let peekT = 0;
const peekFlush = () => { const l = [...peekQ]; peekQ.clear(); prepSubmit(l, 5, false, false); };
const peekIO = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { const t = e.target._t; if (t) peekQ.add(t); peekIO.unobserve(e.target); } clearTimeout(peekT); peekT = setTimeout(peekFlush, 220); }, { rootMargin: '300px 0px' });
function applyUrl(id, page) { const f = t => { if (t && t.id === id && /^ytsearch/.test(t.url)) t.url = page; }; S.playlists.forEach(p => p.tracks.forEach(f)); Object.values(S.plays).forEach(p => f(p.track)); S.history.forEach(f); queue.forEach(f); if (cur) f(cur); save(); }
function applyMatch(id, m) { const f = t => { if (t && t.id === id && /^ytsearch/.test(t.url || '')) { t.url = m.url; if (!t.thumb && m.thumb) t.thumb = m.thumb; if (!t.duration && m.duration) t.duration = m.duration; } }; S.playlists.forEach(p => p.tracks.forEach(f)); Object.values(S.plays).forEach(p => f(p.track)); S.history.forEach(f); queue.forEach(f); (window.lastList || []).forEach(f); if (cur) f(cur); }
// Spotify songs have no YouTube link yet. Match them in the background (like ytm-rs does at import) so a click only needs the stream lookup.
let matching = false;
async function prematch(list) {
  const todo = (list || []).filter(t => /^ytsearch/.test(t.url || '') && !(spOk() && /^sp:/.test(t.id))).slice(0, 40); if (matching || !todo.length) return; matching = true;
  try { const r = await invoke('match_tracks', { queries: todo.map(t => `${(t.artist || '').split(',')[0]} ${clean(t.title)}`.trim()), durations: todo.map(t => t.duration || 0) }); r.forEach((m, i) => { if (m && m.url) applyMatch(todo[i].id, m); }); save(); } catch {} finally { matching = false; }
}
let planned = -1, pre = null;
const nextIdx = () => {
  if (shuffle) { if (queue.length < 2) return repeat ? 0 : -1; if (planned < 0 || planned === qi || planned >= queue.length) planned = (qi + 1 + (Math.random() * (queue.length - 1) | 0)) % queue.length; return planned; }
  return qi + 1 < queue.length ? qi + 1 : (repeat ? 0 : -1);
};
function playList(list, i) { queue = list.slice(); qi = i; playCurrent(); }

let begun = null;
function begin(t) {
  cur = begun = t; document.body.classList.toggle('live', isLive(t)); setNow(t); markOn(); segs = [];
  const p = S.plays[t.id] ||= { track: t, count: 0 }; p.count++; p.track = t;
  S.history.unshift(t); S.history = S.history.slice(0, 300); save();
  loadSegments(t); lyricsFor(t); hooks.onBegin.forEach(f => f(t));
}
function cancelFade() { if (fadeT) { clearInterval(fadeT); fadeT = null; } fading = false; players.forEach(p => { if (p !== au()) p.pause(); }); au().volume = VOL(); }
const alog = m => invoke('log', { msg: String(m) }).catch(() => {});
// Playback failures: bounded retries + a breaker. 4 failures within 30 s = stop skipping through the queue and tell the user
// (an unlimited retry loop used to hammer YouTube about 6 times a second and made things worse).
const failLog = [];
const breaker = () => { const n = Date.now(); failLog.push(n); while (failLog.length && n - failLog[0] > 30000) failLog.shift(); return failLog.length >= 4; };
let tripT = 0, tripN = 0;
const tripped = () => {
  const t = cur, pos = au().currentTime; alog('breaker tripped: too many failed streams in 30 s'); au().pause(); clearTimeout(tripT);
  if (++tripN > 3) { toast('Streams keep failing (YouTube is refusing them right now). Press play to try again later.', 9000); return; }
  toast('Streams keep failing right now. Trying again by itself in a minute…', 9000);
  tripT = setTimeout(() => { if (cur === t && au().paused) { failLog.length = 0; again(t, pos); } }, 60000 * tripN);
};
// No internet: hold the song where it is instead of skipping through the whole queue, and go on by itself when the connection is back.
let held = null, heldT = 0, heldSaid = 0;
const unhold = () => { clearTimeout(heldT); const h = held; held = null; if (h && cur === h.t) { failLog.length = 0; again(h.t, h.pos); } };
const hold = (t, pos) => {
  if (navigator.onLine !== false) return false;
  if (Date.now() - heldSaid > 300000) { heldSaid = Date.now(); toast('No internet. The music goes on by itself when it is back.', 9000); }
  held = { t, pos }; clearTimeout(heldT); heldT = setTimeout(unhold, 30000); alog('offline: holding "' + t.title + '" at ' + Math.round(pos || 0) + ' s'); return true;   // also looks by itself every 30 s
};
addEventListener('online', () => { if (held) { clearTimeout(heldT); heldT = setTimeout(unhold, 1200); } });
// The same song once more with a fresh stream, from the second it was at. Not counted as a new play.
function again(t, pos) { dropUrl(t.id); pre = null; resumeAt = pos > 1 ? pos : 0; resumeId = t.id; return playCurrent(true); }
let starting = null;                 // set while playCurrent is starting a stream: it handles its own errors, onerror stays out of it
async function playCurrent(same) {
  const t = queue[qi]; if (!t) return;
  if (resumeId !== t.id) { resumeAt = 0; resumeId = null; }
  cancelFade(); if (same !== true || begun !== t) begin(t);
  const me = starting = {}, from = resumeAt; clearTimeout(tripT); clearTimeout(heldT); held = null;
  const btn = $('#playBtn');
  try {
    const idle = players[1 - ap];
    if (pre && pre.id === t.id && idle.src === pre.src && idle.readyState >= 2) {   // next song was preloaded: switch instantly
      hooks.beforePlay.forEach(f => f()); const old = au(); ap = 1 - ap; old.pause(); const p = au(); p.currentTime = 0; p.playbackRate = S.fx.speed; p.volume = VOL(); pre = null; await p.play();
    } else {
      btn.classList.add('loading');
      const u = await getUrl(t, true); if (cur !== t || starting !== me) return;
      hooks.beforePlay.forEach(f => f()); const p = au(); p.src = u; p.playbackRate = S.fx.speed; p.volume = VOL();
      // watchdog: a stream that never starts (stalled connection) gets one fresh address instead of hanging forever
      setTimeout(() => { if (cur === t && queue[qi] === t && au() === p && !p.paused && !held && p.readyState < 3 && !p.currentTime && !rt(t).wd && !isLive(t)) { rt(t).wd = true; alog('stalled start for "' + t.title + '", fetching a fresh stream'); again(t, from); } }, 8000);
      const r0 = resumeAt, rid = resumeId; resumeAt = 0; resumeId = null;   // resume point only belongs to the restored song; any other song starts at 0:00
      if (r0 > 0 && rid === t.id) { const src = p.src; p.addEventListener('loadedmetadata', () => { if (p.src === src) p.currentTime = r0; }, { once: true }); }
      await p.play();
    }
  } catch (e) {
    if (cur !== t || starting !== me) return; btn.classList.remove('loading'); starting = null;
    if (e && e.name === 'AbortError') {                             // interrupted: only a problem if nothing ends up playing
      setTimeout(() => { if (cur === t && qi >= 0 && queue[qi] === t && !starting && au().paused && au().readyState < 3 && !rt(t).abortRetry) { rt(t).abortRetry = true; alog('abort recovery for "' + t.title + '"'); again(t, from); } }, 2500); return;
    }
    alog('play failed for "' + t.title + '": ' + e); window.__errN = (window.__errN || 0) + 1;
    if (hold(t, from)) return; if (breaker()) return tripped();
    if (!rt(t).retried) { rt(t).retried = true; toast('Retrying…'); return again(t, from); }
    rt(t).retried = false; toast('Could not play "' + t.title + '", skipping…'); setTimeout(() => { if (cur === t) { rt(t).failed = true; next(); } }, 700); return;
  }
  if (starting === me) starting = null; if (cur !== t) return;
  btn.classList.remove('loading'); planned = -1;
  loadLyrics(t); prefetch(); prematch(queue.slice(qi, qi + 10));
}
// warm up the next two songs and load the very next one into the idle player
// SoundCloud addresses die after a few minutes: a next song from there is looked up again shortly before it is needed
let preAt = 0;
hooks.onTime.push((p, ct, d) => {
  if (!d || fading || !preAt || Date.now() - preAt < 90000 || d - ct > (S.fx.cross || 0) + 12 || d - ct < (S.fx.cross || 0) + 3) return;
  const n = queue[nextIdx()]; if (!n || !/soundcloud\.com/.test(n.url || '')) return;
  preAt = 0; dropUrl(n.id); pre = null; prefetch();
});
function prefetch() {
  if (isLive(cur)) return;
  if (queue.length - qi - 1 < 25) window.RI?.autoplay?.();
  const i = nextIdx(); if (i < 0) return; const n = queue[i];
  getUrl(n).then(u => { const idle = players[1 - ap]; if (queue[nextIdx()] !== n || fading || !idle.paused && idle.src) return; idle.src = u; idle.preload = 'auto'; idle.load(); pre = { id: n.id, src: idle.src }; preAt = Date.now(); }).catch(() => {});
  prepareAhead();
}
// The next 30 songs of the queue are prepared in order by the worker: the next 2 completely (highest priority), up to 8 completely, the rest their start.
const readySet = new Map();           // song id -> 'head' | 'full', refreshed from disk
window.isReady = t => !!t && readySet.has(t.id);
let rdyT = 0;
function refreshReady() {
  clearTimeout(rdyT); rdyT = setTimeout(() => {
    const l = queue.slice(Math.max(0, qi), qi + 32).filter(prepOk); if (!l.length) return;
    invoke('prep_state', { items: l.map(prepIn), quality: S.fx.aq || 'std' }).then(r => { l.forEach((t, i) => r[i] && r[i] !== 'none' ? readySet.set(t.id, r[i]) : readySet.delete(t.id)); if ($('#queue')?.classList.contains('open')) window.NPX?.renderQueue?.(); }).catch(() => {});
  }, 400);
}
window.refreshReady = refreshReady;
function prepareAhead() {
  if (!cur || isLive(cur)) return;
  const order = []; if (shuffle) { const n = queue[nextIdx()]; if (n) order.push(n); }
  for (let j = qi + 1; j < queue.length && order.length < 30; j++) if (!order.includes(queue[j])) order.push(queue[j]);
  prepSubmit(order.slice(0, 2), 9, true, true); prepSubmit(order.slice(2, 8), 7, true, true); prepSubmit(order.slice(8, 30), 6, false, true);
  }
window.prepareAhead = prepareAhead;
document.addEventListener('pointerdown', e => {                      // the song starts resolving the moment the button goes down, before the click completes
  if (e.button !== 0 || e.target.closest('.more')) return; const el = e.target.closest('.tr,.card[data-l]'); if (!el) return;
  const t = ctxLists[el.dataset.ctx || el.dataset.l]?.[+el.dataset.i]; if (t && !isLive(t)) getUrl(t, true).catch(() => {});
}, true);
// resolve a song while the mouse rests on it, so the click starts it right away
let hoverT;
document.addEventListener('mouseover', e => {
  const el = e.target.closest('.tr,.card[data-l]'); clearTimeout(hoverT); if (!el) return;
  hoverT = setTimeout(() => { const t = ctxLists[el.dataset.ctx || el.dataset.l]?.[+el.dataset.i]; if (t && !isLive(t) && !urlCache.has(t.id)) getUrl(t).catch(() => {}); }, 280);
});
function next() { const i = nextIdx(); if (i < 0) { const a = window.RI?.autoplay?.(); if (a) a.then(ok => { if (ok) next(); }); return; } qi = i; playCurrent(); }
function prev() { if (au().currentTime > 4) au().currentTime = 0; else if (qi > 0) { qi--; playCurrent(); } }
let resumeAt = 0, resumeId = null;
const toggle = () => { failLog.length = 0; tripN = 0; clearTimeout(tripT); clearTimeout(heldT); held = null; if ((!au().src || au().error) && queue[qi]) { const t = queue[qi]; if (cur !== t) { playCurrent(); return; } rt(t).errN = 0; again(t, au()._ct || (resumeId === t.id ? resumeAt : 0)); return; } au().paused ? au().play() : au().pause(); };

async function crossfade(i, ms) {
  fading = true; const old = au(); qi = i; const t = queue[qi]; begin(t);
  try {
    const u = await getUrl(t, true); if (cur !== t) { fading = false; return; }
    hooks.beforePlay.forEach(f => f()); const nw = players[1 - ap]; if (!(pre && pre.id === t.id && nw.src === pre.src)) nw.src = u; pre = null; nw.volume = 0; nw.playbackRate = S.fx.speed; await nw.play(); ap = 1 - ap;
    loadLyrics(t); prefetch();
    const dur = ms || S.fx.cross * 1000, t0 = Date.now(), v = () => VOL();
    fadeT = setInterval(() => {
      const k = Math.min(1, (Date.now() - t0) / dur); nw.volume = v() * k; old.volume = v() * (1 - k);
      if (k >= 1) { clearInterval(fadeT); fadeT = null; old.pause(); old.volume = v(); fading = false; }
    }, ms ? 15 : 80);
  } catch (e) { fading = false; if (cur === t) { alog('crossfade into "' + t.title + '" failed: ' + e); again(t, 0); } }   // used to end in silence
}

/* gapless: the next song (already loaded into the idle player) starts a split second before this one ends, so there is no silence between songs.
   The audio events only tick about 4 times a second, so this checks every 40 ms. It only acts when the next song is really ready; otherwise the normal path runs. */
(function gaplessTick() {
  const p = au(); let wait = 600;
  if (!p.paused && finiteDur(p) && p.duration - p.currentTime < 2.2) wait = 40;   // only the last 2 seconds need the fast check
  setTimeout(gaplessTick, wait);
  if (S.fx.gapless === false || S.fx.cross > 0 || fading || p.paused || isLive(cur) || !finiteDur(p) || p.duration < 2) return;
  const left = p.duration - p.currentTime; if (left > .17 || left < 0) return;
  if (repeat && queue.length === 1) return;
  const i = nextIdx(); if (i < 0 || !queue[i] || S.disliked?.[queue[i].id]) return;
  const idle = players[1 - ap]; if (!(pre && pre.id === queue[i].id && idle.readyState >= 3)) return;
  window.__gapless = (window.__gapless || 0) + 1; crossfade(i, 150);
})();

/* player events (both elements share handlers; only the active one drives the UI) */
const seek = $('#seek'); let seeking = false;
// A stream that freezes in the middle of a song gives no error at all: it just goes quiet. If the clock stands still for 12 s while playing, fetch it again at the same second.
{ let last = -1, since = Date.now(), good = 0;
  setInterval(() => {
    const p = au(), t = cur, now = Date.now(); if (!t || p.paused || fading || starting || held || seeking || isLive(t) || !p.src) { last = -1; since = now; good = 0; return; }
    if (p.currentTime !== last) { last = p.currentTime; since = now; if (++good >= 5) { rt(t).errN = rt(t).stall = 0; failLog.length = 0; tripN = 0; } return; }   // 10 s of real playback: all is well again
    good = 0; if (now - since < 12000) return; since = now; const f = rt(t), pos = p._ct || 0;
    if (hold(t, pos)) return;
    f.stall = (f.stall || 0) + 1; alog('"' + t.title + '" stood still at ' + Math.round(pos) + ' s, fetching it again (' + f.stall + ')');
    if (f.stall > 3) { f.stall = 0; toast('Could not go on with "' + t.title + '", skipping…'); next(); } else again(t, pos);
  }, 2000); }
players.forEach(p => {
  p.onplay = p.onpause = () => { if (p !== au()) return; $('#playIco').innerHTML = p.paused ? I.play : I.pause; document.body.classList.toggle('paused', p.paused); hooks.onState.forEach(f => f(p)); };
  p.addEventListener('loadstart', () => { p._ct = p._dur = 0; });
  p.onloadedmetadata = () => { p._dur = p.duration; p._ct = 0; if (p === au()) $('#dur').textContent = fmt(p.duration); };
  p.onended = () => { if (p !== au() || fading) return; if (isLive(cur)) { playCurrent(); return; }   // a station dropped the stream: reconnect
    const at = p._ct || 0, f = cur && rt(cur);                        // the connection closed in the middle of the song: go on from there, do not jump to the next one
    if (f && isFinite(p._dur) && p._dur - at > 6 && at > (f.cut ?? -9) + 5) { f.cut = at; alog('"' + cur.title + '" ended early at ' + Math.round(at) + ' of ' + Math.round(p._dur) + ' s, continuing'); if (!hold(cur, at)) again(cur, at); return; }
    repeat && queue.length === 1 ? (p.currentTime = 0, p.play()) : next(); };
  p.onerror = () => {
    if (p !== au() || !cur || !p.src || fading || starting || isLive(cur)) return;   // stations reconnect in radio.js
    const t = cur, pos = p._ct || 0, was = p.paused; if (was) { dropUrl(t.id); return; }   // paused: the next press on play fetches a new stream at this position
    if (hold(t, pos)) return; rt(t).errN = (rt(t).errN || 0) + 1; window.__errN = (window.__errN || 0) + 1;
    if (breaker()) return tripped();
    if (rt(t).errN > 2) { alog('giving up on "' + t.title + '" after ' + (rt(t).errN - 1) + ' retries'); toast('Could not play "' + t.title + '", skipping…'); rt(t).errN = 0; return next(); }
    dropUrl(t.id); toast('Stream hiccup, retrying…');
    setTimeout(() => { if (cur !== t) return; again(t, pos); }, 900 * rt(t).errN);
  };
  p.addEventListener('playing', () => { if (p !== au() || !cur || isLive(cur)) return; const f = rt(cur); f.wd = f.retried = f.abortRetry = f.failed = false; });
  p.ontimeupdate = () => {
    const ct = p.currentTime, d = p.duration || 0; if (!p.ended && ct) p._ct = ct; if (p !== au()) return;
    if (!seeking && d) { seek.value = ct / d * 1000; $('#prog i').style.width = ct / d * 100 + '%'; }
    $('#cur').textContent = fmt(ct); syncLyrics(ct); hooks.onTime.forEach(f => f(p, ct, d));
    for (const s of segs) if (ct >= s[0] && ct < s[1] - .4) { p.currentTime = s[1]; toast('Skipped sponsor / non-music part'); window.RI?.onSkip?.(); break; }
    if (S.fx.cross > 0 && !fading && d > S.fx.cross * 3 && d - ct <= S.fx.cross && !(repeat && queue.length === 1)) { const i = nextIdx(); if (i >= 0) crossfade(i); }
  };
});
seek.oninput = () => { seeking = true; $('#cur').textContent = fmt(seek.value / 1000 * (au().duration || 0)); };
seek.onchange = () => { au().currentTime = seek.value / 1000 * (au().duration || 0); seeking = false; };
$('#playBtn').onclick = toggle; $('#nextBtn').onclick = next; $('#prevBtn').onclick = prev;
$('#shuffleBtn').onclick = e => { shuffle = !shuffle; e.currentTarget.classList.toggle('on', shuffle); };
$('#repeatBtn').onclick = e => { repeat = !repeat; e.currentTarget.classList.toggle('on', repeat); };
$('#likeBtn').onclick = () => { if (!cur) return; const i = S.liked.indexOf(cur.id); i < 0 ? S.liked.push(cur.id) : S.liked.splice(i, 1); S.plays[cur.id] ||= { track: cur, count: 0 }; save(); setNow(cur, true); };
$('#vol').oninput = e => { const v = +e.target.value; S.vol = v; if (!fading) players.forEach(p => p.volume = VOL(v)); fill(e.target); save(); };
if ('mediaSession' in navigator) { const m = navigator.mediaSession; m.setActionHandler('play', toggle); m.setActionHandler('pause', toggle); m.setActionHandler('nexttrack', next); m.setActionHandler('previoustrack', prev); }

function setNow(t, quiet) {
  $('#title').textContent = t.title; $('#artist').textContent = t.artist;
  $('#art').src = t.thumb || 'ri.png'; $('#bigart').src = t.thumb || 'ri.png'; $('#stTitle').textContent = t.title; $('#stArtist').textContent = t.artist;
  const liked = S.liked.includes(t.id); setHeart($('#likeBtn'), liked);
  if (quiet) return;
  const m = $('.meta'); m.classList.remove('swap'); void m.offsetWidth; m.classList.add('swap');
  paletteFrom(t.thumb, t.title);
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, artwork: [{ src: t.thumb }] });
}
const markOn = () => {
  document.querySelectorAll('.tr').forEach(r => r.classList.toggle('on', !!cur && ctxLists[r.dataset.ctx]?.[+r.dataset.i]?.id === cur.id));
  document.querySelectorAll('.card[data-l]').forEach(c => c.classList.toggle('now', !!cur && ctxLists[c.dataset.l]?.[+c.dataset.i]?.id === cur.id));
};

/* ---------- plugin: SponsorBlock (skip intros/outros/talking in music videos) ---------- */
async function loadSegments(t) {
  if (!S.fx.sb || t.source !== 'youtube') return;
  const id = t.id.split(':')[1];
  try {
    const cats = encodeURIComponent(JSON.stringify(['music_offtopic', 'intro', 'outro', 'sponsor', 'selfpromo']));
    const r = await fetch(`https://sponsor.ajay.app/api/skipSegments?videoID=${id}&categories=${cats}&actionType=skip`);
    if (!r.ok || cur !== t) return;
    const d = await r.json(), dur = t.duration || 0;
    segs = d.filter(x => !dur || !x.videoDuration || Math.abs(x.videoDuration - dur) < 4).map(x => x.segment).sort((a, b) => a[0] - b[0]);
  } catch {}
}

/* ---------- lyrics (LRCLIB, synced) on the stage ---------- */
function toggleStage() {
  const s = $('#stage'); if (Date.now() - (window.__keepStage || 0) < 600 && !s.classList.contains('hidden')) return;   // the player was behind Settings: that click only uncovers it
  window.SETTINGS?.close(); s.classList.toggle('hidden'); const on = !s.classList.contains('hidden');
  $('#lyricsBtn').classList.toggle('on', on);
  if (on && cur) loadLyrics(cur); else if (on) $('#lyricsBody').innerHTML = '<div class="nolyr">Play something and the words show up here.</div>';
}
$('#lyricsBtn').onclick = $('#npBtn').onclick = toggleStage;
function parseLrc(s) { const out = []; for (const line of s.split('\n')) { const m = line.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)/); if (m) out.push({ t: +m[1] * 60 + +m[2], x: m[3].trim() }); } return out; }
/* Lyrics: LRCLIB first (synced), then YouTube Music (timed, then plain), then LRCLIB plain. One lookup per song, shared by the screen, the widget and the desktop bar. */
const lyrCache = new Map();
function lyricsFor(t) {
  if (lyrCache.has(t.id)) return lyrCache.get(t.id);
  if (isLive(t)) return Promise.resolve({ lines: [], synced: false, plain: '', src: '' });
  const p = (async () => {
    const none = { lines: [], synced: false, plain: '', src: '' };
    const strip = x => (x || '').replace(/\s*[\(\[][^\)\]]*(feat|ft\.|with|prod)[^\)\]]*[\)\]]/ig, '').replace(/\s+(feat\.?|ft\.?)\s.*$/i, '').trim();
    let title = strip(clean(t.title)), artist = t.artist || '';
    const dash = title.match(/^(.+?)\s+[-–]\s+(.+)$/); if (dash) { artist = dash[1]; title = strip(dash[2]); }
    const first = artist.split(/\s*(?:,|&|\/| x | feat\.?| ft\.?)\s*/i).filter(Boolean)[0] || artist, dur = t.duration | 0, q = o => new URLSearchParams(o).toString();
    const j = async u => { try { const r = await fetch(u); return r.ok ? await r.json() : null; } catch { return null; } };
    const near = c => !dur || !c.duration || Math.abs(c.duration - dur) <= 6;
    let plain = '';
    const take = hit => { if (!hit) return null; if (hit.syncedLyrics) { const l = parseLrc(hit.syncedLyrics); if (l.length) return { lines: l, synced: true, plain: '', src: 'LRCLIB' }; } if (hit.plainLyrics && !plain) plain = hit.plainLyrics; return null; };
    const B = 'https://lrclib.net/api/';
    let r = take(await j(`${B}get?${q({ artist_name: first, track_name: title, duration: dur })}`)); if (r) return r;
    if (artist !== first) { r = take(await j(`${B}get?${q({ artist_name: artist, track_name: title, duration: dur })}`)); if (r) return r; }
    for (const query of [{ track_name: title, artist_name: first }, { q: first + ' ' + title }, { q: title }]) {
      const list = (await j(`${B}search?${q(query)}`)) || [];
      const syn = list.filter(c => c.syncedLyrics && near(c)).sort((a, b) => Math.abs((a.duration || 0) - dur) - Math.abs((b.duration || 0) - dur))[0];
      if (syn) { r = take(syn); if (r) return r; }
      if (!plain) take(list.filter(c => c.plainLyrics && near(c))[0]);
    }
    try {   // YouTube Music's own lyrics (timed when available)
      const m = (t.url || '').match(/[?&]v=([\w-]{6,})/);
      const y = await invoke('ytm_lyrics', { videoId: t.source === 'ytmusic' || t.source === 'youtube' ? (m ? m[1] : '') : '', title, artist: first });
      if (y.synced && y.synced.length) return { lines: y.synced.map(([tt, x]) => ({ t: tt, x })), synced: true, plain: '', src: 'YouTube Music' };
      if (y.plain) plain = plain || y.plain;
    } catch {}
    return plain ? { lines: [], synced: false, plain, src: 'plain' } : none;
  })().catch(() => ({ lines: [], synced: false, plain: '', src: '' }));
  lyrCache.set(t.id, p); return p;
}
async function loadLyrics(t) {
  const body = $('#lyricsBody'); lyr = []; lyrIdx = -1;
  if ($('#stage').classList.contains('hidden')) return;
  body.innerHTML = '<div class="spin-l"></div>'; $('#lyricsSrc').textContent = '';
  const r = await lyricsFor(t); if (cur !== t) return;
  if (r.synced) { lyr = r.lines; lyrSynced = true; body.innerHTML = lyr.map((l, i) => `<div class="ln ${l.x ? '' : 'gap'}" data-i="${i}" data-t="${fmt(l.t)}">${esc(l.x) || '•••'}</div>`).join(''); body.querySelectorAll('.ln').forEach(el => el.onclick = () => au().currentTime = lyr[+el.dataset.i].t); $('#lyricsSrc').textContent = 'synced · ' + r.src; }
  else if (r.plain) { lyrSynced = false; body.innerHTML = `<div class="plain">${esc(r.plain)}</div>`; $('#lyricsSrc').textContent = 'plain text'; }
  else body.innerHTML = isLive(t) ? '<div class="nolyr">Live radio. The song title shows up here when the station sends it.</div>' : '<div class="nolyr">No lyrics exist for this song in LRCLIB or YouTube Music.</div>';
  window.RI?.onLyricsState?.(r);
}
function syncLyrics(ct) {
  if (!lyr.length || !lyrSynced || $('#stage').classList.contains('hidden')) return;
  let i = -1; for (let k = 0; k < lyr.length; k++) { if (lyr[k].t <= ct + .15) i = k; else break; }
  if (i === lyrIdx) return; lyrIdx = i; window.RI?.onLyric?.(i >= 0 ? lyr[i].x : '');
  const els = $('#lyricsBody').children; for (let k = 0; k < els.length; k++) { els[k].classList.toggle('act', k === i); els[k].classList.toggle('past', k < i); }
  // only the lyrics box scrolls (scrollIntoView also pushed the whole window up)
  if (els[i]) { const b = $('#lyricsBody'), r = els[i].getBoundingClientRect(), o = b.getBoundingClientRect(); b.scrollTop += r.top + r.height / 2 - o.top - o.height / 2; }
}

/* ---------- playlists / menus ---------- */
function newPlaylist(then) {
  pop(`<div class="hd">New playlist</div><input class="field" id="plName" placeholder="Name it…">`, innerWidth / 2 - 130, innerHeight / 2 - 60);
  const inp = $('#plName'); inp.focus();
  inp.onkeydown = e => { if (e.key === 'Enter' && inp.value.trim()) { const p = { name: inp.value.trim(), tracks: [] }; S.playlists.push(p); save(); unpop(); then ? then(p) : renderHome(); } };
}
function addTo(p, t) {
  const k = window.RI?.key?.(t);   // the same song from Spotify / YouTube / another album counts as already there
  if (p.tracks.find(x => x.id === t.id || (k && window.RI.key(x) === k))) { toast(`"${t.title}" is already in ${p.name}`); return; }
  p.tracks.push(t); save(); toast(`Added to ${p.name}`);
}
function trackMenu(t, x, y, ctx = {}) {
  if (!t) return;
  const key = ctx.key || '', plIdx = /^pl\d+$/.test(key) ? +key.slice(2) : ctx.plIdx, ctx2 = { ...ctx, plIdx };
  const live = isLive(t), liked = S.liked.includes(t.id);
  const it = (a, label, cls = '', extra = '') => `<div class="it ${cls}" data-a="${a}" ${extra}>${label}</div>`;
  const rm = (plIdx !== undefined && S.playlists[plIdx] ? it('rmpl', 'Remove from this playlist') : '') + (key === 'liked' || (key !== 'hist' && liked && !key) ? it('rmliked', 'Remove from liked songs') : '') + (key === 'hist' || key === 'recent' || key === 'again' ? it('rmhist', 'Remove from recently played') : '');
  const p = pop(`<div class="hd" style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t.title)}</div>
    ${it('play', '▶ Play now')}${it('next', 'Play next')}${it('queue', 'Add to queue')}${it('like', liked ? '♥ Remove from liked' : '♡ Like')}
    ${live ? '' : it('dl', window.DLX?.has(t.id) ? 'Remove download' : 'Download for offline')}${it('artist', 'Go to artist')}${it('copy', 'Copy title & artist')}${it('dis', S.disliked?.[t.id] ? 'Allow again' : "Don't play this again")}
    ${rm}${it('all', '🗑 Delete from my library', 'danger')}
    <div class="hd">Add to playlist</div>${S.playlists.map((pl, i) => `<div class="it" data-a="pl" data-i="${i}">${esc(pl.name)}</div>`).join('')}${it('new', '＋ New playlist…')}`, x, y);
  p.onclick = e => {
    const el = e.target.closest('.it'); if (!el) return; const a = el.dataset.a; unpop();
    if (a === 'play') playList([t], 0);
    if (a === 'next') { queue.splice(qi + 1, 0, t); toast('Playing next'); }
    if (a === 'queue') { queue.push(t); toast('Added to queue'); }
    if (a === 'like') { const i = S.liked.indexOf(t.id); i < 0 ? S.liked.push(t.id) : S.liked.splice(i, 1); S.plays[t.id] ||= { track: t, count: 0 }; save(); renderHomeSoon(); }
    if (a === 'dl') window.DLX?.toggle(t);
    if (a === 'dis') window.DESK?.dislike(t);
    if (a === 'artist') { const q = (t.artist || '').split(',')[0].trim(); if (q) { $('#q').value = q; doSearch(q); } }
    if (a === 'copy') { navigator.clipboard?.writeText(`${t.title} - ${t.artist}`); toast('Copied'); }
    if (a === 'pl') addTo(S.playlists[+el.dataset.i], t);
    if (a === 'new') newPlaylist(pl => addTo(pl, t));
    if (a === 'rmpl') removeTrack(t, 'pl', ctx2);
    if (a === 'rmliked') removeTrack(t, 'liked', ctx2);
    if (a === 'rmhist') removeTrack(t, 'hist', ctx2);
    if (a === 'all') removeTrack(t, 'all', ctx2);
  };
}
// right-click on any song card (Home rows) or on the player
document.addEventListener('contextmenu', e => {
  const c = e.target.closest('.card[data-l]');
  if (c) { const t = ctxLists[c.dataset.l]?.[+c.dataset.i]; if (t) { e.preventDefault(); trackMenu(t, e.clientX, e.clientY, { key: c.dataset.l }); } return; }
  if (e.target.closest('#island .np, #island .ipill') && cur) { e.preventDefault(); trackMenu(cur, e.clientX, e.clientY, {}); }
});

/* import */
$('#importBtn').onclick = e => {
  const [x, y] = below(e.currentTarget);
  const p = pop(`<div class="hd">Import playlist</div><div style="padding:0 4px"><textarea class="field" id="impTxt" placeholder="Paste a YouTube / SoundCloud playlist link,&#10;or songs one per line:&#10;Artist - Song"></textarea></div><div class="it go" id="impGo">Import</div>`, x, y);
  $('#impTxt').focus();
  $('#impGo').onclick = async () => {
    const v = $('#impTxt').value.trim(); if (!v) return; unpop(); toast('Importing… this can take a moment', 90000);
    try {
      let list = await invoke('import_playlist', { input: v }); if (window.RI?.dedupe) list = window.RI.dedupe(list); toast(`Imported ${list.length} songs`);
      if (list.length) { const pl = { name: 'Imported ' + new Date().toLocaleDateString(), tracks: list }; S.playlists.push(pl); save(); openList(pl.name, pl.tracks, 'pl' + (S.playlists.length - 1), S.playlists.length - 1); }
    } catch (err) { toast('Import failed: ' + err, 5000); }
  };
};

/* Spotify */
async function spotifyDirectLogin() {
  toast('Sign in to Spotify in your browser (Premium streams straight from Spotify)…', 9000);
  try { await invoke('sp_direct_login'); SPD.on = true; SPD.pause = 0; SPD.bad.clear(); urlCache.clear(); toast('Direct streaming on: Spotify songs now start instantly', 6000); } catch (e) { toast('Spotify direct: ' + e, 8000); }
}
invoke('sp_direct_refused').then(no => { if (no) SPD.pause = Date.now() + 6 * 3600e3; }).catch(() => {}).then(() => invoke('sp_direct_status')).then(on => { SPD.on = !!on; }).catch(() => {});
async function refreshSpotify() { try { SP.items = await invoke('spotify_library'); renderHome(); } catch (e) { toast('Spotify: ' + e, 6000); } }
$('#spBtn').onclick = e => {
  const [x, y] = below(e.currentTarget);
  if (SP.signed_in) {
    const p = pop(`<div class="hd">Spotify</div><div class="note">Connected. ${SP.items.length} playlists. ${SPD.on ? 'Songs stream straight from Spotify (Premium, up to 320 kbps).' : 'Songs play as ad-free audio matched on YouTube.'}</div>${SPD.on ? '<div class="it" data-a="dx">Turn off direct streaming</div>' : '<div class="it go" data-a="d">⚡ Stream straight from Spotify (Premium)</div>'}<div class="it" data-a="r">Refresh library</div><div class="it" data-a="o">Sign out</div>`, x, y);
    p.onclick = async ev => { const a = ev.target.closest('.it')?.dataset.a;
      if (a === 'd') { unpop(); spotifyDirectLogin(); }
      if (a === 'dx') { await invoke('sp_direct_logout'); SPD.on = false; urlCache.clear(); unpop(); toast('Direct streaming off, songs play via YouTube again'); }
      if (a === 'r') { unpop(); toast('Refreshing…'); refreshSpotify(); } if (a === 'o') { await invoke('spotify_logout'); SP = { signed_in: false, items: [] }; $('.sdot').classList.remove('on'); unpop(); renderHome(); toast('Signed out of Spotify'); } };
    return;
  }
  const p = pop(`<div class="hd">Connect Spotify</div>
    <div class="note">One-time setup (free, 2 min): open <code>developer.spotify.com/dashboard</code> → Create app → add Redirect URI <code>http://127.0.0.1:8989/login</code> → tick Web API → paste the Client ID.</div>
    <input class="field" id="cid" placeholder="Client ID" value="${esc(SP.cid || '')}"><div class="it go" id="spGo">Sign in with Spotify</div>`, x, y);
  $('#cid').focus();
  $('#spGo').onclick = async () => {
    const cid = $('#cid').value; unpop(); toast('Approve access in your browser…', 120000);
    try { await invoke('spotify_login', { clientId: cid }); SP.signed_in = true; $('.sdot').classList.add('on'); toast('Spotify connected'); refreshSpotify(); if (!SPD.on) setTimeout(spotifyDirectLogin, 1200); } catch (err) { toast('Spotify: ' + err, 6000); }
  };
};

/* Tweaks (ported plugins: crossfade, SponsorBlock, speed, sleep timer) */
function fxMenu(x, y) {
  const row = (label, items, cur, key) => `<div class="hd">${label}</div>${items.map(([l, v]) => `<div class="it ${cur === v ? 'sel' : ''}" data-k="${key}" data-v="${v}">${l}${cur === v ? '<span>●</span>' : ''}</div>`).join('')}`;
  const html = row('Crossfade', [['Off', 0], ['3 seconds', 3], ['6 seconds', 6], ['10 seconds', 10]], S.fx.cross, 'cross')
    + row('Speed', [['0.75×', .75], ['Normal', 1], ['1.25×', 1.25], ['1.5×', 1.5]], S.fx.speed, 'speed')
    + `<div class="hd">Skip non-music parts</div><div class="it" data-k="sb"><span>SponsorBlock</span><i class="sw ${S.fx.sb ? 'on' : ''}"></i></div>`
    + row('Sleep timer', [['Off', 0], ['15 min', 15], ['30 min', 30], ['60 min', 60]], sleepT ? sleepT.m : 0, 'sleep')
    + (window.RI ? RI.extraMenu() : '');
  const p = pop(html, x, y);
  p.onclick = ev => {
    const el = ev.target.closest('.it'); if (!el) return; const k = el.dataset.k, v = +el.dataset.v;
    if (k && k.startsWith('x:')) { if (RI.onMenu(k, p)) return; save(); const L = p.style.left, Tp = p.style.top; fxMenu(0, 0); $('#pop').style.left = L; $('#pop').style.top = Tp; return; }
    if (k === 'cross') S.fx.cross = v;
    if (k === 'speed') { S.fx.speed = v; players.forEach(q => q.playbackRate = v); }
    if (k === 'sb') { S.fx.sb = !S.fx.sb; if (!S.fx.sb) segs = []; else if (cur) loadSegments(cur); }
    if (k === 'sleep') { clearTimeout(sleepT?.id); sleepT = v ? { m: v, id: setTimeout(fadeOutStop, v * 60000) } : null; if (v) toast(`Sleep in ${v} min`); }
    save(); const L = p.style.left, Tp = p.style.top; fxMenu(0, 0); $('#pop').style.left = L; $('#pop').style.top = Tp;
  };
}
function fadeOutStop() { sleepT = null; let v = VOL(); const id = setInterval(() => { v -= .02; if (v <= 0) { clearInterval(id); au().pause(); players.forEach(q => q.volume = VOL()); } else au().volume = v; }, 100); }

/* ---------- keys + window ---------- */
// shortcuts: editable in Settings → Keyboard shortcuts (stored in S.keys)
const KEYS0 = { toggle: 'Space', next: 'n', prev: 'p', fwd: 'ArrowRight', back: 'ArrowLeft', volUp: 'ArrowUp', volDown: 'ArrowDown', mute: 'm', like: 'Shift+l', search: '/', lyrics: 'l', mini: 'Ctrl+m', settings: 'Ctrl+,' };
const keyOf = e => { const k = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toLowerCase() : e.key; return (e.ctrlKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey && (e.key.length > 1 || /[a-z]/i.test(e.key)) ? 'Shift+' : '') + k; };
const KEYS = () => Object.assign({}, KEYS0, S.keys || {});
let muteVol = 0;
const ACTIONS = {
  toggle, next: () => next(), prev, fwd: () => { if (!isLive(cur)) au().currentTime += 10; }, back: () => { if (!isLive(cur)) au().currentTime -= 10; },
  volUp: () => { const v = $('#vol'); v.value = Math.min(100, +v.value + 5); v.oninput({ target: v }); }, volDown: () => { const v = $('#vol'); v.value = Math.max(0, +v.value - 5); v.oninput({ target: v }); },
  mute: () => { const v = $('#vol'); if (+v.value) { muteVol = +v.value; v.value = 0; } else v.value = muteVol || 60; v.oninput({ target: v }); toast(+v.value ? 'Sound on' : 'Muted'); },
  like: () => $('#likeBtn').click(), search: () => qEl.focus(), lyrics: () => toggleStage(), mini: () => window.RI?.toggleMini?.(), settings: () => window.SETTINGS?.toggle(),
};
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || window.__recKey) return;
  const k = keyOf(e), act = Object.entries(KEYS()).find(([, v]) => v === k)?.[0];
  if (act && ACTIONS[act]) { e.preventDefault(); ACTIONS[act](); }
});
const win = T?.window?.getCurrentWindow?.();
$('#dots').onclick = e => { const a = e.target.closest('.dot')?.dataset.act; if (!win || !a) return; a === 'close' ? (S.sys?.close === 'hide' ? (win.hide(), 0) : win.close()) : a === 'min' ? win.minimize() : win.toggleMaximize(); };
$('#top').addEventListener('dblclick', e => { if (e.target.closest('[data-tauri-drag-region]') === e.target) win?.toggleMaximize(); });

// only once every script file has run: on a busy computer the library used to arrive first, and then settings and mods were skipped
if (document.readyState === 'loading') addEventListener('DOMContentLoaded', load); else load();
