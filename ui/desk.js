// RI Music desktop extras: media keys / tray actions, offline downloads, "don't play again", light & dark, custom CSS,
// lyric options and mini-player styles.
(() => {
const logd = m => invoke('log', { msg: String(m) }).catch(() => {});
const Y = () => (S.sys ||= {});

/* ---------- media keys, KDE media widget and tray menu (they all arrive as "remote" events) ---------- */
T?.event?.listen?.('remote', e => {
  const a = String(e.payload), a0 = au(); logd('remote action: ' + a);
  if (a === 'playpause') toggle(); else if (a === 'play') { if (a0.paused) toggle(); } else if (a === 'pause') { if (!a0.paused) toggle(); }
  else if (a === 'next') next(); else if (a === 'prev') prev();
}).catch?.(() => {});
let msig = '';
setInterval(() => {
  const a = au(), t = cur, title = t ? (t.live || t.title) : '', artist = t ? (t.live ? t.title : t.artist || '') : '', dur = t && !isLive(t) && finiteDur(a) ? a.duration : (t?.duration || 0);
  const sig = [t?.id, title, !a.paused, Math.round(dur)].join('|'); if (sig === msig) return; msig = sig;
  invoke('media_set', { title, artist, art: t?.thumb || '', playing: !!t && !a.paused, length: dur || 0, has: !!t }).catch(() => {});
}, 1000);

/* ---------- offline downloads ---------- */
const DLX = window.DLX = {
  items: [], poll: 0,
  path: id => { const e = DLX.items.find(x => x.id === id && x.state === 'done' && x.path); return e ? e.path : ''; },
  get: id => DLX.items.find(x => x.id === id),
  has: id => !!DLX.get(id) && DLX.get(id).state !== 'error',
  async refresh() {
    try { DLX.items = (await invoke('dl_list')) || []; } catch {}
    clearTimeout(DLX.poll); if (DLX.items.some(x => x.state === 'running')) DLX.poll = setTimeout(DLX.refresh, 2000);
    DLX.onChange?.(); markDl();
  },
  async start(t) {
    if (!t || isLive(t)) return toast('Radio can\'t be downloaded');
    if (!t.url || /^direct:/.test(t.url)) return toast('That one is already on this computer');
    try { await invoke('dl_start', { id: t.id, title: clean(t.title), artist: t.artist || '', thumb: t.thumb || '', url: t.url }); toast('Downloading "' + clean(t.title) + '"…', 3000); DLX.refresh(); }
    catch (e) { toast('Download failed: ' + e, 6000); }
  },
  async remove(id) { await invoke('dl_remove', { id }).catch(() => {}); toast('Removed from downloads'); DLX.refresh(); },
  toggle(t) { DLX.has(t.id) ? DLX.remove(t.id) : DLX.start(t); },
};
DLX.onChange = () => { window.LIB?.refreshIfDl?.(); window.SETTINGS?.refreshDl?.(); };
DLX.refresh();
const downIc = '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>';
const thumbDn = '<path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/>';
{ const bar = $('.np-bottom'), heart = $('#npHeart');
  heart.insertAdjacentHTML('afterend', `<button class="npi" id="npDl" title="Download for offline listening">${IC(downIc)}</button><button class="npi" id="npDis" title="Don't play this again">${IC(thumbDn)}</button>`);
  $('#npDl').onclick = () => cur && DLX.toggle(cur); $('#npDis').onclick = () => cur && dislike(cur); }
function markDl() { const b = $('#npDl'); if (!b) return; const e = cur && DLX.get(cur.id); b.classList.toggle('on', !!e && e.state === 'done'); b.classList.toggle('busy', !!e && e.state === 'running'); b.title = e ? (e.state === 'done' ? 'Downloaded · click to remove' : e.state === 'running' ? 'Downloading…' : 'Download failed · click to retry') : 'Download for offline listening'; }
const markDis = () => $('#npDis')?.classList.toggle('on', !!cur && !!S.disliked?.[cur.id]);
hooks.onBegin.push(() => { markDl(); markDis(); });

/* ---------- "don't play this again": skipped whenever it comes up by itself ---------- */
function dislike(t) {
  S.disliked ||= {}; if (S.disliked[t.id]) { delete S.disliked[t.id]; toast('Allowed again'); } else { S.disliked[t.id] = 1; toast('Won\'t play "' + clean(t.title) + '" again'); if (cur && cur.id === t.id && queue.length > 1) next(); }
  save(); markDis();
}
let pickedAt = 0, skipRun = 0;
addEventListener('pointerdown', e => { if (e.target.closest('.card[data-l],.tr,.upi,.qi,.flow-i,.spine,.sp-play,.feat,.art-b,#npPlay')) pickedAt = Date.now(); }, true);
const _pc = window.playCurrent;
window.playCurrent = function () {
  const t = queue[qi];
  if (t && S.disliked?.[t.id] && Y().skipDis !== false && Date.now() - pickedAt > 900 && queue.length > 1 && skipRun < 8) { skipRun++; logd('skipped disliked: ' + t.title); toast('Skipped a song you disliked'); return next(); }
  skipRun = 0; return _pc.apply(this, arguments);
};
window.DESK = { dislike };
window.__deskPick = () => { pickedAt = 0; };

/* ---------- light / dark / auto ---------- */
const mq = matchMedia('(prefers-color-scheme: light)');
function applyTheme() { const m = Y().theme || 'dark', light = m === 'light' || (m === 'auto' && mq.matches); document.body.classList.toggle('light', light); }
mq.addEventListener?.('change', applyTheme);

/* ---------- custom CSS (a style file of your own) ---------- */
const userCss = document.createElement('style'); userCss.id = 'userCss'; document.head.appendChild(userCss);
const applyCss = () => { userCss.textContent = Y().css || ''; };

/* ---------- lyrics options, mini player style ---------- */
function applyDesk() {
  const y = Y(), b = document.body.classList, st = $('#stage');
  applyTheme(); applyCss();
  b.toggle('lyrts', !!y.lyrTime);
  ['off', 'blur', 'dyn'].forEach(k => st.classList.toggle('lb-' + k, (y.lyrBg || 'blur') === k));
  ['solid', 'glass', 'ghost'].forEach(k => b.toggle('mini-' + k, (y.mini || 'solid') === k));
}
const art = t => { const u = (t && t.thumb) || ''; $('.np-bg').style.setProperty('--art', u ? `url("${u.replace(/"/g, '%22')}")` : 'none'); };
hooks.onBegin.push(art);
window.DESKX = { applyDesk };
applyDesk(); setTimeout(applyDesk, 400);
/* test songs ("gl:" ids) left by the self-tests must never show up in the library or restore as the queue */
const junkId = id => /^gl:|^(ytm:|youtube:)?([a-d])\2{10}$/.test(id), isJunk = t => t && typeof t.id === 'string' && junkId(t.id);
function purgeJunk() {
  try { S.history = (S.history || []).filter(t => !isJunk(t)); for (const k of Object.keys(S.plays || {})) if (junkId(k)) delete S.plays[k]; S.liked = (S.liked || []).filter(id => !junkId(String(id)));
    (S.playlists || []).forEach(p => { p.tracks = p.tracks.filter(t => !isJunk(t)); }); } catch {}
  try { const r = JSON.parse(localStorage.getItem('ri.last') || 'null'); if (r && (r.queue || []).some(isJunk)) localStorage.removeItem('ri.last'); } catch {}
}
purgeJunk();
const _init = window.RI.init; window.RI.init = function () { purgeJunk(); applyDesk(); return _init.apply(this, arguments); };

/* ---------- headless test (RI_SELFTEST=desk): downloads, offline play, dislike skipping, light theme ---------- */
invoke('selftest').then(async m => {
  if (m !== 'desk') return; const sl = ms => new Promise(r => setTimeout(r, ms)), L = x => logd('desk test: ' + x);
  await sl(2500);
  const mk = (id, title) => ({ id: 'ytm:' + id, title, artist: 'Test', duration: 200, thumb: '', source: 'ytmusic', url: 'https://music.youtube.com/watch?v=' + id });
  // 1. keep media-key checks possible from outside: play a real song first
  const A = mk('wU26xVT_vBU', 'One More Time'); playList([A], 0);
  for (let k = 0; k < 120 && !(au().currentTime > 2); k++) await sl(250);
  L(`playing for the media-key check: t=${au().currentTime.toFixed(1)}s`); await sl(1500);
  // 2. download -> offline file
  const t0 = Date.now(); await DLX.start(A);
  for (let k = 0; k < 150; k++) { await sl(1000); await DLX.refresh(); const e = DLX.get(A.id); if (e && e.state !== 'running') break; }
  const e = DLX.get(A.id); L(`download: ${e ? e.state : 'none'} in ${Date.now() - t0} ms path=${e && e.path} size=${e && (e.size / 1048576).toFixed(2)} MB err=${e && e.err}`);
  if (e && e.state === 'done') {
    urlCache.clear(); const u = await getUrl(A, true); L('offline url: ' + u.slice(0, 60));
    au().pause(); au().src = u; await au().play().catch(x => L('offline play error ' + x)); await sl(2500);
    L(`offline playback: t=${au().currentTime.toFixed(1)}s ready=${au().readyState} dur=${(au().duration || 0).toFixed(0)}s`);
    au().pause();
  }
  // 3. dislike skipping (logic only)
  const B = mk('aaaaaaaaaaa', 'Song B'), C = mk('bbbbbbbbbbb', 'Song C'), D = mk('ccccccccccc', 'Song D');
  S.disliked = { [C.id]: 1 }; queue = [B, C, D]; qi = 0; cur = B; pickedAt = 0; next(); await sl(800);
  L(`dislike: after next() from B the song is "${cur && cur.title}" (expect Song D, skipping disliked Song C)`);
  delete S.disliked; au().pause();
  // 4. light theme
  Y().theme = 'light'; applyDesk(); const bgc = getComputedStyle($('#app')).backgroundColor; L(`light theme: body.light=${document.body.classList.contains('light')} app bg=${bgc}`);
  Y().theme = 'dark'; applyDesk();
  await DLX.remove(A.id); await sl(500); L(`cleanup: downloads left ${DLX.items.length}`);
  S.history = S.history.filter(h => h.id !== A.id); delete S.plays[A.id]; save();
  L('done'); await sl(5000); T?.window?.getCurrentWindow?.()?.close();
});

/* ---------- headless gapless test (RI_SELFTEST=gapless): two generated tones, measure the silence between them ---------- */
invoke('selftest').then(async m => {
  if (m !== 'gapless') return; const sl = ms => new Promise(r => setTimeout(r, ms)), L = x => logd('gapless test: ' + x);
  await sl(2500);
  const dir = await invoke('gapless_files').catch(e => (L('files failed ' + e), null)); if (!dir) return;
  const mk = (n) => ({ id: 'gl:' + n, title: 'Tone ' + n, artist: 'Test', duration: 6, thumb: '', source: 'local', url: 'direct:file:' + dir + '/_gl_' + n + '.wav' });
  const run = async on => {
    S.fx.gapless = on; S.fx.cross = 0; window.__gapless = 0; urlCache.clear(); pre = null; ap = 0; fading = false; players.forEach(p => { p.pause(); p.removeAttribute('src'); p.load(); }); await sl(300);
    const A = mk('a'), B = mk('b'); let aLast = 0, bFirst = 0, lastA = -1;
    const poll = setInterval(() => {   // every 4 ms: when was A last really advancing, and when did B first really play
      const now = performance.now();
      for (const p of players) {
        const isA = p.src.includes('_gl_a'), isB = p.src.includes('_gl_b');
        if (isA && !p.paused && p.currentTime !== lastA) { aLast = now; lastA = p.currentTime; }
        if (isB && !p.paused && p.currentTime > .02 && !bFirst) bFirst = now;
      }
    }, 4);
    playList([A, B], 0);
    for (let k = 0; k < 100 && !(cur && cur.id === 'gl:b' && au().currentTime > .6); k++) await sl(200);
    clearInterval(poll);
    L(`gapless ${on ? 'ON ' : 'OFF'}: second tone playing=${!!(cur && cur.id === 'gl:b' && au().currentTime > .5)}, timer handovers=${window.__gapless}, silence between the songs ≈ ${bFirst && aLast ? Math.round(bFirst - aLast) : '?'} ms (negative = the next song was already playing)`);
    au().pause(); queue = []; qi = -1; cur = null; await sl(400);
  };
  await run(false); await run(true);
  purgeJunk(); save();
  L('done'); await sl(4000); T?.window?.getCurrentWindow?.()?.close();
});

/* ---------- headless performance test (RI_SELFTEST=perf): frame rate while scrolling each main screen ---------- */
invoke('selftest').then(async m => {
  if (m !== 'perf') return; const sl = ms => new Promise(r => setTimeout(r, ms)), L = x => logd('perf test: ' + x);
  await sl(3000);
  const measure = async (name, ms = 3500) => {
    const f = []; let last = performance.now(), run = true; const tick = t => { f.push(t - last); last = t; if (run) requestAnimationFrame(tick); }; requestAnimationFrame(tick);
    let dir = 1; const mn = $('#main');
    const iv = setInterval(() => { mn.scrollTop += dir * 16; if (mn.scrollTop <= 0) dir = 1; if (mn.scrollTop + mn.clientHeight >= mn.scrollHeight - 2) dir = -1; }, 16);
    await sl(ms); run = false; clearInterval(iv); mn.scrollTop = 0;
    f.shift(); f.sort((a, b) => a - b); const avg = f.reduce((a, b) => a + b, 0) / f.length;
    L(`${name}: ${Math.round(1000 / avg)} fps, p95 frame ${f[Math.floor(f.length * .95)].toFixed(0)} ms, worst ${f[f.length - 1].toFixed(0)} ms, slow frames (>33 ms) ${f.filter(x => x > 33).length}/${f.length}, page height ${mn.scrollHeight}px`);
  };
  const keep = document.body.className;
  document.body.classList.remove('sleeves'); setMode('music'); await sl(900); await measure('home, disc covers');
  document.body.classList.add('sleeves'); renderHome(); await sl(900); await measure('home, vinyl sleeves');
  document.body.classList.remove('sleeves'); SHELL.nav('library'); await sl(900); await measure('library shelf', 2500);
  setMode('radio'); for (let k = 0; k < 40 && !$('#cGrid'); k++) await sl(250); await sl(1200); await measure('radio home (234 countries)');
  setMode('music'); document.body.className = keep; L('done'); await sl(3000); T?.window?.getCurrentWindow?.()?.close();
});

/* ---------- headless retry test (RI_SELFTEST=retry): songs that can never play must not cause a retry storm ---------- */
invoke('selftest').then(async m => {
  if (m !== 'retry') return; const sl = ms => new Promise(r => setTimeout(r, ms)), L = x => logd('retry test: ' + x);
  await sl(2500); window.__errN = 0;
  const bad = i => ({ id: 'gl:bad' + i, title: 'Broken ' + i, artist: 'Test', duration: 100, thumb: '', source: 'local', url: 'direct:file:/nowhere/_missing_' + i + '.wav' });
  playList([0, 1, 2, 3, 4, 5, 6, 7].map(bad), 0);
  for (const sec of [5, 10, 20, 30]) { await sl(sec === 5 ? 5000 : sec === 10 ? 5000 : 10000); L(`after ${sec} s: ${window.__errN} failed attempts so far, now on "${cur && cur.title}", paused=${au().paused}`); }
  L(`result: ${window.__errN} failed attempts in 30 s (the old loop did about 6 per second = 180 or more)`);
  purgeJunk(); save(); L('done'); await sl(3000); T?.window?.getCurrentWindow?.()?.close();
});

/* ---------- headless recovery test (RI_SELFTEST=recover:http://127.0.0.1:PORT): streams that die, break off or freeze must go on at the same second ---------- */
invoke('selftest').then(async m => {
  if (!m.startsWith('recover:')) return; const [base, only] = m.slice(8).split('#'), sl = ms => new Promise(r => setTimeout(r, ms)), L = x => logd('recover test: ' + x);
  await sl(2500); S.fx.cross = 0; S.fx.gapless = false; players.forEach(p => p.muted = true);
  const real = getUrl, calls = {}; getUrl = t => { const n = calls[t.id] = (calls[t.id] || 0) + 1; return Promise.resolve(base + '/' + (n === 1 ? t.kind_ : 'good') + '?' + t.id + n); };
  const mk = k => ({ id: 'gl:' + k, kind_: k, title: k, artist: 'Test', duration: 20, thumb: '', source: 'local', url: 'direct:file:/x' });
  for (const k of only ? only.split(',') : ['good', 'dead', 'cut', 'freeze', 'offline']) {   // add #cut,freeze to the address to run only those
    const t = mk(k), after = mk('good'); after.id = 'gl:after'; if (k === 'offline') { t.kind_ = 'dead'; Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }); }
    let max = 0, back = 0, skipped = false; const t0 = Date.now(), plays0 = S.history.length; playList([t, after], 0);
    while (Date.now() - t0 < 45000) {
      await sl(100); const ct = au().currentTime; if (cur !== t) { skipped = max < 17; break; }
      if (k === 'offline' && Date.now() - t0 > 4000 && navigator.onLine === false) { delete navigator.onLine; if (navigator.onLine === false) Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true }); dispatchEvent(new Event('online')); }
      if (ct > .5 && ct < max - 2) back = Math.max(back, max - ct); if (ct > max) max = ct;
    }
    L(`${!skipped && max > 17 && back < 2 ? 'PASS' : 'FAIL'} ${k}: played to ${max.toFixed(1)} of 20 s in ${((Date.now() - t0) / 1000).toFixed(1)} s, streams used ${calls[t.id]}, jumped back ${back.toFixed(1)} s, counted as ${S.history.length - plays0 - (cur === t ? 0 : 1)} play(s)`);
    au().pause(); queue = []; qi = -1; await sl(300);
  }
  getUrl = real; purgeJunk(); L('done'); await sl(1500); T?.window?.getCurrentWindow?.()?.close();
});

