// RI Music plugins: equalizer, normalizer, visualizer, design themes, mini player, scrobbling, Discord.
// Shares the global scope with app.js (players, S, au, invoke, $, pop, toast, hooks ...).
(() => {
const log = m => invoke('log', { msg: String(m) }).catch(() => {});
addEventListener('error', e => log('JS error: ' + e.message + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno));
addEventListener('unhandledrejection', e => log('Promise: ' + (e.reason?.message || e.reason) + ' [' + (e.reason?.name || '') + '] ' + String(e.reason?.stack || '').split('\n').slice(0, 3).join(' | ')));
{ const _play = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { const r = _play.apply(this, arguments); if (r && r.catch) r.catch(err => log('media.play() rejected: ' + (err && err.name) + ' src=' + (this.src || '').slice(0, 48) + ' ready=' + this.readyState + ' err=' + (this.error && this.error.code))); return r; }; }

document.addEventListener('error', e => { if (e.target && e.target.tagName === 'IMG') log('image failed: ' + (e.target.src || '').slice(0, 90)); }, true);

/* ---------- settings with defaults ---------- */
const UI0 = { theme: 'obsidian', square: false, aurora: true, anim: true, blur: 30, accent: '', viz: 'off', saver: false, norm: false, discord: false, dcid: '', aurAnim: false, idleSave: true, idleSec: 20, skipSil: false, mono: false, bal: 0 };
const U = () => { if (!S.ui) S.ui = {}; for (const k in UI0) if (!(k in S.ui)) S.ui[k] = UI0[k]; return S.ui; };
const EQ = () => (S.eq = Array.isArray(S.eq) && S.eq.length === 10 ? S.eq : new Array(10).fill(0));
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
// menus can open as a popover or be drawn inside the Settings screen
const popIn = (html, x, y, root) => root ? (root.innerHTML = html, root) : pop(html, x, y);

/* ---------- Web Audio graph: EQ -> normalizer -> analyser ---------- */
let actx = null, pre, bands = [], comp, pan, analyser, fdata, tdata;
const FREQ = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
players.forEach(p => { p.crossOrigin = 'anonymous'; });
function graph() {
  if (actx) { if (actx.state === 'suspended') actx.resume(); return; }
  try {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    pre = actx.createGain();
    bands = FREQ.map((f, i) => { const b = actx.createBiquadFilter(); b.type = i === 0 ? 'lowshelf' : i === 9 ? 'highshelf' : 'peaking'; b.frequency.value = f; b.Q.value = 1.1; return b; });
    comp = actx.createDynamicsCompressor(); analyser = actx.createAnalyser(); analyser.fftSize = 1024; analyser.smoothingTimeConstant = .8;
    fdata = new Uint8Array(analyser.frequencyBinCount); tdata = new Uint8Array(analyser.fftSize);
    let n = pre; bands.forEach(b => { n.connect(b); n = b; }); n.connect(comp); pan = actx.createStereoPanner(); comp.connect(pan); analyser.connect(actx.destination); fxChain();
    players.forEach(p => actx.createMediaElementSource(p).connect(pre));
    applyEq(); applyNorm(); applyChan(); if (actx.state === 'suspended') actx.resume();
  } catch (e) { log('graph failed: ' + e); actx = null; }
}
// sound mods (mods.js) sit between the balance and the visualizer: fxMake(ctx, input, output) wires them and returns how to undo it
let fxMake = null, fxUndo = null;
function fxChain() { if (!pan) return; try { fxUndo?.(); } catch {} fxUndo = null; pan.disconnect(); if (fxMake) { try { fxUndo = fxMake(actx, pan, analyser) || null; return; } catch (e) { log('sound mod: ' + e); fxMake = null; pan.disconnect(); } } pan.connect(analyser); }
const flatEq = () => EQ().every(g => g === 0), needGraph = () => !flatEq() || U().norm || U().skipSil || U().mono || !!U().bal || !!fxMake;
// mono: mix both channels into one (one earbud, odd recordings); balance: lean left or right
function applyChan() { if (!pre) return; pre.channelCountMode = U().mono ? 'explicit' : 'max'; pre.channelCount = U().mono ? 1 : 2; pan.pan.value = (U().bal || 0) / 100; }

/* ---------- skip silences: quiet stretches (long intros, gaps, hidden-track silence) are jumped over ---------- */
let silFor = 0, silToast = 0;
setInterval(() => {
  const p = au();
  if (!U().skipSil || !analyser || p.paused || p.readyState < 3 || isLive(cur) || !finiteDur(p) || fading || p.currentTime < .5) { silFor = 0; return; }
  analyser.getByteTimeDomainData(tdata); let e = 0; for (let i = 0; i < tdata.length; i++) { const x = (tdata[i] - 128) / 128; e += x * x; }
  if (Math.sqrt(e / tdata.length) < .004) silFor += .25; else silFor = 0;     // about -48 dB
  if (silFor < 1) return;
  if (p.duration - p.currentTime < 5) { silFor = 0; log('skip silence: end of "' + (cur?.title || '') + '"'); next(); return; }
  p.currentTime = Math.min(p.duration - 1, p.currentTime + 1.5);
  if (Date.now() - silToast > 8000) { silToast = Date.now(); toast('Skipping silence…'); log('skip silence at ' + p.currentTime.toFixed(1) + 's of "' + (cur?.title || '') + '"'); }
}, 250);

/* ---------- output device: route this app's sound to a chosen speaker / headset ---------- */
let routeT = 0;
const route = () => { clearTimeout(routeT); if (!S.fx.out) return; routeT = setTimeout(() => invoke('audio_route', { sink: S.fx.out }).catch(e => log('route: ' + e)), 700); };
hooks.onBegin.push(route); players.forEach(p => p.addEventListener('playing', route));
hooks.beforePlay.push(() => { if (needGraph()) graph(); else if (actx && actx.state === 'suspended') actx.resume(); });
const applyEq = () => bands.forEach((b, i) => b.gain.value = EQ()[i]);
function applyNorm() {
  if (!comp) return; const on = U().norm;
  comp.threshold.value = on ? -26 : 0; comp.ratio.value = on ? 5 : 1; comp.knee.value = on ? 24 : 0; comp.attack.value = .004; comp.release.value = .25; pre.gain.value = on ? 1.35 : 1;
}
const PRESETS = { Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 'Bass boost': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0], Treble: [0, 0, 0, 0, 0, 1, 2, 4, 5, 6], Vocal: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1], Rock: [5, 4, 2, -1, -2, -1, 2, 3, 4, 5], Electronic: [5, 4, 1, 0, -2, 2, 1, 2, 4, 5], Lounge: [-3, -2, 0, 2, 3, 2, 0, -1, -2, -3], Acoustic: [4, 4, 3, 1, 1, 1, 3, 3, 3, 2] };
function eqMenu(x, y, root) {
  graph();
  const lab = f => f >= 1000 ? f / 1000 + 'k' : f;
  const p = popIn(`<div class="hd">Equalizer ${actx ? '' : '<span style="text-transform:none">(starts with the first song)</span>'}</div>
    <div class="chips">${Object.keys(PRESETS).map(n => `<button class="chip" data-p="${n}">${n}</button>`).join('')}</div>
    <div class="eqwrap">${FREQ.map((f, i) => `<div class="band"><div class="trk" data-i="${i}"><i class="fillb"></i><i class="knob"></i></div><span>${lab(f)}</span></div>`).join('')}</div>`, x, y, root);
  const paint = () => p.querySelectorAll('.trk').forEach(t => {
    const g = EQ()[+t.dataset.i], top = (12 - g) / 24 * 100, f = t.querySelector('.fillb');
    t.querySelector('.knob').style.top = top + '%'; f.style.top = Math.min(top, 50) + '%'; f.style.height = Math.abs(top - 50) + '%';
  });
  paint();
  p.querySelectorAll('.trk').forEach(t => {
    const set = e => { const r = t.getBoundingClientRect(); EQ()[+t.dataset.i] = Math.round(clampN(12 - (e.clientY - r.top) / r.height * 24, -12, 12) * 2) / 2; applyEq(); paint(); save(); };
    t.onpointerdown = e => { t.setPointerCapture(e.pointerId); set(e); t.onpointermove = set; };
    t.onpointerup = () => { t.onpointermove = null; };
    t.ondblclick = () => { EQ()[+t.dataset.i] = 0; applyEq(); paint(); save(); };
  });
  p.querySelectorAll('.chip').forEach(c => c.onclick = () => { S.eq = PRESETS[c.dataset.p].slice(); applyEq(); paint(); save(); });
}

/* ---------- visualizer (ring around the disc / bars / wave) ---------- */
const cv = document.createElement('canvas'); cv.id = 'viz'; $('#npVisual').appendChild(cv);
const g2 = cv.getContext('2d'); let raf = 0, cols = [[250, 45, 85], [18, 181, 255]], colT = 0;
function readCols() { const cs = getComputedStyle(document.documentElement); const c = n => (cs.getPropertyValue(n).match(/[\d.]+/g) || []).slice(0, 3).map(Number); const a = c('--c1'), b = c('--c3'); if (a.length === 3 && b.length === 3) cols = [a, b]; }
const mix = k => cols[0].map((v, i) => Math.round(v + (cols[1][i] - v) * k));
let lastDraw = 0;
function loop(ts) {
  raf = requestAnimationFrame(loop); if (!actx || !analyser || ts - lastDraw < 32) return; lastDraw = ts;
  if (ts - colT > 1500) { colT = ts; readCols(); }
  const dpr = Math.min(devicePixelRatio || 1, 1.5) * .5, W = cv.clientWidth, H = cv.clientHeight;   // half-resolution canvas: soft rays, far cheaper to update
  if (cv.width !== (W * dpr | 0) || cv.height !== (H * dpr | 0)) { cv.width = W * dpr; cv.height = H * dpr; }
  g2.setTransform(dpr, 0, 0, dpr, 0, 0); g2.clearRect(0, 0, W, H); g2.lineCap = 'round';
  const mode = (U().viz === 'ring' && $('#stage').dataset.skin !== 'vinyl') ? 'bars' : U().viz;
  if (mode === 'wave') {
    analyser.getByteTimeDomainData(tdata); g2.beginPath();
    for (let i = 0; i < tdata.length; i += 4) { const x = i / tdata.length * W, y = H * .86 + (tdata[i] - 128) / 128 * 70; i ? g2.lineTo(x, y) : g2.moveTo(x, y); }
    g2.strokeStyle = `rgba(${mix(.5)},.75)`; g2.lineWidth = 3; g2.stroke(); return;
  }
  analyser.getByteFrequencyData(fdata);
  if (mode === 'bars') {
    const n = 64, w = W / n;
    for (let i = 0; i < n; i++) { const v = fdata[(i * 3.2) | 0] / 255, h = Math.max(3, v * H * .3); g2.fillStyle = `rgba(${mix(i / n)},${.25 + v * .55})`; g2.beginPath(); g2.roundRect(i * w + 2, H - h, w - 4, h, 4); g2.fill(); }
    return;
  }
  const m = Math.min(W, H), cx = W / 2, cy = H / 2, r0 = m * .443, n = 84;   // rays live on the platter rim, never leave the art column
  g2.lineWidth = Math.max(2.5, m * .007);
  for (let i = 0; i < n; i++) {
    const a = i / n * Math.PI * 2 - Math.PI / 2, mm = i < n / 2 ? i : n - 1 - i, v = fdata[(mm * 1.6) | 0] / 255, l = m * .004 + v * m * .05;
    g2.strokeStyle = `rgba(${mix(i < n / 2 ? i / (n / 2) : (n - i) / (n / 2))},${.3 + v * .6})`;
    g2.beginPath(); g2.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); g2.lineTo(cx + Math.cos(a) * (r0 + l), cy + Math.sin(a) * (r0 + l)); g2.stroke();
  }
}
function vizCheck() {
  const want = !$('#stage').classList.contains('hidden') && !au().paused && U().viz !== 'off' && !document.body.classList.contains('mini') && !document.body.classList.contains('idle') && !document.body.classList.contains('saver');
  if (want && !actx) graph();
  if (want && actx && !raf) raf = requestAnimationFrame(loop);
  if (!want && raf) { cancelAnimationFrame(raf); raf = 0; g2.clearRect(0, 0, cv.width, cv.height); }
}
new MutationObserver(vizCheck).observe($('#stage'), { attributes: true, attributeFilter: ['class'] });
hooks.onState.push(vizCheck);

