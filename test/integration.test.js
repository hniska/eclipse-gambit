// Integration test: board rules + board AI + arena simulation + arena AI together.
// It plays full AI-vs-AI games the way src/main.js does (but without graphics)
// and checks that every game ends and that the state stays consistent.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/rules/game.js';
import { chooseAction } from '../src/rules/ai.js';
import { createCombat, stepCombat, combatResult } from '../src/combat/sim.js';
import { combatInput } from '../src/combat/ai.js';
import { UNITS } from '../src/data/units.js';

function fight(setup, seed) {
  const c = createCombat(setup, { seed });
  let t = 0;
  while (!c.over && t < 150) {
    stepCombat(c, 1 / 30, { dawn: combatInput(c, 'dawn', 'normal'), dusk: combatInput(c, 'dusk', 'normal') });
    t += 1 / 30;
  }
  assert.ok(c.over, 'combat must end (sudden death guarantees it)');
  return combatResult(c);
}

function playGame(seed, level = 'easy', maxActions = 900) {
  const g = G.createGame({ seed });
  const stats = { actions: 0, combats: 0, spells: 0 };
  while (!g.winner && stats.actions < maxActions) {
    const side = g.turn;
    const action = chooseAction(G.cloneGame(g), side, level);
    if (!action) break; // rules auto-pass when a side has no action
    let res;
    if (action.kind === 'move') res = G.applyMove(g, action.pieceId, action.col, action.row);
    else { res = G.castSpell(g, action.spell, action.args); stats.spells++; }
    assert.ok(res.ok, `AI action must be legal: ${JSON.stringify(action)} ${res.error || ''}`);
    if (res.combat) {
      stats.combats++;
      const s = res.combat;
      // Setup sanity: correct sides, HP within limits.
      assert.notEqual(s.attacker.side, s.defender.side);
      for (const f of [s.attacker, s.defender]) {
        assert.ok(UNITS[f.type], 'known unit type');
        assert.ok(f.hp > 0 && f.hp <= f.hpMax, 'hp in range');
      }
      const r = fight(s, seed * 1000 + stats.combats);
      const r2 = G.resolveCombat(g, r);
      assert.ok(r2.ok, 'resolveCombat ok');
      assert.equal(g.pendingCombat, null);
    }
    stats.actions++;
    // Board consistency: every living piece sits on its own square.
    for (const p of Object.values(g.pieces)) {
      if (p.alive) assert.equal(g.board[p.row][p.col], p.id);
    }
  }
  return { g, stats };
}

test('full AI-vs-AI games with real arena combat end with a result', () => {
  const results = [];
  for (const seed of [11, 22, 33]) {
    const { g, stats } = playGame(seed);
    results.push({ seed, winner: g.winner, rounds: g.round, ...stats });
    assert.ok(stats.combats > 0, 'some combats happen');
  }
  console.log(results);
  // Games must end inside the action budget (draw rule is 30 quiet rounds).
  assert.ok(results.every((r) => r.winner), 'all games end');
});
