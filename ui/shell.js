// RI Music shell: side rail navigation + the "disc flies into the player" animation when you pick a song.
(() => {
window.VIEW = 'home';
let keepView = false;

/* ---------- rail ---------- */
const rail = $('#rail');
function paint() {
  const m = MODE(), v = window.VIEW;
  const on = m === 'radio' ? 'radio' : m === 'video' ? 'video' : v === 'library' ? 'library' : 'home';
  rail.querySelectorAll('[data-nav]').forEach(b => b.classList.toggle('on', b.dataset.nav === on && b.dataset.nav !== 'search'));
}
const _setMode = window.setMode;
window.setMode = m => { if (!keepView) window.VIEW = 'home'; return _setMode(m); };
// Clicking any tab closes whatever is on top (the player, Settings, the queue, a menu) and opens that tab in the same click
function closePanels() {
  try { window.SETTINGS?.close(); } catch {}
  const st = $('#stage'); if (st && !st.classList.contains('hidden')) { try { toggleStage(); } catch { st.classList.add('hidden'); } }
  const qd = $('#queue'); if (qd) { qd.classList.remove('open'); $('#npQueue')?.classList.remove('on'); }
  try { unpop(); } catch {}
}
function nav(what) {
  closePanels();
  const q = $('#q'); const closeSearch = () => { q.value = ''; $('#clearq').classList.add('hidden'); $('#results').classList.add('hidden'); };
  if (what === 'search') { q.focus(); return; }
  if (what === 'library') {
    window.VIEW = 'library'; closeSearch(); keepView = true;
    try { MODE() === 'music' ? renderHome() : setMode('music'); } finally { keepView = false; }
    return;
  }
  if (what === 'home') { window.VIEW = 'home'; closeSearch(); MODE() === 'music' ? renderHome() : setMode('music'); return; }
  if (what === 'radio' || what === 'video') { closeSearch(); MODE() === what ? renderHome() : setMode(what); }
}
rail.addEventListener('click', e => { const b = e.target.closest('[data-nav]'); if (b) nav(b.dataset.nav); });
$('#railLogo').onclick = () => nav('home');
window.SHELL = { paint, nav, closePanels };
paint();

/* the heart lives inside the song pill (which opens Now Playing): don't let it open that */
$('#likeBtn').addEventListener('click', e => e.stopPropagation());

/* ---------- disc flies from the song you picked into the player ---------- */
let last = null;
addEventListener('pointerdown', e => {
  const el = e.target.closest('.card[data-l],.tr,.upi,.qi,.cc,.feat,.spine,.art-b,.flow-i');
  last = el ? { el, t: Date.now() } : null;
}, true);
const visible = r => r && r.width > 6 && r.height > 6 && r.bottom > 0 && r.right > 0 && r.left < innerWidth && r.top < innerHeight;
function fly(track) {
  if (!last || Date.now() - last.t > 700 || document.body.classList.contains('noanim') || document.body.classList.contains('saver') || document.body.classList.contains('mini')) return;
  const from = last.el; last = null;
  const srcEl = from.querySelector('.cv, .vth, .im img, .im, img, .spine-t') || from;
  const a = srcEl.getBoundingClientRect(); if (!visible(a)) return;
  const stageOpen = !$('#stage').classList.contains('hidden');
  const dst = (stageOpen ? $('#record') : $('#mdisc')).getBoundingClientRect(); if (!visible(dst)) return;
  const art = (track && track.thumb) || 'ri.png', size = Math.min(a.width, a.height, 150);
  const d = document.createElement('div'); d.className = 'flydisc'; d.style.cssText = `width:${size}px;height:${size}px;left:${a.left + a.width / 2 - size / 2}px;top:${a.top + a.height / 2 - size / 2}px;--art:url("${art.replace(/"/g, '%22')}")`;
  d.innerHTML = '<i class="fl-label"></i><i class="fl-hole"></i>'; document.body.appendChild(d);
  const dx = dst.left + dst.width / 2 - (a.left + a.width / 2), dy = dst.top + dst.height / 2 - (a.top + a.height / 2), sc = Math.max(.12, dst.width / size);
  const lift = Math.min(120, Math.abs(dy) * .35 + 40);
  const anim = d.animate([
    { transform: 'translate(0,0) scale(1) rotate(0deg)', opacity: 1, offset: 0 },
    { transform: `translate(${dx * .18}px,${dy * .18 - lift}px) scale(1.12) rotate(140deg)`, opacity: 1, offset: .28 },
    { transform: `translate(${dx * .78}px,${dy * .78 - lift * .35}px) scale(${(1 + sc) / 2}) rotate(420deg)`, opacity: 1, offset: .75 },
    { transform: `translate(${dx}px,${dy}px) scale(${sc}) rotate(620deg)`, opacity: .96, offset: 1 },
  ], { duration: 780, easing: 'cubic-bezier(.45,.05,.25,1)', fill: 'forwards' });
  anim.onfinish = () => {
    d.remove(); const m = stageOpen ? $('#record') : $('#mdisc');
    m.classList.remove('land'); void m.offsetWidth; m.classList.add('land'); setTimeout(() => m.classList.remove('land'), 900);
    if (!stageOpen) { const np = $('#npBtn'); np.classList.remove('pulse'); void np.offsetWidth; np.classList.add('pulse'); setTimeout(() => np.classList.remove('pulse'), 900); }
  };
}
const _playCurrent = window.playCurrent;
window.playCurrent = function () { try { fly(queue[qi]); } catch {} return _playCurrent.apply(this, arguments); };   // picking from the queue / Up next
const _playList = window.playList;
window.playList = (list, i) => { try { fly(list && list[i]); } catch {} return _playList(list, i); };
})();
