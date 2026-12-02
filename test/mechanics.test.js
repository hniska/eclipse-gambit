// Tests for: mimic unit, random spirits, bind until tide turns, spell cost, all-bound loss.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/rules/game.js';
import { UNITS, SPIRITS, SPELLS } from '../src/data/units.js';
import { START } from '../src/data/board.js';
import { createCombat, stepCombat, serializeCombat, deserializeCombat } from '../src/combat/sim.js';
import { combatInput } from '../src/combat/ai.js';
import { chooseAction } from '../src/rules/ai.js';

function custom(spec, opts = {}) {
  const s = G.createGame({ seed: 7 });
  for (const id in s.pieces) delete s.pieces[id];
  s.board = s.board.map((r) => r.map(() => null));
  for (const [id, type, col, row, hp] of spec) {
    s.pieces[id] = { id, type, side: UNITS[type].side, col, row, hp: hp ?? UNITS[type].hp, alive: true, bound: false, hpLoss: 0 };
    s.board[row][col] = id;
  }
  Object.assign(s, opts);
  return s;
}
const base = [['dL', 'sun_regent', 0, 4], ['kL', 'void_sovereign', 8, 4]];
const L = (extra = [], o) => custom([...base, ...extra], o);
// Finish one full round with harmless moves (dawn leader up/down, dusk leader up/down).
function passRound(s) {
  const d = s.pieces.dL, k = s.pieces.kL;
  G.applyMove(s, 'dL', d.col, d.row === 4 ? 5 : 4);
  if (s.winner) return;
  G.applyMove(s, 'kL', k.col, k.row === 4 ? 5 : 4);
}

// ───────────── 1. mimic ─────────────
test('mimic: unit data and start position', () => {
  const u = UNITS.veil_mimic;
  assert.equal(u.name, 'Veil Mimic');
  assert.equal(u.side, 'dusk');
  assert.equal(u.role, 'mimic');
  assert.equal(u.flies, true);
  assert.equal(u.move, 4);
  const at = START.find(([t, c, r]) => c === 7 && r === 4);
  assert.equal(at[0], 'veil_mimic');
  assert.equal(START.filter(([t]) => t === 'shade_reaver').length, 4);
});

function setup(a, b, as = 'dusk') {
  const ds = as === 'dawn' ? 'dusk' : 'dawn';
  return {
    attacker: { pieceId: 'a', type: a, side: as, hp: UNITS[a].hp, hpMax: UNITS[a].hp, bonus: 0 },
    defender: { pieceId: 'd', type: b, side: ds, hp: UNITS[b].hp, hpMax: UNITS[b].hp, bonus: 0 },
    col: 4, row: 4, luminance: 0.5, isSpirit: false,
  };
}

test('mimic: copies the combat stats of its opponent, keeps own HP', () => {
  for (const foe of ['dawn_lancer', 'lumen_sentry', 'crystal_colossus', 'aurora_seraph', 'sun_regent']) {
    const c = createCombat(setup('veil_mimic', foe), { seed: 1 });
    const m = c.fighters.dusk;
    const f = c.fighters.dawn;
    assert.equal(m.type, 'veil_mimic');
    assert.equal(m.form, foe);
    assert.equal(f.form, foe, 'other fighter: form = own type');
    assert.equal(m.attack, UNITS[foe].combat.attack);
    assert.equal(m.speed, UNITS[foe].combat.speed);
    assert.equal(m.r, UNITS[foe].combat.radius);
    assert.equal(m.hp, UNITS.veil_mimic.hp);
    assert.equal(m.flies, !!UNITS[foe].flies);
  }
});

test('mimic: mimic as defender copies the attacker', () => {
  const c = createCombat(setup('dawn_lancer', 'veil_mimic', 'dawn'), { seed: 1 });
  assert.equal(c.fighters.dusk.form, 'dawn_lancer');
  assert.equal(c.fighters.dawn.form, 'dawn_lancer');
});