/* ---------- design: themes + toggles ---------- */
const THEMES = {
  obsidian: null,
  neon: ['#ff2bd6', '#7a2bff', '#00e5ff'], sunset: ['#ff7a18', '#ff2d55', '#8e2de2'], ocean: ['#00c6ff', '#0072ff', '#00ffa3'],
  matcha: ['#7bed9f', '#2ed573', '#1e90ff'], rose: ['#ff9a9e', '#fbc2eb', '#a18cd1'], ytm: ['#ff0033', '#ff4e45', '#7a0019'], mono: ['#ffffff', '#9aa0a6', '#5f6368'],
};
const THEME_NAMES = { obsidian: 'Obsidian (follows art)', neon: 'Neon', sunset: 'Sunset', ocean: 'Ocean', matcha: 'Matcha', rose: 'Rosé', ytm: 'Classic Red', mono: 'Mono' };
// an old or small computer (4 processor threads or fewer, or a graphics chip that only pretends) gets Light mode by itself, once; the switch stays yours
function weakMachine() {
  let gpu = ''; try { const g = document.createElement('canvas').getContext('webgl'), d = g.getExtension('WEBGL_debug_renderer_info'); gpu = String(g.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : g.RENDERER)); g.getExtension('WEBGL_lose_context')?.loseContext(); } catch {}
  return (navigator.hardwareConcurrency || 8) <= 4 || /llvmpipe|softpipe|swiftshader|basic render/i.test(gpu);
}
function applyUi() {
  if (U().lightChecked === undefined) { U().lightChecked = true; if (weakMachine()) { U().saver = true; toast('Light mode is on, so this computer stays cool. You can change it in Settings.', 7000); save(); } }
  const u = U(), r = document.documentElement.style, th = THEMES[u.theme], b = document.body.classList;
  if (th) { r.setProperty('--c1', th[0]); r.setProperty('--c2', th[1]); r.setProperty('--c3', th[2]); }
  else if (window.__wasFixed) { ['--c1', '--c2', '--c3'].forEach(k => r.removeProperty(k)); if (cur) paletteFrom(cur.thumb, cur.title); }
  window.__wasFixed = !!th;
  u.accent ? r.setProperty('--accent', u.accent) : r.removeProperty('--accent');
  r.setProperty('--blur', u.blur + 'px');
  b.toggle('square', u.square); b.toggle('noaurora', !u.aurora); b.toggle('noanim', !u.anim); b.toggle('aurAnim', !!u.aurAnim); b.toggle('saver', !!u.saver);
  readCols(); applyNorm();
}
function uiMenu(x, y) {
  const u = U(), sw = k => `<i class="sw ${u[k] ? 'on' : ''}"></i>`;
  const html = `<div class="hd">Theme</div><div class="themes">${Object.keys(THEMES).map(k => { const t = THEMES[k] || ['#fa2d55', '#6a4cff', '#12b5ff']; return `<button class="theme ${u.theme === k ? 'sel' : ''}" data-t="${k}" style="--a:${t[0]};--b:${t[1]};--c:${t[2]}" title="${THEME_NAMES[k]}"><i></i><span>${THEME_NAMES[k].split(' ')[0]}</span></button>`; }).join('')}</div>
    <div class="hd">Look</div>
    <div class="it" data-t2="square"><span>Square covers (instead of discs)</span>${sw('square')}</div>
    <div class="it" data-t2="aurora"><span>Aurora background</span>${sw('aurora')}</div>
    <div class="it" data-t2="anim"><span>Animations</span>${sw('anim')}</div>
    <div class="it" data-t2="aurAnim"><span>Moving background (uses more battery)</span>${sw('aurAnim')}</div>
    <div class="it" data-t2="saver"><span>Light mode (no blur, nothing spins: cool and smooth)</span>${sw('saver')}</div>
    <div class="it" data-t2="idleSave"><span>Auto-save power when idle (20 s untouched or window in background)</span>${sw('idleSave')}</div>
    <div class="hd">Glass blur · ${u.blur}px</div><div style="padding:4px 14px 8px"><input type="range" id="blurR" min="6" max="50" value="${u.blur}" style="width:100%"></div>
    <div class="hd">Accent colour</div><div style="display:flex;gap:10px;align-items:center;padding:4px 12px 8px"><input type="color" id="accC" value="${u.accent || '#fa2d55'}"><button class="chip" id="accR">Follow theme</button></div>`;
  const p = pop(html, x, y);
  p.onclick = e => {
    const t = e.target.closest('.theme'), it = e.target.closest('[data-t2]');
    if (t) { U().theme = t.dataset.t; applyUi(); save(); const L = p.style.left, T2 = p.style.top; uiMenu(0, 0); $('#pop').style.left = L; $('#pop').style.top = T2; }
    if (it) { const k = it.dataset.t2; U()[k] = !U()[k]; applyUi(); save(); const L = p.style.left, T2 = p.style.top; uiMenu(0, 0); $('#pop').style.left = L; $('#pop').style.top = T2; }
    if (e.target.id === 'accR') { U().accent = ''; applyUi(); save(); uiMenu(0, 0); }
  };
  $('#blurR').oninput = e => { U().blur = +e.target.value; applyUi(); save(); };
  $('#accC').oninput = e => { U().accent = e.target.value; applyUi(); save(); };
}

/* ---------- mini player ---------- */
let mini = false, savedSize = [1180, 760];
async function toggleMini() {
  if (!win) return; const LS = T.window.LogicalSize; mini = !mini;
  try {
    if (mini) { savedSize = [innerWidth, innerHeight]; document.body.classList.add('mini'); $('#island .isl').setAttribute('data-tauri-drag-region', ''); $('#npBtn').setAttribute('data-tauri-drag-region', '');
      await win.setMinSize(new LS(380, 96)); await win.setSize(new LS(450, 100)); await win.setAlwaysOnTop(true); unpop(); }
    else { document.body.classList.remove('mini'); $('#island .isl').removeAttribute('data-tauri-drag-region'); $('#npBtn').removeAttribute('data-tauri-drag-region');
      await win.setAlwaysOnTop(false); await win.setMinSize(new LS(860, 560)); await win.setSize(new LS(savedSize[0], savedSize[1])); }
  } catch (e) { log('mini: ' + e); }
  vizCheck();
}
$('#miniBtn').onclick = toggleMini;
$('#island').addEventListener('click', e => { if (mini && e.target.closest('#npBtn')) e.stopPropagation(); }, true);

/* ---------- scrobbling + Discord ---------- */
let SC = { lb: false, lf: '' }, scrob = null;
const scOn = () => SC.lb || SC.lf;
const tt = t => clean(t.title);
hooks.onBegin.push(t => {
  if (isLive(t)) { scrob = null; return; }   // radio songs are not scrobbled
  scrob = { t, ts: Date.now() / 1000 | 0, sent: false };
  if (scOn()) invoke('scrobble', { artist: t.artist, title: tt(t), duration: t.duration || 0, ts: scrob.ts, now: true }).catch(() => {});
});
hooks.onTime.push((p, ct, d) => {
  if (!scrob || scrob.sent || !scOn()) return; const dur = d || scrob.t.duration || 0;
  if (dur > 30 && ct >= Math.min(dur / 2, 240)) { scrob.sent = true; invoke('scrobble', { artist: scrob.t.artist, title: tt(scrob.t), duration: dur, ts: scrob.ts, now: false }).catch(() => {}); }
});
let dcT = 0;
hooks.onState.push(p => {
  const u = U(); if (!u.discord || !u.dcid || !cur) return; clearTimeout(dcT);
  dcT = setTimeout(() => invoke('discord_set', { clientId: u.dcid, title: tt(cur), artist: cur.artist, start: Math.floor(Date.now() / 1000 - p.currentTime), playing: !p.paused }).catch(() => {}), 600);
});
async function scStatus() { try { SC = (await invoke('scrobble_status')) || SC; } catch {} }
function connMenu(x, y, root) {
  const u = U();
  const p = popIn(`<div class="hd">ListenBrainz ${SC.lb ? '· connected' : ''}</div>
    <input class="field" id="lbTok" placeholder="User token (listenbrainz.org/settings)"><div class="it go" id="lbGo">${SC.lb ? 'Replace token' : 'Connect'}</div>
    <div class="note">Last.fm sign-in is in <b>Accounts</b>.</div>
    ${SC.lb || SC.lf ? '<div class="it" id="scOut">Disconnect scrobbling</div>' : ''}
    <div class="hd">Discord Rich Presence</div>
    <input class="field" id="dcId" placeholder="Your Discord Application ID" value="${esc(u.dcid)}">
    <div class="it" id="dcT"><span>Show what I'm playing</span><i class="sw ${u.discord ? 'on' : ''}"></i></div>`, x, y, root);
  const again = () => { if (root) return connMenu(0, 0, root); const L = p.style.left, T2 = p.style.top; connMenu(0, 0); $('#pop').style.left = L; $('#pop').style.top = T2; };
  $('#lbGo').onclick = async () => { try { toast('Checking token…'); await invoke('scrobble_lb', { token: $('#lbTok').value }); await scStatus(); toast('ListenBrainz connected'); again(); } catch (e) { toast('ListenBrainz: ' + e, 5000); } };
  $('#scOut')?.addEventListener('click', async () => { await invoke('scrobble_clear'); await scStatus(); toast('Scrobbling disconnected'); again(); });
  $('#dcId').onchange = e => { U().dcid = e.target.value.trim(); save(); };
  $('#dcT').onclick = () => { U().dcid = $('#dcId').value.trim(); U().discord = !U().discord; save(); if (!U().discord) invoke('discord_set', { clientId: U().dcid, title: '', artist: '', start: 0, playing: false }).catch(() => {}); else if (cur) hooks.onState.forEach(f => f(au())); again(); };
}


