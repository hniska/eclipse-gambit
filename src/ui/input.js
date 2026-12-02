// Input for ECLIPSE GAMBIT: keyboard, mouse, touch (twin sticks) and gamepad.
// Pure helper functions are exported first so node:test can check them.

// ---------------------------------------------------------------- pure parts

export function emptyInput() {
  return { moveX: 0, moveY: 0, aimX: 0, aimY: 0, fire: false, dash: false };
}

// Radial dead zone. Input (x,y) in unit disc. Output is rescaled so that the
// value grows smoothly from 0 at the dead-zone edge to 1 at the rim.
export function applyDeadzone(x, y, dz = 0.15) {
  const mag = Math.hypot(x, y);
  if (mag < dz || mag === 0) return { x: 0, y: 0 };
  const scaled = Math.min(1, (mag - dz) / (1 - dz));
  return { x: (x / mag) * scaled, y: (y / mag) * scaled };
}

// Virtual stick: finger drag (dx,dy in pixels) -> vector in unit disc.
export function stickVector(dx, dy, radius, dz = 0.15) {
  if (radius <= 0) return { x: 0, y: 0 };
  return applyDeadzone(dx / radius, dy / radius, dz);
}

// Limit the knob offset to the ring radius (for drawing).
export function clampToRadius(dx, dy, radius) {
  const m = Math.hypot(dx, dy);
  if (m <= radius || m === 0) return { x: dx, y: dy };
  return { x: (dx / m) * radius, y: (dy / m) * radius };
}

export function normalize2(x, y) {
  const m = Math.hypot(x, y);
  return m > 1e-6 ? { x: x / m, y: y / m } : { x: 0, y: 0 };
}

// Axis from two keys: -1, 0 or +1.
export function keyAxis(neg, pos) {
  return (pos ? 1 : 0) - (neg ? 1 : 0);
}

// Keyboard move vector. Diagonals are normalised so they are not faster.
export function keyboardMove(left, right, up, down) {
  const x = keyAxis(left, right);
  const y = keyAxis(up, down);
  return x && y ? { x: x * Math.SQRT1_2, y: y * Math.SQRT1_2 } : { x, y };
}

// Unit vector from point a to point b. Zero if they are too close.
export function aimBetween(a, b, minDist = 0.25) {
  const dx = b.x - a.x, dy = b.y - a.y;
  if (Math.hypot(dx, dy) < minDist) return { x: 0, y: 0 };
  return normalize2(dx, dy);
}

// Merge several inputs (in priority order). Move vectors add and are limited
// to length 1. The first non-zero aim wins. Fire and dash are true if any is true.
export function mergeInputs(list) {
  let mx = 0, my = 0, ax = 0, ay = 0, fire = false, dash = false, haveAim = false;
  for (const i of list) {
    if (!i) continue;
    mx += i.moveX; my += i.moveY;
    if (!haveAim && (i.aimX || i.aimY)) { ax = i.aimX; ay = i.aimY; haveAim = true; }
    if (i.fire) fire = true;
    if (i.dash) dash = true;
  }
  const m = Math.hypot(mx, my);
  if (m > 1) { mx /= m; my /= m; }
  return { moveX: mx, moveY: my, aimX: ax, aimY: ay, fire, dash };
}

// Gamepad buttons (standard mapping) -> { fire, dash }.
// Fire: RT (7), A (0), RB (5). Dash: LT (6), LB (4), B (1).
export function padButtons(b = []) {
  const on = (i) => !!(b[i] && (b[i].pressed || b[i].value > 0.4));
  return { fire: on(7) || on(0) || on(5), dash: on(6) || on(4) || on(1) };
}

// A touch is a "tap" if it is short and did not move far.
export function isTap(durationMs, distPx, maxMs = 260, maxPx = 14) {
  return durationMs <= maxMs && distPx <= maxPx;
}

// Length of a tap (ms) from its pointerdown and pointerup events. The event times are used when both
// are there: a slow frame between the two handlers must not turn a short tap into a long press.
// downAt / upAt are the handler times (fallback).
export function pointerTapMs(downEv, downAt, upEv, upAt) {
  const a = downEv && downEv.timeStamp, b = upEv && upEv.timeStamp;
  return a > 0 && b > 0 && b >= a ? b - a : upAt - downAt;
}

// ---------------------------------------------------------------- board camera gestures

// A pointer that moved this far (px) is a drag (camera), not a tap (select / move).
export const DRAG_PX = 8;

