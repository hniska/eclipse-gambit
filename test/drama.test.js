// Duel drama: tracker (stats + live callouts), versus card info, and the tip after a lost duel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDuelTracker } from '../src/ui/duelTracker.js';
import { versusInfo, VERSUS_MS, CONTROLS, ATTACK_TIPS, oddsClass } from '../src/ui/versus.js';
import { tipFor, tipKey, TIPS, TIP_MAX } from '../src/ui/tips.js';
import { createCombat, stepCombat } from '../src/combat/sim.js';
import { combatInput } from '../src/combat/ai.js';
import { estimateCombat } from '../src/rules/ai.js';
import { UNITS } from '../src/data/units.js';
import { pctOf } from '../src/ui/odds.js';

const fakeC = () => ({ time: 0, fighters: { dawn: { hp: 60, hpMax: 60 }, dusk: { hp: 80, hpMax: 80 } } });

test('tracker: exact sums, first blood and per-kind damage', () => {
  const c = fakeC();
  const tr = createDuelTracker(c, null);
  const ev = [
    { t: 0.5, type: 'fire', side: 'dawn', kind: 'bolt' },
    { t: 0.6, type: 'hit', side: 'dawn', target: 'dusk', kind: 'bolt', damage: 4 },   // < 6: no first blood
    { t: 0.9, type: 'dash', side: 'dusk' },
    { t: 1.0, type: 'dodge', side: 'dusk' },
    { t: 1.2, type: 'fire', side: 'dusk', kind: 'beam' },
    { t: 1.3, type: 'hit', side: 'dusk', target: 'dawn', kind: 'beam', damage: 20, crit: true },
    { t: 2.0, type: 'hit', side: 'dusk', target: 'dawn', kind: 'cone', damage: 3 },
    { t: 2.1, type: 'pickup', side: 'dawn', kind: 'heal' },
    { t: 2.5, type: 'hit', side: null, target: 'dawn', kind: 'zone', damage: 5 },
    { t: 2.6, type: 'hit', side: 'dawn', target: 'dusk', kind: 'ally', damage: 7 },
    { t: 2.7, type: 'pillarUp', id: 1 },
  ];
  const all = [];
  for (const e of ev) all.push(...tr.callouts(e));
  const s = tr.summary();
  assert.equal(s.dawn.dealt, 11); assert.equal(s.dusk.dealt, 23);
  assert.equal(s.dawn.taken, 28); assert.equal(s.dusk.taken, 11);
  assert.equal(s.dawn.hits, 2); assert.equal(s.dusk.hits, 1, 'cone ticks are not hits');
  assert.equal(s.dawn.fires, 1); assert.equal(s.dusk.fires, 1);
  assert.equal(s.dusk.dodges, 1); assert.equal(s.dusk.dashes, 1); assert.equal(s.dawn.dashes, 0);
  assert.equal(s.dawn.pickups, 1);
  assert.equal(s.dawn.zoneTaken, 5); assert.equal(s.dusk.zoneTaken, 7);
  assert.equal(s.dawn.takenByKind.beam, 20);
  assert.equal(s.firstBlood, 'dusk');
  assert.deepEqual(s.lastHit, { side: 'dawn', kind: 'ally', crit: false });
  assert.deepEqual(all.map((x) => x.text), ['FIRST BLOOD']);
  // min HP tracking
  c.fighters.dawn.hp = 15; tr.tick(c); c.fighters.dawn.hp = 30; tr.tick(c);
  assert.equal(tr.summary().dawn.minHpFrac, 0.25);
  assert.equal(tr.summary().dawn.hpFrac, 0.5);
});

