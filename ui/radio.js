// RI Music: Radio mode. Live stations from the Radio Browser directory (radio-browser.info: free, no key).
// Stations are ordinary "tracks" with source 'radio', so the island, queue, history and likes all just work:
// liking a station makes it a favourite, next / previous change station.
(() => {
const RC = { popular: null, facets: null, ts: 0, loading: null };
const flag = cc => /^[A-Za-z]{2}$/.test(cc || '') ? String.fromCodePoint(...[...cc.toUpperCase()].map(c => 127397 + c.charCodeAt(0))) : '🌐';
const slim = s => ({ id: s.id, title: s.title, artist: s.artist, thumb: s.thumb, source: 'radio', url: s.url, hls: !!s.hls, duration: 0, cc: s.cc, home: s.home, bitrate: s.bitrate, codec: s.codec });
const homeShown = () => MODE() === 'radio' && !$('#home').classList.contains('hidden');
const stCard = (t, i, l, anim = i) => `<div class="card st rise ${cur && cur.id === t.id ? 'now' : ''}" style="--i:${anim}" data-l="${l}" data-i="${i}"><div class="cv" ${t.thumb ? bg(t.thumb) : ''}>${t.thumb ? '' : `<span class="stf">${flag(t.cc)}</span>`}<span class="hole"></span></div><div class="n">${esc(t.title)}</div><div class="s">${esc(t.artist)}</div></div>`;

// directory data: cached for 30 minutes
function warm(force) {
  if (RC.loading) return RC.loading;
  if (!force && RC.popular && Date.now() - RC.ts < 1800000) return Promise.resolve();
  RC.loading = Promise.all([
    invoke('radio_search', { order: 'clicks', limit: 40 }).then(l => RC.popular = l.map(slim)),
    invoke('radio_facets').then(f => RC.facets = f),
  ]).then(() => { RC.ts = Date.now(); }, e => { RC.err = String(e); }).finally(() => { RC.loading = null; if (homeShown()) home(); });
  return RC.loading;
}

function home() {
  const keepF = $('#cFind')?.value || '', keepY = homeShown() ? $('#main').scrollTop : 0;   // a re-render (station change) keeps your place
  const recent = [], seen = new Set();
  for (const t of S.history) { if (!isLive(t) || seen.has(t.id)) continue; seen.add(t.id); recent.push(t); if (recent.length >= 20) break; }
  const favs = S.liked.map(tr).filter(isLive);
  ctxLists = { r_recent: recent, r_favs: favs, r_pop: RC.popular || [] };
  let html = `<h1 class="rise">Radio</h1><div class="sub rise" style="--i:1">Live stations from around the world. Tap a disc to tune in, ♥ a station to keep it.</div>`;
  if (isLive(cur)) html += `<div class="feat radio-feat rise" style="--i:2" id="rFeat" ${cur.thumb ? bg(cur.thumb) : ''}><div><small><i class="ondot"></i>On air · ${esc(cur.title)}</small><b id="rFeatT">${esc(cur.live || cur.title)}</b><span id="rFeatS">${esc(cur.live ? cur.artist : 'Waiting for the station to say what is playing…')}</span>
    <i class="go2" data-act="np">Open player</i><i class="go2 ${cur.live ? '' : 'hidden'}" data-act="save" id="rSave">♥ Save this song</i></div></div>`;
  const tags = (RC.facets?.tags || []).slice(0, 16);
  html += `<div class="chips rc rise" style="--i:2"><button class="chip hot" data-act="surprise">🎲 Surprise me</button>${tags.map(([k]) => `<button class="chip" data-tag="${esc(k)}">${esc(k)}</button>`).join('')}</div>`;
  if (favs.length) html += `<h2>Favourite stations</h2><div class="row">${favs.map((t, i) => stCard(t, i, 'r_favs', i + 3)).join('')}</div>`;
  if (recent.length) html += `<h2>Recently tuned in</h2><div class="row">${recent.map((t, i) => stCard(t, i, 'r_recent', i + 3)).join('')}</div>`;
  html += `<h2>Popular right now <small>most played worldwide</small></h2>` + (RC.popular ? `<div class="row">${RC.popular.map((t, i) => stCard(t, i, 'r_pop', i + 3)).join('')}</div>` : RC.err ? `<div class="empty">Could not reach the radio directory: ${esc(RC.err)} <button class="chip" data-act="retry">Try again</button></div>` : '<div class="spin-l"></div>');
  const cs = countries();
  if (cs.length) html += `<h2>Countries <small>${cs.length} countries with live stations</small></h2>${countryBox()}`;
  const h = $('#home'); h.innerHTML = html;
  h.querySelectorAll('.card[data-l]').forEach(c => c.onclick = () => playList(ctxLists[c.dataset.l], +c.dataset.i));
  h.querySelectorAll('[data-tag]').forEach(c => c.onclick = () => openStations(c.dataset.tag, { tag: c.dataset.tag }, 'genre'));
  h.querySelectorAll('[data-cc]').forEach(c => c.onclick = () => openStations(c.textContent.trim(), { country: c.dataset.cc }, 'country'));
  h.querySelectorAll('[data-act]').forEach(c => c.onclick = e => { e.stopPropagation(); const a = c.dataset.act; if (a === 'surprise') surprise(); if (a === 'np') window.RI?.openNP?.(); if (a === 'save') saveSong(cur); if (a === 'retry') { RC.err = ''; home(); warm(true); } });
  $('#rFeat')?.addEventListener('click', () => window.RI?.openNP?.());
  if (cs.length) { $('#cFind').value = keepF; bindCountries(); }
  if (keepY) $('#main').scrollTop = keepY;
  $('#results').classList.add('hidden'); h.classList.remove('hidden');
  warm();
}

// every country the directory knows (it lists ~230), busiest first; names tidied for display
const cName = (cc, name) => { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(cc.toUpperCase()) || name; } catch { return name; } };
const countries = () => (RC.facets?.countries || []).filter(([cc, , n]) => /^[A-Za-z]{2}$/.test(cc) && n > 0).map(([cc, name, n]) => [cc.toUpperCase(), cName(cc, name), n]);
const cChip = ([cc, name, n]) => `<button class="chip" data-cc="${esc(cc)}" title="${n} stations">${flag(cc)} ${esc(name)}</button>`;
let cSort = 'n';
const countryBox = () => `<div class="cbar"><input class="field" id="cFind" placeholder="Find a country…" autocomplete="off" spellcheck="false"><div class="seg glass" id="cSort"><button data-s="n" class="${cSort === 'n' ? 'on' : ''}">Most stations</button><button data-s="a" class="${cSort === 'a' ? 'on' : ''}">A–Z</button></div></div><div class="cgrid" id="cGrid"></div>`;
function bindCountries() {
  const cs = countries();
  const paint = () => {
    const f = $('#cFind').value.trim().toLowerCase();
    const list = cs.filter(([cc, name]) => !f || name.toLowerCase().includes(f) || cc.toLowerCase() === f).sort((a, b) => cSort === 'a' ? a[1].localeCompare(b[1]) : b[2] - a[2]);
    $('#cGrid').innerHTML = list.length ? list.map(([cc, name, n]) => `<button class="cc" data-cc="${cc}"><span class="fl">${flag(cc)}</span><b>${esc(name)}</b><small>${n.toLocaleString()} stations</small></button>`).join('') : '<div class="empty">No country matches that.</div>';
    $('#cGrid').querySelectorAll('[data-cc]').forEach(c => c.onclick = () => openStations(flag(c.dataset.cc) + ' ' + c.querySelector('b').textContent, { country: c.dataset.cc }, 'country'));
  };
  $('#cFind').oninput = paint;
  $('#cSort').onclick = e => { const b = e.target.closest('button'); if (!b) return; cSort = b.dataset.s; $('#cSort').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); paint(); };
  paint();
}

