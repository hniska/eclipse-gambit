// Tests for the pure camera maths (src/gfx/camMath.js): board orbit limits, fit, pan clamp, saved state,
// and the arena follow camera (gentle zoom, fighters and threats in view).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as CM from '../src/gfx/camMath.js';

const FOV = 38;
const ASPECTS = [1280 / 800, 390 / 844, 844 / 390, 1, 2.4];

// Project a point (relative to the target) with an orbit camera; returns NDC x, y and depth.
function project(p, yaw, pitch, dist, aspect) {
  const { back, right, up } = CM.orbitBasis(yaw, pitch);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const t = Math.tan((FOV * Math.PI) / 360);
  const z = dist - dot(p, back);
  return { x: dot(p, right) / (z * t * aspect), y: dot(p, up) / (z * t), z };
}
const corners = [];
for (const x of [-5, 5]) for (const z of [-5, 5]) for (const y of [0, 0.9]) corners.push([x, y, z]);

test('default board view equals the old fixed camera', () => {
  assert.deepEqual({ ...CM.BOARD_DEFAULT }, { yaw: 0, pitch: 0.97, zoom: 1, tx: 0, tz: 0 });
  // old formula: max(5.2*1.18/(t*aspect), (5.2 sin p + 0.9 cos p)*1.18/t)
  const t = Math.tan((FOV * Math.PI) / 360), p = 0.97;
  for (const a of ASPECTS) {
    const old = Math.max((5.2 * 1.18) / (t * a), ((5.2 * Math.sin(p) + 0.9 * Math.cos(p)) * 1.18) / t);
    assert.ok(Math.abs(CM.boardDefaultDist(FOV, a) - old) < 1e-9);
  }
});

test('far zoom limit shows the whole board at any yaw, pitch and aspect', () => {
  for (const a of ASPECTS) {
    for (const pitch of [CM.BOARD_LIMITS.pitchMin, 0.97, 1.2, CM.BOARD_LIMITS.pitchMax]) {
      const L = CM.boardZoomLimits(FOV, a, pitch);
      assert.ok(L.max >= 1, 'far limit is at least the default view');
      for (let yaw = 0; yaw < Math.PI * 2; yaw += 0.2) {
        for (const c of corners) {
          const q = project(c, yaw, pitch, L.max * L.d0, a);
          assert.ok(q.z > 0 && Math.abs(q.x) <= 1 && Math.abs(q.y) <= 1, `aspect ${a} pitch ${pitch} yaw ${yaw.toFixed(1)} corner ${c}`);
        }
      }
    }
  }
});

test('near zoom limit is close enough to see a piece large', () => {
  for (const a of ASPECTS) {
    const L = CM.boardZoomLimits(FOV, a, 0.97);
    const d = L.min * L.d0;
    assert.ok(d <= 3.6, `near distance ${d}`);
    // a 1 unit tall piece fills more than 20 % of the screen height at the near limit (default tilt)
    const top = project([0, 1, 0], 0, 0.97, d, a), bottom = project([0, 0, 0], 0, 0.97, d, a);
    assert.ok((top.y - bottom.y) / 2 > 0.2, 'piece ' + (top.y - bottom.y) / 2);
  }
});

test('clamp keeps the pitch between the limits (never edge-on, never flipped)', () => {
  const s = CM.clampBoardState({ ...CM.BOARD_DEFAULT, pitch: -3 }, FOV, 1.6);
  assert.equal(s.pitch, CM.BOARD_LIMITS.pitchMin);
  assert.ok(CM.BOARD_LIMITS.pitchMin > 0.35);
  const s2 = CM.clampBoardState({ ...CM.BOARD_DEFAULT, pitch: 3 }, FOV, 1.6);
  assert.equal(s2.pitch, CM.BOARD_LIMITS.pitchMax);
  assert.ok(CM.BOARD_LIMITS.pitchMax < Math.PI / 2);
});

