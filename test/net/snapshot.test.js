import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshotBuffer } from '../../src/net/session.js';
import { fakeCombat, fakeFighter } from './helpers.js';

const mk = (time, x, facing = 0, extra = {}) => fakeCombat(time, {
  fighters: { dawn: fakeFighter('dawn', { x, y: 5, facing, hp: 10 - time }), dusk: fakeFighter('dusk', { x: 20, y: 5 }) },
  projectiles: [], hazards: [], ...extra,
});

test('interpolates positions between snapshots with a delay', () => {
  const b = createSnapshotBuffer({ delayMs: 100 });
  // host sends every 50 ms, arrival = host time + 30 ms latency
  for (let i = 0; i <= 10; i++) b.push(mk(i * 0.05, i * 1.0), i * 50 + 30);
  // render at local 330 ms => host time 330-30-100 = 200 ms => x = 4
  const s = b.sample(330);
  assert.ok(Math.abs(s.fighters.dawn.x - 4) < 1e-6, s.fighters.dawn.x);
  // between snapshots: local 355 => host 225 ms => x = 4.5
  assert.ok(Math.abs(b.sample(355).fighters.dawn.x - 4.5) < 1e-6);
  assert.ok(Math.abs(b.sample(355).fighters.dawn.hp - (10 - 0.225)) < 1e-6);
});

test('holds first and last snapshot outside the range, null when empty', () => {
  const b = createSnapshotBuffer();
  assert.equal(b.sample(0), null);
  b.push(mk(1, 3), 1000); b.push(mk(1.05, 4), 1050);
  assert.equal(b.sample(0).fighters.dawn.x, 3);
  assert.equal(b.sample(9999).fighters.dawn.x, 4);
});

test('facing lerp takes the short way around the circle', () => {
  const b = createSnapshotBuffer({ delayMs: 0 });
  b.push(mk(0, 0, 3.0), 0); b.push(mk(0.1, 0, -3.0), 100);
  const f = b.sample(50).fighters.dawn.facing;
  // short way from 3.0 to -3.0 passes through pi, not 0
  assert.ok(Math.abs(Math.abs(f) - Math.PI) < 0.01, f);
});

test('projectiles appear and disappear by id', () => {
  const b = createSnapshotBuffer({ delayMs: 0 });
  const p = (id, x) => ({ id, kind: 'bolt', side: 'dawn', x, y: 1, vx: 10, vy: 0, r: 0.3, life: 1 });
  b.push(mk(0, 0, 0, { projectiles: [p(1, 0)] }), 0);
  b.push(mk(0.1, 0, 0, { projectiles: [p(2, 5)] }), 100);
  // t = 0.25: id1 vanished (still shown, flying), id2 appeared (back-extrapolated)
  let s = b.sample(25);
  const ids = s.projectiles.map((q) => q.id).sort();
  assert.deepEqual(ids, [1, 2]);
  assert.ok(Math.abs(s.projectiles.find((q) => q.id === 2).x - (5 - 10 * 0.075)) < 1e-6);
  // t = 0.75: vanished projectile is gone
  s = b.sample(75);
  assert.deepEqual(s.projectiles.map((q) => q.id), [2]);
  // matched ids lerp
  b.push(mk(0.2, 0, 0, { projectiles: [p(2, 6)] }), 200);
  assert.ok(Math.abs(b.sample(150).projectiles[0].x - 5.5) < 1e-6);
});

test('old or duplicate snapshots are ignored; a restart clears', () => {
  const b = createSnapshotBuffer({ delayMs: 0 });
  b.push(mk(1, 1), 0); b.push(mk(2, 2), 0); b.push(mk(1.5, 9), 0); b.push(mk(2, 9), 0);
  assert.equal(b.size, 2);
  b.push(mk(0.1, 7), 0); // time went back before first: new combat
  assert.equal(b.size, 1);
});
