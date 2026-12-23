// RI Music mods: ready-made sound, look and extra mods, plus your own from the mods folder (docs/MODS.md).
(() => {
const P = window.PLX, log = m => invoke('log', { msg: String(m) }).catch(() => {});
const M = () => { const m = S.mods && typeof S.mods === 'object' ? S.mods : (S.mods = {}); m.look ||= {}; m.own ||= {}; m.data ||= {}; m.sound ||= 'off'; return m; };

/* ---------- sound mods: one at a time ---------- */
// a room made from fading noise; `sec` long
const room = (c, sec, fade) => { const n = c.sampleRate * sec | 0, b = c.createBuffer(2, n, c.sampleRate); for (let k = 0; k < 2; k++) { const d = b.getChannelData(k); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, fade); } return b; };
const wet = (sec, fade, dry, amount, low) => (c, a, z) => {
  const v = c.createConvolver(), d = c.createGain(), w = c.createGain(), f = c.createBiquadFilter(); v.buffer = room(c, sec, fade); d.gain.value = dry; w.gain.value = amount; f.type = 'lowpass'; f.frequency.value = low || 9000;
  a.connect(d); d.connect(z); a.connect(v); v.connect(f); f.connect(w); w.connect(z); return () => [v, d, w, f].forEach(x => x.disconnect());
};
const SOUND = {
  off: ['Off', 1, null],
  slowed: ['Slowed + reverb', .85, wet(2.6, 2.4, .8, .42, 5200)],
  night: ['Nightcore', 1.25, null],
  hall: ['Concert hall', 1, wet(3.2, 2, .75, .5)],
  d8: ['8D', 1, (c, a, z) => {                                       // the song slowly circles around your head (headphones)
    const p = c.createStereoPanner(), o = c.createOscillator(), g = c.createGain(); o.frequency.value = .11; g.gain.value = .85; o.connect(g); g.connect(p.pan); a.connect(p); o.start();
    const undo = wet(1.2, 3, .9, .18)(c, p, z); return () => { undo(); o.stop(); [p, o, g].forEach(x => x.disconnect()); };
  }],
  lofi: ['Lo-fi', .96, (c, a, z) => {
    const l = c.createBiquadFilter(), h = c.createBiquadFilter(), g = c.createGain(), s = c.createBufferSource(), sg = c.createGain(); l.type = 'lowpass'; l.frequency.value = 3400; h.type = 'highpass'; h.frequency.value = 110; g.gain.value = 1.1;
    const n = c.sampleRate * 5, b = c.createBuffer(1, n, c.sampleRate), d = b.getChannelData(0); for (let i = 0; i < 60; i++) { const at = Math.random() * (n - 200) | 0, v = Math.random() * .5; for (let k = 0; k < 90; k++) d[at + k] = (Math.random() * 2 - 1) * v * (1 - k / 90); }   // record crackle
    s.buffer = b; s.loop = true; sg.gain.value = au().paused ? 0 : .22; s.connect(sg); sg.connect(z); s.start(); crackle = sg; a.connect(h); h.connect(l); l.connect(g); g.connect(z);
    return () => { crackle = null; s.stop(); [l, h, g, s, sg].forEach(x => x.disconnect()); };
  }],
  sing: ['Karaoke', 1, (c, a, z) => {                                // what is the same left and right (mostly the singer) is taken out, the bass is kept
    const sp = c.createChannelSplitter(2), inv = c.createGain(), mix = c.createGain(), lo = c.createBiquadFilter(); inv.gain.value = -1; lo.type = 'lowpass'; lo.frequency.value = 160; mix.gain.value = 1.2; mix.channelCount = 1; mix.channelCountMode = 'explicit';
    a.connect(sp); sp.connect(mix, 0); sp.connect(inv, 1); inv.connect(mix); mix.connect(z); a.connect(lo); lo.connect(z); return () => [sp, inv, mix, lo].forEach(x => x.disconnect());
  }],
};
let crackle = null; hooks.onState.push(p => { if (crackle) crackle.gain.value = p.paused ? 0 : .22; });
function applySound() {
  const s = SOUND[M().sound] || SOUND.off, m = M(), on = s[1] !== 1;
  if (on && m.speed0 === undefined) m.speed0 = S.fx.speed || 1; if (on) S.fx.speed = s[1]; else if (m.speed0 !== undefined) { S.fx.speed = m.speed0; delete m.speed0; }
  players.forEach(p => { p.preservesPitch = !on; p.playbackRate = S.fx.speed || 1; });
  P.setFx(s[2]);
}

/* ---------- looks: as many at once as you like ---------- */
const LOOK = {
  noir: ['Noir', 'Everything in black and white'], neon: ['Neon', 'Titles and buttons glow in your accent colour'], crt: ['Old TV', 'Scan lines and dark corners'],
  pixel: ['Terminal', 'A typewriter font and square corners'], compact: ['Compact lists', 'More songs on the screen'], zen: ['Hide the side bar', 'It shows when you point at it'], big: ['Big lyrics', 'Sing along from the sofa'],
};
const applyLook = () => { for (const k in LOOK) document.body.classList.toggle('m-' + k, !!M().look[k]); };

/* ---------- extras ---------- */
let A = null, B = null, abId = null;                                  // repeat a part of the song
function abBar() {
  $('#abBar')?.remove(); A = B = null; if (!M().ab) return;
  const d = document.createElement('div'); d.id = 'abBar'; d.className = 'glass'; d.innerHTML = '<button data-k="a" title="The part starts here">Start</button><button data-k="b" title="The part ends here">End</button><button data-k="x" title="Play on normally">Clear</button>'; $('#app').appendChild(d);
  const paint = () => { d.querySelector('[data-k=a]').textContent = A === null ? 'Start' : 'Start ' + fmt(A); d.querySelector('[data-k=b]').textContent = B === null ? 'End' : 'End ' + fmt(B); d.querySelector('[data-k=b]').classList.toggle('on', B !== null); };
  d.onclick = e => { const k = e.target.dataset.k, ct = au().currentTime; if (!k || !cur) return; abId = cur.id; if (k === 'a') { A = ct; if (B !== null && B <= A + 1) B = null; } if (k === 'b') { if (ct > (A || 0) + 1) { A ??= 0; B = ct; } else toast('The end has to come after the start'); } if (k === 'x') A = B = null; paint(); };
  abBar.paint = paint;
}
hooks.onTime.push((p, ct) => { if (B !== null && cur && cur.id === abId && ct >= B) p.currentTime = A; });
hooks.onBegin.push(t => { if (abId !== t.id && (A !== null || B !== null)) { A = B = null; abBar.paint?.(); } });
let pomT = 0;
function pomodoro() {
  clearTimeout(pomT); if (!M().pom) return;
  const work = () => { pomT = setTimeout(() => { const was = !au().paused; au().pause(); toast('25 minutes done. Take a 5 minute break…', 9000); pomT = setTimeout(() => { if (was && au().paused && cur) au().play().catch(() => {}); toast('Break is over, back to it'); work(); }, 5 * 60e3); }, 25 * 60e3); }; work();
}

/* ---------- your own mods ---------- */
let own = []; const live = {}, armed = {};
const LOADING = 'ri.mod.loading';                                      // name of the mod being started: still there at the next launch = it froze or crashed the app
function stopMod(id) { const L = live[id]; if (!L) return; delete live[id]; L.on = false; for (const f of L.undo.reverse()) try { f(); } catch {} }
function startMod(m) {
  stopMod(m.id); const L = live[m.id] = { on: true, undo: [], errs: 0 };
  const fail = e => { log(`mod "${m.name}": ${e}`); if (++L.errs >= 3 && L.on) { stopMod(m.id); M().own[m.id] = false; save(); toast(`The mod "${m.name}" kept failing and was switched off`, 7000); window.SETTINGS?.refresh(); } };
  const hook = (list, wrap) => fn => { const h = (...a) => { if (L.on) try { const r = fn(...wrap(...a)); r?.catch?.(fail); } catch (e) { fail(e); } }; list.push(h); L.undo.push(() => { const i = list.indexOf(h); if (i >= 0) list.splice(i, 1); }); };
  const css = t => { const s = document.createElement('style'); s.textContent = t; document.head.appendChild(s); L.undo.push(() => s.remove()); };
  const song = t => t ? { id: t.id, title: t.title, artist: t.artist, duration: t.duration, thumb: t.thumb, source: t.source } : null, data = () => M().data[m.id] ||= {};
  if (m.css) css(m.css); if (!m.js) return;
  const api = {
    css, song: () => song(cur), queue: () => queue.map(song), playing: () => !au().paused, time: () => au().currentTime, seek: s => { au().currentTime = s; },
    toggle: () => toggle(), next: () => next(), prev: () => prev(), toast: t => toast(String(t)), log: t => log(`mod "${m.name}": ${t}`),
    onSong: hook(hooks.onBegin, t => [song(t)]), onTime: hook(hooks.onTime, (p, ct, d) => [ct, d]), onState: hook(hooks.onState, p => [!p.paused]), onStop: f => L.undo.push(f),
    every: (sec, f) => { const i = setInterval(() => { try { f(); } catch (e) { fail(e); } }, Math.max(.25, sec) * 1000); L.undo.push(() => clearInterval(i)); },
    add: el => { $('#app').appendChild(el); L.undo.push(() => el.remove()); return el; },
    save: (k, v) => { data()[k] = v; save(); }, load: (k, d) => k in data() ? data()[k] : d,
  };
  localStorage.setItem(LOADING, m.id);
  try { new Function('mod', '"use strict";' + m.js)(Object.freeze(api)); } catch (e) { stopMod(m.id); M().own[m.id] = false; log(`mod "${m.name}" did not start: ${e}`); toast(`The mod "${m.name}" has a mistake in it: ${e.message}`, 8000); }
  setTimeout(() => { if (localStorage.getItem(LOADING) === m.id) localStorage.removeItem(LOADING); }, 1500);
}
async function loadOwn() {
  own = await invoke('mods_list').catch(() => []); const bad = localStorage.getItem(LOADING);
  if (bad) { localStorage.removeItem(LOADING); if (M().own[bad]) { M().own[bad] = false; save(); toast(`The mod "${bad}" stopped the app last time, so it is off now`, 8000); } }
  Object.keys(live).forEach(stopMod); own.forEach(m => { if (M().own[m.id]) startMod(m); });
}

/* ---------- the Mods page in Settings ---------- */
function rows(R, row, done) {
  const m = M();
  return [
    R.h('Sound'),
    R.html(row('Sound mod', '8D and Karaoke work best with headphones', `<div class="sseg wrap">${Object.keys(SOUND).map(k => `<button data-k="${k}" class="${m.sound === k ? 'on' : ''}">${SOUND[k][0]}</button>`).join('')}</div>`),
      el => el.querySelectorAll('[data-k]').forEach(b => b.onclick = () => { m.sound = b.dataset.k; applySound(); done(); })),
    R.h('Look'),
    ...Object.keys(LOOK).map(k => R.toggle(LOOK[k][0], LOOK[k][1], () => !!m.look[k], v => { m.look[k] = v; applyLook(); })),
    R.h('Extras'),
    R.toggle('Repeat a part', 'Adds Start and End buttons: that part of the song plays over and over. Good for learning a song', () => !!m.ab, v => { m.ab = v; abBar(); }),
    R.toggle('Focus timer', '25 minutes of music, then a 5 minute break, and again', () => !!m.pom, v => { m.pom = v; pomodoro(); }),
    R.h('Your own mods'),
    ...own.map(x => R.toggle(esc(x.name), esc([x.about, x.author && 'by ' + x.author, x.version, x.js ? 'script' : 'style only'].filter(Boolean).join(' · ')), () => !!m.own[x.id], v => {
      if (v && x.js && !(armed[x.id] > Date.now() - 8000)) { armed[x.id] = Date.now(); toast('A script mod can do anything RI Music can. Only use it if you trust who made it. Click again to switch it on.', 8000); return; }
      m.own[x.id] = v; v ? startMod(x) : stopMod(x.id);
    })),
    R.html(`<div class="modnote">${own.length ? '' : 'No mods yet. Open the folder to get two examples. '}Each mod is a folder with a <code>mod.css</code> or a <code>mod.js</code> in it.</div>`),
    R.html(row('Mods folder', 'Put mods here, then load them again', '<button class="sbtn" data-a="open">Open folder</button><button class="sbtn" data-a="load">Load again</button>'), el => {
      el.querySelector('[data-a=open]').onclick = async () => { try { await invoke('mods_open'); await loadOwn(); done(); } catch (e) { toast(String(e), 6000); } };
      el.querySelector('[data-a=load]').onclick = async () => { await loadOwn(); done(); toast(own.length + (own.length === 1 ? ' mod found' : ' mods found')); };
    }),
  ];
}
function applyAll() { applySound(); applyLook(); abBar(); pomodoro(); return loadOwn(); }
window.MODS = { rows, applyAll, applySound, SOUND, LOOK, M, loadOwn, live, reset() { M().sound = 'off'; applySound(); M().look = {}; applyLook(); } };
// the library is read first (RI.init runs right after it)
const _init = window.RI.init; window.RI.init = function () { const r = _init.apply(this, arguments); try { if (S.mods) applyAll(); else loadOwn(); } catch (e) { log('mods: ' + e); } return r; };

/* ---------- headless test (RI_SELFTEST=uifix): settings closing, lyrics scrolling, every mod ---------- */
invoke('selftest').then(async m => {
  if (m !== 'uifix') return; const sl = ms => new Promise(r => setTimeout(r, ms)), T1 = (n, ok, x = '') => log(`uifix test: ${ok ? 'PASS' : 'FAIL'} ${n} ${x}`), hid = s => $(s).classList.contains('hidden');
  await sl(3000); const tap = el => { el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); el.click(); };
  if (!hid('#stage')) toggleStage();
  SETTINGS.open('audio'); await sl(300); const e = $('#eqBox .eqwrap').getBoundingClientRect(), s = $('#eqBox').getBoundingClientRect(); T1('equalizer inside its box', e.left >= s.left - 1 && e.right <= s.right + 1.5 && e.right <= s.left + 763, `${e.left | 0}-${e.right.toFixed(2)} in ${s.left | 0}-${s.right.toFixed(2)}`);
  tap($('#setNav [data-s=audio]')); T1('a click inside keeps Settings open', !hid('#settings'));
  tap($('#npBtn')); await sl(100); T1('player click closes Settings and shows the player', hid('#settings') && !hid('#stage'));
  SETTINGS.open(); tap($('#npBtn')); await sl(50); T1('player already open behind Settings stays open', hid('#settings') && !hid('#stage'));
  cur = { id: 'gl:x', title: 'x', artist: 'x', duration: 200, thumb: '', source: 'local', url: 'direct:file:/x' }; $('#stage').classList.add('lyrics-open'); lyrSynced = true; lyr = [...Array(60)].map((_, i) => ({ t: i * 3, x: 'Line number ' + i })); lyrIdx = -1; $('#lyricsBody').innerHTML = lyr.map(l => `<div class="ln">${l.x}</div>`).join('');
  let moved = 0; for (const t of [0, 3, 6, 9, 60, 175]) { syncLyrics(t); await sl(500); for (const x of [document.scrollingElement, document.body, $('#app'), $('#stage')]) moved = Math.max(moved, x.scrollTop); moved = Math.max(moved, Math.abs($('#app').getBoundingClientRect().top)); }
  const a = $('#lyricsBody .act').getBoundingClientRect(), b = $('#lyricsBody').getBoundingClientRect(); T1('lyrics scroll, the window does not', moved === 0 && $('#lyricsBody').scrollTop > 100 && a.top > b.top && a.bottom < b.bottom, `window moved ${moved}px, lyrics ${$('#lyricsBody').scrollTop | 0}px`);
  $('#app').scrollTop = 80; document.body.scrollTop = 80; await sl(100); T1('window cannot be scrolled', !$('#app').scrollTop && !document.body.scrollTop);
  toggleStage(); cur = null; lyr = [];
  const dir = await invoke('gapless_files').catch(() => null); players.forEach(p => p.volume = .02);
  if (dir) { S.vol = 2; S.fx.gapless = false; repeat = true; playList([{ id: 'gl:a', title: 'Tone', artist: 'Test', duration: 6, thumb: '', source: 'local', url: 'direct:file:' + dir + '/_gl_a.wav' }], 0); await sl(1200);
    for (const k of Object.keys(SOUND).concat('off')) { M().sound = k; applySound(); players.forEach(p => p.loop = true); au().currentTime = .1; await sl(500);   // from the start: the 6 s tone must not wrap round while it is timed
      let lv = 0, run = 0, last = au().currentTime; const w0 = performance.now(); for (let i = 0; i < 50; i++) { await sl(50); const c = au().currentTime; run += Math.max(0, c - last); last = c; lv = Math.max(lv, P.level()); } const r = run / (performance.now() - w0) * 1000; T1('sound mod ' + k, lv > 0 && Math.abs(r - SOUND[k][1]) < .08, `level ${lv}, speed ${r.toFixed(2)} of ${SOUND[k][1]}`); } players.forEach(p => p.loop = false); }
  T1('speed is back to normal', S.fx.speed === 1 && au().preservesPitch !== false); au().pause();
  for (const k in LOOK) { M().look[k] = true; applyLook(); await sl(80); } T1('all looks on', Object.keys(LOOK).every(k => document.body.classList.contains('m-' + k))); M().look = {}; applyLook();
  own = [{ id: 't1', name: 'ok', css: '', js: "mod.onSong(s=>mod.save('n',mod.load('n',0)+1)); mod.onStop(()=>window.__stopped=1)" }, { id: 't2', name: 'throws', css: '', js: "mod.onSong(()=>{throw new Error('x')})" }, { id: 't3', name: 'typo', css: '', js: 'this is not js' }];
  own.forEach(x => { M().own[x.id] = true; startMod(x); }); for (let i = 0; i < 4; i++) hooks.onBegin.slice().forEach(f => { try { f({ id: 'gl:z', title: 'z', artist: '', url: '', source: 'local' }); } catch {} });
  T1('own mod runs and keeps data', M().data.t1?.n === 4, JSON.stringify(M().data)); T1('failing mod is switched off', M().own.t2 === false && !live.t2); T1('broken mod is refused', M().own.t3 === false && !live.t3); stopMod('t1'); T1('own mod stops cleanly', window.__stopped === 1);
  delete S.mods; SETTINGS.open('mods'); await sl(200); T1('Mods page', document.querySelectorAll('#setBody .srow').length >= 10, document.querySelectorAll('#setBody .srow').length + ' rows'); SETTINGS.close();
  log('uifix test: done'); await sl(500); window.__TAURI__?.window?.getCurrentWindow?.()?.close();
});
})();
