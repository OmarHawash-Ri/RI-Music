/* ---------- auto power-saver: when you are not using the app, everything that moves on its own stands still ---------- */
(() => {
  const B = document.body, U_ = () => (typeof U === 'function' ? U() : {});
  let lastInput = Date.now(), blurAt = 0, idle = false, lx = -1, ly = -1;
  const set = v => {
    if (v === idle) return; idle = v; B.classList.toggle('idle', v);
    try { if (typeof vizCheck === 'function') vizCheck(); } catch {}
    try { invoke('log', { msg: 'idle ' + (v ? 'ON' : 'off') }).catch(() => {}); } catch {}
  };
  const poke = () => { lastInput = Date.now(); if (idle) set(false); };
  addEventListener('pointermove', e => { if (Math.abs(e.clientX - lx) + Math.abs(e.clientY - ly) < 4) return; lx = e.clientX; ly = e.clientY; poke(); }, { passive: true });
  ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(k => addEventListener(k, poke, { passive: true, capture: true }));
  addEventListener('focus', () => { blurAt = 0; poke(); });
  addEventListener('blur', () => { blurAt = Date.now(); });
  document.addEventListener('visibilitychange', () => { document.hidden ? set(true) : poke(); });
  setInterval(() => {
    const u = U_(); if (u.idleSave === false) { set(false); return; }
    const now = Date.now(), sec = (u.idleSec || 20) * 1000;
    if (document.hidden || (blurAt && now - blurAt > 5000) || now - lastInput > sec) set(true);
  }, 2000);
})();
