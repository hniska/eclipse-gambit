import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/rules/game.js';
import { planCapture } from '../src/gfx/capturePlan.js';

// Start a real attack on the board and resolve it with a chosen result.
function duel(result, { leader = false } = {}) {
  const s = G.createGame({ seed: 3 });
  const att = Object.values(s.pieces).find((p) => p.type === 'dawn_lancer' && p.alive);
  const def = Object.values(s.pieces).find((p) => p.type === (leader ? 'void_sovereign' : 'shade_reaver') && p.alive);
  s.board[def.row][def.col] = null;
  def.col = att.col + 1; def.row = att.row;
  s.board[def.row][def.col] = def.id;
  const r = G.applyMove(s, att.id, def.col, def.row);
  assert.ok(r.ok && r.combat, 'attack starts a combat');
  const r2 = G.resolveCombat(s, result);
  return { s, att, def, combat: r.combat, events: r2.events };
}
const endOf = (plan) => Math.max(...plan.steps.map((st) => st.at + st.dur));

test('attacker wins: winner side, landing and total <= 1.2 s', () => {
  const { s, att, def, combat, events } = duel({ attackerHp: 30, defenderHp: 0 });
  const plan = planCapture(events, s, combat);
  assert.equal(plan.attackerWon, true);
  assert.equal(plan.winnerSide, 'dawn');
  assert.equal(plan.loserSide, 'dusk');
  assert.equal(plan.loserType, def.type);
  assert.equal(plan.winnerId, att.id);
  assert.deepEqual(plan.loserIds, [def.id]);
  assert.equal(plan.both, false);
  assert.equal(plan.leaderFell, false);
  assert.equal(plan.col, combat.col);
  assert.equal(plan.row, combat.row);
  assert.ok(plan.total <= 1.2, `total ${plan.total}`);
  assert.ok(plan.total >= endOf(plan) - 1e-9);
  const kinds = plan.steps.map((st) => st.kind);
  for (const k of ['shatter', 'ring', 'pillar', 'land']) assert.ok(kinds.includes(k), k);
  const at = Object.fromEntries(plan.steps.map((st) => [st.kind, st.at]));
  assert.deepEqual([at.shatter, at.ring, at.pillar, at.land], [0, 0.05, 0.05, 0.45]);
  // steps are in time order
  for (let i = 1; i < plan.steps.length; i++) assert.ok(plan.steps[i].at >= plan.steps[i - 1].at);
});

test('defender wins: the defender side wins and the attacker shatters', () => {
  const { s, att, def, combat, events } = duel({ attackerHp: 0, defenderHp: 20 });
  const plan = planCapture(events, s, combat);
  assert.equal(plan.attackerWon, false);
  assert.equal(plan.winnerSide, 'dusk');
  assert.equal(plan.loserSide, 'dawn');
  assert.equal(plan.loserType, att.type);
  assert.equal(plan.winnerId, def.id);
  assert.deepEqual(plan.loserIds, [att.id]);
  assert.ok(plan.total <= 1.2);
});

test('both die: two shatters and no landing', () => {
  const { s, combat, events } = duel({ attackerHp: 0, defenderHp: 0 });
  const plan = planCapture(events, s, combat);
  assert.equal(plan.both, true);
  assert.equal(plan.winnerSide, null);
  assert.equal(plan.winnerId, null);
  assert.equal(plan.steps.filter((st) => st.kind === 'shatter').length, 2);
  assert.equal(plan.steps.filter((st) => st.kind === 'land').length, 0);
  assert.equal(plan.loserIds.length, 2);
  assert.ok(plan.total <= 1.2);
});

test('leader falls: big ring and total <= 2.0 s', () => {
  const { s, combat, events } = duel({ attackerHp: 30, defenderHp: 0 }, { leader: true });
  const plan = planCapture(events, s, combat);
  assert.equal(plan.leaderFell, true);
  const big = plan.steps.find((st) => st.kind === 'bigRing');
  assert.ok(big && big.at === 0.8);
  assert.ok(plan.total > 1.2 && plan.total <= 2.0, `total ${plan.total}`);
});

test('no death: no plan; spirit win has no landing', () => {
  assert.equal(planCapture([{ type: 'combatEnd', attackerWon: false, defenderWon: false }], G.createGame({ seed: 1 }), { attacker: {}, defender: {}, col: 0, row: 0 }), null);
  assert.equal(planCapture(null, null, null), null);
  const s = G.createGame({ seed: 1 });
  const def = Object.values(s.pieces).find((p) => p.side === 'dusk' && p.type === 'hex_slinger');
  const combat = { attacker: { pieceId: null, type: 'dawn_spirit', side: 'dawn' }, defender: { pieceId: def.id, type: def.type, side: 'dusk' }, col: def.col, row: def.row, isSpirit: true };
  def.alive = false;
  const plan = planCapture([{ type: 'combatEnd', attackerWon: true, defenderWon: false }, { type: 'death', pieceId: def.id, col: def.col, row: def.row }], s, combat);
  assert.equal(plan.winnerSide, 'dawn');
  assert.equal(plan.winnerId, null);
  assert.equal(plan.steps.some((st) => st.kind === 'land'), false);
});