/* ---------- sources: dark icon tiles. Sign-in windows, server logins, local folders, Spotify data file ---------- */
const ICONS = {
  youtube: '<svg viewBox="0 0 24 24"><path fill-rule="evenodd" fill="currentColor" d="M21.6 7.2a2.5 2.5 0 0 0-1.8-1.8C18.2 5 12 5 12 5s-6.2 0-7.8.4A2.5 2.5 0 0 0 2.4 7.2C2 8.8 2 12 2 12s0 3.2.4 4.8a2.5 2.5 0 0 0 1.8 1.8C5.8 19 12 19 12 19s6.2 0 7.8-.4a2.5 2.5 0 0 0 1.8-1.8C22 15.2 22 12 22 12s0-3.2-.4-4.8zM10 15V9l5.2 3z"/></svg>',
  soundcloud: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M17.2 18H8V9.4A5 5 0 0 1 12.5 7a5.2 5.2 0 0 1 4.9 3.7 3.7 3.7 0 0 1-.2 7.3z"/><path stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M5.5 11v7M3 13.5V18"/></svg>',
  spotify: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="currentColor"/><path d="M6.6 9.6c3.6-1 7.9-.7 10.9 1.1M7.1 12.7c3-.8 6.3-.5 8.8 1M7.9 15.5c2.3-.6 4.7-.3 6.7.8" fill="none" stroke="#0b0b10" stroke-width="1.7" stroke-linecap="round"/></svg>',
  local: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M3 7a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  subsonic: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3" fill="currentColor"/><path d="M12 3v3M12 18v3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  jellyfin: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M4 12a8 8 0 0 1 16 0z"/><path d="M7 14.5v5M10.3 14.5v6M13.7 14.5v6M17 14.5v5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  plex: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M8 3h5l6 9-6 9H8l6-9z"/></svg>',
  scrobble: '<svg viewBox="0 0 24 24"><path d="M4 13h2.5l2-6 3.5 11 3-9 1.5 4H20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};
const TILES = ['youtube', 'soundcloud', 'spotify', 'local', 'subsonic', 'jellyfin', 'plex', 'scrobble'];
const TITLE = { youtube: 'YouTube & YouTube Music', soundcloud: 'SoundCloud', spotify: 'Spotify', local: 'Local files', subsonic: 'Navidrome / Subsonic', jellyfin: 'Jellyfin', plex: 'Plex', scrobble: 'Scrobbling' };
let srcSel = 'youtube', ST = { local: [] }, spAdv = false;
const focusApp = () => { try { win?.unminimize(); win?.setFocus(); } catch {} };
const isOn = k => k === 'youtube' ? YT.signed_in : k === 'soundcloud' ? SCL.signed_in : k === 'spotify' ? (SP.signed_in || S.playlists.some(p => (p.src || '').startsWith('spotify'))) : k === 'local' ? (ST.local || []).length > 0 : k === 'scrobble' ? !!(SC.lf || SC.lb) : !!ST[k];
const dots = () => $('.sdot').classList.toggle('on', TILES.some(k => k !== 'scrobble' && isOn(k)));
async function refreshYT(quiet) { try { YT.items = await invoke('yt_library'); renderHome(); } catch (e) { if (quiet) log('yt library: ' + e); else toast('YouTube: ' + e, 8000); } }
async function refreshSC(quiet) { try { SCL.items = await invoke('sc_library'); renderHome(); } catch (e) { if (quiet) log('sc library: ' + e); else toast('SoundCloud: ' + e, 8000); } }
async function refreshExt(k, quiet) { try { EXT[k].items = await invoke('srv_library', { kind: k }); renderHome(); } catch (e) { EXT[k].items = []; if (quiet) log(k + ' library: ' + e); else toast(EXLABEL[k] + ': ' + e, 8000); } }
async function srvStatus() { try { ST = (await invoke('srv_status')) || ST; } catch {} for (const k of ['local', 'subsonic', 'jellyfin', 'plex']) if (isOn(k)) refreshExt(k, true); dots(); }
async function ytStatus() { try { YT.signed_in = !!(await invoke('yt_status')); if (YT.signed_in) refreshYT(true); } catch {} dots(); }
async function scloudStatus() { try { SCL.signed_in = !!(await invoke('sc_status')); if (SCL.signed_in) refreshSC(true); } catch {} dots(); }
const addLiked = ts => ts.forEach(t => { S.plays[t.id] ||= { track: t, count: 0 }; if (!S.liked.includes(t.id)) S.liked.push(t.id); });
async function importLists(kind, items, cmd) {
  let n = 0, songs = 0;
  for (const [i, p] of items.entries()) {
    toast(`Importing ${i + 1}/${items.length}: ${p.name}`, 120000);
    try {
      let raw = await invoke(cmd, { id: p.id }); if (!raw.length) continue; songs += raw.length;
      if (p.id === 'HIST') { raw.slice(0, 40).reverse().forEach(t => { S.plays[t.id] ||= { track: t, count: 1 }; S.history.unshift(t); }); S.history = S.history.slice(0, 300); n++; continue; }
      if (['liked', 'LL', 'LM', 'likes'].includes(p.id)) { if (p.id === 'LM') raw = raw.map(asMusic); addLiked(raw); n++; continue; }
      let mode = 'music';
      if (kind === 'youtube') { const mus = raw.filter(t => kindOf(t) === 'music').length; if (p.id === 'WL' || mus < raw.length / 2) mode = 'video'; else raw = raw.map(asMusic); }
      const pl = { name: p.name, tracks: raw, src: kind, mode }, k = S.playlists.findIndex(x => x.src === kind && x.name === p.name);
      k >= 0 ? S.playlists[k] = pl : S.playlists.push(pl); n++;
    } catch (e) { log('import ' + p.name + ': ' + e); }
  }
  save(); renderHome(); toast(`Imported ${n} lists · ${songs} songs`, 5000);
}
const importAll = kind => kind === 'spotify' ? importLists('spotify', SP.items, 'spotify_tracks') : kind === 'soundcloud' ? importLists('soundcloud', SCL.items, 'sc_tracks') : importLists('youtube', YT.items, 'yt_tracks');

/* Spotify "Download your data" file (.zip or .json): playlists, liked songs, listening history */
async function readZip(buf) {
  const dv = new DataView(buf); let e = buf.byteLength - 22; while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('That is not a zip file'); const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true); const out = [];
  for (let i = 0; i < n && dv.getUint32(p, true) === 0x02014b50; i++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(buf, p + 46, nl)); p += 46 + nl + el + cl;
    if (!/\.json$/i.test(name)) continue;
    const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true), data = new Uint8Array(buf, start, csize);
    const text = method === 0 ? new TextDecoder().decode(data) : await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
    out.push({ name, text });
  }
  return out;
}
const artCache = {};
async function spotifyArt(id) { if (artCache[id] !== undefined) return artCache[id]; try { const r = await fetch('https://open.spotify.com/oembed?url=spotify:track:' + id); artCache[id] = r.ok ? ((await r.json()).thumbnail_url || '') : ''; } catch { artCache[id] = ''; } return artCache[id]; }
function applyThumb(id, url) { const f = t => { if (t && t.id === id) t.thumb = url; }; S.playlists.forEach(p => p.tracks.forEach(f)); Object.values(S.plays).forEach(p => f(p.track)); S.history.forEach(f); if (cur) f(cur); }
async function fillArt() {
  const ids = new Set(); const want = ts => ts.slice(0, 4).forEach(t => { if (t.source === 'spotify' && !t.thumb) ids.add(t.id); });
  S.playlists.forEach(p => want(p.tracks)); want(S.liked.map(tr).filter(Boolean)); want(S.history.filter(t => t.source === 'spotify')); want(Object.values(S.plays).sort((a, b) => b.count - a.count).map(p => p.track).filter(t => t.source === 'spotify'));
  const list = [...ids].slice(0, 400); let i = 0, done = 0;
  await Promise.all([0, 1, 2, 3].map(async () => { while (i < list.length) { const id = list[i++], u = await spotifyArt(id.replace('sp:', '')); if (u) applyThumb(id, u); if (++done % 25 === 0) renderHome(); } }));
  save(); renderHome();
}
hooks.onBegin.push(t => { if (t.source === 'spotify' && !t.thumb) spotifyArt(t.id.replace('sp:', '')).then(u => { if (u) { applyThumb(t.id, u); if (cur === t) setNow(t, true), $('#art').src = u, $('#bigart').src = u; save(); } }); });
async function importSpotifyFiles(files) {
  const jobs = [];
  for (const f of files) { try { if (/\.zip$/i.test(f.name)) jobs.push(...await readZip(await f.arrayBuffer())); else jobs.push({ name: f.name, text: await f.text() }); } catch (e) { toast('Could not read ' + f.name + ': ' + e, 6000); return; } }
  if (!jobs.length) { toast('No Spotify data files found in that'); return; }
  const mk = (title, artist, uri) => { if (!title) return null; const id = uri && uri.includes(':') ? uri.split(':').pop() : 'x' + Math.abs([...(title + artist)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)); return { id: 'sp:' + id, title, artist: artist || '', duration: 0, thumb: '', source: 'spotify', url: `ytsearch1:${(artist || '').split(',')[0]} ${title} audio` }; };
  let pls = 0, liked = 0, plays = 0; const counts = new Map(), recent = [];
  toast('Reading your Spotify data…', 120000);
  for (const j of jobs) {
    let d; try { d = JSON.parse(j.text); } catch { continue; } const base = j.name.split('/').pop();
    if (/^Playlist\d*\.json$/i.test(base)) {
      for (const pl of d.playlists || []) {
        const tracks = (pl.items || []).map(it => it.track && mk(it.track.trackName, it.track.artistName, it.track.trackUri)).filter(Boolean); if (!tracks.length) continue;
        const o = { name: pl.name || 'Playlist', tracks, src: 'spotify-file', mode: 'music' }, k = S.playlists.findIndex(x => x.src === 'spotify-file' && x.name === o.name); k >= 0 ? S.playlists[k] = o : S.playlists.push(o); pls++;
      }
    } else if (/^YourLibrary\.json$/i.test(base)) {
      for (const t of d.tracks || []) { const tr0 = mk(t.track, t.artist, t.uri); if (tr0) { S.plays[tr0.id] ||= { track: tr0, count: 0 }; if (!S.liked.includes(tr0.id)) S.liked.push(tr0.id); liked++; } }
    } else if (Array.isArray(d) && /(Streaming_History_Audio|endsong)/i.test(base)) {
      for (const e of d) {
        const title = e.master_metadata_track_name || e.trackName, artist = e.master_metadata_album_artist_name || e.artistName, ms = e.ms_played ?? e.msPlayed ?? 0; if (!title || ms < 30000) continue;
        const t = mk(title, artist, e.spotify_track_uri); if (!t) continue; const c = counts.get(t.id) || { t, n: 0, last: '' }; c.n++; if ((e.ts || e.endTime || '') > c.last) c.last = e.ts || e.endTime || ''; counts.set(t.id, c);
      }
    }
  }
  if (counts.size) {
    const all = [...counts.values()]; all.sort((a, b) => b.n - a.n).slice(0, 300).forEach(c => { const p = S.plays[c.t.id] ||= { track: c.t, count: 0 }; p.count = Math.max(p.count, c.n); plays++; });
    all.sort((a, b) => b.last.localeCompare(a.last)).slice(0, 40).reverse().forEach(c => { S.plays[c.t.id] ||= { track: c.t, count: c.n }; S.history.unshift(c.t); }); S.history = S.history.slice(0, 300);
  }
  save(); if (MODE() !== 'music') setMode('music'); else renderHome(); dots();
  toast(`Spotify imported: ${pls} playlists · ${liked} liked songs${plays ? ` · history for ${plays} songs` : ''}`, 7000); fillArt();
}
const spFile = document.createElement('input'); spFile.type = 'file'; spFile.accept = '.zip,.json'; spFile.multiple = true; spFile.style.display = 'none'; document.body.appendChild(spFile);
spFile.onchange = () => { const f = [...spFile.files]; spFile.value = ''; if (f.length) importSpotifyFiles(f); };