let rTok = 0;
async function openStations(title, args, what) {
  const tok = ++rTok, r = $('#results');
  $('#home').classList.add('hidden'); r.classList.remove('hidden'); $('#main').scrollTop = 0;
  r.innerHTML = `<button class="back" id="back">‹ Radio</button><h1>${esc(title)}</h1><div class="sub">Finding live stations…</div><div class="spin-l"></div>`;
  const back = () => { $('#back').onclick = () => { r.classList.add('hidden'); qEl.value = ''; $('#clearq').classList.add('hidden'); home(); }; };
  back();
  try {
    const list = (await invoke('radio_search', { limit: 80, ...args })).map(slim); if (tok !== rTok) return;
    ctxLists.r_list = list;
    r.innerHTML = `<button class="back" id="back">‹ Radio</button><h1>${esc(title)}</h1><div class="sub">${list.length} live ${what === 'search' ? 'stations' : what === 'country' ? 'stations in this country' : 'stations playing this'}</div>`
      + (list.length ? `<button class="btn" id="rPlay">▶ Tune in</button>` + trackRows(list, 'r_list') : '<div class="empty">No working stations found.</div>');
    r.querySelectorAll('.tr').forEach((row, i) => { const t = list[i], d = row.querySelector('.d'), src = row.querySelector('.src'); if (src) src.textContent = 'live'; if (d) d.textContent = t.bitrate ? t.bitrate + 'k' : ''; if (!t.thumb) row.querySelector('img').src = 'ri.png'; });
    bindRows(r); back();
    $('#rPlay')?.addEventListener('click', () => playList(list, 0));
  } catch (e) { if (tok === rTok) r.innerHTML = `<button class="back" id="back">‹ Radio</button><div class="empty">Radio search failed: ${esc(String(e))}</div>`, back(); }
}