test('tracker: COMBO x3 only with no hit taken in between; cone ticks do not count; 1.2 s gap', () => {
  const hit = (t, side, kind = 'bolt', damage = 5) => ({ t, type: 'hit', side, target: side === 'dawn' ? 'dusk' : 'dawn', kind, damage });
  // clean 3-hit streak
  let tr = createDuelTracker(fakeC());
  let out = [hit(0, 'dawn'), hit(1, 'dawn'), hit(2, 'dawn')].flatMap((e) => tr.callouts(e));
  assert.deepEqual(out.map((x) => x.text), ['COMBO x3']);
  assert.equal(out[0].side, 'dawn');
  // a hit taken in between breaks it
  tr = createDuelTracker(fakeC());
  out = [hit(0, 'dawn'), hit(1, 'dawn'), hit(1.5, 'dusk'), hit(2, 'dawn')].flatMap((e) => tr.callouts(e));
  assert.deepEqual(out.map((x) => x.text), []);
  // hits older than 3 s fall out of the window
  tr = createDuelTracker(fakeC());
  out = [hit(0, 'dawn'), hit(1, 'dawn'), hit(4.5, 'dawn')].flatMap((e) => tr.callouts(e));
  assert.deepEqual(out, []);
  // cone ticks do not make a combo
  tr = createDuelTracker(fakeC());
  out = [0, 0.2, 0.4, 0.6, 0.8].map((t) => hit(t, 'dusk', 'cone')).flatMap((e) => tr.callouts(e));
  assert.deepEqual(out, []);
  // x4 and x5 follow, but at most one callout per 1.2 s
  tr = createDuelTracker(fakeC());
  out = [hit(0, 'dawn'), hit(0.5, 'dawn'), hit(1.0, 'dawn'), hit(1.5, 'dawn'), hit(2.3, 'dawn')].flatMap((e) => tr.callouts(e));
  assert.deepEqual(out.map((x) => x.text), ['COMBO x3', 'COMBO x5']);
  assert.equal(tr.summary().dawn.bestCombo, 5);
  // a long streak of a rapid-fire unit: only new highs, 2 or more apart (no 'x6' twice)
  tr = createDuelTracker(fakeC());
  out = Array.from({ length: 16 }, (_, i) => hit(i * 0.45, 'dawn')).flatMap((e) => tr.callouts(e));
  const nums = out.map((x) => +x.text.slice(7));
  assert.equal(nums[0], 3);
  for (let i = 1; i < nums.length; i++) assert.ok(nums[i] >= nums[i - 1] + 2, nums.join(','));
  // first blood and a combo in the same second: only the first one shows
  tr = createDuelTracker(fakeC());
  out = [hit(0, 'dawn', 'bolt', 3), hit(0.3, 'dawn', 'bolt', 3), hit(0.6, 'dawn', 'bolt', 8)].flatMap((e) => tr.callouts(e));
  assert.deepEqual(out.map((x) => x.text), ['FIRST BLOOD']);
});

test('tracker on a real AI-vs-AI duel: damage dealt equals the HP the loser lost', () => {
  const f = (type, side) => ({ pieceId: null, type, side, hp: UNITS[type].hp, hpMax: UNITS[type].hp, bonus: 0 });
  let checked = 0;
  for (const [a, d, seed] of [['dawn_lancer', 'shade_reaver', 3], ['lumen_sentry', 'shade_reaver', 7], ['sun_regent', 'void_sovereign', 11]]) {
    const c = createCombat({ attacker: f(a, 'dawn'), defender: f(d, 'dusk'), col: 4, row: 4, luminance: 0.5, isSpirit: false }, { seed });
    const tr = createDuelTracker(c);
    while (!c.over && c.time < 44) {
      const ev = stepCombat(c, 1 / 60, { dawn: combatInput(c, 'dawn', 'normal'), dusk: combatInput(c, 'dusk', 'normal') });
      for (const e of ev) tr.callouts(e);
      tr.tick(c);
    }
    if (!c.over || c.winner === 'draw') continue;   // sudden death damage has no hit event
    const loser = c.winner === 'dawn' ? 'dusk' : 'dawn';
    const L = c.fighters[loser], s = tr.summary();
    assert.ok(Math.abs(s[c.winner].dealt - (L.hpMax - L.hp)) <= 0.5, `${a} vs ${d}: dealt ${s[c.winner].dealt} vs lost ${L.hpMax - L.hp}`);
    assert.ok(s[loser].minHpFrac === 0 && s[c.winner].minHpFrac > 0);
    assert.ok(s.lastHit && s.lastHit.side === c.winner);
    checked++;
  }
  assert.ok(checked >= 2, 'at least two duels ended with a knockout');
});