async function spotifySignIn(cid) {
  try { toast('Opening your browser. Approve read-only access there…', 240000); await invoke('spotify_login', { clientId: cid }); SP.signed_in = true; dots(); focusApp(); toast('Spotify connected. Importing playlists and liked songs…', 120000); await refreshSpotify(); await importAll('spotify'); if (MODE() !== 'music') setMode('music'); }
  catch (err) { focusApp(); toast(String(err), 9000); }
}
const note = t => `<div class="note">${t}</div>`;
const go = (a, t) => `<div class="it go" data-a="${a}">${t}</div>`;
const it = (a, t, extra = '') => `<div class="it" data-a="${a}" ${extra}>${t}</div>`;
const field = (id, ph, val = '', type = 'text') => `<input class="field" id="${id}" type="${type}" placeholder="${ph}" value="${esc(val)}">`;
function panel(k) {
  const out = (a, extra = '') => it(a + '-imp', 'Import everything again') + it(a + '-ref', 'Refresh') + extra + it(a + '-out', 'Sign out');
  if (k === 'youtube') return YT.signed_in ? out('yt') : note('Sign in with your Google email in a small window. Music goes to Music mode, videos to Video mode.') + go('yt-in', 'Sign in with Google');
  if (k === 'soundcloud') return SCL.signed_in ? out('sc') : note('Sign in with Google, Apple, Facebook or email in a small window.') + go('sc-in', 'Sign in to SoundCloud');
  if (k === 'spotify') return (SP.signed_in ? (SPD.on ? note('⚡ Direct streaming is on: Spotify songs play straight from Spotify (Premium, up to 320 kbps).') + it('sp-dx', 'Turn off direct streaming') : note('Make Spotify songs start instantly: stream them straight from Spotify with your Premium account.') + go('sp-d', '⚡ Stream straight from Spotify (Premium)')) + it('sp-imp', 'Import everything again') + it('sp-ref', 'Refresh') + it('sp-out', 'Sign out') : (SP.cid ? note('Opens Spotify in your browser. RI Music only asks to <b>read</b> your playlists and liked songs. It can never play, pause or change anything.') + go('sp-in', 'Sign in with Spotify') : ''))
    + it('sp-file', 'Or import my Spotify data file ›', 'style="opacity:.8"')
    + it('sp-adv', `${spAdv ? '▾' : '▸'} More: data file help, links, own API key`, 'style="opacity:.7"')
    + (spAdv ? note('Data file: Spotify → Account → Privacy → <b>Download your data</b> (tick Account data, and Extended streaming history for plays). They email a .zip.') + it('open', 'Open Spotify privacy page ↗', 'data-url="https://www.spotify.com/account/privacy/"')
      + `<textarea class="field" id="spLink" placeholder="Spotify playlist / album / song links, one per line"></textarea>${go('sp-link', 'Import from links')}` : '');
  if (k === 'local') return (ST.local || []).map(p => `<div class="it" data-a="loc-rm" data-p="${esc(p)}"><span>${esc(p.split('/').slice(-2).join('/'))}</span><span class="x">✕</span></div>`).join('')
    + note((ST.local || []).length ? 'Click ✕ to remove a folder.' : 'Add the folders where your music files live (mp3, flac, m4a, ogg, opus, wav).') + field('locPath', '~/Music') + go('loc-add', 'Add folder');
  if (k === 'subsonic' || k === 'jellyfin') return ST[k]
    ? note(esc(ST[k + '_user'] || '') + ' @ ' + esc(ST[k + '_url'] || '')) + it('srv-ref', 'Refresh') + it('srv-out', 'Sign out')
    : note(k === 'subsonic' ? 'Your Navidrome / Subsonic server.' : 'Your Jellyfin server.') + field('srvUrl', 'Server address (https://…)', ST[k + '_url'] || '') + field('srvUser', 'Username', ST[k + '_user'] || '') + field('srvPass', 'Password', '', 'password') + go('srv-in', 'Connect');
  if (k === 'plex') return ST.plex ? it('srv-ref', 'Refresh') + it('srv-out', 'Sign out') : note('Sign in at plex.tv in your browser. RI Music then finds your server.') + go('plex-in', 'Sign in with Plex');
  if (k === 'scrobble') return (SC.lf ? it('lf-out', 'Last.fm connected · disconnect') : note('Last.fm: create a free API key, callback <code>http://127.0.0.1:8989/lastfm</code>.') + it('open', 'Open Last.fm API page ↗', 'data-url="https://www.last.fm/api/account/create"') + field('lfKey', 'API key') + field('lfSec', 'Shared secret') + go('lf-in', 'Sign in with Last.fm'))
    + note('ListenBrainz and Discord are in the ⚙ menu → Scrobbling &amp; Discord.');
  return '';
}
function accountsMenu(x, y, root) {
  const tiles = `<div class="tiles">${TILES.map(k => `<button class="tile ${k === srcSel ? 'sel' : ''}" data-t="${k}" title="${TITLE[k]}">${ICONS[k]}${isOn(k) ? '<i class="on"></i>' : ''}</button>`).join('')}</div>`;
  const p = popIn(tiles + `<div class="srcpanel">${panel(srcSel)}</div>`, x, y, root);
  const again = () => { if (root) return accountsMenu(0, 0, root); const L = p.style.left, T2 = p.style.top; accountsMenu(0, 0); $('#pop').style.left = L; $('#pop').style.top = T2; };
  p.onclick = async e => {
    const tile = e.target.closest('.tile'); if (tile) { srcSel = tile.dataset.t; again(); return; }
    const el = e.target.closest('.it'); if (!el) return; const a = el.dataset.a; if (!a) return;
    const v = id => $('#' + id)?.value || '';
    try {
      if (a === 'open') invoke('open_url', { url: el.dataset.url }).catch(err => toast(String(err)));
      else if (a === 'sp-adv') { spAdv = !spAdv; again(); }
      else if (a === 'sp-file') spFile.click();
      else if (a === 'yt-in') { unpop(); toast('Sign in in the window that just opened…', 600000); await invoke('yt_login'); YT.signed_in = true; dots(); focusApp(); toast('Signed in. Importing your YouTube…', 90000); await refreshYT(); await importAll('youtube'); }
      else if (a === 'yt-imp') { unpop(); await importAll('youtube'); }
      else if (a === 'yt-ref') { unpop(); toast('Refreshing…'); await refreshYT(); toast('YouTube library updated'); }
      else if (a === 'yt-out') { await invoke('yt_logout'); YT = { signed_in: false, items: [] }; dots(); renderHome(); again(); }
      else if (a === 'sc-in') { unpop(); toast('Sign in in the window that just opened…', 600000); await invoke('sc_login'); SCL.signed_in = true; dots(); focusApp(); toast('Signed in. Importing SoundCloud…', 90000); await refreshSC(); await importAll('soundcloud'); if (MODE() !== 'music') setMode('music'); }
      else if (a === 'sc-imp') { unpop(); await importAll('soundcloud'); }
      else if (a === 'sc-ref') { unpop(); toast('Refreshing…'); await refreshSC(); toast('SoundCloud library updated'); }
      else if (a === 'sc-out') { await invoke('sc_logout'); SCL = { signed_in: false, items: [] }; dots(); renderHome(); again(); }
      else if (a === 'sp-link') {
        const links = v('spLink').split(/\s+/).filter(x => x.includes('open.spotify.com')); if (!links.length) { toast('Paste at least one Spotify link'); return; } unpop(); let n = 0;
        for (const [i, l] of links.entries()) {
          toast(`Reading Spotify link ${i + 1}/${links.length}…`, 60000);
          try { const r = await invoke('spotify_link', { link: l }), pl = { name: r.name, tracks: r.tracks, src: 'spotify-link', mode: 'music' }, k = S.playlists.findIndex(x => x.src === 'spotify-link' && x.name === r.name); k >= 0 ? S.playlists[k] = pl : S.playlists.push(pl); n++; }
          catch (err) { log('spotify link: ' + err); toast('Spotify: ' + err, 6000); await new Promise(r => setTimeout(r, 1500)); }
        }
        save(); if (MODE() !== 'music') setMode('music'); else renderHome(); if (n) { toast(`Imported ${n} Spotify list${n > 1 ? 's' : ''}`, 4000); fillArt(); }
      }
      else if (a === 'sp-in') { unpop(); await spotifySignIn(SP.cid); }
      else if (a === 'sp-d') { await spotifyDirectLogin(); again(); }
      else if (a === 'sp-dx') { await invoke('sp_direct_logout'); SPD.on = false; urlCache.clear(); toast('Direct streaming off'); again(); }
      else if (a === 'sp-ref') { unpop(); toast('Refreshing…'); await refreshSpotify(); toast('Spotify library updated'); }
      else if (a === 'sp-out') { await invoke('spotify_logout'); SP = { signed_in: false, items: [] }; dots(); renderHome(); again(); }
      else if (a === 'loc-add') { await invoke('local_add', { path: v('locPath') || '~/Music' }); await srvStatus(); toast('Folder added'); again(); }
      else if (a === 'loc-rm') { await invoke('local_remove', { path: el.dataset.p }); await srvStatus(); EXT.local.items = []; renderHome(); again(); }
      else if (a === 'srv-in') { const u = v('srvUrl'), us = v('srvUser'), pw = v('srvPass'); unpop(); toast('Connecting…', 30000); await invoke('srv_login', { kind: srcSel, url: u, user: us, pass: pw }); await srvStatus(); focusApp(); toast('Connected'); if (MODE() !== 'music') setMode('music'); }
      else if (a === 'plex-in') { unpop(); toast('Approve the sign-in in your browser…', 240000); await invoke('plex_login'); await srvStatus(); focusApp(); toast('Plex connected'); if (MODE() !== 'music') setMode('music'); }
      else if (a === 'srv-ref') { unpop(); toast('Refreshing…'); await refreshExt(srcSel); toast('Updated'); }
      else if (a === 'srv-out') { await invoke('srv_logout', { kind: srcSel }); EXT[srcSel].items = []; await srvStatus(); renderHome(); again(); }
      else if (a === 'lf-in') { const k = v('lfKey'), s2 = v('lfSec'); unpop(); toast('Opening your browser to sign in…', 240000); await invoke('scrobble_lf_web', { apiKey: k, secret: s2 }); await scStatus(); dots(); focusApp(); toast('Last.fm connected'); }
      else if (a === 'lf-out') { await invoke('scrobble_clear'); await scStatus(); dots(); again(); }
    } catch (err) { focusApp(); toast(String(err), 9000); }
  };
}

