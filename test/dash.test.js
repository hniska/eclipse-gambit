// Dodge dash, perfect dodge (counter hit), kill flag, guard, recoil, and the
// arena AI's use of the dash.
import test from 'node:test';
import assert from 'node:assert/strict';
import { UNITS } from '../src/data/units.js';
import {
  createCombat, stepCombat, serializeCombat, deserializeCombat,
  DASH_TIME, DASH_CD, COUNTER_MULT,
} from '../src/combat/sim.js';
import { combatInput } from '../src/combat/ai.js';

const NONE = { moveX: 0, moveY: 0, aimX: 0, aimY: 0, fire: false, dash: false };
const DT = 1 / 120;

function setup(a, b) {
  return {
    attacker: { pieceId: 'a', type: a, side: 'dawn', hp: UNITS[a].hp, hpMax: UNITS[a].hp, bonus: 0 },
    defender: { pieceId: 'd', type: b, side: 'dusk', hp: UNITS[b].hp, hpMax: UNITS[b].hp, bonus: 0 },
    col: 4, row: 4, luminance: 0.5, isSpirit: false,
  };
}
// No pillars, fighters at fixed places.
function arena(a, b, ax = -8, bx = 8, seed = 5) {
  const c = createCombat(setup(a, b), { seed });
  c.pillars = [];
  Object.assign(c.fighters.dawn, { x: ax, y: 0 });
  Object.assign(c.fighters.dusk, { x: bx, y: 0 });
  return c;
}
function run(c, seconds, inputs) {
  const evs = [];
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    const inp = typeof inputs === 'function' ? inputs(i * DT) : inputs;
    evs.push(...stepCombat(c, DT, inp));
  }
  return evs;
}

test('dash: fast burst in the move direction, then cooldown', () => {
  const c = arena('dawn_lancer', 'shade_reaver');
  const f = c.fighters.dawn;
  const y0 = f.y;
  const evs = run(c, 1 / 60, { dawn: { ...NONE, moveY: 1, dash: true }, dusk: NONE });
  const d = evs.find((e) => e.type === 'dash');
  assert.ok(d, 'no dash event');
  assert.deepEqual(Object.keys(d).sort(), ['angle', 'side', 'type', 'x', 'y']);
  assert.equal(d.side, 'dawn');
  assert.ok(Math.abs(d.angle - Math.PI / 2) < 1e-9, 'dash angle = move direction');
  assert.ok(f.dashT > 0 && f.dashT <= DASH_TIME);
  assert.equal(f.dashCdMax, UNITS.dawn_lancer.combat.dashCd);
  assert.ok(f.dashCd > 0);
  run(c, DASH_TIME, { dawn: { ...NONE, moveY: 1, dash: true }, dusk: NONE });
  assert.equal(f.dashT, 0);
  const burst = f.y - y0;
  assert.ok(burst > 4 && burst < 6.5, `burst distance ${burst}`);
  // Walking for the same time covers much less.
  const w = arena('dawn_lancer', 'shade_reaver');
  const g = w.fighters.dawn; const gy = g.y;
  run(w, DASH_TIME + 1 / 60, { dawn: { ...NONE, moveY: 1 }, dusk: NONE });
  assert.ok(g.y - gy < burst / 2.5, 'walk is not much slower than dash');
});

test('dash: standing still dashes in the facing direction', () => {
  const c = arena('lumen_sentry', 'hex_slinger');
  const f = c.fighters.dawn; // faces +x at start
  const x0 = f.x;
  const evs = run(c, 0.25, { dawn: { ...NONE, dash: true }, dusk: NONE });
  assert.equal(evs.filter((e) => e.type === 'dash').length, 1);
  assert.ok(f.x - x0 > 3, 'did not move forward');
});

test('dash: press is edge triggered, cooldown blocks, buffer keeps an early press', () => {
  const c = arena('lumen_sentry', 'hex_slinger');
  const f = c.fighters.dawn;
  // Holding the button gives only one dash.
  let evs = run(c, 3, { dawn: { ...NONE, moveY: 0.3, dash: true }, dusk: NONE });
  assert.equal(evs.filter((e) => e.type === 'dash').length, 1, 'holding repeats the dash');
  assert.equal(f.dashCdMax, DASH_CD);
  // New press during cooldown: no dash.
  run(c, 0.1, { dawn: NONE, dusk: NONE });
  evs = run(c, 0.05, { dawn: { ...NONE, dash: true }, dusk: NONE });
  assert.equal(evs.filter((e) => e.type === 'dash').length, 1, 'cooldown was over (3 s), first press must dash');
  run(c, 0.05, { dawn: NONE, dusk: NONE });
  evs = run(c, 0.05, { dawn: { ...NONE, dash: true }, dusk: NONE });
  assert.equal(evs.filter((e) => e.type === 'dash').length, 0, 'dashed during cooldown');
  // Press 0.1 s before ready (then release): the dash starts when ready.
  run(c, f.dashCd - 0.1, { dawn: NONE, dusk: NONE });
  evs = run(c, 0.02, { dawn: { ...NONE, dash: true }, dusk: NONE });
  evs.push(...run(c, 0.2, { dawn: NONE, dusk: NONE }));
  assert.equal(evs.filter((e) => e.type === 'dash').length, 1, 'buffered press lost');
});