/* ---------- headless speed test (RI_SELFTEST=fast): nothing prepared, straight from YouTube ---------- */
invoke('selftest').then(async m => {
  if (m !== 'fast') return; const sl = ms => new Promise(r => setTimeout(r, ms)), L = x => logd('fast test: ' + x);
  await sl(5000); S.fx.cross = 0; players.forEach(p => p.muted = true);
  const until = async (f, max) => { const t0 = performance.now(); while (performance.now() - t0 < max) { if (f()) return Math.round(performance.now() - t0); await sl(15); } return -1; };
  const mk = id => ({ id, title: id, artist: 'Test', duration: 0, thumb: '', source: 'ytmusic', url: 'https://www.youtube.com/watch?v=' + id });
  const l = ['fJ9rUzIMcZQ', 'kJQP7kiw5Fk', 'JGwWNGJdvx8', 'hTWKbfoikeg'].map(mk);
  for (const r of ['first', 'again']) for (const t of l) {
    au().pause(); await sl(300); dropUrl(t.id); playList([t], 0); const ms = await until(() => cur === t && au().currentTime > .05 && !au().paused, 30000);
    let sk = ''; if (r === 'first') { await sl(700); au().currentTime = au().duration * .7; const at = au().duration * .7; sk = `, jump to 70 %: ${await until(() => au().currentTime > at + .1 && !au().seeking, 30000)} ms`; }
    L(`${r} ${t.id}: sound in ${ms} ms${sk}`); await sl(r === 'first' ? 2500 : 200);
  }
  au().pause();
  for (const mode of ['music', 'video']) for (const q of ['daft punk', 'fairuz']) { const t0 = performance.now(); const x = await invoke('search', { query: q, mode }).catch(e => 'error ' + e); L(`search ${mode} "${q}": ${Array.isArray(x) ? x.length + ' results' : x} in ${Math.round(performance.now() - t0)} ms`); }
  for (const t of l.slice(0, 2)) { const v = document.createElement('video'); v.muted = true; const t0 = performance.now(); try { v.src = await invoke('video_url', { url: t.url, height: 720 }); const a = Math.round(performance.now() - t0); v.play().catch(() => {}); await until(() => v.currentTime > .05, 20000); L(`video ${t.id}: address in ${a} ms, moving picture in ${Math.round(performance.now() - t0)} ms, ${v.videoWidth}x${v.videoHeight}`); } catch (e) { L('video failed: ' + e); } v.removeAttribute('src'); v.load(); }
  L('done'); await sl(1500); T?.window?.getCurrentWindow?.()?.close();
});

/* ---------- headless heat test (RI_SELFTEST=heat): holds each screen for a while so its CPU use can be measured from outside ---------- */
invoke('selftest').then(async m => {
  if (m !== 'heat') return; const sl = ms => new Promise(r => setTimeout(r, ms)), L = x => logd('heat test: ' + x);
  await sl(3000); const dir = await invoke('gapless_files'); players.forEach(p => p.muted = true);
  const t = { id: 'gl:a', title: 'Tone', artist: 'Test', duration: 6, thumb: 'ri.png', source: 'local', url: 'direct:file:' + dir + '/_gl_a.wav' };
  const phase = async name => { await sl(3000); L('phase ' + name); await sl(12000); };
  await phase('quiet');
  repeat = true; playList([t], 0);
  await phase('home');
  toggleStage(); await phase('player');
  document.body.classList.add('idle'); vizCheck?.(); await phase('background');
  L('done'); au().pause(); purgeJunk(); T?.window?.getCurrentWindow?.()?.close();
});
})();