async function surprise() {
  toast('Spinning the dial…', 15000);
  try {
    const list = (await invoke('radio_search', { order: 'random', limit: 30 })).filter(s => s.bitrate >= 64 || !s.bitrate).map(slim);
    if (!list.length) return toast('Nothing came up, try again');
    toast('Tuning in to ' + list[0].title); playList(list, 0);
  } catch (e) { toast('Radio: ' + e, 5000); }
}

// "Artist - Song" from the stream -> find it on YouTube Music and keep it in Liked songs
async function saveSong(t) {
  if (!t || !t.live) return toast('The station has not said what is playing yet');
  const q = t.live; toast(`Finding "${q}"…`, 20000);
  try {
    const list = await invoke('search', { query: q, mode: 'music' });
    const hit = list.find(x => x.source === 'ytmusic') || list[0];
    if (!hit) return toast('Could not find that song');
    S.plays[hit.id] ||= { track: hit, count: 0 }; if (!S.liked.includes(hit.id)) S.liked.push(hit.id); save();
    toast(`Saved "${hit.title}" · ${hit.artist} to Liked songs`, 3500);
  } catch (e) { toast('Search failed: ' + e, 5000); }
}

// what the station is playing right now (read from the stream by the backend)
const junk = (s, t) => !s || s.length < 3 || /^[\s\-–|.]*$/.test(s) || s.toLowerCase() === t.title.toLowerCase() || /^(unknown|advert|commercial|jingle)/i.test(s);
function paintLive(t) {
  const top = t.live || t.title, sub = t.live ? t.title : t.artist;
  $('#title').textContent = top; $('#artist').textContent = sub; $('#stTitle').textContent = top; $('#stArtist').textContent = sub;
  const m = $('.meta'); m.classList.remove('swap'); void m.offsetWidth; m.classList.add('swap');
  if ($('#rFeatT')) { $('#rFeatT').textContent = top; $('#rFeatS').textContent = t.live ? t.artist : 'Waiting for the station to say what is playing…'; $('#rSave').classList.toggle('hidden', !t.live); }
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: top, artist: sub, artwork: t.thumb ? [{ src: t.thumb }] : [] });
  if (typeof pushNow === 'function') pushNow();
}
setInterval(async () => {
  const t = cur; if (!isLive(t) || au().paused) return;
  let s = ''; try { s = (await invoke('radio_now')).replace(/\s+/g, ' ').trim(); } catch {}
  if (cur !== t) return; if (junk(s, t)) s = '';
  if (s === (t.live || '')) return;
  t.live = s; paintLive(t);
}, 5000);