test('dash: heavy units have a slower dash, melee units a faster one', () => {
  for (const t of ['crystal_colossus', 'obsidian_brute', 'stone_spirit']) assert.ok(UNITS[t].combat.dashCd > DASH_CD, t);
  for (const t of ['dawn_lancer', 'shade_reaver']) assert.ok(UNITS[t].combat.dashCd < DASH_CD, t);
});

test('dash: a bolt passes through (dodge event once), perfect dodge gives counter hit', () => {
  // Dawn Sentry shoots one bolt at the Dusk Bone Siren, which dashes into it.
  const c = arena('lumen_sentry', 'bone_siren', -8, 0);
  const shooter = c.fighters.dawn, target = c.fighters.dusk;
  const hp0 = target.hp;
  // Fire one bolt.
  run(c, 1 / 60, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE });
  const p = c.projectiles[0];
  assert.ok(p, 'no bolt');
  // Wait until the bolt is about 0.06 s from contact, then dash sideways.
  const contactIn = () => (target.x - target.r - p.r - p.x) / p.vx;
  while (contactIn() > 0.06) stepCombat(c, DT, { dawn: NONE, dusk: NONE });
  target.cooldown = 0.7; // make the refund visible
  const evs = run(c, 0.3, (t) => ({ dawn: NONE, dusk: { ...NONE, moveX: t < 0.02 ? -1 : 0, dash: t < 0.02 } }));
  assert.equal(target.hp, hp0, 'bolt hit during dash');
  assert.equal(c.projectiles.length, 1, 'dodged bolt must fly on');
  assert.equal(c.projectiles[0].ghost, true);
  const dodges = evs.filter((e) => e.type === 'dodge');
  assert.equal(dodges.length, 1);
  assert.deepEqual(Object.keys(dodges[0]).sort(), ['side', 'type', 'x', 'y']);
  assert.equal(dodges[0].side, 'dusk');
  // Reward: attack ready, next hit is a counter (crit) with more damage.
  assert.ok(target.cooldown < 0.7 - 0.25, 'cooldown not refunded');
  assert.ok(target.counterT > 0);
  void shooter;
});

test('dash: a whole spread volley gives one dodge event; a dodged projectile cannot hit later', () => {
  const c = arena('crystal_colossus', 'hex_slinger', -6, 2);
  const target = c.fighters.dusk; const hp0 = target.hp;
  run(c, 1 / 60, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE });
  assert.equal(c.projectiles.length, UNITS.crystal_colossus.combat.count);
  // Dash straight into the volley (towards -x) at once: all pellets pass during the burst.
  const evs = run(c, 0.6, (t) => ({ dawn: NONE, dusk: { ...NONE, moveX: t < 0.02 ? -1 : 0, dash: t < 0.02 } }));
  assert.equal(evs.filter((e) => e.type === 'dodge').length, 1);
  assert.equal(target.hp, hp0);
});

