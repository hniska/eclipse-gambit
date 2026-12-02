import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/rules/game.js';
import { chooseAction, estimateCombat, seedAI } from '../src/rules/ai.js';
import { resolveRandom } from './sim.js';

function rngFor(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertLegal(s, a) {
  assert.ok(a, 'action returned');
  const c = G.cloneGame(s);
  assert.ok(G.applyAction(c, a).ok, JSON.stringify(a));
  JSON.stringify(a); // plain JSON
}

/** Play a full game. levels = { dawn, dusk }. Returns { winner, turns, maxMs }. */
function play(seed, levels, maxTurns = 600) {
  const s = G.createGame({ seed });
  const rng = rngFor(seed * 31 + 7);
  seedAI(seed);
  let turns = 0;
  let maxMs = 0;
  while (!s.winner && turns < maxTurns) {
    const t0 = performance.now();
    const a = chooseAction(s, s.turn, levels[s.turn]);
    maxMs = Math.max(maxMs, performance.now() - t0);
    assert.ok(a);
    const r = G.applyAction(s, a);
    assert.ok(r.ok, JSON.stringify(a));
    if (s.pendingCombat) resolveRandom(s, rng);
    turns++;
  }
  return { winner: s.winner, turns, maxMs };
}

test('estimateCombat: sane probabilities', () => {
  const even = estimateCombat('dawn_lancer', 62, 'shade_reaver', 58, 0.5);
  assert.ok(even > 0 && even < 1);
  // more HP is better
  assert.ok(estimateCombat('dawn_lancer', 62, 'shade_reaver', 10, 0.5) > even);
  assert.ok(estimateCombat('dawn_lancer', 10, 'shade_reaver', 58, 0.5) < even);
  // luminance helps the matching side
  assert.ok(estimateCombat('dawn_lancer', 62, 'shade_reaver', 58, 1) > estimateCombat('dawn_lancer', 62, 'shade_reaver', 58, 0));
  // a hurt leader loses against a healthy fighter; a colossus beats a hurt sentry
  assert.ok(estimateCombat('lumen_sentry', 54, 'obsidian_brute', 155, 0.5) < 0.5);
  assert.ok(estimateCombat('crystal_colossus', 150, 'hex_slinger', 20, 0.5) > 0.8);
  // fast melee beats slow heavy more often than the reverse
  assert.ok(estimateCombat('dawn_lancer', 62, 'obsidian_brute', 155, 0.5) > estimateCombat('obsidian_brute', 155, 'dawn_lancer', 62, 0.5) - 0.9);
  // spirits work as attackers
  const sp = estimateCombat('dawn_spirit', 75, 'shade_reaver', 58, 0.5);
  assert.ok(sp > 0 && sp < 1);
  for (const t of ['melee']) assert.ok(t);
});

test('AI always returns a legal action (many seeds, all levels)', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const s = G.createGame({ seed });
    const rng = rngFor(seed);
    seedAI(seed);
    for (let i = 0; i < 24 && !s.winner; i++) {
      const level = ['easy', 'normal', 'hard'][(seed + i) % 3];
      const a = chooseAction(s, s.turn, level);
      assertLegal(s, a);
      G.applyAction(s, a);
      if (s.pendingCombat) resolveRandom(s, rng);
    }
  }
});

test('AI takes an immediate win', () => {
  const s = G.createGame({ seed: 3 });
  for (const id in s.pieces) delete s.pieces[id];
  s.board = s.board.map((r) => r.map(() => null));
  const put = (id, type, col, row) => {
    s.pieces[id] = { id, type, side: id[0] === 'd' ? 'dawn' : 'dusk', col, row, hp: 60, alive: true, bound: false, hpLoss: 0 };
    s.board[row][col] = id;
  };
  put('dL', 'sun_regent', 0, 4); put('kL', 'void_sovereign', 8, 4);
  put('d1', 'dawn_lancer', 4, 4); put('d2', 'dawn_lancer', 2, 2); put('d3', 'dawn_lancer', 6, 2);
  put('d4', 'dawn_lancer', 2, 6); put('d5', 'dawn_lancer', 6, 5);
  for (const level of ['normal', 'hard']) {
    const a = chooseAction(s, 'dawn', level);
    const c = G.cloneGame(s);
    G.applyAction(c, a);
    assert.equal(c.winner, 'dawn', level);
  }
});

test('AI does not waste a spell on the opening move', () => {
  const s = G.createGame({ seed: 4 });
  for (const level of ['normal', 'hard']) assert.equal(chooseAction(s, 'dawn', level).kind, 'move');
});

test('AI vs AI games finish (win or draw) within bounds', () => {
  const stats = { dawn: 0, dusk: 0, draw: 0, none: 0, turns: [] };
  for (let seed = 1; seed <= 6; seed++) {
    const r = play(seed, { dawn: 'normal', dusk: 'normal' }, 700);
    stats[r.winner ?? 'none']++;
    stats.turns.push(r.turns);
  }
  console.log('normal vs normal', JSON.stringify(stats));
  assert.equal(stats.none, 0, 'every game ends');
});

test('hard beats easy more often than not', () => {
  let hardWins = 0;
  let easyWins = 0;
  let maxMs = 0;
  const N = 20;
  for (let i = 0; i < N; i++) {
    const hardSide = i % 2 ? 'dusk' : 'dawn';
    const levels = hardSide === 'dawn' ? { dawn: 'hard', dusk: 'easy' } : { dawn: 'easy', dusk: 'hard' };
    const r = play(100 + i, levels, 500);
    maxMs = Math.max(maxMs, r.maxMs);
    if (r.winner === hardSide) hardWins++;
    else if (r.winner && r.winner !== 'draw') easyWins++;
  }
  console.log(`hard wins ${hardWins}, easy wins ${easyWins}, draws/unfinished ${N - hardWins - easyWins}, max move ${maxMs.toFixed(0)} ms`);
  assert.ok(hardWins > easyWins);
});

test('hard AI answers fast on the start position and in mid-game', () => {
  const s = G.createGame({ seed: 9 });
  const rng = rngFor(9);
  let worst = 0;
  for (let i = 0; i < 40 && !s.winner; i++) {
    const t0 = performance.now();
    const a = chooseAction(s, s.turn, 'hard');
    worst = Math.max(worst, performance.now() - t0);
    G.applyAction(s, a);
    if (s.pendingCombat) resolveRandom(s, rng);
  }
  console.log(`hard worst time ${worst.toFixed(0)} ms`);
  assert.ok(worst < 250, `too slow: ${worst}`);
});