hooks.onBegin.push(t => { if (!isLive(t)) return; t.live = ''; rt(t).errs = rt(t).errs || 0; invoke('radio_click', { id: t.id }).catch(() => {}); if (!homeShown()) return; const f = $('#rFeat'); if (f && t.thumb) { f.style.backgroundImage = `url('${t.thumb.replace(/'/g, '%27')}')`; f.querySelector('small').innerHTML = `<i class="ondot"></i>On air · ${esc(t.title)}`; $('#rFeatT').textContent = t.title; $('#rFeatS').textContent = 'Waiting for the station to say what is playing…'; $('#rSave').classList.add('hidden'); } else home(); });
hooks.onTime.push((p, ct) => { if (isLive(cur) && rt(cur).errs && ct > 60) rt(cur).errs = 0; });
// a dropped station reconnects a few times before moving on
players.forEach(p => p.addEventListener('error', () => {
  const t = cur; if (p !== au() || !isLive(t) || !p.src) return;
  if (++rt(t).errs > 3) { toast(`${t.title} stopped responding`); return next(); }
  setTimeout(() => { if (cur === t) playCurrent(); }, 1200 * rt(t).errs);
}, true));

window.RADIO = { home, search: q => openStations(q, { query: q }, 'search'), surprise, saveSong };

/* ---------- headless radio test (RI_SELFTEST=radio): writes results to ri.log, then closes ---------- */
invoke('selftest').then(async m => {
  if (m !== 'radio') return;
  const sleep = ms => new Promise(r => setTimeout(r, ms)), log = x => alog('radio test: ' + x), prevMode = S.mode;
  await sleep(2500); setMode('radio'); let t0 = Date.now();
  while (!RC.popular && !RC.err && Date.now() - t0 < 20000) await sleep(200);
  log(`directory ${RC.err ? 'FAILED ' + RC.err : 'ok'} in ${Date.now() - t0} ms: ${RC.popular?.length || 0} popular, ${RC.facets?.tags?.length || 0} genres, ${RC.facets?.countries?.length || 0} countries`);
  t0 = Date.now(); const jazz = await invoke('radio_search', { query: 'jazz', limit: 30 }).catch(e => (log('search failed ' + e), []));
  { const cs = countries(); log(`countries: ${cs.length} total, e.g. ${cs.slice(0, 3).map(c => c[1]).join(', ')} ... ${cs.slice(-2).map(c => c[1] + ' (' + c[2] + ')').join(', ')}`); }
  { await sleep(300); const g = $('#cGrid').children.length; $('#cFind').value = 'tuv'; $('#cFind').oninput(); log(`countries view: ${g} tiles, filter "tuv" -> ${[...$('#cGrid').querySelectorAll('b')].map(b => b.textContent).join(', ') || 'none'}`);
    const small = countries().slice(-1)[0]; if (small) { const l = await invoke('radio_search', { country: small[0], limit: 80 }).catch(e => String(e)); log(`smallest country ${small[1]}: ${Array.isArray(l) ? l.length + ' stations' : l}`); } home(); }
  log(`search "jazz": ${jazz.length} stations in ${Date.now() - t0} ms, e.g. ${jazz.slice(0, 3).map(s => s.title).join(' | ')}`);
  const pick = (RC.popular || []).filter(s => !s.hls).slice(0, 3);
  for (const st of pick) {
    t0 = Date.now(); playList([st], 0); let started = 0;
    for (let k = 0; k < 80; k++) { await sleep(250); if (!started && au().currentTime > 0.3) started = Date.now() - t0; }
    const title = await invoke('radio_now').catch(() => '');
    log(`"${st.title}" (${st.codec} ${st.bitrate}k): ${started ? 'playing after ' + started + ' ms' : 'NOT playing'}, t=${au().currentTime.toFixed(1)}s ready=${au().readyState} live-ui=${document.body.classList.contains('live')} now="${title}" shown="${$('#title').textContent}"`);
  }
  au().pause();
  for (const st of pick) { delete S.plays[st.id]; } S.history = S.history.filter(h => !pick.some(p => p.id === h.id));
  S.mode = prevMode; save(); log('done');
  await sleep(7000); T?.window?.getCurrentWindow?.()?.close();
});
})();
