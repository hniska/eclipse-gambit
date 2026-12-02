// Rival UI: the speech bubble (.eg-bark) under the turn banner, and the
// "Duel AI: Fixed | Adaptive" toggle on the title menu. Own DOM, appended to #ui.

const PREF_KEY = 'eg.adaptive';

/** 'adaptive' (default) or 'fixed'. Every storage access is in try/catch. */
export function readAdaptivePref() {
  try { return localStorage.getItem(PREF_KEY) === 'fixed' ? 'fixed' : 'adaptive'; } catch (_) { return 'adaptive'; }
}
export function writeAdaptivePref(v) {
  try { localStorage.setItem(PREF_KEY, v === 'fixed' ? 'fixed' : 'adaptive'); } catch (_) { /* ignore */ }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * root: the #ui element. getView(): 'board' | 'arena'. sfx(name, opts): audio.
 * bark(rival, text, {side, ms, tip}) shows the bubble (queued while the arena is up).
 */
export function createRivalUI({ root, getView = () => 'board', sfx = () => {} } = {}) {
  let el = null;          // current bubble
  let hideTimer = 0;
  let raf = 0;
  let pending = null;     // a bark that waits for the board view
  let pendingTimer = 0;

  function place() {
    if (!el) return;
    const banner = root.querySelector('.eg-hud:not(.eg-hidden) .eg-banner');
    const br = banner && banner.getBoundingClientRect();
    // Game end: the bubble sits above the win card (the card leaves room for it).
    if (el.dataset.win || !br || !br.height) { el.style.top = 'calc(var(--sat) + 14px)'; return; }
    let top = br.bottom + 12;
    // Not on the status panel (tide, Hold / Captures): on a phone the bubble is as wide as the screen.
    const st = root.querySelector('.eg-hud:not(.eg-hidden) .eg-status');
    const sr = st && st.getBoundingClientRect(), er = el.getBoundingClientRect();
    if (sr && sr.height && er.width && er.right > sr.left && er.left < sr.right && sr.bottom + 8 > top) top = sr.bottom + 8;
    const toast = root.querySelector('.eg-toast.show');
    if (toast) {
      const r = toast.getBoundingClientRect();
      if (r.height && r.bottom + 8 > top && r.top < top + el.offsetHeight) top = r.bottom + 8;
    }
    el.style.top = Math.round(top) + 'px';
  }

  function loop() {
    raf = 0;
    if (!el) return;
    // The arena opened while the bubble was up: put it away until the board returns.
    if (getView() === 'arena' && !el.dataset.win) { const b = el._bark; remove(true); queue(b); return; }
    place();
    raf = requestAnimationFrame(loop);
  }

  function remove(instant) {
    clearTimeout(hideTimer);
    if (raf) cancelAnimationFrame(raf), raf = 0;
    const old = el; el = null;
    if (!old) return;
    if (old._tap) document.removeEventListener('pointerdown', old._tap, true), old._tap = null;
    if (instant) { old.remove(); return; }
    old.classList.add('out');
    setTimeout(() => old.remove(), 320);
  }

  function queue(b) {
    pending = b;
    if (pendingTimer) return;
    pendingTimer = setInterval(() => {
      if (getView() === 'arena' || !pending) return;
      clearInterval(pendingTimer); pendingTimer = 0;
      const p = pending; pending = null;
      if (p) show(p);
    }, 250);
  }

  function show(b) {
    if (b.valid && !b.valid()) return;
    remove(true);
    const { rival, text, side, ms = 2800, tip, win } = b;
    const bang = /!\s*$/.test(text);
    const words = String(text).split(/\s+/).filter(Boolean);
    const node = document.createElement('div');
    node.className = 'eg-bark' + (bang ? ' bang' : '') + (win ? ' win' : '');
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'polite');
    node.dataset.rival = rival.id;
    if (side) node.dataset.side = side;
    if (win) node.dataset.win = '1';
    node.style.setProperty('--sc', rival.sigilColor);
    node.innerHTML =
      `<div class="sig"><span>${esc(rival.name.charAt(0))}</span></div>` +
      `<div class="bd"><div class="nm">${esc(rival.name)}${tip ? `<em>${esc(rival.title)}</em>` : ''}</div>` +
      `<div class="tx">${words.map((w, i) => `<span style="animation-delay:${(0.12 + i * 0.045).toFixed(3)}s">${esc(w)}</span>`).join(' ')}</div>` +
      (tip ? `<div class="tip">${esc(tip)}</div>` : '') + '</div>';
    // The bubble lets taps through (pointer-events: none), so it never blocks
    // the board. Any tap closes it a little after it shows.
    const shownAt = performance.now();
    node._tap = () => { if (el === node && performance.now() - shownAt > 250) remove(false); };
    document.addEventListener('pointerdown', node._tap, true);
    node._bark = b;
    root.appendChild(node);
    el = node;
    place();
    sfx('select', { side });
    hideTimer = setTimeout(() => { if (el === node) remove(false); }, ms);
    raf = requestAnimationFrame(loop);
  }

  const api = {
    bark(rival, text, opts = {}) {
      if (!rival || !text) return;
      const b = { rival, text, ...opts };
      if (getView() === 'arena' && !opts.win) queue(b);
      else show(b);
    },
    clear() {
      pending = null;
      if (pendingTimer) clearInterval(pendingTimer), pendingTimer = 0;
      remove(true);
    },
    get visible() { return !!el; },
    // The "Duel AI: Fixed | Adaptive" row on the title menu.
    installToggle(onChange = () => {}) {
      const menu = root.querySelector('.eg-title .eg-menu');
      if (!menu || menu.querySelector('.eg-rivalrow')) return;
      const row = document.createElement('div');
      row.className = 'eg-row eg-rivalrow';
      row.innerHTML = '<div class="grow"><div class="eg-label">Duel AI</div>' +
        '<div class="eg-seg" data-rival-seg="adaptive" role="radiogroup" aria-label="Duel AI">' +
        '<button data-v="fixed" title="The duel AI keeps the level you chose.">Fixed</button>' +
        '<button data-v="adaptive" title="The duel AI changes with your skill.">Adaptive</button></div></div>';
      const levelRow = menu.querySelector('[data-seg="level"]')?.closest('.eg-row');
      if (levelRow) levelRow.after(row); else menu.appendChild(row);
      const seg = row.querySelector('.eg-seg');
      const refresh = () => {
        const v = readAdaptivePref();
        seg.querySelectorAll('button').forEach((b) => { b.classList.toggle('on', b.dataset.v === v); b.setAttribute('aria-checked', String(b.dataset.v === v)); });
      };
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-v]');
        if (!b) return;
        writeAdaptivePref(b.dataset.v);
        refresh();
        sfx('ui');
        onChange(b.dataset.v);
      });
      refresh();
    },
  };
  return api;
}