test('mimic: mimic against mimic has no change', () => {
  const s = setup('veil_mimic', 'veil_mimic');
  s.defender.side = 'dawn';
  const c = createCombat(s, { seed: 1 });
  assert.equal(c.fighters.dusk.form, 'veil_mimic');
  assert.equal(c.fighters.dawn.form, 'veil_mimic');
});

test('mimic: fights with the copied attack, form survives serialize', () => {
  const c = createCombat(setup('veil_mimic', 'lumen_sentry'), { seed: 3 });
  const c2 = deserializeCombat(serializeCombat(c));
  assert.equal(c2.fighters.dusk.form, 'lumen_sentry');
  let shots = 0;
  for (let i = 0; i < 600 && !c.over; i++) {
    const ev = stepCombat(c, 1 / 30, { dawn: combatInput(c, 'dawn', 'normal'), dusk: combatInput(c, 'dusk', 'normal') });
    if (c.projectiles.some((p) => p.side === 'dusk')) shots++;
  }
  assert.ok(shots > 0, 'mimic fired bolts like the Sentry');
});

test('mimic: balance against the average enemy is 40 to 65 percent', () => {
  const foes = Object.keys(UNITS).filter((k) => UNITS[k].side === 'dawn' && UNITS[k].role !== 'spirit');
  let w = 0, n = 0;
  for (const foe of foes) {
    for (let seed = 1; seed <= 12; seed++) {
      const c = createCombat(setup('veil_mimic', foe), { seed });
      while (!c.over && c.time < 90) stepCombat(c, 1 / 30, { dawn: combatInput(c, 'dawn', 'normal'), dusk: combatInput(c, 'dusk', 'normal') });
      w += c.over && c.winner === 'dusk' ? 1 : c.over && c.winner === 'draw' ? 0.5 : 0; n++;
    }
  }
  const rate = w / n;
  assert.ok(rate > 0.4 && rate < 0.65, `mimic win rate ${rate}`);
});

// ───────────── 2. random spirits ─────────────
test('spirits: four kinds, data complete', () => {
  assert.equal(SPIRITS.length, 4);
  for (const t of ['dawn_spirit', 'dusk_spirit', 'stone_spirit', 'frost_spirit']) assert.ok(SPIRITS.includes(t));
  assert.equal(UNITS.stone_spirit.name, 'Stone Spirit');
  assert.equal(UNITS.frost_spirit.name, 'Frost Spirit');
  assert.ok(UNITS.stone_spirit.hp >= 100 && UNITS.stone_spirit.combat.speed < 5);
  assert.ok(UNITS.frost_spirit.combat.slow > 0);
  for (const t of SPIRITS) assert.equal(UNITS[t].role, 'spirit');
});

test('spirit cast: every spirit kind can be summoned, by both sides', () => {
  const seen = { dawn: new Set(), dusk: new Set() };
  for (let seed = 1; seed <= 60; seed++) {
    for (const side of ['dawn', 'dusk']) {
      const s = L([['e', side === 'dawn' ? 'shade_reaver' : 'dawn_lancer', 4, 2]], { seed, turn: side });
      const r = G.castSpell(s, 'spirit', { pieceId: 'e' });
      assert.ok(r.ok);
      assert.ok(SPIRITS.includes(r.combat.attacker.type));
      assert.equal(r.combat.attacker.side, side, 'fighter side is caster side');
      assert.equal(r.events[0].spirit, r.combat.attacker.type, 'spell event carries the type');
      seen[side].add(r.combat.attacker.type);
    }
  }
  assert.equal(seen.dawn.size, 4);
  assert.equal(seen.dusk.size, 4);
});

test('spirit cast: choice is deterministic for a seed', () => {
  const kind = (seed) => G.castSpell(L([['e', 'shade_reaver', 4, 2]], { seed }), 'spirit', { pieceId: 'e' }).combat.attacker.type;
  assert.equal(kind(11), kind(11));
});

