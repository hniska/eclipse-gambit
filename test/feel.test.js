// Tests for the arena game-feel rules (src/gfx/feel.js): hit-stop, shake, beam telegraph length, dash arc, low HP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rayLength, hitFeel, shakeAmplitude, dashReadyFraction, isLowHp } from '../src/gfx/feel.js';
import { createCombat, stepCombat } from '../src/combat/sim.js';

test('beam telegraph stops at the first solid pillar', () => {
  const pillars = [{ x: 6, y: 0, r: 1, solid: true }, { x: 3, y: 0, r: 1, solid: false }];
  assert.equal(rayLength(pillars, 0, 0, 1, 0, 26), 5);
  // a piercing beam goes through; the arena wall still stops it
  assert.equal(rayLength(pillars, 0, 0, 1, 0, 26, true), 18);
});

test('beam telegraph stops at the arena wall and is never shorter than 0.5', () => {
  assert.equal(rayLength([], 10, 0, 1, 0, 26), 8);
  assert.equal(rayLength([], 0, 0, 0, -1, 26), 11);
  assert.equal(rayLength([], 17.9, 0, 1, 0, 26), 0.5);
});

test('heavy hits get a short hit-stop; light hits and breath ticks do not', () => {
  assert.equal(hitFeel({ type: 'hit', damage: 5 }).stop, 0);
  assert.equal(hitFeel({ type: 'hit', damage: 30, kind: 'cone' }).stop, 0);
  const heavy = hitFeel({ type: 'hit', damage: 18 }).stop;
  const crit = hitFeel({ type: 'hit', damage: 18, crit: true }).stop;
  const kill = hitFeel({ type: 'hit', damage: 18 }, true).stop;
  assert.ok(heavy > 0 && heavy < crit && crit < kill);
  assert.ok(kill <= 0.12, 'hit-stop stays short (visual only)');
  assert.equal(hitFeel({ type: 'hit', damage: 18, kill: true }).stop, kill);
});

test('shake grows with damage, stays small, and is off for reduced motion', () => {
  const small = hitFeel({ damage: 5 }).trauma, big = hitFeel({ damage: 30 }).trauma;
  assert.ok(small < big && big <= 0.6);
  assert.ok(shakeAmplitude(big, 1) > shakeAmplitude(small, 1));
  assert.ok(shakeAmplitude(1, 1) < 1);
  assert.equal(shakeAmplitude(1, 1, true), 0);
  assert.equal(shakeAmplitude(0, 1), 0);
});

test('dash arc tolerates fighters without dash fields', () => {
  assert.equal(dashReadyFraction({}), null);
  assert.equal(dashReadyFraction({ dashCdMax: 2, dashCd: 0 }), 1);
  assert.equal(dashReadyFraction({ dashCdMax: 2, dashCd: 1 }), 0.5);
  assert.equal(dashReadyFraction({ dashCdMax: 2 }), 1);
});

test('low HP cue only under 25 % and alive', () => {
  assert.equal(isLowHp({ hp: 20, hpMax: 100 }), true);
  assert.equal(isLowHp({ hp: 30, hpMax: 100 }), false);
  assert.equal(isLowHp({ hp: 0, hpMax: 100 }), false);
});

test('hit events from the real sim give valid feel values', () => {
  const f = (type, side) => ({ type, side, hp: 60, hpMax: 60 });
  const c = createCombat({ attacker: f('dawn_lancer', 'dawn'), defender: f('shade_reaver', 'dusk'), luminance: 0.5 }, { seed: 3 });
  const hits = [];
  for (let i = 0; i < 30 * 20 && !c.over; i++) {
    const a = c.fighters.dawn, b = c.fighters.dusk;
    const inp = (me, foe) => ({ moveX: foe.x - me.x, moveY: foe.y - me.y, aimX: foe.x - me.x, aimY: foe.y - me.y, fire: true });
    for (const e of stepCombat(c, 1 / 30, { dawn: inp(a, b), dusk: inp(b, a) })) if (e.type === 'hit') hits.push(e);
  }
  assert.ok(hits.length > 0);
  for (const e of hits) {
    const h = hitFeel(e);
    assert.ok(Number.isFinite(h.stop) && Number.isFinite(h.trauma) && Number.isFinite(h.kick));
    assert.ok(e.target === 'dawn' || e.target === 'dusk', 'hit events name the target side');
  }
});

// ───────────── knockout finisher (duel drama) ─────────────
import { slowmoScale, FINISH_HOLD, finishCallout } from '../src/gfx/feel.js';

test('knockout slow motion: a short freeze, then a smooth ramp back to normal speed', () => {
  assert.equal(slowmoScale(0), 0);
  assert.equal(slowmoScale(0.05), 0);
  assert.ok(Math.abs(slowmoScale(0.12) - 0.15) < 1e-9);
  let prev = -1;
  for (let t = 0; t <= 3; t += 0.01) {
    const s = slowmoScale(t);
    assert.ok(s >= prev - 1e-12, `monotonic at ${t.toFixed(2)}`);
    assert.ok(s <= 1);
    prev = s;
  }
  assert.ok(slowmoScale(1.6) >= 0.99);
  assert.ok(slowmoScale(5) >= 0.99 && slowmoScale(5) <= 1);
  assert.ok(slowmoScale(0.5) > 0.15 && slowmoScale(0.5) < 0.6, 'still slow in the middle of the ramp');
  assert.equal(FINISH_HOLD, 1.8);
});