const setupOf = (a, d, extra = {}) => {
  const f = (type, side, hp, bonus = 0) => ({ pieceId: 'x', type, side, hp: hp + bonus, hpMax: UNITS[type].hp + bonus, bonus });
  return { attacker: f(a, UNITS[a].side, extra.aHp ?? UNITS[a].hp, extra.aBonus ?? 0), defender: f(d, UNITS[d].side, extra.dHp ?? UNITS[d].hp, extra.dBonus ?? 0), col: extra.col ?? 3, row: extra.row ?? 4, luminance: extra.lum ?? 0.5, isSpirit: !!extra.isSpirit };
};

test('versusInfo: odds equal estimateCombat for the single human side', () => {
  const s = setupOf('dawn_lancer', 'shade_reaver', { aBonus: 5, dBonus: -4, aHp: 50, lum: 0.8 });
  const p = estimateCombat('dawn_lancer', 50, 'shade_reaver', UNITS.shade_reaver.hp, 0.8);
  assert.equal(versusInfo(s, null, { humanSides: ['dawn'], duelIndex: 5 }).odds, pctOf(p));
  assert.equal(versusInfo(s, null, { humanSides: ['dusk'], duelIndex: 5 }).odds, pctOf(1 - p));
  assert.equal(versusInfo(s, null, { humanSides: [], duelIndex: 5 }).odds, null);
  assert.equal(versusInfo(s, null, { humanSides: ['dawn', 'dusk'], duelIndex: 5 }).odds, null);
  assert.equal(versusInfo(s, null, { humanSides: ['dawn'], duelIndex: 5, demo: true }).odds, null);
  assert.deepEqual([oddsClass(65), oddsClass(50), oddsClass(39)], ['good', 'even', 'risky']);
});

test('versusInfo: odds count the support allies, as the board badge does', () => {
  const s = setupOf('dawn_lancer', 'shade_reaver', { lum: 0.5 });
  s.attacker.support = 2; s.defender.support = 1;
  const p = estimateCombat('dawn_lancer', UNITS.dawn_lancer.hp, 'shade_reaver', UNITS.shade_reaver.hp, 0.5, 2, 1);
  const p0 = estimateCombat('dawn_lancer', UNITS.dawn_lancer.hp, 'shade_reaver', UNITS.shade_reaver.hp, 0.5);
  assert.notEqual(Math.round(p * 100), Math.round(p0 * 100));
  assert.equal(versusInfo(s, null, { humanSides: ['dawn'], duelIndex: 5 }).odds, pctOf(p));
  s.attacker.support = 9; // clamped to 2
  assert.equal(versusInfo(s, null, { humanSides: ['dawn'], duelIndex: 5 }).odds, pctOf(p));
});

test('versusInfo: sides, HP chips, support, stakes and arena name', () => {
  const s = setupOf('dawn_lancer', 'shade_reaver', { aBonus: 6, dBonus: -6, col: 3, row: 4 });
  s.attacker.support = 2; s.defender.support = 7;
  const v = versusInfo(s, { mutator: 'storm' }, { humanSides: ['dawn'], duelIndex: 5 });
  assert.equal(v.sides.dawn.name, 'Dawn Lancer'); assert.equal(v.sides.dawn.role, 'Attacker');
  assert.equal(v.sides.dusk.role, 'Defender');
  assert.equal(v.sides.dawn.hpChipPct, Math.round(6 / 62 * 100));
  assert.ok(v.sides.dusk.hpChipPct < 0);
  assert.equal(v.sides.dawn.support, 2); assert.equal(v.sides.dusk.support, 2, 'support clamps to 2');
  assert.deepEqual(v.stakes, []);
  assert.equal(v.arenaName, 'Arena: storm');
  assert.equal(versusInfo(s, { mutator: 'vents' }, {}).arenaName, 'Arena: fire vents');
  assert.equal(versusInfo(s, null, {}).arenaName, null);
  // leader + nexus
  const L = setupOf('sun_regent', 'shade_reaver', { col: 4, row: 4 });
  assert.deepEqual(versusInfo(L, null, { humanSides: ['dawn'] }).stakes, ['LEADER DUEL', 'NEXUS']);
  assert.deepEqual(versusInfo(setupOf('dawn_lancer', 'void_sovereign', { col: 2, row: 6 }), null, {}).stakes, ['LEADER DUEL', 'NEXUS']);
  assert.deepEqual(versusInfo(setupOf('dawn_lancer', 'shade_reaver', { isSpirit: true }), null, {}).stakes, ['SPIRIT']);
  // leaderTypes override
  assert.deepEqual(versusInfo(s, null, { leaderTypes: ['shade_reaver'] }).stakes, ['LEADER DUEL']);
  // tip line about the enemy attack
  assert.equal(versusInfo(s, null, { humanSides: ['dusk'] }).tipLine, ATTACK_TIPS.melee);
  assert.equal(versusInfo(setupOf('sun_regent', 'shade_reaver'), null, { humanSides: ['dusk'] }).tipLine, ATTACK_TIPS.beam);
  assert.equal(versusInfo(s, null, { humanSides: [] }).tipLine, null);
  for (const t of Object.values(ATTACK_TIPS)) assert.ok(t.length <= 70, t);
});