// Mouse drag mode: right / middle button = orbit; left drag = orbit too (a click without
// movement still selects). Shift or Ctrl/Cmd with any button = pan.
export function dragMode(button, mods = {}) {
  if (mods.shift || mods.ctrl || mods.meta) return 'pan';
  return button === 0 || button === 1 || button === 2 ? 'orbit' : null;
}

// Wheel delta -> zoom factor (< 1 = closer). deltaMode 1 = lines, 2 = pages.
export function wheelZoomFactor(deltaY, deltaMode = 0) {
  const px = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1);
  return Math.exp(Math.max(-300, Math.min(300, px)) * 0.0015);
}

// Two-finger gesture between two frames. a0,b0 = previous points, a1,b1 = new points ({x,y}).
// zoom: factor (< 1 = fingers apart = closer), rotate: radians (twist), panX/panY: centroid move (px).
export function twoFingerGesture(a0, b0, a1, b1) {
  const d0 = Math.hypot(b0.x - a0.x, b0.y - a0.y), d1 = Math.hypot(b1.x - a1.x, b1.y - a1.y);
  let rot = Math.atan2(b1.y - a1.y, b1.x - a1.x) - Math.atan2(b0.y - a0.y, b0.x - a0.x);
  rot = Math.atan2(Math.sin(rot), Math.cos(rot));
  return {
    zoom: d0 > 1 && d1 > 1 ? d0 / d1 : 1,
    rotate: d0 > 20 && d1 > 20 ? rot : 0,
    panX: (a1.x + b1.x - a0.x - b0.x) / 2,
    panY: (a1.y + b1.y - a0.y - b0.y) / 2,
  };
}

// Board camera keys -> camera event, or null. Q/E turn, R/F tilt, +/- zoom, arrows pan, 0/Home reset.
export function boardCamKey(code, key) {
  switch (code) {
    case 'KeyQ': return { type: 'rotate', d: 0.14 };
    case 'KeyE': return { type: 'rotate', d: -0.14 };
    case 'KeyR': return { type: 'tilt', d: 0.08 };
    case 'KeyF': return { type: 'tilt', d: -0.08 };
    case 'Equal': case 'NumpadAdd': return { type: 'zoom', factor: 0.87 };
    case 'Minus': case 'NumpadSubtract': return { type: 'zoom', factor: 1 / 0.87 };
    case 'ArrowLeft': return { type: 'pan', dx: 40, dy: 0 };
    case 'ArrowRight': return { type: 'pan', dx: -40, dy: 0 };
    case 'ArrowUp': return { type: 'pan', dx: 0, dy: 40 };
    case 'ArrowDown': return { type: 'pan', dx: 0, dy: -40 };
    case 'Digit0': case 'Home': return { type: 'reset' }; // not Numpad0: player 2 dashes with it
    default:
      if (key === '+') return { type: 'zoom', factor: 0.87 };
      if (key === '-') return { type: 'zoom', factor: 1 / 0.87 };
      return null;
  }
}

// ---------------------------------------------------------------- key maps

// Dash: player 1 Left Shift or E; player 2 Period (.) or Numpad 0 or Right Ctrl.
export const KEYS_P1 = { left: ['KeyA'], right: ['KeyD'], up: ['KeyW'], down: ['KeyS'], fire: ['Space', 'KeyF'], dash: ['ShiftLeft', 'KeyE'] };
export const KEYS_P2 = { left: ['ArrowLeft'], right: ['ArrowRight'], up: ['ArrowUp'], down: ['ArrowDown'], fire: ['Enter', 'NumpadEnter', 'ShiftRight', 'Slash'], dash: ['Period', 'Numpad0', 'ControlRight'] };
/**
 * Is this keydown the help key? `?` (any layout: match the character, not the code) or F1.
 * Not with ctrl, meta or alt, not for a key repeat, not in a text field.
 * In a two-player arena (opts.hotseatArena) `?` is the fire key of player 2, so only F1 counts.
 */