test('finishCallout: every rule, in order', () => {
  const base = { winner: 'dawn', winnerHpFrac: 0.6, winnerTaken: 20, winnerMinHpFrac: 0.6, killKind: 'melee', crit: false };
  assert.deepEqual(finishCallout({ ...base, draw: true }), { text: 'DOUBLE KNOCKOUT', tier: 3 });
  assert.deepEqual(finishCallout({ ...base, winner: 'draw' }), { text: 'DOUBLE KNOCKOUT', tier: 3 });
  assert.deepEqual(finishCallout({ ...base, winnerTaken: 0, winnerHpFrac: 1, crit: true }), { text: 'FLAWLESS', tier: 3 });
  assert.deepEqual(finishCallout({ ...base, winnerHpFrac: 0.1, winnerMinHpFrac: 0.1, crit: true }), { text: 'CLUTCH', tier: 3 });
  assert.deepEqual(finishCallout({ ...base, winnerHpFrac: 0.3, winnerMinHpFrac: 0.2, crit: true }), { text: 'COMEBACK', tier: 3 });
  // min HP 0.25 is not a comeback
  assert.equal(finishCallout({ ...base, winnerHpFrac: 0.3, winnerMinHpFrac: 0.25 }).text, 'CUT DOWN');
  assert.deepEqual(finishCallout({ ...base, crit: true }), { text: 'COUNTER KILL', tier: 2 });
  const kinds = { beam: 'PIERCED', nova: 'ERASED', melee: 'CUT DOWN', cone: 'BURNED', wave: 'CRUSHED', ally: 'AMBUSHED', zone: 'STRUCK DOWN', bolt: 'SHATTERED', spread: 'SHATTERED', orb: 'SHATTERED' };
  for (const [k, text] of Object.entries(kinds)) assert.deepEqual(finishCallout({ ...base, killKind: k }), { text, tier: 1 }, k);
  assert.equal(finishCallout({ ...base, killKind: null }).text, 'KNOCKOUT');
});

import { duelEndTiming } from '../src/gfx/feel.js';

test('finishCallout loserView: a lone human who loses never sees praise words for the enemy', () => {
  const base = { winner: 'dusk', winnerHpFrac: 0.6, winnerTaken: 10, winnerMinHpFrac: 0.6, killKind: 'melee', crit: false, loserView: true };
  assert.deepEqual(finishCallout({ ...base, winnerTaken: 0, winnerHpFrac: 1, winnerMinHpFrac: 1 }), { text: 'NO HITS', tier: 2 });
  assert.deepEqual(finishCallout({ ...base, winnerHpFrac: 0.1, winnerMinHpFrac: 0.1 }), { text: 'ALMOST WON', tier: 2 });
  assert.deepEqual(finishCallout({ ...base, winnerHpFrac: 0.3, winnerMinHpFrac: 0.2 }), { text: 'CUT DOWN', tier: 1 });
  assert.deepEqual(finishCallout({ ...base, winnerHpFrac: 0.3, winnerMinHpFrac: 0.2, killKind: null }), { text: 'KNOCKOUT', tier: 1 });
  // Neutral results do not change.
  assert.deepEqual(finishCallout({ ...base, crit: true }), { text: 'COUNTER KILL', tier: 2 });
  assert.deepEqual(finishCallout({ ...base, draw: true }), { text: 'DOUBLE KNOCKOUT', tier: 3 });
  for (const t of ['NO HITS', 'ALMOST WON']) assert.ok(!/FLAWLESS|CLUTCH|COMEBACK/.test(t));
  // Without loserView the praise stays (human win, AI only, hotseat).
  assert.equal(finishCallout({ ...base, loserView: false, winnerTaken: 0 }).text, 'FLAWLESS');
});

test('duelEndTiming: short end with no human; a tip gets more time and a longer skip guard', () => {
  const ai = duelEndTiming({ humans: 0, tip: false });
  const win = duelEndTiming({ humans: 1, tip: false });
  const loss = duelEndTiming({ humans: 1, tip: true });
  assert.equal(win.hold, FINISH_HOLD);
  assert.ok(ai.hold < FINISH_HOLD && ai.hold >= 1);
  assert.ok(ai.hold + ai.resultMs / 1000 <= 3.0, 'AI-only end is shorter than the old 3.6 s');
  assert.ok(win.resultMs >= 2400 && loss.resultMs > win.resultMs);
  assert.ok(loss.skipMs >= 1400, 'the tip stays readable for a player who still presses keys');
  assert.ok(win.skipMs >= 600 && win.skipMs < loss.skipMs);
  assert.ok(loss.skipMs < loss.resultMs && ai.skipMs < ai.resultMs);
});

// Playtest fix: about 10 s of overhead per duel. After duel 3 of a game a won duel (no tip)
// shows its result for a shorter time; a loss keeps its tip time. A tap skips the knockout hold.
test('duelEndTiming: shorter result after duel 3 (no tip); knockout hold can be skipped after skipHold', () => {
  const early = duelEndTiming({ humans: 1, tip: false, duel: 2 });
  const late = duelEndTiming({ humans: 1, tip: false, duel: 4 });
  const lateLoss = duelEndTiming({ humans: 1, tip: true, duel: 4 });
  assert.equal(early.resultMs, 2600);
  assert.ok(late.resultMs <= 1900 && late.resultMs > late.skipMs, `late ${late.resultMs}`);
  assert.equal(lateLoss.resultMs, duelEndTiming({ humans: 1, tip: true }).resultMs);
  assert.ok(late.skipHold > 0.4 && late.skipHold < late.hold, `skipHold ${late.skipHold}`);
});
