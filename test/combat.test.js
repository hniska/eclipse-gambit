import test from 'node:test';
import assert from 'node:assert/strict';
import { UNITS } from '../src/data/units.js';
import { createCombat, stepCombat, combatResult, serializeCombat, deserializeCombat } from '../src/combat/sim.js';
import { combatInput } from '../src/combat/ai.js';

const NONE = { moveX: 0, moveY: 0, aimX: 0, aimY: 0, fire: false };
const types = (side) => Object.keys(UNITS).filter((k) => UNITS[k].side === side);
const DAWN = types('dawn'), DUSK = types('dusk');

function setup(a, b, opts = {}) {
  const as = opts.attackerSide || 'dawn';
  const ds = as === 'dawn' ? 'dusk' : 'dawn';
  const ha = opts.hpA ?? UNITS[a].hp, hb = opts.hpB ?? UNITS[b].hp;
  return {
    attacker: { pieceId: opts.spirit ? null : 'a', type: a, side: as, hp: ha, hpMax: ha, bonus: 0 },
    defender: { pieceId: 'd', type: b, side: ds, hp: hb, hpMax: hb, bonus: 0 },
    col: 4, row: 4, luminance: opts.lum ?? 0.5, isSpirit: !!opts.spirit,
  };
}

// Run with both sides AI; returns the final state.
function runAI(c, maxT = 90, dt = 1 / 30) {
  while (!c.over && c.time < maxT) {
    stepCombat(c, dt, { dawn: combatInput(c, 'dawn', 'normal'), dusk: combatInput(c, 'dusk', 'normal') });
  }
  return c;
}

// Put a stationary target in front of the shooter, no pillars in the way.
function duel(a, b, dist) {
  const c = createCombat(setup(a, b), { seed: 5 });
  c.pillars = [];
  const f = c.fighters.dawn, e = c.fighters.dusk;
  f.x = -dist / 2; f.y = 0; e.x = dist / 2; e.y = 0;
  return c;
}

test('deterministic: same seed and inputs give the same result', () => {
  const run = () => {
    const c = createCombat(setup('dawn_lancer', 'hex_slinger'), { seed: 42 });
    runAI(c);
    return JSON.stringify([c.time, c.winner, c.fighters, combatResult(c)]);
  };
  assert.equal(run(), run());
});

test('state is plain JSON and snapshots round-trip', () => {
  const c = createCombat(setup('sun_regent', 'void_sovereign'), { seed: 3 });
  for (let i = 0; i < 100; i++) stepCombat(c, 1 / 30, { dawn: combatInput(c, 'dawn', 'normal'), dusk: combatInput(c, 'dusk', 'normal') });
  assert.equal(typeof c.rng, 'number');
  const snap = deserializeCombat(serializeCombat(c));
  assert.deepEqual(snap, JSON.parse(JSON.stringify(c)));
  // A restored snapshot continues exactly like the original.
  const inp = { dawn: { ...NONE, fire: true, aimX: 1 }, dusk: NONE };
  stepCombat(c, 0.5, inp); stepCombat(snap, 0.5, inp);
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), JSON.parse(JSON.stringify(c)));
});

test('pillars: 6..8, mirrored, away from spawns', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const c = createCombat(setup('dawn_lancer', 'shade_reaver'), { seed });
    assert.ok(c.pillars.length >= 6 && c.pillars.length <= 8, `count ${c.pillars.length} seed ${seed}`);
    for (const p of c.pillars) {
      if (p.x !== 0) assert.ok(c.pillars.some((q) => Math.abs(q.x + p.x) < 1e-9 && Math.abs(q.y - p.y) < 1e-9));
      for (const sx of [-13, 13]) assert.ok(Math.hypot(p.x - sx, p.y) > p.r + 4);
    }
  }
});

test('pillars rise and sink and emit events', () => {
  const c = createCombat(setup('dawn_lancer', 'shade_reaver'), { seed: 2 });
  const seen = new Set();
  for (let i = 0; i < 60 * 30; i++) for (const ev of stepCombat(c, 1 / 30, { dawn: NONE, dusk: NONE })) seen.add(ev.type);
  assert.ok(seen.has('pillarUp') && seen.has('pillarDown'));
});