/* ---------- video mode: ad-free video in the app, synced to the audio player ---------- */
const vid = $('#vid'), theater = $('#theater'); let vidFor = null, skipN = 0, fsOn = false, vidReady = false, barT = 0;
vid.preload = 'auto';
const theaterOpen = () => !theater.classList.contains('hidden');
const showBar = () => { theater.classList.add('bar'); clearTimeout(barT); barT = setTimeout(() => { if (fsOn || !vid.paused) theater.classList.remove('bar'); }, 2600); };
theater.addEventListener('mousemove', showBar);
async function setFs(on) {
  fsOn = on; document.body.classList.toggle('vfs', on); $('#vFs').innerHTML = on ? I.shrink : I.expand;
  await invoke('set_opaque', { on }).catch(e => log('opaque: ' + e));
  try { await win?.setFullscreen(on); } catch (e) { log('fullscreen: ' + e); }
  if (on) showBar(); else theater.classList.remove('bar');
}
function openTheater(on) {
  document.body.classList.toggle('theater', on);
  if (on) { $('#stage').classList.add('hidden'); $('#lyricsBtn').classList.remove('on'); theater.classList.remove('hidden'); $('#vidBtn').classList.add('on'); if (cur) loadVideo(cur); }
  else { if (fsOn) setFs(false); theater.classList.add('hidden'); vid.pause(); vid.removeAttribute('src'); vid.load(); vidFor = null; vidReady = false; $('#vidBtn').classList.remove('on'); }
}
async function loadVideo(t) {
  if (!theaterOpen() || vidFor === t.id) return;
  if (t.source !== 'youtube' && t.source !== 'ytmusic') { vid.removeAttribute('src'); vid.load(); $('#vidmsg').textContent = 'Video is only available for YouTube items'; return; }
  vidFor = t.id; vidReady = false; $('#vidmsg').textContent = 'Loading video…'; vid.poster = t.thumb || ''; const t0 = performance.now();
  try {
    const u = await invoke('video_url', { url: t.url, height: S.fx.vh || 720 }); if (cur !== t || !theaterOpen()) return;
    vid.muted = true; vid.src = u; vid.playbackRate = S.fx.speed || 1; vid.load();
    await new Promise(r => { const done = () => { vid.removeEventListener('loadedmetadata', done); r(); }; vid.addEventListener('loadedmetadata', done); setTimeout(done, 6000); });
    try { vid.currentTime = au().currentTime; } catch {}
    await vid.play().catch(() => {});                    // start decoding at once, even when the audio is paused, so a frame is on screen
    if (au().paused) vid.pause();
    vidReady = true; $('#vidmsg').textContent = '';
    if (vid.requestVideoFrameCallback) vid.requestVideoFrameCallback(() => log('video first frame after ' + Math.round(performance.now() - t0) + ' ms'));
  } catch (e) { vidFor = null; $('#vidmsg').textContent = /not a bot/i.test(String(e)) ? 'YouTube is asking this connection to prove it is not a bot. Sign in to YouTube in Sources (one tap) and try again.' : 'Could not load the video. ' + String(e).replace(/^ERROR:\s*(\[youtube\]\s*)?/, '').slice(0, 140); }
}
// a video that breaks off or freezes is fetched again once a minute at most; the music is not touched
let vRedo = 0, vLast = -1, vSince = 0, vJump = 0;
const redoVideo = why => { const t = cur; if (!theaterOpen() || !t || vidFor !== t.id || Date.now() - vRedo < 60000) return; vRedo = Date.now(); log('video ' + why + ', loading it again'); vidFor = null; loadVideo(t); };
vid.addEventListener('error', () => { if (vid.getAttribute('src')) redoVideo('error ' + (vid.error?.code || '')); });
$('#vidBtn').onclick = () => openTheater(!theaterOpen());
$('#theaterClose').onclick = () => openTheater(false);
$('#vFs').onclick = () => setFs(!fsOn); vid.addEventListener('dblclick', () => setFs(!fsOn));
$('#vPlay').onclick = () => toggle();
{ const vs = $('#vSeek'); let dragging = false; vs.oninput = () => { dragging = true; vs.style.setProperty('--p', vs.value / 10 + '%'); }; vs.onchange = () => { au().currentTime = vs.value / 1000 * (au().duration || 0); dragging = false; }; window.__vsDrag = () => dragging; }
new MutationObserver(() => { if (!$('#stage').classList.contains('hidden') && theaterOpen()) openTheater(false); }).observe($('#stage'), { attributes: true, attributeFilter: ['class'] });
hooks.onBegin.push(t => { skipN = 0; $('#shieldN').textContent = ''; if (MODE() === 'video' && !mini && t.source === 'youtube' && !theaterOpen()) openTheater(true); else if (theaterOpen()) { vidFor = null; loadVideo(t); } });
hooks.onState.push(p => { $('#vPlay').innerHTML = p.paused ? I.play : I.pause; if (!theaterOpen() || !vidReady) return; p.paused ? vid.pause() : vid.play().catch(() => {}); });
hooks.onTime.push((p, ct, d) => {
  if (!theaterOpen()) return;
  if (!window.__vsDrag()) { const vs = $('#vSeek'); if (d) { vs.value = ct / d * 1000; vs.style.setProperty('--p', ct / d * 100 + '%'); } }
  $('#vCur').textContent = fmt(ct); $('#vDur').textContent = fmt(d || 0);
  if (vidReady && !p.paused) { if (vid.currentTime !== vLast) { vLast = vid.currentTime; vSince = Date.now(); } else if (Date.now() - vSince > 12000 && !(vid.duration && ct > vid.duration - 2)) { vSince = Date.now(); redoVideo('stood still'); } } else vSince = Date.now();
  if (!vidReady || vid.readyState < 2 || vid.seeking) return;
  const drift = vid.currentTime - ct, base = S.fx.speed || 1;
  if (Math.abs(drift) > .9 && Date.now() - vJump > 1500) { vJump = Date.now(); vid.currentTime = ct; }                                                     // far off: jump (a steady 1x rate keeps the decoder on its fast path)
  if (vid.paused && !p.paused) vid.play().catch(() => {});
});
addEventListener('keydown', e => {
  if (!theaterOpen() || /INPUT|TEXTAREA/.test(e.target.tagName)) return;
  if (e.key === 'Escape') { fsOn ? setFs(false) : openTheater(false); }
  else if (e.key === 'f' || e.key === 'F') setFs(!fsOn);
});

/* ---------- precise volume: scroll on the player ---------- */
$('#island').addEventListener('wheel', e => { e.preventDefault(); const v = $('#vol'); v.value = clampN(+v.value + (e.deltaY < 0 ? 3 : -3), 0, 100); v.oninput({ target: v }); }, { passive: false });

/* ---------- menu glue + init ---------- */
const VIZ = ['ring', 'bars', 'wave', 'off'];
window.PLX = {
  audio(k, v) { U()[k] = v; if (needGraph()) graph(); if (k === 'norm') applyNorm(); else applyChan(); },
  route: () => route(),
  setFx(make) { fxMake = make; if (make) graph(); fxChain(); }, level: () => { if (!analyser) return -1; analyser.getByteTimeDomainData(tdata); let m = 0; for (const x of tdata) m = Math.max(m, Math.abs(x - 128)); return m; },
  U, THEMES, THEME_NAMES, applyUi, eqMenu, connMenu, accountsMenu, graph, applyNorm, toggleMini, PRESETS,
  setViz(v) { U().viz = v; cv.style.display = v === 'off' ? 'none' : ''; vizCheck(); },
  setVq(h) { S.fx.vh = h; vidFor = null; if (cur) loadVideo(cur); },
  setNorm(on) { U().norm = on; if (on) graph(); applyNorm(); },
};
window.RI = {
  spotifyArt: id => spotifyArt(id),
  setFs: on => setFs(on), vidState: () => ({ ready: vid.readyState, w: vid.videoWidth, t: +vid.currentTime.toFixed(1), paused: vid.paused, fs: fsOn, open: theaterOpen() }),
  onSkip() { skipN++; const sh = $('#shield'); $('#shieldN').textContent = ' · ' + skipN + ' sponsor part' + (skipN > 1 ? 's' : '') + ' skipped'; sh.classList.add('flash'); setTimeout(() => sh.classList.remove('flash'), 3500); },
  fixed: () => !!THEMES[U().theme],
  toggleMini: () => toggleMini(),
  extraMenu: () => `<div class="hd">Plugins</div>
    <div class="it" data-k="x:eq">Equalizer…</div>
    <div class="it" data-k="x:viz"><span>Visualizer</span><span style="opacity:.7">${U().viz}</span></div>
    <div class="it" data-k="x:norm"><span>Normalize volume</span><i class="sw ${U().norm ? 'on' : ''}"></i></div>
    <div class="it" data-k="x:vq"><span>Video quality</span><span style="opacity:.7">${S.fx.vh || 720}p</span></div>
    <div class="it" data-k="x:notify"><span>Song notifications</span><i class="sw ${S.fx.notify ? 'on' : ''}"></i></div>
    <div class="it" data-k="x:mini">Mini player (Ctrl+M)</div>
    <div class="it" data-k="x:conn">Scrobbling &amp; Discord…</div>`,
  onMenu(k, p) {
    const [x, y] = [parseInt(p.style.left), parseInt(p.style.top)];
    if (k === 'x:eq') { eqMenu(x, y); return true; }
    if (k === 'x:conn') { connMenu(x, y); return true; }
    if (k === 'x:mini') { unpop(); toggleMini(); return true; }
    if (k === 'x:viz') { U().viz = VIZ[(VIZ.indexOf(U().viz) + 1) % VIZ.length]; if (U().viz === 'off') { cv.style.display = 'none'; } else cv.style.display = ''; vizCheck(); }
    if (k === 'x:notify') { S.fx.notify = !S.fx.notify; if (S.fx.notify) invoke('notify', { title: 'RI Music', body: 'Song notifications are on' }).catch(() => {}); }
    if (k === 'x:norm') { U().norm = !U().norm; if (U().norm) graph(); applyNorm(); }
    if (k === 'x:vq') { const q = [480, 720, 1080]; S.fx.vh = q[(q.indexOf(S.fx.vh || 720) + 1) % 3]; vidFor = null; if (cur) loadVideo(cur); }
    return false;
  },
  importSpotifyFiles,
  onMode(m) { if (m !== 'video' && theaterOpen()) openTheater(false); },
  async init() {
    if (!S.perf2) { U().viz = 'off'; S.perf2 = true; save(); }   // one-time: visualizer starts switched off (it costs ~20% CPU)
    applyUi(); scStatus().then(dots); ytStatus(); scloudStatus(); srvStatus();
    if (U().viz === 'off') cv.style.display = 'none';
    const mode = await invoke('selftest').catch(() => '');
    if (mode === 'login') { log('selftest: opening login window'); invoke('yt_login').then(() => log('selftest login OK'), e => log('selftest login: ' + e)); }
    else if (mode === 'spotify') { const st = await invoke('spotify_status').catch(() => ({})); SP.cid = st.client_id; SP.signed_in = !!st.signed_in; if (!SP.signed_in) spotifySignIn(SP.cid); }
    else if (mode.startsWith('servers')) serverTest(mode.split(':')[1] || '');
    else if (mode === 'play') selfTest(false);
    else if (mode === 'switch') switchTest();
    else if (mode === 'discover') discoverTest();
    else if (mode === 'spdirect') spDirectTest();
    else if (mode === 'match') matchTest();
    else if (mode === 'click') clickTest();
    else if (mode === 'cold') clickTest(true);
    else if (mode === 'cold0') clickTest('raw');
    else if (mode === 'cold0hi') { S.fx.aq = 'high'; clickTest('raw'); }
    else if (mode === 'hist') histTest();
    else if (mode === 'peek') peekTest();
    else if (mode === 'upnext') upnextTest();
    else if (mode === 'store') storeTest();
    else if (mode === 'nav') navTest();
    else if (mode === 'walk') walkTest();
    else if (mode === 'np') npTest();
    else if (mode.startsWith('npcss:')) { const st = document.createElement('style'); st.textContent = decodeURIComponent(mode.slice(6)); document.head.appendChild(st); npTest(); }
    else if (mode === 'exit') setTimeout(() => win && win.close(), 9000);
    else if (mode === 'home') homeTest();
    else if (mode === 'splive') spLive();
    else if (mode === 'taste') { await new Promise(r => setTimeout(r, 2500)); const seeds = Object.values(S.plays).sort((a, b) => b.count - a.count).slice(0, 5).map(p => p.track.title + ' x' + p.count); log('taste: your top plays ' + JSON.stringify(seeds)); const t0 = performance.now(); const l = await RI.taste(20, null); log('taste: ' + l.length + ' picks in ' + Math.round(performance.now() - t0) + ' ms: ' + JSON.stringify(l.map(t => t.title + ' / ' + t.artist))); const l2 = await RI.taste(20, null); const same = l.filter(t => l2.some(u => u.id === t.id)).length; log('taste: second run differs, ' + same + ' of 20 identical'); log('taste: home row cached ' + RI.tasteCached().length); }
    else if (mode === 'spotlag') spotLag();
    else if (mode.startsWith('video')) videoTest(mode.split(':')[1]);
    else if (mode === 'npexit') { npTest(); setTimeout(() => win && win.close(), 22000); }
    else if (mode === 'restorecheck') setTimeout(() => log('restore ' + JSON.stringify({ title: cur && cur.title, queue: queue.length, qi, resumeAt: Math.round(resumeAt), islandTitle: $('#title').textContent, time: $('#cur').textContent })), 2500);
    else if (mode === '1') selfTest();
  },
};