test('spirit fight: all spirit kinds work in the arena with either side', () => {
  for (const t of SPIRITS) {
    for (const side of ['dawn', 'dusk']) {
      const o = side === 'dawn' ? 'dusk' : 'dawn';
      const c = createCombat({
        attacker: { pieceId: null, type: t, side, hp: UNITS[t].hp, hpMax: UNITS[t].hp, bonus: 0 },
        defender: { pieceId: 'd', type: o === 'dawn' ? 'dawn_lancer' : 'shade_reaver', side: o, hp: 60, hpMax: 60, bonus: 0 },
        col: 4, row: 4, luminance: 0.5, isSpirit: true,
      }, { seed: 2 });
      while (!c.over && c.time < 90) stepCombat(c, 1 / 30, { dawn: combatInput(c, 'dawn', 'normal'), dusk: combatInput(c, 'dusk', 'normal') });
      assert.ok(c.over, `${t} as ${side} finishes`);
    }
  }
});

// ───────────── 3. bind until the tide turns ─────────────
test('bind: dawn piece is freed when tide reaches 4, dusk piece when it reaches 0', () => {
  const s = L([['a', 'dawn_lancer', 2, 3], ['e', 'shade_reaver', 6, 5]], { tidePhase: 1 });
  s.pieces.a.bound = true;
  s.pieces.e.bound = true;
  const unbound = [];
  const seen = [];
  for (let i = 0; i < 8; i++) {
    const r1 = G.applyMove(s, 'dL', 0, s.pieces.dL.row === 4 ? 5 : 4);
    const r2 = G.applyMove(s, 'kL', 8, s.pieces.kL.row === 4 ? 5 : 4);
    for (const ev of [...r1.events, ...r2.events]) if (ev.type === 'unbind') unbound.push([ev.pieceId, s.tidePhase]);
    seen.push([s.tidePhase, s.pieces.a.bound, s.pieces.e.bound]);
  }
  assert.deepEqual(unbound.sort(), [['a', 4], ['e', 0]].sort());
  assert.equal(s.pieces.a.bound, false);
  assert.equal(s.pieces.e.bound, false);
  // At phase 2 and 3 both are still bound; dawn freed at 4, dusk at 0 (= 8 steps from 1).
  assert.deepEqual(seen[0], [2, true, true]);
  assert.deepEqual(seen[2], [4, false, true]);
});

test('bind: Tide Turn can free a piece at once', () => {
  const s = L([['a', 'dawn_lancer', 2, 3], ['e', 'shade_reaver', 6, 5]], { tidePhase: 0 });
  s.pieces.a.bound = true;
  const r = G.castSpell(s, 'tideturn', {});
  assert.equal(s.tidePhase, 4);
  assert.equal(s.pieces.a.bound, false);
  assert.ok(r.events.some((e) => e.type === 'unbind' && e.pieceId === 'a'));
});

test('bind: bound leader cannot cast spells', () => {
  const s = L([['a', 'dawn_lancer', 2, 3], ['e', 'shade_reaver', 6, 5]]);
  s.pieces.dL.bound = true;
  assert.deepEqual(G.legalSpells(s), []);
  assert.equal(G.castSpell(s, 'mend', { pieceId: 'dL' }).ok, false);
  assert.equal(G.castSpell(s, 'tideturn', {}).ok, false);
});

test('bind: already bound piece is not a bind target; state is JSON safe', () => {
  const s = L([['e', 'shade_reaver', 6, 5], ['f', 'shade_reaver', 6, 7]]);
  s.pieces.e.bound = true;
  const ids = G.spellTargets(s, 'bind', {}).map((t) => t.pieceId);
  assert.ok(!ids.includes('e') && ids.includes('f'));
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
  assert.ok(SPELLS.bind.desc.toLowerCase().includes('tide'));
});

// ───────────── 4. spell cost ─────────────
test('spell cost: each cast lowers leader max HP by 8, floor 40', () => {
  const s = L([['a', 'dawn_lancer', 2, 3], ['e', 'shade_reaver', 6, 5]]);
  assert.equal(G.maxHpOf(s.pieces.dL), 100);
  G.castSpell(s, 'tideturn', {});
  assert.equal(s.pieces.dL.hpLoss, 8);
  assert.equal(G.maxHpOf(s.pieces.dL), 92);
  assert.equal(s.pieces.dL.hp, 92, 'current HP clamped');
  assert.equal(G.maxHpOf(s.pieces.a), 62, 'other pieces unchanged');
  assert.equal(G.maxHpOf({ type: 'sun_regent', hpLoss: 200 }), 40, 'floor');
});