test('pan is clamped to the board, and to the centre at the default zoom or farther', () => {
  const far = CM.clampBoardState({ ...CM.BOARD_DEFAULT, zoom: 1.2, tx: 3, tz: -3 }, FOV, 1.6);
  assert.equal(far.tx, 0); assert.equal(far.tz, 0);
  const near = CM.clampBoardState({ ...CM.BOARD_DEFAULT, zoom: 0.01, tx: 99, tz: -99 }, FOV, 1.6);
  assert.ok(near.zoom > 0.01);
  assert.equal(near.tx, CM.BOARD_LIMITS.panHalf); assert.equal(near.tz, -CM.BOARD_LIMITS.panHalf);
  const mid = CM.clampBoardState({ ...CM.BOARD_DEFAULT, zoom: 0.6, tx: 99, tz: 0 }, FOV, 1.6);
  assert.ok(mid.tx > 0 && mid.tx < CM.BOARD_LIMITS.panHalf);
});

test('saved state: bad values give the default; yaw is wrapped', () => {
  assert.deepEqual(CM.parseBoardState(null), { ...CM.BOARD_DEFAULT });
  assert.deepEqual(CM.parseBoardState('not json'), { ...CM.BOARD_DEFAULT });
  assert.deepEqual(CM.parseBoardState('{"yaw":"x","zoom":null}'), { ...CM.BOARD_DEFAULT });
  const s = CM.parseBoardState(JSON.stringify({ yaw: 7, pitch: 1.1, zoom: 0.5, tx: 1, tz: 2 }));
  assert.ok(Math.abs(s.yaw - (7 - Math.PI * 2)) < 1e-9);
  assert.equal(s.pitch, 1.1); assert.equal(s.zoom, 0.5);
  assert.ok(CM.isDefaultBoardState(CM.BOARD_DEFAULT));
  assert.ok(!CM.isDefaultBoardState({ ...CM.BOARD_DEFAULT, yaw: 0.5 }));
  assert.ok(CM.isDefaultBoardState({ ...CM.BOARD_DEFAULT, yaw: Math.PI * 2 }));
});

test('damping moves towards the goal, takes the short way round, and arrives', () => {
  const cur = { yaw: 3.0, pitch: 0.97, zoom: 1, tx: 0, tz: 0 };
  const goal = { yaw: -3.0, pitch: 1.2, zoom: 0.5, tx: 1, tz: -1 };
  CM.dampBoardState(cur, goal, 1 / 60);
  assert.ok(cur.yaw > 3.0, 'yaw goes up through pi, not down through 0');
  for (let i = 0; i < 120; i++) CM.dampBoardState(cur, goal, 1 / 60);
  assert.ok(Math.abs(CM.wrapAngle(cur.yaw - goal.yaw)) < 1e-3);
  assert.ok(Math.abs(cur.zoom - 0.5) < 1e-3 && Math.abs(cur.tx - 1) < 1e-3 && Math.abs(cur.pitch - 1.2) < 1e-3);
  const same = { ...cur }; CM.dampBoardState(cur, goal, 0);
  assert.deepEqual(cur, same);
});

// ---------------- arena

test('arena follow: the zoom is gentle (desktop <= 20 % closer, phone portrait a bit more)', () => {
  const zd = CM.arenaZoomMin(false), zp = CM.arenaZoomMin(true);
  assert.ok(zd >= 0.8 && zd < 0.9, 'desktop ' + zd);
  assert.ok(zp < zd && zp >= 0.7, 'portrait ' + zp);
  // setting 0 = whole arena
  assert.equal(CM.arenaZoomMin(false, 0), 1);
  // fighters side by side in the middle: zoom stops at the minimum
  const g = CM.arenaFollowGoal([{ x: -1, y: 0, reach: 4 }, { x: 1, y: 0, reach: 4 }], [], 19.5, 12.5, zd);
  assert.equal(g.z, zd);
});