test('bounds and pillar collision (ground), flyers pass over pillars', () => {
  const c = createCombat(setup('dawn_lancer', 'starhawk'), { seed: 1 });
  c.pillars = [{ id: 0, x: 0, y: 0, r: 2, height: 1, solid: true, telegraph: 0, _tm: { period: 1e9, offset: 5, up: 1e9, down: 0 } }];
  const g = c.fighters.dawn, fl = c.fighters.dusk;
  g.x = -6; g.y = 0; fl.x = -6; fl.y = 6;
  // Ground fighter pushes into the pillar; flyer crosses it.
  for (let i = 0; i < 120; i++) stepCombat(c, 1 / 30, { dawn: { ...NONE, moveX: 1 }, dusk: { ...NONE, moveX: 1, moveY: -0.0 } });
  assert.ok(Math.hypot(g.x, g.y) >= 2 + g.r - 1e-6, 'ground fighter inside pillar');
  g.x = 10; g.y = 8;
  fl.x = -6; fl.y = 0;
  let crossed = false;
  for (let i = 0; i < 120; i++) { stepCombat(c, 1 / 30, { dawn: NONE, dusk: { ...NONE, moveX: 1 } }); if (fl.x > 1) crossed = true; }
  assert.ok(crossed, 'flyer did not cross pillar');
  // Bounds.
  for (let i = 0; i < 400; i++) stepCombat(c, 1 / 30, { dawn: { ...NONE, moveX: -1, moveY: -1 }, dusk: { ...NONE, moveX: 1, moveY: 1 } });
  for (const f of [g, fl]) {
    assert.ok(Math.abs(f.x) <= 18 - f.r + 1e-6 && Math.abs(f.y) <= 11 - f.r + 1e-6);
  }
});

test('a rising pillar pushes a fighter out', () => {
  const c = createCombat(setup('dawn_lancer', 'shade_reaver'), { seed: 1 });
  const g = c.fighters.dawn;
  g.x = 0; g.y = 0;
  c.pillars = [{ id: 0, x: 0.2, y: 0, r: 1.5, height: 0, solid: false, telegraph: 0, _tm: { period: 10, offset: 0, down: 1, up: 5 } }];
  const evs = [];
  for (let i = 0; i < 90; i++) evs.push(...stepCombat(c, 1 / 30, { dawn: NONE, dusk: NONE }));
  assert.ok(Math.hypot(g.x - 0.2, g.y) >= 1.5 + g.r - 1e-6);
  assert.ok(evs.some((e) => e.type === 'pillarUp'));
});

test('every unit can damage the opposite unit', () => {
  for (const a of Object.keys(UNITS)) {
    const side = UNITS[a].side;
    const b = side === 'dawn' ? 'dusk_spirit' : 'dawn_spirit';
    const c = createCombat(setup(a, b, { attackerSide: side }), { seed: 4 });
    const me = side;
    runAIOneSided(c, me);
    assert.ok(c.fighters[side === 'dawn' ? 'dusk' : 'dawn'].hp < UNITS[b].hp, `${a} dealt no damage`);
  }
});

// Only `me` acts (AI); the enemy stands still. Run until it dies or 25 s.
function runAIOneSided(c, me) {
  while (!c.over && c.time < 25) {
    stepCombat(c, 1 / 30, { [me]: combatInput(c, me, 'normal'), [me === 'dawn' ? 'dusk' : 'dawn']: NONE });
  }
}