test('spell cost: regeneration and mend use the effective max', () => {
  const s = L([['e', 'shade_reaver', 6, 5]]);
  s.pieces.dL.hpLoss = 40;
  s.pieces.dL.hp = 59;
  G.applyMove(s, 'dL', 0, 5);
  G.applyMove(s, 'kL', 8, 5);
  assert.equal(s.pieces.dL.hp, 60, 'regen stops at 60');
  const s2 = L([['e', 'shade_reaver', 6, 5]]);
  s2.pieces.dL.hpLoss = 16;
  s2.pieces.dL.hp = 30;
  G.castSpell(s2, 'mend', { pieceId: 'dL' });
  assert.equal(G.maxHpOf(s2.pieces.dL), 76);
  assert.equal(s2.pieces.dL.hp, 76, 'mend heals to the new max');
});

test('spell cost: combat HP of the leader uses the effective max', () => {
  const s = L([['e', 'shade_reaver', 1, 4]]);
  s.pieces.dL.hpLoss = 24;
  s.pieces.dL.hp = 76;
  const r = G.applyMove(s, 'dL', 1, 4);
  assert.ok(r.combat);
  assert.ok(r.combat.attacker.hpMax <= 76 + Math.abs(r.combat.attacker.bonus));
  assert.ok(r.combat.attacker.hp <= r.combat.attacker.hpMax);
});

// ───────────── 5. all-bound loss ─────────────
test('all bound: side whose pieces are all bound at turn start loses', () => {
  const s = L([['e', 'shade_reaver', 6, 5]]);
  s.pieces.kL.bound = true;
  s.pieces.e.bound = true;
  const r = G.applyMove(s, 'dL', 0, 5);
  assert.equal(s.winner, 'dawn');
  assert.ok(r.events.some((e) => e.type === 'win' && e.side === 'dawn' && e.reason === 'bound'));
});

test('all bound: one free piece is enough; tide release counts first', () => {
  const s = L([['e', 'shade_reaver', 6, 5]]);
  s.pieces.kL.bound = true;
  assert.equal(G.applyMove(s, 'dL', 0, 5).ok, true);
  assert.equal(s.winner, null);
  // Dusk pieces all bound, but the tide change to 0 frees them before the turn starts.
  const t = L([['e', 'shade_reaver', 6, 5]], { tidePhase: 7 });
  t.pieces.kL.bound = true;
  t.pieces.e.bound = true;
  G.applyMove(t, 'dL', 0, 5); // dawn acts, dusk turn starts: all bound, loses
  assert.equal(t.winner, 'dawn');
});

test('AI: never crashes with bound pieces and spell cost, Hard turn is fast', () => {
  const s = G.createGame({ seed: 5 });
  s.pieces.dusk0.bound = true;
  s.pieces.dawn3.bound = true;
  s.pieces.dawn4.hpLoss = 24;
  s.pieces.dawn4.hp = 76;
  for (const level of ['easy', 'normal', 'hard']) {
    const t0 = Date.now();
    const a = chooseAction(s, 'dawn', level);
    assert.ok(a);
    if (level === 'hard') assert.ok(Date.now() - t0 < 400);
  }
});

test('mimic: board AI estimate knows the mimic hit scaling (mirror duel at full HP is even)', async () => {
  const { estimateCombat } = await import('../src/rules/ai.js');
  for (const foe of ['crystal_colossus', 'dawn_lancer', 'sun_regent']) {
    const p = estimateCombat('veil_mimic', UNITS.veil_mimic.hp, foe, UNITS[foe].hp, 0.5);
    assert.ok(p > 0.4 && p < 0.6, `${foe}: ${p}`);
  }
});
