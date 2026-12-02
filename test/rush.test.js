import test from 'node:test';
import assert from 'node:assert/strict';
import { UNITS, LEADER } from '../src/data/units.js';
import { createCombat, stepCombat, combatResult } from '../src/combat/sim.js';
import { combatInput } from '../src/combat/ai.js';
import * as rush from '../src/meta/rush.js';

const other = (s) => (s === 'dawn' ? 'dusk' : 'dawn');
const LEVELS = ['easy', 'normal', 'hard'];

test('champion offers: 3 distinct, own side, never a leader or a spirit', () => {
  for (const side of ['dawn', 'dusk']) {
    for (let seed = 1; seed <= 60; seed++) {
      const offers = rush.championOffers(rush.createRun({ side, seed }));
      assert.equal(offers.length, 3);
      assert.equal(new Set(offers).size, 3);
      for (const t of offers) {
        assert.equal(UNITS[t].side, side);
        assert.ok(!UNITS[t].leader, t);
        assert.notEqual(UNITS[t].role, 'spirit', t);
      }
    }
  }
  // The Mimic is allowed.
  assert.ok(rush.championPool('dusk').includes('veil_mimic'));
});

test('pickChampion sets HP; a leader or a foe unit is refused', () => {
  const run = rush.createRun({ side: 'dawn', seed: 3 });
  rush.pickChampion(run, 'dawn_lancer');
  assert.equal(run.hp, UNITS.dawn_lancer.hp);
  assert.equal(rush.maxHp(run), UNITS.dawn_lancer.hp);
  assert.throws(() => rush.pickChampion(rush.createRun({ side: 'dawn' }), 'sun_regent'));
  assert.throws(() => rush.pickChampion(rush.createRun({ side: 'dawn' }), 'shade_reaver'));
});

test('enemies: hpMult and level rise, boss every 5th duel, spirits from duel 3, no repeat of the last 2', () => {
  for (const side of ['dawn', 'dusk']) {
    let spiritBefore3 = 0, spiritLater = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const run = rush.createRun({ side, seed });
      rush.pickChampion(run, rush.championPool(side)[0]);
      let lastMult = 0, lastLevel = 0;
      for (let n = 1; n <= 15; n++) {
        const e = rush.nextEnemy(run);
        assert.equal(e.n, n);
        assert.equal(UNITS[e.type].side, other(side));
        const baseMult = Math.min(1.4, 0.8 + 0.06 * (n - 1));
        if (n % 5 === 0) {
          assert.ok(e.boss);
          assert.equal(e.type, LEADER[other(side)]);
          assert.ok(Math.abs(e.hpMult - (baseMult + 0.2)) < 1e-9);
        } else {
          assert.ok(!e.boss);
          assert.ok(!UNITS[e.type].leader);
          assert.ok(Math.abs(e.hpMult - baseMult) < 1e-9);
          const recent = run.history.slice(-2).map((h) => h.type);
          assert.ok(!recent.includes(e.type), `repeat ${e.type} in duel ${n}`);
          if (UNITS[e.type].role === 'spirit') (n < 3 ? spiritBefore3++ : spiritLater++);
        }
        assert.ok(baseMult >= lastMult);
        lastMult = baseMult;
        const lv = LEVELS.indexOf(e.level);
        assert.ok(lv >= lastLevel, 'level must not go down');
        lastLevel = lv;
        assert.equal(e.level, n <= 2 ? 'easy' : n <= 5 ? 'normal' : 'hard');
        // book a win with full HP so the run goes on
        rush.afterDuel(run, { attackerHp: run.hp, defenderHp: 0 }, e, run.hp);
      }
    }
    assert.equal(spiritBefore3, 0);
    assert.ok(spiritLater > 0, 'spirits appear from duel 3');
  }
});

test('boon offers: distinct, caps respected, mend when hurt', () => {
  const run = rush.createRun({ side: 'dawn', seed: 9 });
  rush.pickChampion(run, 'lumen_sentry');
  for (let i = 0; i < 30; i++) {
    const offers = rush.boonOffers(run);
    assert.ok(offers.length >= 1 && offers.length <= 3);
    assert.equal(new Set(offers).size, offers.length);
    for (const id of offers) if (id !== 'mend') assert.ok(run.boons[id] < rush.BOONS[id].max, id);
    if (run.hp < rush.maxHp(run)) assert.ok(offers.includes('mend'));
    const id = offers.find((x) => x !== 'mend') || offers[0];
    rush.chooseBoon(run, id);
    run.hp = Math.max(1, run.hp - 5); // take some damage
  }
  assert.deepEqual(run.boons, { vigor: 3, fury: 3, swift: 3, ally: 2 });
  assert.throws(() => rush.chooseBoon(run, 'fury'));
  // All capped: only mend is left.
  assert.deepEqual(rush.boonOffers(run), ['mend']);
  rush.chooseBoon(run, 'mend');
  assert.equal(run.hp, rush.maxHp(run));
});

