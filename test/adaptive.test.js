import test from 'node:test';
import assert from 'node:assert/strict';
import { createCombat, stepCombat } from '../src/combat/sim.js';
import { combatInput, LEVELS, lerpLevel, styleKnobs } from '../src/combat/ai.js';
import { UNITS } from '../src/data/units.js';
import { updateSkill, skillStart, RIVALS } from '../src/meta/rival.js';

const NUM = ['react', 'lead', 'noise', 'dodge', 'fireOk', 'dashUse', 'dashErr', 'engage'];

test('lerpLevel: 0, 0.5 and 1 give exactly easy, normal and hard', () => {
  for (const [k, name] of [[0, 'easy'], [0.5, 'normal'], [1, 'hard']]) {
    const got = lerpLevel(k);
    for (const key of NUM) assert.equal(got[key], LEVELS[name][key], `${name}.${key}`);
    assert.equal(got.cover, LEVELS[name].cover, `${name}.cover`);
  }
});

test('lerpLevel: values between levels, cover from 0.35', () => {
  const q = lerpLevel(0.25);
  assert.ok(Math.abs(q.react - (LEVELS.easy.react + LEVELS.normal.react) / 2) < 1e-12);
  assert.equal(lerpLevel(0.34).cover, false);
  assert.equal(lerpLevel(0.35).cover, true);
  // Out-of-range input is clamped.
  assert.deepEqual(lerpLevel(-1), lerpLevel(0));
  assert.deepEqual(lerpLevel(2), lerpLevel(1));
});

function setup(a, b) {
  return {
    attacker: { pieceId: 'a', type: a, side: 'dawn', hp: UNITS[a].hp, hpMax: UNITS[a].hp, bonus: 0 },
    defender: { pieceId: 'd', type: b, side: 'dusk', hp: UNITS[b].hp, hpMax: UNITS[b].hp, bonus: 0 },
    col: 4, row: 4, luminance: 0.5, isSpirit: false,
  };
}

test("combatInput: 'normal' and the LEVELS.normal object give identical inputs", () => {
  const run = (level) => {
    const c = createCombat(setup('dawn_lancer', 'hex_slinger'), { seed: 77 });
    const log = [];
    while (c.time < 5 && !c.over) {
      const inp = { dawn: combatInput(c, 'dawn', level), dusk: combatInput(c, 'dusk', level) };
      log.push(JSON.stringify(inp));
      stepCombat(c, 1 / 30, inp);
    }
    return log;
  };
  const a = run('normal'), b = run(LEVELS.normal), n = run(0.5);
  assert.ok(a.length > 100);
  assert.deepEqual(b, a);
  assert.deepEqual(n, a, 'the number 0.5 also gives normal');
});

test('styleKnobs: adds deltas and clamps', () => {
  const k = styleKnobs(LEVELS.hard, { dodge: 0.5, engage: -2, react: -1, fireOk: 0.3, lead: 0.4, dashErr: -1 });
  assert.equal(k.dodge, 1);
  assert.equal(k.engage, 0);
  assert.equal(k.react, 0.03);
  assert.equal(k.fireOk, 1);
  assert.equal(k.lead, 1);
  assert.equal(k.dashErr, 0);
  assert.equal(k.cover, true);
  assert.equal(LEVELS.hard.dodge, 0.7, 'the base object is not changed');
  for (const r of RIVALS) {
    const s = styleKnobs(lerpLevel(0.5), r.style);
    for (const key of ['lead', 'dodge', 'fireOk', 'dashUse', 'engage']) assert.ok(s[key] >= 0 && s[key] <= 1, `${r.id}.${key}`);
  }
});

test('updateSkill: band clamp and global clamp', () => {
  assert.equal(skillStart('easy'), 0.2);
  assert.equal(skillStart('normal'), 0.5);
  assert.equal(skillStart('hard'), 0.8);
  assert.equal(updateSkill(0.5, 0.5, true), 0.57);
  assert.equal(updateSkill(0.5, 0.5, false), 0.43);
  let s = 0.5;
  for (let i = 0; i < 20; i++) s = updateSkill(s, 0.5, true);
  assert.equal(s, 0.7, 'band top');
  for (let i = 0; i < 20; i++) s = updateSkill(s, 0.5, false);
  assert.equal(s, 0.3, 'band bottom');
  s = 0.8;
  for (let i = 0; i < 20; i++) s = updateSkill(s, 0.8, true);
  assert.equal(s, 0.95, 'global top');
  s = 0.2;
  for (let i = 0; i < 20; i++) s = updateSkill(s, 0.2, false);
  assert.equal(s, 0.05, 'global bottom');
});

test('monotonic: a higher Dusk skill wins more duels', () => {
  const share = (skill) => {
    const lv = lerpLevel(skill);
    let w = 0;
    for (let seed = 1; seed <= 16; seed++) {
      const c = createCombat(setup('dawn_lancer', 'shade_reaver'), { seed });
      while (!c.over && c.time < 90) stepCombat(c, 1 / 30, { dawn: combatInput(c, 'dawn', 'normal'), dusk: combatInput(c, 'dusk', lv) });
      w += c.winner === 'dusk' ? 1 : c.winner === 'dawn' || c.over ? 0 : 0.5;
    }
    return w / 16;
  };
  const lo = share(0.1), hi = share(0.9);
  assert.ok(hi >= lo + 0.1, `dusk win share ${lo} at 0.1, ${hi} at 0.9`);
});