/* ---------- headless tests: home click-through, Spotify song switching, video + fullscreen ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function homeTest() {
  const q = s => [...document.querySelectorAll(s)], playing = () => !au().paused && au().currentTime > .3;
  await sleep(2500); log('home cards ' + JSON.stringify({ feat: !!document.querySelector('.feat'), recent: q('.card[data-l=recent]').length, top: q('.card[data-l=top]').length, playlists: q('.card[data-pl]').length }));
  const wait = async (title) => { const t0 = performance.now(); while (performance.now() - t0 < 15000) { if (cur && cur.title === title && playing()) return Math.round(performance.now() - t0); await sleep(50); } return -1; };
  let target = ctxLists.recent[1]; q('.card[data-l=recent]')[1].click(); log('home: recent card click -> playing "' + (cur && cur.title) + '" in ' + await wait(target.title) + ' ms');
  q('.card[data-pl=liked]')[0]?.click(); await sleep(500); log('home: Liked songs opened, rows=' + q('#results .tr').length + ' resultsVisible=' + !document.querySelector('#results').classList.contains('hidden'));
  target = ctxLists.liked[2]; q('#results .tr')[2]?.click(); log('home: song row click -> "' + (cur && cur.title) + '" playing in ' + await wait(target && target.title) + ' ms');
  document.querySelector('#back')?.click(); await sleep(300); log('home: back ok=' + !document.querySelector('#home').classList.contains('hidden'));
  document.querySelector('.feat')?.click(); await sleep(600); log('home: featured card click -> Now Playing open=' + !document.querySelector('#stage').classList.contains('hidden'));
  S.history = S.history.filter(t => !String(t.id).startsWith('ytm:HT')); log('home test done');
}
async function spLive() {
  await sleep(3000); const st = await invoke('spotify_status').catch(e => ({ err: String(e) })); log('splive status ' + JSON.stringify(st).slice(0, 120));
  let lib = []; try { lib = await invoke('spotify_library'); } catch (e) { log('splive library ERROR ' + e); return; }
  log('splive library: ' + lib.length + ' lists');
  let good = null;
  for (const p of lib.slice(0, 12)) { const t0 = performance.now(); try { const r = await invoke('spotify_tracks', { id: p.id }); const n = (r.tracks || r).length; log('splive "' + p.name + '" -> ' + n + ' tracks in ' + Math.round(performance.now() - t0) + ' ms'); if (!good && n > 3) good = { p, tr: r.tracks || r }; } catch (e) { log('splive "' + p.name + '" ERROR ' + String(e).slice(0, 160)); } }
  if (!good) return log('splive no playable list');
  const L = good.tr, until = async (id, prev) => { const s0 = performance.now(); while (performance.now() - s0 < 30000) { if (cur && cur.id === id && au().src && au().src !== prev && !au().paused && au().currentTime > .25) return Math.round(performance.now() - s0); await sleep(25); } return -1; };
  log('splive playing from "' + good.p.name + '"'); playList(L, 0); log('splive click first: ' + await until(L[0].id, '') + ' ms');
  for (const k of [1, 2, 3]) { await sleep(5000); const prev = au().src; next(); log('splive next #' + k + ' "' + cur.title + '": ' + await until(L[k].id, prev) + ' ms'); }
  const prev = au().src; qi = 8; playCurrent(); log('splive jump to #9 "' + L[8].title + '": ' + await until(L[8].id, prev) + ' ms'); log('splive done');
}
async function spotLag() {
  const mk = (n, a, t) => ({ id: 'sp:lag' + n, title: t, artist: a, duration: 0, thumb: '', source: 'spotify', url: `ytsearch1:${a} ${t} audio` });
  const L = [mk(1, 'Daft Punk', 'One More Time'), mk(2, 'Queen', 'Bohemian Rhapsody'), mk(3, 'The Weeknd', 'Blinding Lights'), mk(4, 'Adele', 'Hello'), mk(5, 'Eminem', 'Lose Yourself'), mk(6, 'Coldplay', 'Yellow')];
  const until = async (title, prev) => { const s0 = performance.now(); while (performance.now() - s0 < 25000) { if (cur && cur.title === title && au().src && au().src !== prev && !au().paused && au().currentTime > .25) return Math.round(performance.now() - s0); await sleep(25); } return -1; };
  await sleep(1500); playList(L, 0); log('spotify-like click, nothing matched yet: ' + await until('One More Time', '') + ' ms'); await sleep(14000);
  let prev = au().src; next(); log('spotify-like NEXT song (pre-matched + preloaded): ' + await until('Bohemian Rhapsody', prev) + ' ms'); await sleep(9000);
  prev = au().src; qi = 4; playCurrent(); log('spotify-like JUMP 3 songs ahead (pre-matched, not preloaded): ' + await until('Lose Yourself', prev) + ' ms');
  const M = [mk(11, 'Dua Lipa', 'Levitating'), mk(12, 'Ed Sheeran', 'Perfect')]; await sleep(5000); prev = au().src; matching = true; playList(M, 1); matching = false; log('spotify-like click on a song never matched: ' + await until('Perfect', prev) + ' ms');
  const m1 = M[1].url; log('learned url after play: ' + String(m1).slice(0, 48));
}
async function videoTest(vidId = 'dQw4w9WgXcQ') {
  await sleep(1500); setMode('video'); await sleep(500); const t = { id: 'youtube:' + vidId, title: 'test video', artist: 'test', duration: 200, thumb: '', source: 'youtube', url: 'https://www.youtube.com/watch?v=' + vidId };
  const t0 = performance.now(); playList([t], 0);
  while (performance.now() - t0 < 25000) { const v = RI.vidState(); if (v.open && v.ready >= 2 && v.w > 0 && !v.paused) break; await sleep(100); }
  log('video: shown after ' + Math.round(performance.now() - t0) + ' ms ' + JSON.stringify(RI.vidState())); await sleep(6000);
  for (let k = 0; k < 6; k++) { await sleep(1000); const b = vid.buffered; log('video sample: t=' + vid.currentTime.toFixed(1) + ' ready=' + vid.readyState + ' buffered=' + (b.length ? b.start(0).toFixed(1) + '-' + b.end(b.length - 1).toFixed(1) : 'none') + ' rate=' + vid.playbackRate.toFixed(3) + ' frames=' + vid.getVideoPlaybackQuality().totalVideoFrames); }
  { const a0 = vid.getVideoPlaybackQuality(); await sleep(4000); const a1 = vid.getVideoPlaybackQuality(); log('windowed playback: frames=' + (a1.totalVideoFrames - a0.totalVideoFrames) + ' dropped=' + (a1.droppedVideoFrames - a0.droppedVideoFrames) + ' in 4s, size ' + vid.videoWidth + 'x' + vid.videoHeight); }
  const v1 = RI.vidState(); log('video: 6s later ' + JSON.stringify(v1) + ' audio t=' + au().currentTime.toFixed(1) + ' drift=' + (v1.t - au().currentTime).toFixed(2) + 's');
  await RI.setFs(true); await sleep(900); const q0 = vid.getVideoPlaybackQuality(); await sleep(4000); const q1 = vid.getVideoPlaybackQuality(); log('fullscreen playback: frames=' + (q1.totalVideoFrames - q0.totalVideoFrames) + ' dropped=' + (q1.droppedVideoFrames - q0.droppedVideoFrames) + ' in 4s'); log('fullscreen on: window=' + await win.isFullscreen() + ' body.vfs=' + document.body.classList.contains('vfs')); await sleep(1500);
  await RI.setFs(false); await sleep(900); log('fullscreen off: window=' + await win.isFullscreen() + ' body.vfs=' + document.body.classList.contains('vfs'));
  S.history = S.history.filter(h => h.id !== t.id); delete S.plays[t.id]; save(); log('video test done');
}

/* ---------- headless Now Playing test (RI_SELFTEST=np) ---------- */
async function npTest() {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  log('css support ' + JSON.stringify({ colorMix: CSS.supports('color', 'color-mix(in srgb, red 40%, blue)'), cq: CSS.supports('width', '10cqw') && CSS.supports('container-type', 'size'), clipCircle: CSS.supports('clip-path', 'circle(72% at 0% 50%)'), backdrop: CSS.supports('backdrop-filter', 'blur(5px)') || CSS.supports('-webkit-backdrop-filter', 'blur(5px)'), aspect: CSS.supports('aspect-ratio', '1'), mask: CSS.supports('-webkit-mask-composite', 'xor') || CSS.supports('mask-composite', 'exclude'), regProp: !!(window.CSS && CSS.registerProperty) }));
  const vv = document.querySelector('#npVisual'); const mk0 = document.querySelector('#record');
  await wait(1500); playList([{ id: 'ytm:wU26xVT_vBU', title: 'One More Time', artist: 'Daft Punk', duration: 321, thumb: 'https://i.ytimg.com/vi/wU26xVT_vBU/mqdefault.jpg', source: 'ytmusic', url: 'https://music.youtube.com/watch?v=wU26xVT_vBU' }], 0);
  await wait(7000); toggleStage();
  for (const k of ['default', 'poster', 'vinyl']) { document.querySelector('#npMore').click(); await wait(250); document.querySelector('#pop [data-k="skin"][data-v="' + k + '"]').click(); await wait(400); }
  unpop(); log('np skins cycled via the ... menu, now ' + document.querySelector('#stage').dataset.skin);
  const ok = await RI.autoplay(); log('np autoplay ' + ok + ' queue=' + queue.length + ' next=' + JSON.stringify(queue.slice(1, 4).map(t => t.title + ' / ' + t.artist)) + ' auto=' + queue.filter(t => t.auto).length);
  document.querySelector('#npQueue').click(); await wait(800); log('np queue rows=' + document.querySelectorAll('#queueList .qi').length + ' skin=' + document.querySelector('#stage').dataset.skin + ' arm=' + document.querySelector('#armG').style.transform);
  { // tonearm click, record scrub, volume slider, lyrics sources, icons
    const a = au(), arm = document.querySelector('.tonearm'), pb = () => a.paused;
    arm.dispatchEvent(new MouseEvent('click', { bubbles: true })); await wait(500); const afterFirst = pb();
    arm.dispatchEvent(new MouseEvent('click', { bubbles: true })); await wait(900); const afterSecond = pb();
    { // poster skin: the arc is a slider (a point level with the middle of the arc = half way)
      document.querySelector('#npMore').click(); await wait(250); document.querySelector('#pop [data-k="skin"][data-v="poster"]').click(); await wait(500); unpop();
      const pr = document.querySelector('.v-poster').getBoundingClientRect(), pe2 = (type, x, y) => document.querySelector('.v-poster').dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 9, bubbles: true, button: 0 }));
      pe2('pointerdown', pr.left + 120, pr.top + pr.height / 2); pe2('pointerup', pr.left + 120, pr.top + pr.height / 2); await wait(300);
      log('np poster arc scrub: middle of the arc -> ' + (a.currentTime / a.duration * 100).toFixed(0) + '% of the song (expect ~50%)');
      document.querySelector('#npMore').click(); await wait(250); document.querySelector('#pop [data-k="skin"][data-v="vinyl"]').click(); await wait(400); unpop();
    }
    log('np arm click: pause->' + afterFirst + ' play->' + !afterSecond + ' arm=' + getComputedStyle(arm).getPropertyValue('--arm'));
    const rc = document.querySelector('#record').getBoundingClientRect(), cx = rc.left + rc.width / 2, cy = rc.top + rc.height / 2, t0 = a.currentTime;
    const pe = (type, x, y) => document.querySelector('#record').dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 7, bubbles: true, button: 0 }));
    pe('pointerdown', cx + 120, cy); for (let i = 1; i <= 6; i++) { const ang = i * 15 * Math.PI / 180; pe('pointermove', cx + 120 * Math.cos(ang), cy + 120 * Math.sin(ang)); await wait(60); } pe('pointerup', cx, cy + 120); await wait(300);
    log('np scrub: dragged 90 degrees -> moved ' + (a.currentTime - t0).toFixed(1) + 's (expect ~3s)');
    const nv = document.querySelector('#npVol'); nv.value = 35; nv.dispatchEvent(new Event('input')); await wait(200); log('np volume slider -> element volume ' + a.volume.toFixed(2) + ' (expect 0.35)');
    const mkt = (id, title, artist, url) => ({ id, title, artist, duration: 0, thumb: '', source: 'spotify', url });
    const r1 = await lyricsFor(mkt('x:rhyno', 'RHYNO (from GTAVI: The Album)', 'Travis Scott, Grand Theft Auto VI', 'ytsearch1:Travis Scott RHYNO audio'));
    const r2 = await lyricsFor(mkt('x:arabic', 'ما تسألنيش | ريد بُل مزيكا صالونات', 'Karim Osama, Molotof, Ghaliaa, Red Bull Sika', 'ytsearch1:Karim Osama ما تسألنيش audio'));
    log('np lyrics: RHYNO -> ' + r1.src + ' ' + r1.lines.length + ' lines | Arabic song -> ' + (r2.src || 'none exist'));
    log('np icons: play=' + !!document.querySelector('#npPlay svg') + ' bar=' + document.querySelectorAll('#island svg').length + ' svgs; island hidden=' + (getComputedStyle(document.querySelector('#island')).opacity === '0'));
  }
  document.querySelector('#npQueue').click(); document.querySelector('#npLine').click(); await wait(300);
  S.history = S.history.filter(t => t.id !== 'ytm:wU26xVT_vBU'); delete S.plays['ytm:wU26xVT_vBU']; save(); log('np test done');
}