test('vigor raises max HP and heals that amount', () => {
  const run = rush.createRun({ side: 'dusk', seed: 2 });
  rush.pickChampion(run, 'obsidian_brute'); // hp 140
  run.hp = 100;
  rush.chooseBoon(run, 'vigor');
  assert.equal(rush.maxHp(run), Math.round(140 * 1.15));
  assert.equal(run.hp, 100 + (Math.round(140 * 1.15) - 140));
});

test('applyBoons on a real createCombat fighter', () => {
  const run = rush.createRun({ side: 'dawn', seed: 4 });
  rush.pickChampion(run, 'dawn_lancer');
  const enemy = { type: 'hex_slinger', hpMult: 1, level: 'normal', boss: false, n: 1 };
  const c = createCombat(rush.duelSetup(run, enemy), { seed: 1 });
  const f = c.fighters.dawn;
  const base = { power: f.power, speed: f.speed, dash: f.dashCdMax };
  rush.applyBoons(f, { fury: 2, swift: 3, vigor: 0, ally: 0 });
  assert.ok(Math.abs(f.power - base.power * 1.24) < 1e-9);
  assert.ok(Math.abs(f.speed - base.speed * 1.24) < 1e-9);
  assert.ok(Math.abs(f.dashCdMax - base.dash * 0.55) < 1e-9);
  // dash cooldown floor
  const g = createCombat(rush.duelSetup(run, enemy), { seed: 1 }).fighters.dawn;
  rush.applyBoons(g, { swift: 1 });
  assert.ok(Math.abs(g.dashCdMax - base.dash * 0.85) < 1e-9);
  // fury really scales damage in the sim
  const hitWith = (fury) => {
    const cc = createCombat(rush.duelSetup(run, enemy), { seed: 7 });
    cc.pillars = [];
    rush.applyBoons(cc.fighters.dawn, { fury });
    const a = cc.fighters.dawn, d = cc.fighters.dusk;
    a.x = -1; a.y = 0; d.x = 1; d.y = 0;
    const hp0 = d.hp;
    for (let i = 0; i < 60 && d.hp === hp0; i++) {
      stepCombat(cc, 1 / 60, { dawn: { moveX: 0, moveY: 0, aimX: 1, aimY: 0, fire: true }, dusk: { moveX: 0, moveY: 0, aimX: 0, aimY: 0, fire: false } });
    }
    return hp0 - d.hp;
  };
  const d0 = hitWith(0), d3 = hitWith(3);
  assert.ok(d0 > 0);
  assert.ok(Math.abs(d3 / d0 - 1.36) < 0.02, `fury 3 damage ratio ${d3 / d0}`);
});

test('score formula, flawless and boss bonus, heal after a win', () => {
  const run = rush.createRun({ side: 'dawn', seed: 5 });
  rush.pickChampion(run, 'dawn_lancer'); // 62 HP
  const e1 = { type: 'hex_slinger', hpMult: 0.8, level: 'easy', boss: false, n: 1 };
  const r1 = rush.afterDuel(run, { attackerHp: 62, defenderHp: 0 }, e1, 62);
  assert.ok(r1.win && r1.flawless);
  assert.equal(r1.score, Math.round(52 * 0.8 * 1.1) + 50);
  assert.equal(run.hp, 62);
  const e2 = { type: 'shade_reaver', hpMult: 0.86, level: 'easy', boss: false, n: 2 };
  const r2 = rush.afterDuel(run, { attackerHp: 20, defenderHp: 0 }, e2, 62);
  assert.ok(r2.win && !r2.flawless);
  assert.equal(r2.score, Math.round(58 * 0.86 * 1.2));
  assert.equal(run.hp, 20 + Math.round(0.25 * 62));
  assert.equal(r2.healed, Math.round(0.25 * 62));
  const boss = { type: 'void_sovereign', hpMult: 1.24, level: 'normal', boss: true, n: 3 };
  const r3 = rush.afterDuel(run, { attackerHp: 5, defenderHp: 0 }, boss, run.hp);
  assert.equal(r3.score, Math.round(100 * 1.24 * 1.3) + 100);
  assert.equal(run.score, r1.score + r2.score + r3.score);
  assert.equal(run.won, 3);
  assert.ok(!run.over);
  // loss and draw end the run
  const lose = rush.afterDuel(run, { attackerHp: 0, defenderHp: 12 }, e1, run.hp);
  assert.ok(!lose.win && run.over);
  assert.equal(lose.draw, false);
  assert.equal(run.history.at(-1).draw, false);
  const run2 = rush.createRun({ side: 'dawn', seed: 5 });
  rush.pickChampion(run2, 'dawn_lancer');
  const draw = rush.afterDuel(run2, { attackerHp: 0, defenderHp: 0 }, e1, 62);
  assert.ok(run2.over);
  assert.ok(!draw.win && draw.draw);
  assert.equal(run2.history.at(-1).draw, true);
  assert.equal(run2.score, 0);
});

