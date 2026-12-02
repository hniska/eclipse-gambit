// Fun round integration: the contracts between the streams work end to end.
// board-pace (support in CombatSetup) -> arena-twists (ally strikes), duel-rush (Ally boon)
// -> arena-twists, rival-adaptive (knob levels) -> twists AI, board-pace fields -> board HUD.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/rules/game.js';
import { UNITS } from '../src/data/units.js';
import { createCombat, stepCombat, combatResult } from '../src/combat/sim.js';
import { combatInput, lerpLevel, styleKnobs } from '../src/combat/ai.js';
import * as rush from '../src/meta/rush.js';
import { RIVALS } from '../src/meta/rival.js';
import { hudModel } from '../src/ui/boardHud.js';
import { versusInfo } from '../src/ui/versus.js';

const TWISTS = { pickups: true, lastStand: true, mutator: 'auto' };

function custom(spec, preset = 'classic') {
  const s = G.createGame({ seed: 7, preset });
  for (const id in s.pieces) delete s.pieces[id];
  s.board = s.board.map((r) => r.map(() => null));
  for (const [id, type, col, row] of spec) {
    s.pieces[id] = { id, type, side: UNITS[type].side, col, row, hp: UNITS[type].hp, alive: true, bound: false, hpLoss: 0 };
    s.board[row][col] = id;
  }
  return s;
}

// Run a duel AI vs AI and collect the events.
function run(c, levels = { dawn: 'normal', dusk: 'normal' }, maxT = 90) {
  const events = [];
  for (let t = 0; !c.over && t < maxT; t += 1 / 30) {
    events.push(...stepCombat(c, 1 / 30, { dawn: combatInput(c, 'dawn', levels.dawn), dusk: combatInput(c, 'dusk', levels.dusk) }));
  }
  return events;
}

test('board support -> CombatSetup -> createCombat support -> ally strikes for the attacker', () => {
  const s = custom([['dL', 'sun_regent', 0, 8], ['kL', 'void_sovereign', 8, 0],
    ['a', 'dawn_lancer', 2, 4], ['b', 'dawn_lancer', 2, 3], ['b2', 'dawn_lancer', 3, 5], ['x', 'shade_reaver', 3, 4]]);
  const r = G.applyMove(s, 'a', 3, 4);
  assert.ok(r.ok && r.combat);
  assert.equal(r.combat.attacker.support, 2);
  assert.equal(r.combat.defender.support, 0);
  const c = createCombat(r.combat, { seed: 11, twists: TWISTS });
  assert.deepEqual(c.support, { dawn: 2, dusk: 0 });
  const ev = run(c);
  const calls = ev.filter((e) => e.type === 'allyCall');
  assert.ok(calls.length >= 1, 'the attacker gets ally strikes');
  assert.ok(calls.every((e) => e.side === 'dawn'), 'only the side with support calls allies');
  // The duel result goes back to the board without errors.
  const res = G.resolveCombat(s, combatResult(c));
  assert.ok(Array.isArray(res.events));
});

test('support also works without twists (plain duel)', () => {
  const s = custom([['dL', 'sun_regent', 0, 8], ['kL', 'void_sovereign', 8, 0],
    ['a', 'dawn_lancer', 2, 4], ['b', 'dawn_lancer', 2, 3], ['x', 'shade_reaver', 3, 4]]);
  const r = G.applyMove(s, 'a', 3, 4);
  const c = createCombat(r.combat, { seed: 3 });
  assert.equal(c.support.dawn, 1);
  assert.ok(run(c).some((e) => e.type === 'allyCall' && e.side === 'dawn'));
});

test('duel rush: the Ally boon gives ally strikes in a rush duel', () => {
  const runS = rush.createRun({ side: 'dawn', seed: 5 });
  rush.pickChampion(runS, rush.championPool('dawn')[0]);
  runS.boons.ally = 1;
  const enemy = rush.nextEnemy(runS);
  const setup = rush.duelSetup(runS, enemy);
  const c = createCombat(setup, { seed: 9, twists: { pickups: true, lastStand: true, mutator: 'none' } });
  rush.applyBoons(c.fighters.dawn, runS.boons);
  assert.equal(c.support.dawn, 1);
  assert.equal(c.mutator, 'none');
  assert.ok(run(c).some((e) => e.type === 'allyCall' && e.side === 'dawn'));
});

test('rival knob levels (adaptive skill and style) drive the AI in a duel with all twists', () => {
  for (const rival of RIVALS) {
    for (const skill of [0, 0.5, 1]) {
      const c = createCombat({
        attacker: { pieceId: null, type: 'dawn_lancer', side: 'dawn', hp: 62, hpMax: 62, bonus: 0, support: 1 },
        defender: { pieceId: null, type: 'shade_reaver', side: 'dusk', hp: 58, hpMax: 58, bonus: 0, support: 1 },
        col: 4, row: 4, luminance: 0.5, isSpirit: false,
      }, { seed: 17, twists: { pickups: true, lastStand: true, mutator: 'storm' } });
      const knobs = styleKnobs(lerpLevel(skill), rival.style);
      const ev = run(c, { dawn: 'normal', dusk: knobs }, 120);
      assert.ok(c.over, `${rival.id} at skill ${skill}: the duel ends`);
      assert.ok(ev.every((e) => !Object.values(e).some((v) => typeof v === 'number' && Number.isNaN(v))), 'no NaN in events');
    }
  }
});

test('skirmish game: board HUD shows domination and captures; versus card shows support and arena', () => {
  const s = G.createGame({ seed: 4, preset: 'skirmish' });
  const m = hudModel(s);
  assert.equal(m.need, G.PRESETS.skirmish.dominateRounds);
  assert.equal(m.win, G.PRESETS.skirmish.winCaptures);
  assert.equal(m.max, G.PRESETS.skirmish.maxRounds);
  const setup = {
    attacker: { pieceId: 'a', type: 'dawn_lancer', side: 'dawn', hp: 62, hpMax: 62, bonus: 0, support: 2 },
    defender: { pieceId: 'x', type: 'shade_reaver', side: 'dusk', hp: 58, hpMax: 58, bonus: 0, support: 1 },
    col: 2, row: 2, luminance: 0.5, isSpirit: false,
  };
  const c = createCombat(setup, { seed: 2, twists: { pickups: true, lastStand: true, mutator: 'storm' } });
  const info = versusInfo(setup, c, { humanSides: ['dawn'], duelIndex: 5 });
  assert.equal(info.sides.dawn.support, 2);
  assert.equal(info.sides.dusk.support, 1);
  assert.ok(info.arenaName, 'the mutator arena has a name on the card');
});
