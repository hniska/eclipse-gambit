import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDeadzone, stickVector, clampToRadius, normalize2, keyAxis, keyboardMove,
  aimBetween, mergeInputs, isTap, emptyInput, padButtons, KEYS_P1, KEYS_P2,
  DRAG_PX, dragMode, isHelpKey, wheelZoomFactor, twoFingerGesture, boardCamKey, pointerTapMs,
} from '../src/ui/input.js';

const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} != ${b}`);

test('deadzone zeroes small values and rescales the rest', () => {
  assert.deepEqual(applyDeadzone(0.1, 0.05, 0.2), { x: 0, y: 0 });
  const r = applyDeadzone(1, 0, 0.2);
  near(r.x, 1); near(r.y, 0);
  const h = applyDeadzone(0.6, 0, 0.2);
  near(h.x, 0.5);
  const big = applyDeadzone(3, 4, 0.2); // over the rim -> clamped to length 1
  near(Math.hypot(big.x, big.y), 1);
});

test('stickVector uses pixel drag and radius', () => {
  const v = stickVector(50, 0, 50, 0.15);
  near(v.x, 1);
  assert.deepEqual(stickVector(3, 3, 50), { x: 0, y: 0 });
  assert.deepEqual(stickVector(10, 10, 0), { x: 0, y: 0 });
});

test('clampToRadius limits the knob', () => {
  const k = clampToRadius(300, 400, 50);
  near(Math.hypot(k.x, k.y), 50);
  assert.deepEqual(clampToRadius(3, 4, 50), { x: 3, y: 4 });
});

test('normalize2 and aimBetween', () => {
  const n = normalize2(0, -5);
  assert.deepEqual(n, { x: 0, y: -1 });
  assert.deepEqual(normalize2(0, 0), { x: 0, y: 0 });
  assert.deepEqual(aimBetween({ x: 0, y: 0 }, { x: 0.1, y: 0 }), { x: 0, y: 0 });
  assert.deepEqual(aimBetween({ x: 1, y: 1 }, { x: 4, y: 1 }), { x: 1, y: 0 });
});

test('keyboard axes: opposite keys cancel, diagonals are normalised', () => {
  assert.equal(keyAxis(true, true), 0);
  assert.equal(keyAxis(true, false), -1);
  const d = keyboardMove(false, true, true, false);
  near(Math.hypot(d.x, d.y), 1);
  assert.deepEqual(keyboardMove(false, true, false, false), { x: 1, y: 0 });
});

test('mergeInputs: sum limited, first aim wins, fire ORs', () => {
  const a = { moveX: 1, moveY: 0, aimX: 0, aimY: 0, fire: false };
  const b = { moveX: 1, moveY: 0, aimX: 0, aimY: 1, fire: true };
  const c = { moveX: 0, moveY: 0, aimX: 1, aimY: 0, fire: false };
  const m = mergeInputs([a, null, b, c]);
  near(m.moveX, 1); near(m.moveY, 0);
  assert.deepEqual([m.aimX, m.aimY], [0, 1]);
  assert.equal(m.fire, true);
  assert.deepEqual(mergeInputs([]), emptyInput());
});

test('isTap', () => {
  assert.equal(isTap(100, 3), true);
  assert.equal(isTap(500, 3), false);
  assert.equal(isTap(100, 40), false);
});

test('dash: mergeInputs ORs dash; empty input has dash false', () => {
  assert.equal(emptyInput().dash, false);
  const a = { ...emptyInput(), dash: true };
  assert.equal(mergeInputs([emptyInput(), a]).dash, true);
  assert.equal(mergeInputs([emptyInput(), emptyInput()]).dash, false);
});

test('dash: gamepad buttons (LT, LB, B dash; RT, A, RB fire)', () => {
  const btn = (pressed, value = pressed ? 1 : 0) => ({ pressed, value });
  const pad = (on) => Array.from({ length: 16 }, (_, i) => btn(on.includes(i)));
  assert.deepEqual(padButtons(pad([])), { fire: false, dash: false });
  for (const i of [6, 4, 1]) assert.deepEqual(padButtons(pad([i])), { fire: false, dash: true }, 'button ' + i);
  for (const i of [7, 0, 5]) assert.deepEqual(padButtons(pad([i])), { fire: true, dash: false }, 'button ' + i);
  const half = pad([]); half[6] = { pressed: false, value: 0.6 };
  assert.equal(padButtons(half).dash, true, 'analog trigger');
  assert.deepEqual(padButtons(undefined), { fire: false, dash: false });
});

test('dash: key bindings exist and no key has two jobs (hotseat)', () => {
  assert.ok(KEYS_P1.dash.includes('ShiftLeft'));
  assert.ok(KEYS_P2.dash.length > 0);
  const all = [];
  for (const map of [KEYS_P1, KEYS_P2]) for (const k of Object.keys(map)) all.push(...map[k]);
  assert.equal(new Set(all).size, all.length, 'a key is bound twice');
});

// ---------------- board camera gestures

test('drag mode: right / middle / left drag orbit; Shift or Ctrl pans', () => {
  assert.equal(dragMode(2), 'orbit');
  assert.equal(dragMode(1), 'orbit');
  assert.equal(dragMode(0), 'orbit');
  assert.equal(dragMode(0, { shift: true }), 'pan');
  assert.equal(dragMode(2, { ctrl: true }), 'pan');
  assert.equal(dragMode(3), null);
  // a small wobble during a click is still a tap: the drag threshold is below the tap distance (12 px)
  assert.ok(DRAG_PX > 4 && DRAG_PX < 12);
});

test('wheel: down = farther, up = closer, lines and pages scale, huge deltas are limited', () => {
  assert.ok(wheelZoomFactor(100) > 1);
  assert.ok(wheelZoomFactor(-100) < 1);
  assert.equal(wheelZoomFactor(0), 1);
  assert.ok(Math.abs(wheelZoomFactor(3, 1) - wheelZoomFactor(48)) < 1e-12);
  assert.ok(wheelZoomFactor(1e6) <= Math.exp(300 * 0.0015) + 1e-12);
});

test('two fingers: spread = closer, twist = rotate, move together = pan', () => {
  const g1 = twoFingerGesture({ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 50, y: 100 }, { x: 250, y: 100 });
  assert.ok(Math.abs(g1.zoom - 0.5) < 1e-9); assert.equal(g1.rotate, 0); assert.equal(g1.panX, 0);
  const g2 = twoFingerGesture({ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 150, y: 50 }, { x: 150, y: 150 });
  assert.ok(Math.abs(g2.rotate - Math.PI / 2) < 1e-9); assert.ok(Math.abs(g2.zoom - 1) < 1e-9);
  const g3 = twoFingerGesture({ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 110, y: 130 }, { x: 210, y: 130 });
  assert.equal(g3.panX, 10); assert.equal(g3.panY, 30); assert.equal(g3.zoom, 1);
  // fingers on top of each other: no zoom / rotate jump
  const g4 = twoFingerGesture({ x: 100, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 100 }, { x: 140, y: 100 });
  assert.equal(g4.zoom, 1); assert.equal(g4.rotate, 0);
});

test('board camera keys', () => {
  assert.equal(boardCamKey('KeyQ').type, 'rotate');
  assert.ok(boardCamKey('KeyQ').d > 0 && boardCamKey('KeyE').d < 0);
  assert.ok(boardCamKey('Equal', '=').factor < 1 && boardCamKey('Minus', '-').factor > 1);
  assert.ok(boardCamKey('BracketRight', '+').factor < 1); // '+' on other layouts
  assert.equal(boardCamKey('Home').type, 'reset');
  assert.equal(boardCamKey('Digit0', '0').type, 'reset');
  assert.equal(boardCamKey('Numpad0', '0'), null); // player 2 dash key
  for (const k of [...KEYS_P1.dash, ...KEYS_P2.dash, ...KEYS_P2.fire]) if (k !== 'KeyE') assert.equal(boardCamKey(k), null, k);
  assert.equal(boardCamKey('ArrowUp').type, 'pan');
  assert.equal(boardCamKey('KeyW', 'w'), null);
  assert.equal(boardCamKey('Space', ' '), null);
});

test('pointerTapMs: tap length uses the event time, not the late handler time (busy main thread)', () => {
  // down event at 16048 ms, handled at 16388; up event at 16386 ms, handled at 17100 (slow frame between)
  const ms = pointerTapMs({ timeStamp: 16048 }, 16388, { timeStamp: 16386 }, 17100);
  assert.equal(ms, 338);
  assert.ok(isTap(ms, 0, 700, 12));
  // no usable event time: fall back to the handler times
  assert.equal(pointerTapMs({}, 100, { timeStamp: 0 }, 400), 300);
});

test('isHelpKey: ? and F1, with the guards', () => {
  const k = (key, o = {}) => ({ key, ...o });
  assert.equal(isHelpKey(k('?')), true);
  assert.equal(isHelpKey(k('F1')), true);
  assert.equal(isHelpKey(k('/')), false);
  assert.equal(isHelpKey(k('?', { ctrlKey: true })), false);
  assert.equal(isHelpKey(k('?', { metaKey: true })), false);
  assert.equal(isHelpKey(k('F1', { altKey: true })), false);
  assert.equal(isHelpKey(k('?', { repeat: true })), false);
  assert.equal(isHelpKey(k('?', { target: { tagName: 'INPUT' } })), false);
  assert.equal(isHelpKey(k('F1', { target: { tagName: 'SELECT' } })), false);
  assert.equal(isHelpKey(k('?', { target: { tagName: 'BUTTON' } })), true);
  assert.equal(isHelpKey(null), false);
});

test('isHelpKey: two-player arena keeps ? for player 2, F1 still works', () => {
  assert.equal(isHelpKey({ key: '?', code: 'Slash' }, { hotseatArena: true }), false);
  assert.equal(isHelpKey({ key: '?', code: 'Minus' }, { hotseatArena: true }), false);
  assert.equal(isHelpKey({ key: 'F1' }, { hotseatArena: true }), true);
  assert.equal(isHelpKey({ key: '?', code: 'Minus' }, { hotseatArena: false }), true);
});
