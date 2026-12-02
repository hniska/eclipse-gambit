// Dev tool: board pace sweep. AI against AI on the board, with the real arena
// (createCombat with no twists + combatInput 'normal') for every fight.
// Usage: node dev/pace.mjs [preset=classic] [seeds=20] [level=normal]
//   Env: FAST=1 resolves fights with resolveRandom (test/sim.js) instead of the arena.
//        SEED0=n starts the seeds at n. JSON=1 also prints the summary as JSON.
//        GAMES=1 prints one line per game.
// Output: median/mean turns, rounds, combats, the max gap (turns) between combats,
// a win-reason histogram, Dawn win % of decisive games, and draws.
// The module exports playGame() and summarize() (used by test/pace.test.js).
import * as G from '../src/rules/game.js';
import { chooseAction, seedAI } from '../src/rules/ai.js';
import { createCombat, stepCombat, combatResult } from '../src/combat/sim.js';
import { combatInput } from '../src/combat/ai.js';
import { resolveRandom } from '../test/sim.js';

export function rngFor(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Resolve s.pendingCombat in the real arena (AI on both sides, like main.js SELFTEST). */
export function resolveArena(s, seed) {
  const c = createCombat(s.pendingCombat, { seed });
  let t = 0;
  while (!c.over && t < 120) {
    stepCombat(c, 1 / 30, { dawn: combatInput(c, 'dawn', 'normal'), dusk: combatInput(c, 'dusk', 'normal') });
    t += 1 / 30;
  }
  if (!c.over) { c.over = true; c.winner = 'draw'; }
  return G.resolveCombat(s, combatResult(c));
}

/**
 * Play one AI-vs-AI game. Returns { winner, reason, turns, rounds, combats, maxGap, supported }.
 * turns = board actions (moves and spells). maxGap = most turns in a row with no combat.
 */
export function playGame(seed, { preset = 'classic', level = 'normal', fast = false, maxTurns = 900 } = {}) {
  const s = G.createGame({ seed, preset });
  const rng = rngFor(seed * 31 + 7);
  seedAI(seed);
  let turns = 0;
  let combats = 0;
  let gap = 0;
  let maxGap = 0;
  let supported = 0; // combats where a side had support > 0
  while (!s.winner && turns < maxTurns) {
    const a = chooseAction(s, s.turn, level);
    if (!a) break;
    const r = G.applyAction(s, a);
    if (!r.ok) throw new Error(`illegal AI action ${JSON.stringify(a)}: ${r.error}`);
    turns++;
    if (s.pendingCombat) {
      combats++;
      maxGap = Math.max(maxGap, gap);
      gap = 0;
      const c = s.pendingCombat;
      if (c.attacker.support || c.defender.support) supported++;
      if (fast) resolveRandom(s, rng);
      else resolveArena(s, (seed * 7919 + combats) >>> 0);
    } else gap++;
  }
  maxGap = Math.max(maxGap, gap);
  return {
    seed, winner: s.winner || 'none', reason: s.winReason || 'cap', turns,
    rounds: s.round, combats, maxGap, supported, captures: s.captures,
  };
}

const median = (xs) => {
  const v = [...xs].sort((a, b) => a - b);
  const n = v.length;
  return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
};
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function summarize(games) {
  const reasons = {};
  for (const g of games) reasons[g.reason] = (reasons[g.reason] || 0) + 1;
  const decisive = games.filter((g) => g.winner === 'dawn' || g.winner === 'dusk');
  const dawn = decisive.filter((g) => g.winner === 'dawn').length;
  const draws = games.filter((g) => g.winner === 'draw' || g.winner === 'none').length;
  const pick = (k) => games.map((g) => g[k]);
  return {
    games: games.length,
    turns: { median: median(pick('turns')), mean: mean(pick('turns')), max: Math.max(...pick('turns')) },
    rounds: { median: median(pick('rounds')), mean: mean(pick('rounds')), max: Math.max(...pick('rounds')) },
    combats: { median: median(pick('combats')), mean: mean(pick('combats')) },
    maxGap: { median: median(pick('maxGap')), max: Math.max(...pick('maxGap')) },
    supportedShare: games.reduce((a, g) => a + g.supported, 0) / Math.max(1, games.reduce((a, g) => a + g.combats, 0)),
    reasons,
    dawnWin: decisive.length ? dawn / decisive.length : 0,
    drawShare: draws / games.length,
    dominationShare: (reasons.domination || 0) / games.length,
  };
}

function print(S, opts) {
  const p = (x) => `${(x * 100).toFixed(0)}%`;
  const f = (x) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
  console.log(`preset ${opts.preset}, ${S.games} games, level ${opts.level}, ${opts.fast ? 'FAST (resolveRandom)' : 'real arena'}`);
  console.log(`turns   median ${f(S.turns.median)}  mean ${f(S.turns.mean)}  max ${S.turns.max}`);
  console.log(`rounds  median ${f(S.rounds.median)}  mean ${f(S.rounds.mean)}  max ${S.rounds.max}`);
  console.log(`combats median ${f(S.combats.median)}  mean ${f(S.combats.mean)}   supported combats ${p(S.supportedShare)}`);
  console.log(`max gap between combats (turns): median ${f(S.maxGap.median)}  max ${S.maxGap.max}`);
  console.log(`reasons ${Object.entries(S.reasons).map(([k, v]) => `${k}:${v}`).join(' ')}`);
  console.log(`dawn win ${p(S.dawnWin)} of decisive games   draws ${p(S.drawShare)}   domination ${p(S.dominationShare)}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const preset = process.argv[2] || 'classic';
  const seeds = +process.argv[3] || 20;
  const level = process.argv[4] || 'normal';
  const fast = !!process.env.FAST;
  const seed0 = +process.env.SEED0 || 1;
  const games = [];
  for (let seed = seed0; seed < seed0 + seeds; seed++) {
    const g = playGame(seed, { preset, level, fast });
    games.push(g);
    if (process.env.GAMES) {
      console.log(`seed ${seed}: ${g.winner} by ${g.reason}, ${g.turns} turns, round ${g.rounds}, ${g.combats} combats, gap ${g.maxGap}, captures ${g.captures.dawn}-${g.captures.dusk}`);
    }
  }
  const S = summarize(games);
  print(S, { preset, level, fast });
  if (process.env.JSON) console.log(JSON.stringify(S));
}