test('dash: melee wind-up is dodged; counter hit is a crit with more damage', () => {
  const c = arena('dawn_lancer', 'shade_reaver', -1.5, 1.0);
  const lancer = c.fighters.dawn, reaver = c.fighters.dusk;
  const hp0 = reaver.hp;
  // Lancer starts a thrust; the Reaver dashes just before the strike.
  const windup = UNITS.dawn_lancer.combat.windup;
  let evs = run(c, windup - 0.06, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE });
  evs.push(...run(c, 0.2, (t) => ({ dawn: { ...NONE, aimX: 1 }, dusk: { ...NONE, moveY: t < 0.02 ? 1 : 0, dash: t < 0.02 } })));
  assert.equal(reaver.hp, hp0, 'melee hit through the dash');
  assert.equal(evs.filter((e) => e.type === 'dodge').length, 1);
  assert.ok(reaver.counterT > 0 && reaver.cooldown === 0);
  // Reaver walks back in and strikes: counter hit.
  lancer.x = reaver.x - 1.6; lancer.y = reaver.y; lancer.vx = lancer.vy = 0;
  lancer.cooldown = 5; // the lancer does not swing back
  const hpL = lancer.hp;
  evs = run(c, 0.5, { dawn: NONE, dusk: { ...NONE, aimX: -1, fire: true } });
  const hit = evs.find((e) => e.type === 'hit' && e.side === 'dusk');
  assert.ok(hit, 'no counter hit');
  assert.equal(hit.crit, true);
  assert.ok(Math.abs(hit.damage - UNITS.shade_reaver.combat.damage * COUNTER_MULT) < 1e-9);
  assert.ok(Math.abs(hpL - lancer.hp - hit.damage) < 1e-9);
  // The counter is used up: the next hit is normal.
  lancer.cooldown = 5;
  evs = run(c, 1.0, { dawn: NONE, dusk: { ...NONE, aimX: Math.sign(lancer.x - reaver.x) || -1, fire: true } });
  const next = evs.find((e) => e.type === 'hit' && e.side === 'dusk');
  if (next) assert.equal(next.crit, undefined);
});

test('hit event: kill flag only on the lethal hit', () => {
  const c = arena('lumen_sentry', 'hex_slinger', -4, 4);
  c.fighters.dusk.hp = UNITS.lumen_sentry.combat.damage * 1.5; // dies on the 2nd bolt
  const evs = run(c, 3, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE });
  const hits = evs.filter((e) => e.type === 'hit');
  assert.ok(hits.length >= 2);
  assert.equal(hits[0].kill, undefined);
  assert.equal(hits[hits.length - 1].kill, true);
  assert.equal(hits.filter((e) => e.kill).length, 1);
  for (const k of ['side', 'target', 'kind', 'x', 'y', 'damage']) assert.ok(k in hits[0], k);
  // Cone (continuous) also flags the lethal tick.
  const d = arena('night_wyrm', 'dawn_spirit', -2, 1.5);
  // arena() puts the first type on dawn: here the wyrm is Dawn.
  d.fighters.dusk.hp = 10;
  const ce = run(d, 3, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE });
  assert.equal(ce.filter((e) => e.type === 'hit' && e.kill).length, 1);
});

test('guard: close-range units take less ranged damage, full melee damage', () => {
  const c = arena('lumen_sentry', 'shade_reaver', -4, 4);
  const hp0 = c.fighters.dusk.hp;
  const evs = run(c, 0.3, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE });
  const hit = evs.find((e) => e.type === 'hit');
  assert.ok(hit);
  const g = UNITS.shade_reaver.combat.guard;
  assert.ok(g > 0);
  assert.ok(Math.abs(hit.damage - UNITS.lumen_sentry.combat.damage * (1 - g)) < 1e-9);
  assert.ok(Math.abs(hp0 - c.fighters.dusk.hp - hit.damage) < 1e-9);
});

test('recoil: a shooter moves slower just after a shot', () => {
  const c = arena('lumen_sentry', 'hex_slinger');
  const f = c.fighters.dawn;
  run(c, 0.5, { dawn: { ...NONE, moveY: 1 }, dusk: NONE });
  const vFree = Math.hypot(f.vx, f.vy);
  run(c, 0.1, { dawn: { ...NONE, moveY: 1, aimX: 1, fire: true }, dusk: NONE });
  assert.ok(f.recoil > 0);
  assert.ok(Math.hypot(f.vx, f.vy) < vFree * 0.8, 'no recoil slow');
});

test('dash: determinism and snapshot round trip in the middle of a dash', () => {
  const script = (t) => ({
    dawn: { moveX: Math.cos(t), moveY: Math.sin(t * 1.3), aimX: 1, aimY: 0, fire: (t % 1) < 0.5, dash: (t % 0.9) < 0.05 },
    dusk: { moveX: -Math.sin(t), moveY: Math.cos(t * 0.7), aimX: -1, aimY: 0.2, fire: (t % 0.7) < 0.4, dash: ((t + 0.3) % 1.1) < 0.05 },
  });
  const play = (c, from, to) => { for (let t = from; t < to - 1e-9; t += 1 / 30) stepCombat(c, 1 / 30, script(t)); };
  const a = createCombat(setup('dawn_lancer', 'hex_slinger'), { seed: 77 });
  const b = createCombat(setup('dawn_lancer', 'hex_slinger'), { seed: 77 });
  let dashes = 0;
  for (let t = 0; t < 8; t += 1 / 30) {
    const ea = stepCombat(a, 1 / 30, script(t));
    stepCombat(b, 1 / 30, script(t));
    dashes += ea.filter((e) => e.type === 'dash').length;
  }
  assert.ok(dashes >= 4, 'script did not dash');
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  // Snapshot while dashing, then both continue the same.
  const c = createCombat(setup('dawn_lancer', 'hex_slinger'), { seed: 9 });
  let t = 0;
  while (c.fighters.dawn.dashT <= 0 && t < 5) { stepCombat(c, 1 / 30, script(t)); t += 1 / 30; }
  assert.ok(c.fighters.dawn.dashT > 0, 'no dash to snapshot');
  const snap = deserializeCombat(serializeCombat(c));
  play(c, t, t + 2); play(snap, t, t + 2);
  assert.equal(JSON.stringify(snap), JSON.stringify(c));
});

