import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/rules/game.js';
import { estimateCombat } from '../src/rules/ai.js';
import { predictAttack, toneOf, pctOf, oddsHint, defenderView, aiAttackMessage } from '../src/ui/odds.js';

// A small board: put a Dusk piece next to a Dawn piece so that the Dawn piece can attack it.
function setup() {
  const s = G.createGame({ seed: 7 });
  const lancer = Object.values(s.pieces).find((p) => p.type === 'dawn_lancer' && p.alive);
  const slinger = Object.values(s.pieces).find((p) => p.type === 'hex_slinger' && p.alive);
  s.board[slinger.row][slinger.col] = null;
  slinger.col = lancer.col + 1; slinger.row = lancer.row;
  s.board[slinger.row][slinger.col] = slinger.id;
  return { s, lancer, slinger };
}

test('predictAttack: pWin equals estimateCombat for the same inputs', () => {
  const { s, lancer, slinger } = setup();
  lancer.hp = 40;
  const L = G.luminanceAt(s, slinger.col, slinger.row);
  const pred = predictAttack(G, estimateCombat, s, lancer.id, slinger.col, slinger.row);
  assert.ok(pred);
  // board-pace: support counts from G.supportAt go in as args 6-7
  assert.equal(pred.support.att, G.supportAt(s, 'dawn', slinger.col, slinger.row, lancer.id));
  assert.equal(pred.support.def, G.supportAt(s, 'dusk', slinger.col, slinger.row, slinger.id));
  assert.equal(pred.pWin, estimateCombat(lancer.type, lancer.hp, slinger.type, slinger.hp, L, pred.support.att, pred.support.def));
  assert.equal(pred.pct, pctOf(pred.pWin));
  assert.equal(pred.tone, toneOf(pred.pWin));
  assert.deepEqual(Object.keys(pred.support).sort(), ['att', 'def']);
  assert.ok(Math.abs(pred.lumPct.att) <= 15 && Math.abs(pred.lumPct.def) <= 15);
  // no enemy on the square: no prediction
  assert.equal(predictAttack(G, estimateCombat, s, lancer.id, 4, 4), null);
});

test('predictAttack: support counts go to the estimate when the rules give them', () => {
  const { s, lancer, slinger } = setup();
  const calls = [];
  const est = (...a) => { calls.push(a); return 0.5 + 0.1 * a[5] - 0.1 * a[6]; };
  const fakeG = { ...G, supportAt: (st, side, c, r, ex) => (side === 'dawn' ? 2 : 1) };
  const pred = predictAttack(fakeG, est, s, lancer.id, slinger.col, slinger.row);
  assert.deepEqual(pred.support, { att: 2, def: 1 });
  assert.equal(calls[0].length, 7);
  assert.ok(Math.abs(pred.pWin - 0.6) < 1e-9);
  assert.equal(oddsHint(pred, 'Hex Slinger'), 'Attack Hex Slinger: 60% chance to win with 2 allies');
});

test('predictAttack: a fake G without supportAt still works', () => {
  const { s, lancer, slinger } = setup();
  const fakeG = { pieceAt: G.pieceAt, luminanceAt: G.luminanceAt };
  const pred = predictAttack(fakeG, estimateCombat, s, lancer.id, slinger.col, slinger.row);
  assert.ok(pred && pred.pWin > 0 && pred.pWin < 1);
  assert.deepEqual(pred.support, { att: 0, def: 0 });
  // a bad estimate does not give NaN
  const bad = predictAttack(fakeG, () => NaN, s, lancer.id, slinger.col, slinger.row);
  assert.equal(bad.pWin, 0.5);
});

test('tone buckets', () => {
  assert.equal(toneOf(0.649), 'even');
  assert.equal(toneOf(0.65), 'good');
  assert.equal(toneOf(0.399), 'risky');
  assert.equal(toneOf(0.40), 'even');
  assert.equal(toneOf(1), 'good');
  assert.equal(toneOf(0), 'risky');
  assert.equal(pctOf(0), 1);
  assert.equal(pctOf(1), 99);
  assert.equal(pctOf(0.714), 71);
});

test('oddsHint and AI warning text', () => {
  const pred = { pWin: 0.71, pct: 71, tone: 'good', support: { att: 0, def: 0 } };
  assert.equal(oddsHint(pred, 'Hex Slinger'), 'Attack Hex Slinger: 71% chance to win');
  assert.equal(oddsHint({ ...pred, support: { att: 1, def: 0 } }, 'Hex Slinger'), 'Attack Hex Slinger: 71% chance to win with 1 ally');
  assert.equal(oddsHint(null, 'x'), '');
  const dv = defenderView({ pWin: 0.62, pct: 62, tone: 'even', support: { att: 2, def: 0 } });
  assert.equal(dv.pct, 38);
  assert.equal(dv.tone, 'risky');
  assert.deepEqual(dv.support, { att: 0, def: 2 });
  assert.equal(aiAttackMessage('dusk', 'dawn_lancer', 38), 'Dusk attacks your Dawn Lancer. Your chance: 38%');
});