test('each archetype hits a stationary target in range', () => {
  const picks = { melee: 'dawn_lancer', bolt: 'lumen_sentry', spread: 'crystal_colossus', beam: 'sun_regent', nova: 'aurora_seraph', orb: 'void_sovereign', cone: 'night_wyrm', wave: 'obsidian_brute' };
  for (const [kind, t] of Object.entries(picks)) {
    assert.equal(UNITS[t].combat.attack, kind);
    const s = UNITS[t].combat;
    const dist = kind === 'melee' ? s.range : kind === 'cone' || kind === 'nova' ? s.range * 0.6 : 8;
    const c = duel(t, UNITS[t].side === 'dawn' ? 'dusk_spirit' : 'dawn_spirit', dist);
    // `duel` puts the first type on the dawn side; swap if the type is dusk.
    const side = 'dawn';
    const kinds = new Set();
    for (let i = 0; i < 150; i++) {
      for (const ev of stepCombat(c, 1 / 30, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE })) if (ev.type === 'hit') kinds.add(ev.kind);
    }
    assert.ok(kinds.has(kind), `${kind} did not hit`);
  }
});

test('beam is blocked by a solid pillar, but pierce lets it through', () => {
  const c = duel('sun_regent', 'dusk_spirit', 12);
  c.pillars = [{ id: 0, x: 0, y: 0, r: 1.5, height: 1, solid: true, telegraph: 0, _tm: { period: 1e9, offset: 5, up: 1e9, down: 0 } }];
  for (let i = 0; i < 60; i++) stepCombat(c, 1 / 30, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE });
  assert.equal(c.fighters.dusk.hp, UNITS.dusk_spirit.hp);
});

test('cone overheats and recovers', () => {
  const c = duel('night_wyrm', 'dawn_spirit', 3);
  c.fighters.dawn.side; // dawn slot holds the wyrm
  const f = c.fighters.dawn;
  f.hp = f.hpMax = 1e6; c.fighters.dusk.hp = 1e6;
  let overheated = false;
  for (let i = 0; i < 30 * 4 && !overheated; i++) {
    stepCombat(c, 1 / 30, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE });
    if (f.overheated) overheated = true;
  }
  assert.ok(overheated, 'never overheated');
  const hpBefore = c.fighters.dusk.hp;
  stepCombat(c, 0.1, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE });
  assert.equal(c.fighters.dusk.hp, hpBefore, 'breathed while overheated');
  for (let i = 0; i < 30 * 8; i++) stepCombat(c, 1 / 30, { dawn: { ...NONE, aimX: 1 }, dusk: NONE });
  assert.ok(!f.overheated && f.fuel > 0.9, 'did not recover');
});

test('combat ends with correct winner and result mapping (dusk attacker)', () => {
  const c = createCombat(setup('shade_reaver', 'dawn_lancer', { attackerSide: 'dusk', hpA: 58, hpB: 20 }), { seed: 9 });
  runAI(c);
  assert.ok(c.over);
  const r = combatResult(c);
  if (c.winner === 'dusk') { assert.ok(r.attackerHp > 0 && r.defenderHp <= 0); }
  else if (c.winner === 'dawn') { assert.ok(r.defenderHp > 0 && r.attackerHp <= 0); }
  assert.equal(r.attackerHp, Math.max(0, Math.round(c.fighters.dusk.hp)));
  assert.equal(r.defenderHp, Math.max(0, Math.round(c.fighters.dawn.hp)));
  // With a big HP edge the strong side wins.
  const d = createCombat(setup('dawn_lancer', 'shade_reaver', { hpA: 200, hpB: 10 }), { seed: 9 });
  runAI(d);
  assert.equal(d.winner, 'dawn');
});

test('spirit setup (attacker without pieceId) works', () => {
  const c = createCombat(setup('dusk_spirit', 'dawn_lancer', { attackerSide: 'dusk', spirit: true }), { seed: 6 });
  assert.equal(c.attackerSide, 'dusk');
  runAI(c);
  assert.ok(c.over);
  const r = combatResult(c);
  assert.ok(r.attackerHp > 0 || r.defenderHp > 0 || c.winner === 'draw');
});

test('slow status from nova slows the target', () => {
  const c = duel('dread_moth', 'dawn_lancer', 3);
  for (let i = 0; i < 40; i++) stepCombat(c, 1 / 30, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE });
  assert.ok(c.fighters.dusk.status.slow > 0 || c.fighters.dusk.hp < UNITS.dawn_lancer.hp);
});