test('arena follow: fighters, their reach and threats stay inside the view', () => {
  const hx = 19.5, hy = 12.5, zMin = CM.arenaZoomMin(false);
  const cases = [
    [{ x: -16, y: -9, reach: 5 }, { x: 15, y: 8, reach: 5 }],
    [{ x: 10, y: 3, reach: 6 }, { x: 14, y: 6, reach: 4 }],
    [{ x: -17, y: 10, reach: 3 }, { x: -12, y: 9, reach: 9 }],
  ];
  for (const fl of cases) {
    const threats = [{ x: 0, y: -8 }];
    const g = CM.arenaFollowGoal(fl, threats, hx, hy, zMin);
    assert.ok(g.z >= zMin && g.z <= 1);
    // the view at zoom z around (g.x, g.y) covers |x - gx| <= hx*z, |y - gy| <= hy*z
    const inside = (x, y) => Math.abs(x - g.x) <= hx * g.z + 1e-9 && Math.abs(y - g.y) <= hy * g.z + 1e-9;
    for (const f of fl) {
      // fighters always; the reach as far as the arena (half 18 x 11) allows
      assert.ok(inside(f.x, f.y), 'fighter ' + JSON.stringify(f));
      assert.ok(inside(Math.max(-18, Math.min(18, f.x + f.reach)), f.y) && inside(Math.max(-18, Math.min(18, f.x - f.reach)), f.y), 'reach x');
    }
    for (const p of threats) assert.ok(inside(p.x, p.y), 'threat');
    // the view never leaves the whole-arena view
    assert.ok(Math.abs(g.x) <= hx * (1 - g.z) + 1e-9 && Math.abs(g.y) <= hy * (1 - g.z) + 1e-9);
  }
});

test('arena: reach counts short attacks only; incoming projectiles are threats', () => {
  assert.ok(CM.fighterReach(0.8, 2.8, 'melee') > CM.fighterReach(0.8, 30, 'bolt') - 1);
  assert.ok(CM.fighterReach(0.8, 30, 'bolt') < 8, 'long range does not force the whole arena');
  const fighters = [{ side: 'dawn', x: 0, y: 0 }, { side: 'dusk', x: 10, y: 0 }];
  const t = CM.incomingThreats([
    { side: 'dusk', x: 6, y: 0, vx: -20, vy: 0 },   // flies at dawn: threat
    { side: 'dusk', x: -6, y: 0, vx: -20, vy: 0 },  // flies away from dawn: no
    { side: 'dawn', x: 30, y: 0, vx: -20, vy: 0 },  // far away: no
  ], fighters);
  assert.deepEqual(t, [{ x: 6, y: 0 }]);
});

test('arena zoom preference: saved value is read safely', () => {
  assert.equal(CM.parseArenaPref(null), 1);
  assert.equal(CM.parseArenaPref(''), 1);
  assert.equal(CM.parseArenaPref('0.25'), 0.25);
  assert.equal(CM.parseArenaPref('9'), 1);
  assert.equal(CM.parseArenaPref('x'), 1);
});

// Playtest fix: a fighter at the near (bottom) edge of the arena was cut off by the screen edge
// (wings and ring below the screen). The follow view may look past the whole-arena view on the
// near side by `near`, so the fighter keeps a margin of >= 3 units there.
test('arena follow: a fighter at the near edge keeps a margin (landscape +y, portrait -x)', () => {
  const hx = 19.5, hy = 12.5;
  const zl = CM.arenaZoomMin(false), zp = CM.arenaZoomMin(true);
  const pair = (x, y) => [{ x, y, reach: 6 }, { x: x - 3 * Math.sign(x || 1), y, reach: 6 }];
  // landscape: the near edge is +y (bottom of the screen)
  for (const x of [15, 0, -15]) {
    const g = CM.arenaFollowGoal(pair(x, 10), [], hx, hy, zl, { x: 0, y: CM.NEAR_PAD });
    assert.ok(g.y + hy * g.z >= 10 + 3, `landscape near margin at x=${x}: view to ${(g.y + hy * g.z).toFixed(2)}`);
  }
  // the far edge (top) does not change: no look past it
  const gf = CM.arenaFollowGoal(pair(0, -10), [], hx, hy, zl, { x: 0, y: CM.NEAR_PAD });
  assert.ok(gf.y >= -hy * (1 - gf.z) - 1e-9, 'far edge clamp kept');
  // portrait: the camera is on the -x side, so the near edge is -x
  const gp = CM.arenaFollowGoal(pair(-16, 0), [], hx, hy, zp, { x: -CM.NEAR_PAD, y: 0 });
  assert.ok(gp.x - hx * gp.z <= -16 - 3, `portrait near margin: view to ${(gp.x - hx * gp.z).toFixed(2)}`);
  // no pad: the old clamp (inside the whole-arena view)
  const g0 = CM.arenaFollowGoal(pair(15, 10), [], hx, hy, zl);
  assert.ok(g0.y <= hy * (1 - g0.z) + 1e-9);
});