/* ---------- Spotify direct test (RI_SELFTEST=spdirect; needs the one-time browser sign-in from the Spotify menu) ---------- */
async function spDirectTest() {
  const wait = ms => new Promise(r => setTimeout(r, ms)); await wait(2500);
  SPD.on = await invoke('sp_direct_status'); log('spdirect: signed in = ' + SPD.on);
  if (!SPD.on) return log('spdirect: not signed in, open the Spotify menu and press "Stream straight from Spotify"');
  const mk = (id, t, a) => ({ id: 'sp:' + id, title: t, artist: a, duration: 213, thumb: '', source: 'spotify', url: 'ytsearch1:' + a + ' ' + t + ' audio' });
  const list = [mk('4cOdK2wGLETKBW3PvgPWqT', 'Never Gonna Give You Up', 'Rick Astley'), mk('7qiZfU4dY1lWllzX7mPBI3', 'Shape of You', 'Ed Sheeran'), mk('0VjIjW4GlUZAMYd2vXMi3b', 'Blinding Lights', 'The Weeknd')];
  const t0 = performance.now(); playList(list, 0);
  const until = async cond => { const s0 = performance.now(); while (performance.now() - s0 < 20000) { if (cond()) return Math.round(performance.now() - t0); await wait(40); } return -1; };
  log('spdirect: first song start ms: ' + await until(() => !au().paused && au().currentTime > 0.3) + ' src=' + au().src.replace(/\?.*/, '') + ' dur=' + au().duration);
  au().currentTime = 100; await wait(1500); log('spdirect: seek to 100 s -> t=' + au().currentTime.toFixed(1) + ' playing=' + !au().paused);
  const t1 = performance.now(); next(); const n = await (async () => { const s0 = performance.now(); while (performance.now() - s0 < 20000) { if (cur && cur.title === 'Shape of You' && !au().paused && au().currentTime > 0.3) return Math.round(performance.now() - t1); await wait(40); } return -1; })();
  log('spdirect: next song start ms: ' + n); log('spdirect done');
}

/* ---------- library pass (RI_SELFTEST=walk): watch the worker go through the liked songs, politely ---------- */
async function walkTest() {
  const wait = ms => new Promise(r => setTimeout(r, ms)); await wait(5000);
  const n = await RI.walkLibrary(); log('walk: submitted ' + n + ' liked songs; store before = ' + JSON.stringify(await invoke('store_info')));
  const items = (window.__libItems || []).slice(0, 400).map(t => ({ id: t.id, url: t.url, dur: t.duration }));
  for (let k = 1; k <= 8; k++) {
    await wait(30000);
    const st = await invoke('prep_state', { items, quality: 'std' }); const c = { head: st.filter(x => x === 'head').length, full: st.filter(x => x === 'full').length, none: st.filter(x => x === 'none').length };
    log(`walk: after ${k * 30} s: ${JSON.stringify(c)}; store ${JSON.stringify(await invoke('store_info'))}`);
  }
  log('walk done');
}

/* ---------- tabs close the player and Settings (RI_SELFTEST=nav) ---------- */
async function navTest() {
  const wait = ms => new Promise(r => setTimeout(r, ms)); await wait(3000);
  const st = () => ({ player: !document.querySelector('#stage').classList.contains('hidden'), settings: !document.querySelector('#settings').classList.contains('hidden'), view: window.VIEW, mode: MODE() });
  for (const tab of ['library', 'home', 'radio', 'video', 'home']) {
    if (document.querySelector('#stage').classList.contains('hidden')) toggleStage(); SETTINGS.open(); await wait(300);
    const before = JSON.stringify(st()); document.querySelector(`#rail [data-nav="${tab}"]`).click(); await wait(500);
    log(`nav: with player+settings open, one click on "${tab}": before ${before} -> after ${JSON.stringify(st())}`);
  }
  toggleStage(); await wait(200); document.querySelector('#q').value = 'daft punk'; document.querySelector('#q').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); await wait(800);
  log('nav: search with player open -> player open = ' + !document.querySelector('#stage').classList.contains('hidden'));
  log('nav done');
}

/* ---------- local audio store (RI_SELFTEST=store): a song played once must start from disk afterwards; prepared (head) songs too ---------- */
async function storeTest() {
  const wait = ms => new Promise(r => setTimeout(r, ms)); await wait(8000);
  const l = (await invoke('spotify_tracks', { id: 'liked' })).filter((_, i) => i % 53 === 7).slice(0, 4);
  const timeIt = async (t, label) => {
    au().pause(); await wait(400); const ev = {}; const s0 = performance.now(), prev = au().src;
    const hs = players.map(p => ['loadstart', 'playing'].map(n => { const f = () => { if (!(n in ev)) ev[n] = Math.round(performance.now() - s0); }; p.addEventListener(n, f); return [p, n, f]; })).flat();
    playList([t], 0); let ms = -1;
    while (performance.now() - s0 < 30000) { if (cur === t && au().src !== prev && 'playing' in ev) { ms = ev.playing; break; } await wait(20); }
    hs.forEach(([p, n, f]) => p.removeEventListener(n, f)); log(`store: "${t.title.slice(0, 34)}" ${label}: sound in ${ms} ms (${au().src.replace(/^http:..127.0.0.1:\d+/, '').slice(0, 30)})`);
  };
  for (const t of l) await timeIt(t, 'first play');
  await wait(25000); log('store: ' + JSON.stringify(await invoke('store_info')));
  for (const t of l) await timeIt(t, 'second play');
  const st = await invoke('prep_state', { items: l.map(t => ({ id: t.id, url: t.url, dur: t.duration })), quality: 'std' }); log('store: states after = ' + st.join(','));
  log('store done');
}

/* ---------- up-next queue (RI_SELFTEST=upnext): start one song, expect ~30 queued + prepared, then skip ahead ---------- */
async function upnextTest() {
  const wait = ms => new Promise(r => setTimeout(r, ms)); await wait(20000);
  const l = (await invoke('spotify_tracks', { id: 'liked' })).filter((_, i) => i % 41 === 5).slice(0, 1);
  S.np = S.np || {}; S.np.auto = true; S.np.mode = 'taste'; queue = []; playList([l[0]], 0);
  await wait(45000);
  const up = queue.slice(qi + 1), ready = up.filter(t => isReady(t)).length, rel = up.filter(t => t.auto && S.plays[t.id]?.count >= 1).length;
  log(`upnext: started "${l[0].title}"; queued ${up.length} songs, ready ${ready}, of which relisten-type ${rel}; first: ` + up.slice(0, 6).map(t => t.title.slice(0, 22) + ' / ' + (t.artist || '').slice(0, 14)).join(' | '));
  for (let k = 0; k < 6; k++) {
    const s0 = performance.now(), prev = au().src, target = queue[qi + 1]; next(); let ms = -1;
    while (performance.now() - s0 < 12000) { if (cur === target && au().src !== prev && !au().paused && au().currentTime > 0.05) { ms = Math.round(performance.now() - s0); break; } await wait(20); }
    log(`upnext: skip ${k + 1} -> "${(target?.title || '').slice(0, 30)}" sound in ${ms} ms`); await wait(1500);
  }
  for (let k = 0; k < 8; k++) { next(); await wait(900); }       // keep skipping: the list must top itself up before it runs dry
  await wait(30000); const up2 = queue.slice(qi + 1); log(`upnext: after 14 skips: ${up2.length} songs still queued, ready ${up2.filter(t => isReady(t)).length}, new autoplay songs among them ${up2.filter(t => t.auto).length}`);
  log('upnext done');
}

/* ---------- scroll-ahead warming (RI_SELFTEST=peek): rows scrolling into view get matched + resolved before a click ---------- */
async function peekTest() {
  const wait = ms => new Promise(r => setTimeout(r, ms)); await wait(40000);
  const l = (await invoke('spotify_tracks', { id: 'liked' })).slice(100, 190);
  const warmed = () => l.filter(t => urlCache.has(t.id) || (urlStore[t.id] && urlStore[t.id][1] > Date.now() / 1000)).length;
  log('peek: list of ' + l.length + ', warmed before opening = ' + warmed());
  openList('Peek test', l, 'peektest'); await wait(6000); log('peek: after opening, warmed = ' + warmed() + ' (first 14 are warmed by the list itself)');
  const main = $('#main'); for (let i = 0; i < 6; i++) { main.scrollTop += 500; await wait(2500); log('peek: scrolled to ' + main.scrollTop + ', warmed = ' + warmed()); }
  log('peek done');
}

/* ---------- history / listen again / menu (RI_SELFTEST=hist) ---------- */
async function histTest() {
  const wait = ms => new Promise(r => setTimeout(r, ms)); await wait(3000);
  log('hist: youtube signed in = ' + YT.signed_in + ', plays before = ' + Object.keys(S.plays).length);
  const n = await RI.importYtm(true); log('hist: ytm history items fetched = ' + n + ', plays after = ' + Object.keys(S.plays).length);
  const l = recentList(); log('hist: recent list = ' + l.length + ' first: ' + l.slice(0, 4).map(t => t.title + ' (' + ago(S.plays[t.id]?.last) + ')').join(' | '));
  const a = RI.again(true); log('hist: listen again = ' + a.length + ': ' + a.slice(0, 5).map(t => t.title).join(' | '));
  const a2 = RI.again(true); log('hist: reroll differs = ' + (a.map(t => t.id).join() !== a2.map(t => t.id).join()));
  renderHome(); await wait(400); log('hist: home rows: again=' + !!document.querySelector('#againRef') + ' seeAll=' + !!document.querySelector('#seeHist') + ' cards=' + document.querySelectorAll('#home .card[data-l]').length);
  const c = document.querySelector('#home .card[data-l]'); if (c) { c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 })); await wait(300); log('hist: right-click menu items = ' + [...document.querySelectorAll('#pop .it')].map(e => e.textContent.trim()).join(' / ')); }
  log('hist done');
}

/* ---------- click-to-sound (RI_SELFTEST=click): warmed songs should start in well under 0.5 s ---------- */
async function clickTest(cold) {
  const wait = ms => new Promise(r => setTimeout(r, ms)); await wait(2500);
  const l = (await invoke('spotify_tracks', { id: 'liked' })).filter((_, i) => i % 37 === (cold ? (cold === 'raw' ? Math.floor(Date.now() / 60000) % 37 : 23) : 3)).slice(0, 6);
  log('click: ' + l.length + ' songs; already remembered: ' + l.filter(t => urlStore[t.id]).length);
  if (cold === 'raw') { log('click: waiting 45 s for startup work to settle'); await wait(45000); }
  const t0 = performance.now();
  if (cold === true) { const m0 = performance.now(); await invoke('match_tracks', { queries: l.map(t => `${(t.artist || '').split(',')[0].trim()} ${t.title}`.trim()), durations: l.map(t => Math.round(t.duration || 0)) }); log('click: library walker matched these 6 in ' + Math.round(performance.now() - m0) + ' ms'); }
  if (!cold) { warm(l, 6);
    while (performance.now() - t0 < 90000 && !l.every(t => urlCache.has(t.id) || urlStore[t.id])) await wait(300);
    await Promise.all(l.map(t => (urlCache.get(t.id) || Promise.resolve()).catch(() => {}))); log('click: warmed all in ' + Math.round(performance.now() - t0) + ' ms'); await wait(30000); log('click: waited 30 s for background downloads'); }
  for (const t of l) {
    au().pause(); await wait(300); const ev = {}; const s0 = performance.now(); const prev = au().src;
    const hs = players.map(p => ['loadstart', 'loadedmetadata', 'canplay', 'playing'].map(n => { const f = () => { if (!(n in ev)) ev[n] = Math.round(performance.now() - s0); }; p.addEventListener(n, f); return [p, n, f]; })).flat();
    const sd0 = SPD.on && !(SPD.pause > Date.now()); playList([t], 0); let ms = -1; log('click: direct-stream attempt active = ' + sd0);
    while (performance.now() - s0 < 15000) { if (cur === t && au().src !== prev && 'playing' in ev) { ms = ev.playing; break; } await wait(20); }
    hs.forEach(([p, n, f]) => p.removeEventListener(n, f));
    log(`click: "${t.title.slice(0, 40)}" sound in ${ms} ms  (events: ${JSON.stringify(ev)})`); await wait(1000);
  }
  log('click done');
}