test('versusInfo: duration and the controls line follow the rules', () => {
  const plain = setupOf('dawn_lancer', 'shade_reaver', { col: 3, row: 4 });
  const stakes = setupOf('sun_regent', 'shade_reaver', { col: 3, row: 4 });
  const D = (s, ctx) => versusInfo(s, null, ctx).durationMs;
  for (const i of [1, 2, 3]) assert.equal(D(plain, { humanSides: ['dawn'], duelIndex: i }), VERSUS_MS.first);
  assert.equal(D(plain, { humanSides: ['dawn'], duelIndex: 4 }), VERSUS_MS.normal);
  assert.equal(D(stakes, { humanSides: ['dawn'], duelIndex: 9 }), VERSUS_MS.stakes);
  assert.equal(D(plain, { humanSides: [], duelIndex: 1 }), VERSUS_MS.watch);
  assert.equal(D(plain, { humanSides: ['dawn'], duelIndex: 1, selftest: true }), 0);
  assert.ok(VERSUS_MS.first === 1700 && VERSUS_MS.normal === 1000 && VERSUS_MS.watch <= 800);
  // pre-fight time after duel 3 (versus + fast countdown 450 ms) stays <= 2 s
  assert.ok(Math.max(VERSUS_MS.normal, VERSUS_MS.stakes) + 450 <= 2000);
  // controls: duels 1-3 only, keyboard or touch
  assert.equal(versusInfo(plain, null, { humanSides: ['dawn'], duelIndex: 1 }).controlsLine, CONTROLS.keys);
  assert.equal(versusInfo(plain, null, { humanSides: ['dawn'], duelIndex: 3, isTouch: true }).controlsLine, CONTROLS.touch);
  assert.equal(versusInfo(plain, null, { humanSides: ['dawn', 'dusk'], duelIndex: 2 }).controlsLine, CONTROLS.two);
  assert.equal(versusInfo(plain, null, { humanSides: ['dawn'], duelIndex: 4 }).controlsLine, null);
  assert.equal(versusInfo(plain, null, { humanSides: ['dawn'], duelIndex: 2, sessionIndex: 4 }).controlsLine, null, 'page session counts');
  assert.equal(versusInfo(plain, null, { humanSides: [], duelIndex: 1 }).controlsLine, null);
});