// ───────────────────────────── AI ─────────────────────────────

test('AI: dash input is an edge (never pressed two frames in a row)', () => {
  const c = createCombat(setup('dawn_lancer', 'shade_reaver'), { seed: 3 });
  const prev = { dawn: false, dusk: false };
  let presses = 0;
  while (!c.over && c.time < 30) {
    const inp = { dawn: combatInput(c, 'dawn', 'hard'), dusk: combatInput(c, 'dusk', 'hard') };
    for (const s of ['dawn', 'dusk']) {
      assert.ok(!(prev[s] && inp[s].dash), 'dash held two frames');
      prev[s] = inp[s].dash;
      if (inp[s].dash) presses++;
    }
    stepCombat(c, 1 / 30, inp);
  }
  assert.ok(presses > 0, 'AI never dashed');
});

// A scripted Sun Regent fires beams at the AI target (perfect aim, no lead).
// Returns the share of beams that the AI target dodged (by walking or dashing).
function beamTest(level, seeds = 8) {
  let shots = 0, hits = 0, dashes = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const c = arena('sun_regent', 'hex_slinger', -10, 2, seed);
    c.fighters.dawn.hp = c.fighters.dawn.hpMax = 1e6;
    c.fighters.dusk.hp = c.fighters.dusk.hpMax = 1e6;
    while (c.time < 20) {
      const me = c.fighters.dawn, foe = c.fighters.dusk;
      const ai = combatInput(c, 'dusk', level);
      ai.fire = false; // the target only moves and dashes
      const ev = stepCombat(c, 1 / 30, { dawn: { ...NONE, aimX: foe.x - me.x, aimY: foe.y - me.y, fire: true }, dusk: ai });
      for (const e of ev) {
        if (e.type === 'fire' && e.side === 'dawn') shots++;
        if (e.type === 'hit' && e.side === 'dawn') hits++;
        if (e.type === 'dash' && e.side === 'dusk') dashes++;
      }
    }
  }
  return { shots, hits, dashes, avoid: 1 - hits / shots };
}

test('AI: dashes through beams; hard dodges more than easy; easy stays beatable', () => {
  const easy = beamTest('easy'), normal = beamTest('normal'), hard = beamTest('hard');
  if (process.env.PRINT_MATRIX) console.log({ easy, normal, hard });
  assert.ok(hard.dashes > 0 && normal.dashes > 0, 'AI does not dash against beams');
  assert.ok(hard.avoid > easy.avoid + 0.3, `hard ${hard.avoid} easy ${easy.avoid}`);
  assert.ok(normal.avoid > easy.avoid && hard.avoid > normal.avoid);
  assert.ok(easy.avoid < 0.6, `easy avoids too much: ${easy.avoid}`);
  assert.ok(hard.avoid < 0.98, 'hard must not be perfect');
});

test('AI: hard beats easy in the arena (same units)', () => {
  let hardWins = 0, n = 0;
  for (const [a, b] of [['lumen_sentry', 'hex_slinger'], ['dawn_lancer', 'shade_reaver'], ['sun_regent', 'void_sovereign']]) {
    for (let seed = 1; seed <= 6; seed++) {
      // hard on Dawn, then hard on Dusk
      for (const hardSide of ['dawn', 'dusk']) {
        const c = createCombat(setup(a, b), { seed });
        while (!c.over && c.time < 60) {
          stepCombat(c, 1 / 30, {
            dawn: combatInput(c, 'dawn', hardSide === 'dawn' ? 'hard' : 'easy'),
            dusk: combatInput(c, 'dusk', hardSide === 'dusk' ? 'hard' : 'easy'),
          });
        }
        n++;
        if (c.winner === hardSide) hardWins++;
      }
    }
  }
  assert.ok(hardWins / n > 0.7, `hard won ${hardWins}/${n}`);
});