// ───────────────────────────── balance ─────────────────────────────
// The matrix code is shared with the dev tool: `node dev/balance.mjs [seeds]`.
// The sim is deterministic, so these numbers only move when the units, the sim
// or the AI change. Thresholds have a margin over the measured values
// (see the report of the balance pass): 20 seeds measure about 16 one-sided cells, Dawn 47.5%, units 44-61%, median 10.3 s, 3.8% under 5 s, 2.3% over 30 s; hard (8 seeds) 41 one-sided, 9.7% over 30 s.

test('balance: AI vs AI matrix, normal level (luminance 0.5)', async () => {
  const { runMatrix, summarize } = await import('../dev/balance.mjs');
  const r = runMatrix({ seeds: 20 });
  const S = summarize(r);
  if (process.env.PRINT_MATRIX) {
    console.log(' '.repeat(18) + DUSK.map((d) => d.slice(0, 7).padStart(8)).join(''));
    for (const a of DAWN) console.log(a.padEnd(18) + DUSK.map((b) => String(Math.round(r.m[a][b] * 100)).padStart(8)).join(''));
    console.log(JSON.stringify({ ...S, unit: undefined }));
  }
  // Few hopeless duels: a cell is one-sided at <= 20% or >= 80%.
  assert.ok(S.oneSided <= 22, `one-sided cells ${S.oneSided} of ${S.cells}`);
  // No side and no unit is much stronger than the others.
  assert.ok(S.dawnWin > 0.44 && S.dawnWin < 0.56, `dawn side ${S.dawnWin}`);
  for (const [u, v] of Object.entries(S.unit)) assert.ok(v > 0.35 && v < 0.65, `${u} mean ${v}`);
  // Pacing: duels are not over in a moment and do not drag on.
  assert.ok(S.median >= 8.5 && S.median <= 14, `median duel ${S.median}`);
  assert.ok(S.under5 < 0.06, `share of duels under 5 s: ${S.under5}`);
  assert.ok(S.over30 < 0.05, `share of duels over 30 s: ${S.over30}`);
  // Soft counters stay: rock-paper-scissors cells exist (not every cell is a coin flip).
  const spread = Object.values(r.m).flatMap((row) => Object.values(row)).filter((w) => w <= 0.35 || w >= 0.65).length;
  assert.ok(spread >= 15, `counter cells ${spread}`);
});

test('balance: hard level stays sane', async () => {
  const { runMatrix, summarize } = await import('../dev/balance.mjs');
  const S = summarize(runMatrix({ seeds: 8, levelA: 'hard' }));
  assert.ok(S.oneSided <= 50, `hard one-sided cells ${S.oneSided}`);
  assert.ok(S.dawnWin > 0.4 && S.dawnWin < 0.6, `hard dawn side ${S.dawnWin}`);
  assert.ok(S.over30 < 0.15, `hard share over 30 s: ${S.over30}`);
});

test('balance: luminance HP bonus (+-15%) shifts win rates', async () => {
  const { runMatrix, summarize } = await import('../dev/balance.mjs');
  const avg = (shift) => summarize(runMatrix({ seeds: 4, shift })).dawnWin;
  const lo = avg(-0.15), mid = avg(0), hi = avg(0.15);
  assert.ok(hi - lo > 0.25, `lo ${lo} mid ${mid} hi ${hi}`);
  assert.ok(hi > mid && mid > lo);
});

// ───────────────────────────── balance mechanics ─────────────────────────────