test('tipFor: each rule gives its tip, and every tip is <= 70 chars', () => {
  const mk = (me = {}, foe = {}) => ({ time: 10, firstBlood: null, lastHit: null,
    dawn: { dealt: 20, taken: 60, hits: 5, fires: 8, dodges: 1, dashes: 3, pickups: 0, zoneTaken: 0, takenByKind: { melee: 60 }, hpMax: 60, minHpFrac: 0, hpFrac: 0, bestCombo: 0, ...me },
    dusk: { dealt: 60, taken: 20, hits: 6, fires: 6, dodges: 0, dashes: 2, pickups: 0, zoneTaken: 0, takenByKind: {}, hpMax: 80, minHpFrac: 0.5, hpFrac: 0.6, bestCombo: 0, ...foe } });
  const cases = [
    ['dash', 'dawn', mk({ dashes: 0 }), 'dawn_lancer', 'shade_reaver', {}],
    ['beam', 'dusk', mk({}, { taken: 60, takenByKind: { beam: 30, melee: 30 } }), 'shade_reaver', 'sun_regent', {}],
    ['melee', 'dawn', mk(), 'lumen_sentry', 'shade_reaver', {}],
    ['guard', 'dawn', mk(), 'lumen_sentry', 'dusk_spirit', {}],
    ['aim', 'dawn', mk({ fires: 10, hits: 2 }), 'lumen_sentry', 'void_sovereign', {}],
    ['tide', 'dawn', mk(), 'dawn_lancer', 'shade_reaver', { bonusPct: -10 }],
    ['pickups', 'dawn', mk({ pickups: 0 }, { pickups: 2 }), 'dawn_lancer', 'shade_reaver', {}],
    ['zone', 'dawn', mk({ zoneTaken: 9 }), 'dawn_lancer', 'shade_reaver', {}],
    ['counter', 'dawn', mk(), 'dawn_lancer', 'shade_reaver', { bonusPct: -8 }],
  ];
  assert.equal(UNITS.dusk_spirit.combat.guard >= 0.35 && UNITS.dusk_spirit.combat.attack !== 'melee', true);
  for (const [key, side, s, me, foe, ctx] of cases) {
    assert.equal(tipKey(s, side, me, foe, ctx), key, key);
    assert.equal(tipFor(s, side, me, foe, ctx), TIPS[key]);
  }
  // the beam tip needs >= 40 % of the damage taken from the beam
  assert.notEqual(tipKey(mk({}, { taken: 60, takenByKind: { beam: 20, melee: 40 } }), 'dusk', 'shade_reaver', 'sun_regent', {}), 'beam');
  for (const t of Object.values(TIPS)) assert.ok(t.length <= TIP_MAX, t);
  // robust to empty input
  assert.ok(typeof tipFor({}, 'dawn', 'nope', 'nope') === 'string');
  assert.ok(tipFor({}, 'dawn', 'nope', 'nope').length <= 70);
});

test('tracker: the killing hit is kept for the knockout callout', () => {
  const tr = createDuelTracker(fakeC());
  tr.onEvent({ t: 1, type: 'hit', side: 'dawn', target: 'dusk', kind: 'beam', damage: 30, kill: true, crit: true });
  tr.onEvent({ t: 1, type: 'hit', side: 'dusk', target: 'dawn', kind: 'melee', damage: 5 });
  const s = tr.summary();
  assert.deepEqual(s.killHit, { side: 'dawn', kind: 'beam', crit: true });
  assert.equal(s.lastHit.kind, 'melee');
});

// Playtest fix: the versus card chance is the same number as the board badge (pctOf, 1..99)
// and uses the same colour buckets (toneOf).
test('versusInfo: odds use pctOf (1..99) and the badge tone, as the board badge does', async () => {
  const { toneOf } = await import('../src/ui/odds.js');
  // A weak 10 HP Starhawk attacked by a full Night Wyrm: about 0% for the defender.
  const s = setupOf('night_wyrm', 'starhawk', { dHp: 10 });
  const p = estimateCombat('night_wyrm', UNITS.night_wyrm.hp, 'starhawk', 10, 0.5);
  assert.ok(Math.round((1 - p) * 100) <= 0, 'test setup: the raw chance rounds to 0');
  assert.equal(versusInfo(s, null, { humanSides: ['dawn'], duelIndex: 5 }).odds, pctOf(1 - p));
  assert.equal(versusInfo(s, null, { humanSides: ['dawn'], duelIndex: 5 }).odds, 1);
  assert.equal(versusInfo(s, null, { humanSides: ['dusk'], duelIndex: 5 }).odds, 99);
  for (const pct of [1, 39, 40, 50, 62, 64, 65, 99]) assert.equal(oddsClass(pct), toneOf(pct / 100), `tone at ${pct}%`);
});

// Playtest fix: Duel Rush has no board, so its versus card shows no NEXUS badge and no
// attacker / defender roles.
test('versusInfo: a Duel Rush duel has no board stakes and no attacker / defender roles', async () => {
  const rush = await import('../src/meta/rush.js');
  const run = rush.createRun({ side: 'dawn', seed: 3 });
  rush.pickChampion(run, 'dawn_lancer');
  const v = versusInfo(rush.duelSetup(run, { type: 'hex_slinger', hpMult: 1, level: 'normal', boss: false, n: 1 }), null, { humanSides: ['dawn'], duelIndex: 5 });
  assert.ok(!v.stakes.includes('NEXUS'), `stakes ${v.stakes}`);
  assert.ok(!/attacker|defender/i.test(v.sides.dawn.role + v.sides.dusk.role), `roles ${v.sides.dawn.role} / ${v.sides.dusk.role}`);
});