export function isHelpKey(ev, opts = {}) {
  if (!ev || ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat) return false;
  const tag = ev.target && ev.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false;
  if (ev.key === 'F1') return true;
  return ev.key === '?' && !opts.hotseatArena;
}
const GAME_KEYS = new Set(['Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'ShiftRight', 'Slash', 'Period']);

// ---------------------------------------------------------------- DOM part

export function createInput(canvas) {
  const keys = new Set();
  // Dash presses are latched until the next poll, so a tap shorter than one
  // frame is not lost (slow devices). Keys: 'p1', 'p2', 'mouse', 'touch'.
  const dashTap = { p1: false, p2: false, mouse: false, touch: false };
  const takeTap = (k) => { const v = dashTap[k]; dashTap[k] = false; return v; };
  const mouse = { x: 0, y: 0, lastMove: -1e9, down: false, right: false }; // right button = dash
  const MOUSE_RECENT_MS = 2500;
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  let tapCb = null, hoverCb = null, camCb = null;
  const cam = (ev) => { if (camCb) { try { camCb(ev); } catch (err) { console.warn(err); } } };
  let touchVisible = false;

  // ---- keyboard
  const isTyping = (t) => t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);
  const onKeyDown = (e) => {
    if (isTyping(e.target)) return;
    if (!e.repeat) {
      if (KEYS_P1.dash.includes(e.code)) dashTap.p1 = true;
      if (KEYS_P2.dash.includes(e.code)) dashTap.p2 = true;
    }
    keys.add(e.code);
    // Stop the page from scrolling / pressing focused buttons with game keys.
    if (GAME_KEYS.has(e.code) && (e.target === document.body || e.target === canvas)) e.preventDefault();
  };
  const onKeyUp = (e) => keys.delete(e.code);
  const onBlur = () => { keys.clear(); mouse.down = false; mouse.right = false; };
  // Let go of every key, button and latched tap (the help screen opens or closes during a duel).
  const releaseAll = () => { keys.clear(); mouse.down = false; mouse.right = false; for (const k in dashTap) dashTap[k] = false; resetTouch(); };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  // ---- board pointer (mouse + touch): tap and hover
  const down = new Map(); // pointerId -> {x,y,t}
  let multi = false;      // true when more than one pointer is down (pinch)
  canvas.style.touchAction = 'none';
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  const stopGesture = (e) => e.preventDefault();
  document.addEventListener('gesturestart', stopGesture);
  document.addEventListener('gesturechange', stopGesture);
  const stopTouchMove = (e) => { if (e.touches && e.touches.length > 1) e.preventDefault(); };
  canvas.addEventListener('touchmove', stopTouchMove, { passive: false });

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') {
      mouse.x = e.clientX; mouse.y = e.clientY; mouse.lastMove = now();
      if (e.button === 0) mouse.down = true;
      if (e.button === 2) { mouse.right = true; dashTap.mouse = true; }
      if (e.button === 1) e.preventDefault(); // no auto-scroll
    }
    down.set(e.pointerId, { x: e.clientX, y: e.clientY, t: now(), ev: { timeStamp: e.timeStamp }, lx: e.clientX, ly: e.clientY, button: e.button, dragging: false, type: e.pointerType });
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    if (down.size > 1) { multi = true; for (const d of down.values()) d.dragging = true; }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') {
      mouse.x = e.clientX; mouse.y = e.clientY; mouse.lastMove = now();
      if (hoverCb && !down.size) hoverCb(e.clientX, e.clientY);
    }
    const d = down.get(e.pointerId);
    if (!d) return;
    if (down.size === 2) { // pinch = zoom, twist = turn, two-finger drag = pan
      const [p, q] = [...down.values()];
      const a0 = { x: p.lx, y: p.ly }, b0 = { x: q.lx, y: q.ly };
      d.lx = e.clientX; d.ly = e.clientY;
      const g = twoFingerGesture(a0, b0, { x: p.lx, y: p.ly }, { x: q.lx, y: q.ly });
      const cx = (p.lx + q.lx) / 2, cy = (p.ly + q.ly) / 2;
      if (Math.abs(g.zoom - 1) > 1e-4) cam({ type: 'zoom', factor: g.zoom, x: cx, y: cy });
      if (g.rotate) cam({ type: 'rotate', d: g.rotate });
      if (g.panX || g.panY) cam({ type: 'pan', dx: g.panX, dy: g.panY });
      return;
    }
    if (down.size > 2) return;
    if (!d.dragging && Math.hypot(e.clientX - d.x, e.clientY - d.y) > DRAG_PX) d.dragging = true;
    if (d.dragging) {
      const dx = e.clientX - d.lx, dy = e.clientY - d.ly;
      const mode = d.type === 'mouse' ? dragMode(d.button, { shift: e.shiftKey, ctrl: e.ctrlKey, meta: e.metaKey }) : 'orbit';
      if (mode && (dx || dy)) cam({ type: mode, dx, dy });
    }
    d.lx = e.clientX; d.ly = e.clientY;
  });
  const endPointer = (e, cancelled) => {
    if (e.pointerType === 'mouse' && e.button === 0) mouse.down = false;
    if (e.pointerType === 'mouse' && e.button === 2) mouse.right = false;
    const d = down.get(e.pointerId);
    down.delete(e.pointerId);
    if (!d) return;
    if (!cancelled && !multi && !d.dragging && tapCb && d.button !== 2 && d.button !== 1 &&
        isTap(pointerTapMs(d.ev, d.t, e, now()), Math.hypot(e.clientX - d.x, e.clientY - d.y), 700, 12)) {
      tapCb(e.clientX, e.clientY);
    }
    if (!down.size) multi = false;
  };
  canvas.addEventListener('pointerup', (e) => endPointer(e, false));
  canvas.addEventListener('pointercancel', (e) => endPointer(e, true));
  canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && hoverCb) hoverCb(null, null); });
  window.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'mouse' && e.button === 0) mouse.down = false;
    if (e.pointerType === 'mouse' && e.button === 2) mouse.right = false;
  });
  // Wheel = zoom (to the cursor on the board).
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    cam({ type: 'zoom', factor: wheelZoomFactor(e.deltaY, e.deltaMode), x: e.clientX, y: e.clientY, wheel: true });
  }, { passive: false });

  // ---- touch sticks (DOM rings)
  const touch = {
    root: null,
    move: { id: null, ox: 0, oy: 0, x: 0, y: 0, el: null },
    aim: { id: null, ox: 0, oy: 0, x: 0, y: 0, el: null, t0: 0, moved: 0, startX: 0, startY: 0 },
    tapFireUntil: 0,
    lastAimX: 0, lastAimY: 0,
    dash: { id: null, until: 0, el: null }, // dash button: held pointer, or a short pulse after a tap
  };
  const STICK_R = () => Math.max(44, Math.min(70, Math.min(window.innerWidth, window.innerHeight) * 0.14));

  function buildTouch() {
    if (touch.root) return;
    const root = document.createElement('div');
    root.className = 'eg-touch';
    root.innerHTML =
      '<div class="eg-stick eg-stick-move"><i class="ring"></i><i class="knob"></i></div>' +
      '<div class="eg-stick eg-stick-aim"><i class="ring"></i><i class="knob"></i></div>' +
      '<button type="button" class="eg-dash ready" aria-label="Dash" tabindex="-1"><span>Dash</span></button>';
    (canvas.parentElement || document.body).appendChild(root);
    touch.root = root;
    touch.move.el = root.querySelector('.eg-stick-move');
    touch.aim.el = root.querySelector('.eg-stick-aim');
    touch.dash.el = root.querySelector('.eg-dash');
    root.addEventListener('contextmenu', (e) => e.preventDefault());
    root.addEventListener('pointerdown', onTouchDown);
    root.addEventListener('pointermove', onTouchMove);
    root.addEventListener('pointerup', onTouchUp);
    root.addEventListener('pointercancel', onTouchUp);
    root.addEventListener('lostpointercapture', onTouchUp);
    root.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
    layoutIdle();
    window.addEventListener('resize', layoutIdle);
  }

  function place(s, x, y, kx, ky, active) {
    s.el.style.setProperty('--x', x + 'px');
    s.el.style.setProperty('--y', y + 'px');
    s.el.style.setProperty('--kx', kx + 'px');
    s.el.style.setProperty('--ky', ky + 'px');
    s.el.classList.toggle('active', active);
  }
  function layoutIdle() {
    if (!touch.root) return;
    const w = window.innerWidth, h = window.innerHeight, r = STICK_R();
    const pad = r + 28;
    if (touch.move.id === null) place(touch.move, pad, h - pad - 10, 0, 0, false);
    if (touch.aim.id === null) place(touch.aim, w - pad, h - pad - 10, 0, 0, false);
    // Dash button: above the idle aim stick, inside the right half.
    const d = touch.dash.el;
    if (d) { d.style.left = (w - pad - 36) + 'px'; d.style.top = Math.max(8, h - 2 * pad - 10 - r * 0.4 - 72) + 'px'; }
  }

  function onTouchDown(e) {
    if (e.pointerType === 'mouse') return;
    e.preventDefault();
    if (e.target && e.target.closest && e.target.closest('.eg-dash')) {
      touch.dash.id = e.pointerId; touch.dash.until = now() + 120; dashTap.touch = true;
      touch.dash.el.classList.add('active');
      return;
    }
    const left = e.clientX < window.innerWidth / 2;
    const s = left ? touch.move : touch.aim;
    if (s.id !== null) return; // that half is already in use
    s.id = e.pointerId; s.ox = e.clientX; s.oy = e.clientY; s.x = 0; s.y = 0;
    if (!left) { s.t0 = now(); s.moved = 0; }
    try { touch.root.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    place(s, s.ox, s.oy, 0, 0, true);
  }
  function onTouchMove(e) {
    for (const s of [touch.move, touch.aim]) {
      if (s.id !== e.pointerId) continue;
      s.x = e.clientX - s.ox; s.y = e.clientY - s.oy;
      if (s === touch.aim) s.moved = Math.max(s.moved, Math.hypot(s.x, s.y));
      const r = STICK_R();
      const k = clampToRadius(s.x, s.y, r);
      place(s, s.ox, s.oy, k.x, k.y, true);
    }
  }
  function onTouchUp(e) {
    if (touch.dash.id === e.pointerId) { touch.dash.id = null; touch.dash.el.classList.remove('active'); }
    for (const s of [touch.move, touch.aim]) {
      if (s.id !== e.pointerId) continue;
      if (s === touch.aim && isTap(now() - s.t0, s.moved)) touch.tapFireUntil = now() + 140; // quick tap = one shot
      s.id = null; s.x = 0; s.y = 0;
      layoutIdle();
      s.el.classList.remove('active');
    }
  }
  function resetTouch() {
    for (const s of [touch.move, touch.aim]) { s.id = null; s.x = 0; s.y = 0; }
    touch.tapFireUntil = 0;
    touch.dash.id = null; touch.dash.until = 0;
    layoutIdle();
  }

  function touchInput() {
    if (!touchVisible || !touch.root) return null;
    const r = STICK_R();
    const mv = stickVector(touch.move.x, touch.move.y, r);
    const out = emptyInput();
    out.moveX = mv.x; out.moveY = mv.y;
    out.dash = takeTap('touch') || touch.dash.id !== null || now() < touch.dash.until;
    if (touch.aim.id !== null) {
      const av = stickVector(touch.aim.x, touch.aim.y, r, 0.2);
      const n = normalize2(av.x, av.y);
      out.aimX = n.x; out.aimY = n.y;
      out.fire = true; // holding the right half = auto fire
      if (n.x || n.y) { touch.lastAimX = n.x; touch.lastAimY = n.y; }
      else if (touch.lastAimX || touch.lastAimY) { out.aimX = touch.lastAimX; out.aimY = touch.lastAimY; }
    } else if (now() < touch.tapFireUntil) {
      out.fire = true;
      out.aimX = touch.lastAimX; out.aimY = touch.lastAimY; // towards last aim (or facing if 0,0)
    }
    return out;
  }

  // ---- gamepad
  function pad(index) {
    const list = (navigator.getGamepads && navigator.getGamepads()) || [];
    // Use the Nth connected pad, so index 0/1 still work if slots have gaps.
    const connected = [];
    for (const p of list) if (p && p.connected) connected.push(p);
    return connected[index] || null;
  }
  function padInput(p) {
    if (!p) return null;
    const out = emptyInput();
    const ax = p.axes || [];
    const m = applyDeadzone(ax[0] || 0, ax[1] || 0, 0.2);
    out.moveX = m.x; out.moveY = m.y;
    if (p.buttons && p.buttons[14]?.pressed) out.moveX -= 1;
    if (p.buttons && p.buttons[15]?.pressed) out.moveX += 1;
    if (p.buttons && p.buttons[12]?.pressed) out.moveY -= 1;
    if (p.buttons && p.buttons[13]?.pressed) out.moveY += 1;
    const a = applyDeadzone(ax[2] || 0, ax[3] || 0, 0.25);
    const an = normalize2(a.x, a.y);
    out.aimX = an.x; out.aimY = an.y;
    const pb = padButtons(p.buttons || []);
    out.fire = pb.fire || !!((an.x || an.y) && Math.hypot(a.x, a.y) > 0.9);
    out.dash = pb.dash;
    return out;
  }

  // ---- keyboard input for a map
  function kbInput(map, tapKey) {
    const has = (arr) => arr.some((c) => keys.has(c));
    const v = keyboardMove(has(map.left), has(map.right), has(map.up), has(map.down));
    const out = emptyInput();
    out.moveX = v.x; out.moveY = v.y;
    out.fire = has(map.fire);
    out.dash = takeTap(tapKey) || has(map.dash);
    return out;
  }

  // Aim: explicit aim wins; otherwise aim = move direction.
  function fillAim(inp) {
    if (!inp.aimX && !inp.aimY) {
      const n = normalize2(inp.moveX, inp.moveY);
      inp.aimX = n.x; inp.aimY = n.y;
    }
    return inp;
  }

  // opts.screenDir(dx, dy) -> {x, y}: maps a screen direction (right, down) to an
  // arena direction. The arena camera can be rotated (portrait), so keyboard,
  // touch and gamepad vectors go through it. Mouse aim is already in arena space.
  function combatInput(side, opts = {}) {
    const device = opts.device || 'auto';
    const sd = opts.screenDir;
    const toArena = (inp) => {
      if (!sd || !inp) return inp; // sources can be null (e.g. touch sticks hidden)
      const m = sd(inp.moveX, inp.moveY), a = sd(inp.aimX, inp.aimY);
      inp.moveX = m.x; inp.moveY = m.y; inp.aimX = a.x; inp.aimY = a.y;
      return inp;
    };
    if (device === 'p1') {
      const kb = kbInput(KEYS_P1, 'p1');
      return fillAim(toArena(mergeInputs([padInput(pad(0)), kb])));
    }
    if (device === 'p2') {
      const kb = kbInput(KEYS_P2, 'p2');
      return fillAim(toArena(mergeInputs([padInput(pad(1)), kb])));
    }
    // auto: all sources together (single human).
    const list = [];
    list.push(toArena(touchInput()));
    list.push(toArena(padInput(pad(0))));
    // Mouse aim and fire.
    const m = emptyInput();
    const mouseRecent = now() - mouse.lastMove < MOUSE_RECENT_MS;
    if (mouseRecent && opts.screenToArena && opts.aimFrom) {
      const p = opts.screenToArena(mouse.x, mouse.y);
      if (p) {
        const a = aimBetween(opts.aimFrom, p);
        m.aimX = a.x; m.aimY = a.y;
      }
    }
    m.fire = mouse.down;
    m.dash = takeTap('mouse') || mouse.right;
    const kb1 = kbInput(KEYS_P1, 'p1');
    const kb2 = kbInput(KEYS_P2, 'p2');
    // Priority: touch / pad / mouse aim first, then keyboard.
    list.push(m, toArena(kb1), toArena(kb2));
    return fillAim(mergeInputs(list));
  }

  function setTouchControls(visible) {
    touchVisible = !!visible;
    if (visible) buildTouch();
    if (touch.root) {
      touch.root.classList.toggle('on', touchVisible);
      if (!visible) resetTouch();
    }
  }

  // Dash cooldown on the touch button: ready = 1, just used = 0.
  let lastDashP = -1;
  function setDashState(ready) {
    const el = touch.dash.el;
    if (!el) return;
    const p = Math.max(0, Math.min(1, ready));
    if (Math.abs(p - lastDashP) < 0.02 && (p < 1) === (lastDashP < 1)) return;
    lastDashP = p;
    el.style.setProperty('--p', p.toFixed(3));
    el.classList.toggle('ready', p >= 1);
  }

  return {
    combatInput,
    releaseAll,
    setTouchControls,
    setDashState,
    onBoardTap(cb) { tapCb = cb; },
    onBoardHover(cb) { hoverCb = cb; },
    // Camera gestures (drag, pinch, twist, wheel): cb({type:'orbit'|'pan', dx, dy} | {type:'zoom', factor, x?, y?} | {type:'rotate', d}).
    onCamera(cb) { camCb = cb; },
    update() { /* state is read on demand; kept for a stable API */ },
    // Screen height (px) at the bottom that the idle touch sticks cover on a portrait screen, else 0.
    touchInsetBottom() {
      if (!touchVisible || window.innerHeight <= window.innerWidth) return 0;
      return Math.round(2 * STICK_R() + 38);
    },
    // True if the device has a touch screen (helper for main.js).
    isTouchDevice() {
      return ('ontouchstart' in window) || (navigator.maxTouchPoints || 0) > 0;
    },
    // Remove all listeners (for tests / hot reload).
    dispose() {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('gesturestart', stopGesture);
      document.removeEventListener('gesturechange', stopGesture);
      if (touch.root) touch.root.remove();
    },
  };
}