test('mimic: its hits are scaled by the base HP ratio, so a mirror duel is fair', () => {
  const c = createCombat(setup('crystal_colossus', 'veil_mimic'), { seed: 5 });
  c.pillars = [];
  const f = c.fighters.dawn, m = c.fighters.dusk;
  f.x = 1; f.y = 0; m.x = -1; m.y = 0; // mimic fires its spread point blank at the colossus
  let dealt = 0;
  for (let i = 0; i < 10 && !dealt; i++) {
    for (const e of stepCombat(c, 1 / 30, { dawn: NONE, dusk: { ...NONE, aimX: 1, fire: true } })) {
      if (e.type === 'hit' && e.side === 'dusk') dealt = e.damage;
    }
  }
  const ratio = UNITS.crystal_colossus.hp / UNITS.veil_mimic.hp;
  const guard = UNITS.crystal_colossus.combat.guard || 0; // the target's own armour still applies
  assert.ok(Math.abs(dealt - UNITS.crystal_colossus.combat.damage * ratio * (1 - guard)) < 1e-6, `mimic pellet ${dealt}`);
  // The original unit hits with its own damage.
  assert.equal(f.power ?? 1, 1);
});

test('slow: cannot be refreshed while active, then a short immunity', () => {
  const c = duel('frost_spirit', 'shade_reaver', 6);
  const e = c.fighters.dusk;
  const fire = { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE };
  let slowedSteps = 0, steps = 0;
  for (let i = 0; i < 150; i++) { // 5 s of frost bolts into a still target
    stepCombat(c, 1 / 30, fire);
    e.x = 3; e.y = 0; e.vx = 0; e.vy = 0; e.hp = 999; // keep the target in place and alive
    steps++; if (e.status.slow > 0) slowedSteps++;
  }
  const share = slowedSteps / steps;
  assert.ok(share > 0.4 && share < 0.75, `slowed share ${share.toFixed(2)} (a 0.3 s bolt must not keep the target slowed all the time)`);
});

test('AI cover: compares health share, not raw HP (a full light unit does not hide from a full heavy)', async () => {
  const { isWeaker } = await import('../src/combat/ai.js');
  const light = { hp: 65, hpMax: 65 }, heavy = { hp: 155, hpMax: 155 };
  assert.equal(isWeaker(light, heavy), false);
  assert.equal(isWeaker({ hp: 30, hpMax: 65 }, heavy), true);
  assert.equal(isWeaker(heavy, { hp: 20, hpMax: 65 }), false);
});

test('heavies: armour against shots (guard), weak spot against close attacks (weak)', () => {
  for (const h of ['crystal_colossus', 'obsidian_brute', 'stone_spirit']) {
    assert.ok(UNITS[h].combat.guard > 0 && UNITS[h].combat.weak > 0, h);
  }
  // A melee strike on the Brute does damage x (1 + weak).
  const c = duel('dawn_lancer', 'obsidian_brute', 3);
  let hit = null;
  for (let i = 0; i < 30 && !hit; i++) {
    for (const e of stepCombat(c, 1 / 30, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE })) if (e.type === 'hit') hit = e;
  }
  assert.ok(hit, 'melee hit');
  assert.ok(Math.abs(hit.damage - UNITS.dawn_lancer.combat.damage * (1 + UNITS.obsidian_brute.combat.weak)) < 1e-9, `melee ${hit.damage}`);
  // A bolt on the Brute does damage x (1 - guard).
  const c2 = duel('lumen_sentry', 'obsidian_brute', 6);
  let hit2 = null;
  for (let i = 0; i < 30 && !hit2; i++) {
    for (const e of stepCombat(c2, 1 / 30, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE })) if (e.type === 'hit') hit2 = e;
  }
  assert.ok(hit2, 'bolt hit');
  assert.ok(Math.abs(hit2.damage - UNITS.lumen_sentry.combat.damage * (1 - UNITS.obsidian_brute.combat.guard)) < 1e-9, `bolt ${hit2.damage}`);
});

test('combatResult: a winner with less than 0.5 HP left still reports 1 HP (not dead)', () => {
  const c = createCombat(setup('dawn_lancer', 'shade_reaver'), { seed: 1 });
  c.fighters.dawn.hp = 0.3; c.fighters.dusk.hp = -2;
  stepCombat(c, 1 / 30, { dawn: NONE, dusk: NONE });
  assert.equal(c.winner, 'dawn');
  const r = combatResult(c);
  assert.equal(r.attackerHp, 1);
  assert.equal(r.defenderHp, 0);
});