test('deterministic for a seed', () => {
  const play = (seed) => {
    const run = rush.createRun({ side: 'dusk', seed });
    const offers = rush.championOffers(run);
    rush.pickChampion(run, offers[1]);
    const log = [offers.join()];
    for (let i = 0; i < 8; i++) {
      const e = rush.nextEnemy(run);
      rush.afterDuel(run, { attackerHp: Math.max(1, run.hp - 7), defenderHp: 0 }, e, run.hp);
      const b = rush.boonOffers(run);
      rush.chooseBoon(run, b[0]);
      log.push(`${e.type}:${b.join('/')}:${run.score}:${run.hp}`);
    }
    return log.join('|');
  };
  assert.equal(play(1234), play(1234));
  assert.notEqual(play(1234), play(99));
});

test('duelSetup is valid for createCombat; 3 headless AI duels feed afterDuel; HP never above max', () => {
  for (const [side, seed] of [['dawn', 11], ['dusk', 12], ['dawn', 13]]) {
    const run = rush.createRun({ side, seed });
    rush.pickChampion(run, rush.championOffers(run)[0]);
    rush.chooseBoon(run, 'ally');
    rush.chooseBoon(run, 'fury');
    let duels = 0;
    while (!run.over && duels < 3) {
      const enemy = rush.nextEnemy(run);
      const setup = rush.duelSetup(run, enemy);
      assert.equal(setup.attacker.side, side);
      assert.equal(setup.defender.side, other(side));
      assert.equal(setup.attacker.pieceId, null);
      assert.equal(setup.defender.pieceId, null);
      assert.equal(setup.attacker.hpMax, rush.maxHp(run));
      assert.equal(setup.attacker.hp, run.hp);
      assert.equal(setup.attacker.support, 1);
      assert.equal(setup.defender.hp, setup.defender.hpMax);
      assert.equal(setup.defender.hp, Math.round(UNITS[enemy.type].hp * enemy.hpMult));
      assert.equal(setup.isSpirit, false);
      assert.equal(setup.luminance, 0.5);
      const c = createCombat(setup, { seed: seed * 7 + duels });
      rush.applyBoons(c.fighters[side], run.boons);
      assert.equal(c.fighters[side].hp, run.hp);
      assert.equal(c.fighters[other(side)].hpMax, setup.defender.hpMax);
      while (!c.over && c.time < 120) {
        stepCombat(c, 1 / 30, { dawn: combatInput(c, 'dawn', enemy.level), dusk: combatInput(c, 'dusk', enemy.level) });
      }
      if (!c.over) { c.over = true; c.winner = 'draw'; }
      const startHp = run.hp;
      const res = rush.afterDuel(run, combatResult(c), enemy, startHp);
      assert.equal(typeof res.win, 'boolean');
      assert.ok(run.hp <= rush.maxHp(run), `hp ${run.hp} > max ${rush.maxHp(run)}`);
      assert.ok(run.hp >= 0);
      if (res.win) {
        assert.ok(run.hp >= 1);
        const offers = rush.boonOffers(run);
        rush.chooseBoon(run, offers[0]);
        assert.ok(run.hp <= rush.maxHp(run));
      }
      duels++;
    }
    assert.ok(duels >= 1);
    assert.equal(run.history.length, duels);
  }
});