/* ---------- YouTube match accuracy (RI_SELFTEST=match): your Spotify liked songs vs the song the app would play ---------- */
async function matchTest() {
  await new Promise(r => setTimeout(r, 2500));
  const l = (await invoke('spotify_tracks', { id: 'liked' })).filter((_, i) => i % 9 === 0).slice(0, 24);
  const r = await invoke('match_tracks', { queries: l.map(t => `${(t.artist || '').split(',')[0]} ${t.title}`), durations: l.map(t => t.duration || 0) });
  let ok = 0; l.forEach((t, i) => { const m = r[i], d = m ? Math.abs((m.duration || 0) - t.duration) : 99; const good = m && d <= 8; if (good) ok++; log(`match ${good ? 'OK ' : 'BAD'} want "${t.title}" / ${t.artist} (${Math.round(t.duration)}s) got "${m ? m.title : '-'}" / ${m ? m.artist : ''} (${m ? Math.round(m.duration) : '-'}s)`); });
  log(`match done: ${ok}/${l.length} within 8 s of the real length`);
}

/* ---------- Discover test (RI_SELFTEST=discover) ---------- */
async function discoverTest() {
  const wait = ms => new Promise(r => setTimeout(r, ms)); await wait(3000);
  log('discover: spotify=' + SP.signed_in + ' yt=' + YT.signed_in + ' plays=' + Object.keys(S.plays).length + ' liked=' + S.liked.length);
  const t0 = performance.now(); await RI.syncLib(true);
  log('discover: library cache ' + S.libCache.keys.length + ' keys, ' + S.libCache.seeds.length + ' seeds in ' + Math.round(performance.now() - t0) + ' ms');
  const t1 = performance.now(); const l = await RI.discover(true);
  const kn = RI.known(); const dup = l.filter(t => kn.has(RI.key(t))).length, keys = new Set(l.map(RI.key)).size;
  log('discover: ' + l.length + ' new songs in ' + Math.round(performance.now() - t1) + ' ms; already-known=' + dup + ' duplicates=' + (l.length - keys));
  log('discover sample: ' + l.slice(0, 6).map(t => t.title + ' / ' + t.artist).join(' | '));
  log('discover done');
}

/* ---------- headless switch-latency test (RI_SELFTEST=switch) ---------- */
async function switchTest() {
  const wait = ms => new Promise(r => setTimeout(r, ms)), mk = (n, q) => ({ id: 'youtube:sw' + n, title: q, artist: 'x', duration: 200, thumb: '', source: 'ytmusic', url: 'ytsearch1:' + q + ' audio' });
  await wait(1500); const t0 = performance.now(); playList([mk(1, 'daft punk one more time'), mk(2, 'queen bohemian rhapsody'), mk(3, 'the weeknd blinding lights'), mk(4, 'adele hello')], 0);
  let prev = ''; const until = async (title) => { const s = performance.now(); while (performance.now() - s < 20000) { if (cur && cur.title === title && au().src && au().src !== prev && !au().paused && au().currentTime > 0.25) return Math.round(performance.now() - s); await wait(25); } return -1; };
  const titles = ['daft punk one more time', 'queen bohemian rhapsody', 'the weeknd blinding lights', 'adele hello'];
  log('switch first-song start ms: ' + await until(titles[0])); await wait(9000);
  for (let i = 2; i <= 4; i++) { prev = au().src; next(); const ms = await until(titles[i - 1]); log('switch to song ' + i + ' ms: ' + ms); await wait(i === 2 ? 9000 : 6000); }
  S.history = S.history.filter(h => !h.id.startsWith('youtube:sw')); for (const k of Object.keys(S.plays)) if (k.startsWith('youtube:sw')) delete S.plays[k]; save(); log('switch test done');
}

/* ---------- headless server self test (RI_SELFTEST=servers:/folder/with/mp3) ---------- */
async function serverTest(dir) {
  const wait = ms => new Promise(r => setTimeout(r, ms)), pl = async (tag, tracks) => { playList(tracks, 0); await wait(9000); const a = au(); log(tag + ' play ' + JSON.stringify({ t: +a.currentTime.toFixed(1), paused: a.paused, err: a.error && a.error.code, src: a.src.slice(0, 34) })); a.pause(); };
  try {
    const st = await invoke('srv_status'); if (st.subsonic || (st.local || []).length) { log('servers test skipped: you already have sources configured'); return; }
    await invoke('srv_login', { kind: 'subsonic', url: 'https://demo.navidrome.org', user: 'demo', pass: 'demo' });
    const lib = await invoke('srv_library', { kind: 'subsonic' }); log('subsonic library ' + lib.length + ' ' + JSON.stringify(lib.slice(0, 3).map(x => x.name)));
    const al = lib.find(x => x.id.startsWith('al:')); const tr0 = await invoke('srv_tracks', { kind: 'subsonic', id: al.id });
    log('subsonic tracks ' + tr0.length + ' first=' + (tr0[0] && tr0[0].title) + ' thumb=' + ((tr0[0] && tr0[0].thumb) || '').slice(0, 36)); if (tr0.length) await pl('subsonic', tr0);
    await invoke('srv_logout', { kind: 'subsonic' });
    if (dir) {
      await invoke('local_add', { path: dir }); const ll = await invoke('srv_library', { kind: 'local' }); const lt = await invoke('srv_tracks', { kind: 'local', id: ll[0].id });
      log('local tracks ' + lt.length + ' ' + JSON.stringify(lt.slice(0, 2).map(t => t.artist + ' / ' + t.title))); if (lt.length) await pl('local', lt);
      await invoke('local_remove', { path: ll[0].id });
    }
  } catch (e) { log('servers test FAILED: ' + e); }
  S.history = S.history.filter(t => t.source !== 'subsonic' && t.source !== 'local'); for (const k of Object.keys(S.plays)) if (['subsonic', 'local'].includes(S.plays[k].track.source)) delete S.plays[k]; save(); log('servers test done');
}

/* ---------- headless self test (RI_SELFTEST=1) ---------- */
function selfTest(withVideo = true) {
  setTimeout(() => {
    invoke('import_playlist', { input: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M' }).then(l => log('selftest spotify link ' + JSON.stringify({ n: l.length, first: l[0] && l[0].title + ' / ' + l[0].artist, url: l[0] && l[0].url })), e => log('selftest spotify link FAILED ' + e));
    log('selftest: searching');
    doSearch('daft punk').then(() => setTimeout(() => { const im = [...document.querySelectorAll('#results .tr img')]; log('selftest covers ' + JSON.stringify({ rows: im.length, loaded: im.filter(i => i.complete && i.naturalWidth > 0).length, sources: (ctxLists.search || []).slice(0, 5).map(t => t.source).join(','), first: ctxLists.search && ctxLists.search[0] && ctxLists.search[0].title + ' / ' + ctxLists.search[0].artist, sample: im[0] && im[0].src })); $('#results').classList.add('hidden'); $('#home').classList.remove('hidden'); }, 5000));
    log('selftest: playing');
    if (withVideo) setTimeout(() => { openTheater(true); setTimeout(() => log('selftest video ' + JSON.stringify({ t: +vid.currentTime.toFixed(1), ready: vid.readyState, w: vid.videoWidth, h: vid.videoHeight, paused: vid.paused, err: vid.error && vid.error.code, msg: $('#vidmsg').textContent })), 9000); }, 6000);
    playList([{ id: 'youtube:selftest', title: 'One More Time', artist: 'Daft Punk', duration: 320, thumb: '', source: 'youtube', url: 'ytsearch1:daft punk one more time audio' }], 0);
    setTimeout(() => {
      let mx = 0; if (analyser) { analyser.getByteFrequencyData(fdata); mx = Math.max(...fdata); }
      const a = au(); log('selftest result ' + JSON.stringify({ t: +a.currentTime.toFixed(1), paused: a.paused, ctx: actx && actx.state, vizMax: mx, bands: bands.length, err: a.error && a.error.code, ready: a.readyState, src: a.src.slice(0, 32) }));
      S.history = S.history.filter(h => h.id !== 'youtube:selftest'); delete S.plays['youtube:selftest']; save();
    }, 15000);
  }, 1500);
}

/* ---------- headless audio test (RI_SELFTEST=audio): quality, output routing, mono/balance, volume curve ---------- */
invoke('selftest').then(async m => {
  if (m !== 'audio') return; const sl = ms => new Promise(r => setTimeout(r, ms)), L = x => log('audio test: ' + x);
  await sl(2500); { const a0 = new Audio(); L(`codec support: opus-webm="${a0.canPlayType('audio/webm; codecs="opus"')}" aac-m4a="${a0.canPlayType('audio/mp4; codecs="mp4a.40.2"')}"`); }
  const mk = id => ({ id: 'ytm:' + id, title: 'Daft Punk One More Time', artist: 'Daft Punk', duration: 321, thumb: '', source: 'ytmusic', url: 'https://music.youtube.com/watch?v=' + id });
  const t = mk('wU26xVT_vBU');
  for (const q of ['low', 'std', 'high']) {
    const t0 = Date.now(); try { const r = await invoke('stream_info', { url: t.url, quality: q }); const u = new URL(decodeURIComponent(r.url.split('u=')[1] || ''));
      L(`quality ${q}: resolved in ${Date.now() - t0} ms, itag=${u.searchParams.get('itag')} mime=${u.searchParams.get('mime')} bitrate~${Math.round((+u.searchParams.get('clen') || 0) * 8 / (+u.searchParams.get('dur') || 1) / 1000)} kbps`); } catch (e) { L(`quality ${q}: FAILED ${e}`); }
  }
  const outs = await invoke('audio_outputs').catch(e => (L('outputs failed ' + e), null)); if (outs) L(`outputs: ${outs.list.map(o => o.desc).join(' | ')} (default ${outs.default})`);
  S.fx.aq = 'std'; S.fx.out = outs ? outs.list[0].name : ''; playList([t], 0);
  for (let k = 0; k < 160 && !(au().currentTime > 3); k++) await sl(250);
  L(`playing t=${au().currentTime.toFixed(1)}s, graph=${!!actx}`);
  window.PLX.audio('mono', true); window.PLX.audio('bal', -60); await sl(600);
  L(`mono -> channelCount=${pre.channelCount} (${pre.channelCountMode}), balance pan=${pan.pan.value}`);
  window.PLX.audio('mono', false); window.PLX.audio('bal', 0);
  const n = await invoke('audio_route', { sink: S.fx.out }).catch(e => 'ERR ' + e); L(`routed ${n} stream(s) to the chosen output`);
  S.fx.curve = true; au().volume = VOL(50); L(`natural curve: slider 50 -> volume ${au().volume}`); S.fx.curve = false;
  // silence skipping: feed it a silent stretch by muting the analysed signal path
  U().skipSil = true; graph(); const before = au().currentTime; pre.gain.value = 0; await sl(2600); const after = au().currentTime;
  L(`skip silences: gain 0 for 2.6 s moved the song from ${before.toFixed(1)} to ${after.toFixed(1)} s (expect a jump of > 4 s)`); pre.gain.value = 1;
  U().skipSil = false; delete S.fx.out; delete S.fx.curve; au().pause(); S.history = S.history.filter(h => h.id !== t.id); delete S.plays[t.id]; save();
  L('done'); await sl(6000); T?.window?.getCurrentWindow?.()?.close();
});
})();
