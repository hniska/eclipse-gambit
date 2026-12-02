// Board pace: presets (classic / Quick Skirmish), nexus domination, captures,
// leader kill, round limit, support counts, AI combat estimate with support,
// and small headless pace sweeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/rules/game.js';
import { estimateCombat, chooseAction, seedAI } from '../src/rules/ai.js';
import { UNITS } from '../src/data/units.js';
import { NEXUS, START_SKIRMISH } from '../src/data/board.js';
import { playGame, summarize } from '../dev/pace.mjs';

// Empty board with chosen pieces. spec: [id, type, col, row, hp?]
function custom(spec, preset = 'classic', opts = {}) {
  const s = G.createGame({ seed: 7, preset });
  for (const id in s.pieces) delete s.pieces[id];
  s.board = s.board.map((r) => r.map(() => null));
  for (const [id, type, col, row, hp] of spec) {
    s.pieces[id] = { id, type, side: UNITS[type].side, col, row, hp: hp ?? UNITS[type].hp, alive: true, bound: false, hpLoss: 0 };
    s.board[row][col] = id;
  }
  Object.assign(s, opts);
  return s;
}
const LEADERS = [['dL', 'sun_regent', 0, 8], ['kL', 'void_sovereign', 8, 0]];
const evs = (r, type) => r.events.filter((e) => e.type === type);

// ───────────── presets ─────────────

test('presets: classic and skirmish values; rulesOf falls back to classic', () => {
  assert.deepEqual({ ...G.PRESETS.classic }, {
    preset: 'classic', dominateMin: 3, dominateRounds: 6, quiet: 20, winCaptures: 0, leaderKill: false, maxRounds: 0,
  });
  assert.deepEqual({ ...G.PRESETS.skirmish }, {
    preset: 'skirmish', dominateMin: 3, dominateRounds: 4, quiet: 8, winCaptures: 6, leaderKill: true, maxRounds: 24,
  });
  assert.equal(G.QUIET_ROUNDS_FOR_DRAW, G.PRESETS.classic.quiet);
  assert.equal(G.rulesOf({}), G.PRESETS.classic);
  const s = G.createGame({ seed: 1 });
  assert.equal(s.rules.preset, 'classic');
  assert.deepEqual(s.dominate, { dawn: 0, dusk: 0 });
  assert.deepEqual(s.captures, { dawn: 0, dusk: 0 });
  assert.equal(G.createGame({ seed: 1, preset: 'nope' }).rules.preset, 'classic');
});

test('skirmish: 8 pieces per side, mirrored, playable, JSON round trip, clone independence', () => {
  const s = G.createGame({ seed: 3, preset: 'skirmish' });
  assert.equal(s.rules.preset, 'skirmish');
  assert.equal(G.piecesOf(s, 'dawn').length, 8);
  assert.equal(G.piecesOf(s, 'dusk').length, 8);
  assert.equal(START_SKIRMISH.length, 16);
  assert.equal(G.pieceAt(s, 0, 4).type, 'sun_regent');
  assert.equal(G.pieceAt(s, 8, 4).type, 'void_sovereign');
  for (const p of G.piecesOf(s, 'dawn')) {
    const q = G.pieceAt(s, 8 - p.col, p.row);
    assert.ok(q && q.side === 'dusk', `mirror of ${p.type} at ${p.col},${p.row}`);
    assert.equal(UNITS[q.type].role, UNITS[p.type].role, `same role at row ${p.row}`);
  }
  assert.ok(G.allActions(s).some((a) => a.kind === 'move'));
  const t = JSON.parse(JSON.stringify(s));
  assert.deepEqual(t, s);
  assert.ok(G.applyMove(t, G.pieceAt(t, 1, 3).id, 2, 3).ok);
  const c = G.cloneGame(s);
  assert.deepEqual(c, s);
  c.dominate.dawn = 2;
  c.captures.dusk = 3;
  assert.deepEqual(s.dominate, { dawn: 0, dusk: 0 });
  assert.deepEqual(s.captures, { dawn: 0, dusk: 0 });
  assert.ok(Object.isFrozen(G.PRESETS.skirmish), 'preset objects cannot be mutated');
  assert.equal(c.rules.preset, 'skirmish');
});

test('old states without rules/dominate/captures still play', () => {
  const s = G.createGame({ seed: 2 });
  delete s.rules; delete s.dominate; delete s.captures;
  const c = G.cloneGame(s);
  assert.equal(c.rules, undefined);
  for (let i = 0; i < 6; i++) {
    const a = G.allActions(s).find((x) => x.kind === 'move' && !x.attack);
    assert.ok(G.applyAction(s, a).ok);
  }
  assert.equal(s.winner, null);
});

// ───────────── nexus domination ─────────────

// Dawn holds 3 nexus squares; each side shuffles one piece back and forth.
function dominationBoard(preset = 'classic', duskOnNexus = []) {
  return custom([
    ...LEADERS,
    ['a', 'dawn_lancer', 2, 2], ['b', 'dawn_lancer', 2, 6], ['c', 'dawn_lancer', 4, 4],
    ['m', 'dawn_lancer', 0, 0], ['e', 'shade_reaver', 8, 8],
    ...duskOnNexus,
  ], preset);
}
const shuffle = (s, i) => {
  const r1 = G.applyMove(s, 'm', 0, i % 2 ? 0 : 1);
  assert.ok(r1.ok);
  const r2 = G.applyMove(s, 'e', 8, i % 2 ? 8 : 7);
  assert.ok(r2.ok);
  return [...r1.events, ...r2.events];
};

test('domination: 3 nexus vs 0 for dominateRounds rounds wins (classic)', () => {
  const s = dominationBoard();
  const need = G.PRESETS.classic.dominateRounds;
  for (let i = 0; i < need - 1; i++) {
    const e = shuffle(s, i).filter((x) => x.type === 'dominate');
    assert.deepEqual(e, [{ type: 'dominate', side: 'dawn', count: i + 1, need }]);
    assert.equal(s.winner, null);
  }
  const e = shuffle(s, need - 1);
  assert.equal(s.winner, 'dawn');
  assert.equal(s.winReason, 'domination');
  assert.ok(e.some((x) => x.type === 'win' && x.reason === 'domination'));
});

test('domination: skirmish needs dominateRounds (4) rounds', () => {
  const s = dominationBoard('skirmish');
  const need = G.PRESETS.skirmish.dominateRounds;
  assert.equal(need, 4);
  for (let i = 0; i < need - 1; i++) {
    shuffle(s, i);
    assert.equal(s.winner, null, `round ${i + 1}`);
  }
  shuffle(s, need - 1);
  assert.equal(s.winner, 'dawn');
  assert.equal(s.winReason, 'domination');
});

test('domination: the count resets with dominateBreak when a holder leaves', () => {
  const s = dominationBoard();
  shuffle(s, 0);
  shuffle(s, 1);
  assert.equal(s.dominate.dawn, 2);
  // The center holder steps off; Dusk moves; the round ends.
  assert.ok(G.applyMove(s, 'c', 4, 3).ok);
  const r = G.applyMove(s, 'e', 8, 7);
  assert.deepEqual(evs(r, 'dominateBreak'), [{ type: 'dominateBreak', side: 'dawn', was: 2 }]);
  assert.equal(s.dominate.dawn, 0);
  // Back on the nexus: counting starts again at 1.
  assert.ok(G.applyMove(s, 'c', 4, 4).ok);
  const r2 = G.applyMove(s, 'e', 8, 8);
  assert.deepEqual(evs(r2, 'dominate'), [{ type: 'dominate', side: 'dawn', count: 1, need: G.PRESETS.classic.dominateRounds }]);
});

test('domination: 2 vs 2 does not count, 3 vs 2 counts', () => {
  const two = custom([
    ...LEADERS, ['a', 'dawn_lancer', 2, 2], ['b', 'dawn_lancer', 2, 6],
    ['x', 'shade_reaver', 6, 2], ['y', 'shade_reaver', 6, 6], ['m', 'dawn_lancer', 0, 0], ['e', 'shade_reaver', 8, 8],
  ]);
  for (let i = 0; i < 6; i++) {
    const e = shuffle(two, i);
    assert.equal(e.filter((x) => x.type === 'dominate').length, 0);
  }
  assert.deepEqual(two.dominate, { dawn: 0, dusk: 0 });
  const three = dominationBoard('classic', [['x', 'shade_reaver', 6, 2], ['y', 'shade_reaver', 6, 6]]);
  shuffle(three, 0);
  assert.equal(three.dominate.dawn, 1);
  assert.equal(three.dominate.dusk, 0);
});

test('domination: Dusk is counted after the Dawn action (each side can answer once)', () => {
  const s = custom([
    ...LEADERS, ['x', 'shade_reaver', 6, 2], ['y', 'shade_reaver', 6, 6], ['z', 'shade_reaver', 4, 4],
    ['m', 'dawn_lancer', 0, 0], ['e', 'shade_reaver', 8, 8],
  ]);
  const r = G.applyMove(s, 'm', 0, 1); // Dawn acts: Dusk is checked now
  assert.deepEqual(evs(r, 'dominate'), [{ type: 'dominate', side: 'dusk', count: 1, need: G.PRESETS.classic.dominateRounds }]);
  const r2 = G.applyMove(s, 'e', 8, 7); // round end: Dawn is checked (nothing)
  assert.equal(evs(r2, 'dominate').length, 0);
});

test('the 5-nexus instant win stays', () => {
  const s = custom([
    ...LEADERS, ['a', 'dawn_lancer', 2, 2], ['b', 'dawn_lancer', 2, 6], ['c', 'dawn_lancer', 4, 4],
    ['d', 'dawn_lancer', 6, 2], ['f', 'dawn_lancer', 5, 6], ['e', 'shade_reaver', 8, 8],
  ]);
  G.applyMove(s, 'f', 6, 6);
  assert.equal(s.winner, 'dawn');
  assert.equal(s.winReason, 'nexus');
});

// ───────────── captures, leader kill, quiet, timeout ─────────────

test('captures: counted per kill; both die counts both; spirit counts for the caster', () => {
  const s = custom([...LEADERS, ['a', 'dawn_lancer', 2, 4], ['x', 'shade_reaver', 3, 4], ['y', 'shade_reaver', 5, 5], ['b', 'dawn_lancer', 4, 5]]);
  G.applyMove(s, 'a', 3, 4);
  G.resolveCombat(s, { attackerHp: 10, defenderHp: 0 });
  assert.deepEqual(s.captures, { dawn: 1, dusk: 0 });
  G.applyMove(s, 'y', 4, 5);
  G.resolveCombat(s, { attackerHp: 0, defenderHp: 0 });
  assert.deepEqual(s.captures, { dawn: 2, dusk: 1 });
  const t = custom([...LEADERS, ['x', 'shade_reaver', 3, 4]]);
  assert.ok(G.castSpell(t, 'spirit', { pieceId: 'x' }).ok);
  G.resolveCombat(t, { attackerHp: 5, defenderHp: 0 });
  assert.deepEqual(t.captures, { dawn: 1, dusk: 0 });
});

test('captures win: the capture that reaches winCaptures wins in skirmish only', () => {
  const sk = custom([...LEADERS, ['a', 'dawn_lancer', 2, 4], ['x', 'shade_reaver', 3, 4], ['y', 'shade_reaver', 7, 7]], 'skirmish');
  sk.captures = { dawn: G.PRESETS.skirmish.winCaptures - 2, dusk: 0 };
  const one = G.cloneGame(sk);
  G.applyMove(one, 'a', 3, 4);
  G.resolveCombat(one, { attackerHp: 10, defenderHp: 0 });
  assert.equal(one.winner, null, 'one capture short: no win');
  sk.captures = { dawn: G.PRESETS.skirmish.winCaptures - 1, dusk: 0 };
  G.applyMove(sk, 'a', 3, 4);
  G.resolveCombat(sk, { attackerHp: 10, defenderHp: 0 });
  assert.equal(sk.winner, 'dawn');
  assert.equal(sk.winReason, 'captures');
  const cl = custom([...LEADERS, ['a', 'dawn_lancer', 2, 4], ['x', 'shade_reaver', 3, 4], ['y', 'shade_reaver', 7, 7]]);
  cl.captures = { dawn: 3, dusk: 0 };
  G.applyMove(cl, 'a', 3, 4);
  G.resolveCombat(cl, { attackerHp: 10, defenderHp: 0 });
  assert.equal(cl.winner, null);
});

test('leader kill wins only in skirmish; both leaders dead is a draw', () => {
  const mkLeader = (preset) => custom([
    ['dL', 'sun_regent', 3, 4], ['kL', 'void_sovereign', 4, 4], ['a', 'dawn_lancer', 0, 0], ['x', 'shade_reaver', 8, 8],
  ], preset);
  const sk = mkLeader('skirmish');
  G.applyMove(sk, 'dL', 4, 4);
  G.resolveCombat(sk, { attackerHp: 20, defenderHp: 0 });
  assert.equal(sk.winner, 'dawn');
  assert.equal(sk.winReason, 'leader');
  const cl = mkLeader('classic');
  G.applyMove(cl, 'dL', 4, 4);
  G.resolveCombat(cl, { attackerHp: 20, defenderHp: 0 });
  assert.equal(cl.winner, null);
  const both = mkLeader('skirmish');
  G.applyMove(both, 'dL', 4, 4);
  G.resolveCombat(both, { attackerHp: 0, defenderHp: 0 });
  assert.equal(both.winner, 'draw');
  assert.equal(both.winReason, 'leader');
});

test('leader kill rules: the Spirit spell cannot target a leader', () => {
  const sk = custom([...LEADERS, ['x', 'shade_reaver', 3, 4]], 'skirmish');
  const ids = G.spellTargets(sk, 'spirit').map((t) => t.pieceId);
  assert.deepEqual(ids, ['x']);
  const cl = custom([...LEADERS, ['x', 'shade_reaver', 3, 4]]);
  assert.deepEqual(G.spellTargets(cl, 'spirit').map((t) => t.pieceId).sort(), ['kL', 'x']);
});

test('quiet draw: skirmish uses 8 rounds', () => {
  const s = custom([...LEADERS, ['m', 'dawn_lancer', 0, 0], ['e', 'shade_reaver', 8, 8]], 'skirmish');
  for (let i = 0; i < 7; i++) shuffle(s, i);
  assert.equal(s.winner, null);
  shuffle(s, 7);
  assert.equal(s.winner, 'draw');
  assert.equal(s.winReason, 'quiet');
});

test('timeout: after round 24 the winner is decided by captures, then nexus, then HP share', () => {
  const at24 = (extra, captures) => {
    const s = custom([...LEADERS, ['m', 'dawn_lancer', 0, 0], ['e', 'shade_reaver', 8, 8], ...extra], 'skirmish',
      { round: 24, captures: { ...captures } });
    return s;
  };
  const end = (s) => {
    G.applyMove(s, 'm', 0, 1);
    const r = G.applyMove(s, 'e', 8, 7);
    return r;
  };
  // captures first (Dusk has fewer nexus squares but more captures)
  let s = at24([['n', 'dawn_lancer', 2, 2]], { dawn: 1, dusk: 2 });
  let r = end(s);
  assert.equal(s.winner, 'dusk');
  assert.equal(s.winReason, 'timeout');
  assert.ok(r.events.some((e) => e.type === 'win' && e.reason === 'timeout'));
  // equal captures: nexus count
  s = at24([['n', 'dawn_lancer', 2, 2]], { dawn: 1, dusk: 1 });
  end(s);
  assert.equal(s.winner, 'dawn');
  // equal captures and nexus: HP share
  s = at24([], { dawn: 0, dusk: 0 });
  s.pieces.e.hp = 10;
  end(s);
  assert.equal(s.winner, 'dawn');
  // all equal: draw
  s = at24([], { dawn: 0, dusk: 0 });
  end(s);
  assert.equal(s.winner, 'draw');
  assert.equal(s.winReason, 'timeout');
  // not before the limit
  s = at24([], { dawn: 0, dusk: 0 });
  s.round = 23;
  end(s);
  assert.equal(s.winner, null);
});

// ───────────── support ─────────────

test('supportAt: counts living, free neighbours; diagonals; cap 2; mover excluded', () => {
  const s = custom([...LEADERS, ['x', 'shade_reaver', 4, 4]]);
  assert.equal(G.supportAt(s, 'dawn', 4, 4), 0);
  s.pieces.a = { id: 'a', type: 'dawn_lancer', side: 'dawn', col: 3, row: 3, hp: 62, alive: true, bound: false, hpLoss: 0 };
  s.board[3][3] = 'a'; // diagonal
  assert.equal(G.supportAt(s, 'dawn', 4, 4), 1);
  assert.equal(G.supportAt(s, 'dawn', 4, 4, 'a'), 0, 'the mover does not support itself');
  s.pieces.b = { id: 'b', type: 'dawn_lancer', side: 'dawn', col: 5, row: 4, hp: 62, alive: true, bound: false, hpLoss: 0 };
  s.board[4][5] = 'b';
  s.pieces.c = { id: 'c', type: 'dawn_lancer', side: 'dawn', col: 4, row: 5, hp: 62, alive: true, bound: false, hpLoss: 0 };
  s.board[5][4] = 'c';
  assert.equal(G.supportAt(s, 'dawn', 4, 4), G.SUPPORT_MAX);
  assert.equal(G.SUPPORT_MAX, 2);
  s.pieces.b.bound = true;
  s.pieces.c.bound = true;
  assert.equal(G.supportAt(s, 'dawn', 4, 4), 1, 'bound pieces do not support');
  assert.equal(G.supportAt(s, 'dusk', 4, 4, 'x'), 0);
  assert.equal(G.supportAt(s, 'dawn', 0, 0), 0, 'edge squares work');
});

test('CombatSetup carries support for both fighters (attack and spirit)', () => {
  const s = custom([...LEADERS, ['a', 'dawn_lancer', 2, 4], ['b', 'dawn_lancer', 2, 3], ['x', 'shade_reaver', 3, 4], ['y', 'shade_reaver', 4, 5]]);
  const r = G.applyMove(s, 'a', 3, 4);
  assert.equal(r.combat.attacker.support, 1, 'b is next to the target; the attacker itself does not count');
  assert.equal(r.combat.defender.support, 1, 'y is diagonal to the target');
  assert.deepEqual(s.pendingCombat.attacker.support, 1);
  const t = custom([...LEADERS, ['b', 'dawn_lancer', 2, 3], ['x', 'shade_reaver', 3, 4], ['y', 'shade_reaver', 4, 5]]);
  const sp = G.castSpell(t, 'spirit', { pieceId: 'x' });
  assert.equal(sp.combat.attacker.support, 0);
  assert.equal(sp.combat.defender.support, 1);
});

// ───────────── AI ─────────────

// Recorded from the base version BEFORE the support arguments were added.
const ESTIMATE_FIXTURE = [
  ['dawn_lancer', 62, 'shade_reaver', 58, 0, 0.4428055131562484],
  ['dawn_lancer', 62, 'shade_reaver', 58, 0.5, 0.6064988592581029],
  ['dawn_lancer', 62, 'shade_reaver', 58, 1, 0.7505951471924198],
  ['shade_reaver', 40, 'dawn_lancer', 62, 0, 0.3873333225890287],
  ['shade_reaver', 40, 'dawn_lancer', 62, 0.5, 0.2226899768989444],
  ['shade_reaver', 40, 'dawn_lancer', 62, 1, 0.10822304359912188],
  ['crystal_colossus', 150, 'hex_slinger', 20, 0, 0.7273796996203129],
  ['crystal_colossus', 150, 'hex_slinger', 20, 0.5, 0.8880065393949431],
  ['crystal_colossus', 150, 'hex_slinger', 20, 1, 0.9709201534600675],
  ['lumen_sentry', 54, 'obsidian_brute', 155, 0, 0.2663726156132855],
  ['lumen_sentry', 54, 'obsidian_brute', 155, 0.5, 0.40592871677477604],
  ['lumen_sentry', 54, 'obsidian_brute', 155, 1, 0.5605505405908835],
  ['starhawk', 70, 'night_wyrm', 90, 0, 0.11966432356225835],
  ['starhawk', 70, 'night_wyrm', 90, 0.5, 0.20185075257113638],
  ['starhawk', 70, 'night_wyrm', 90, 1, 0.3237254479161442],
  ['night_wyrm', 60, 'starhawk', 70, 0, 0.7767620802122198],
  ['night_wyrm', 60, 'starhawk', 70, 0.5, 0.6183955719443628],
  ['night_wyrm', 60, 'starhawk', 70, 1, 0.40904881535989757],
  ['aurora_seraph', 80, 'dread_moth', 70, 0, 0.3840115245557244],
  ['aurora_seraph', 80, 'dread_moth', 70, 0.5, 0.5710394596144494],
  ['aurora_seraph', 80, 'dread_moth', 70, 1, 0.7399187682820207],
  ['prism_adept', 55, 'bone_siren', 60, 0, 0.3149933200515184],
  ['prism_adept', 55, 'bone_siren', 60, 0.5, 0.47292742587636505],
  ['prism_adept', 55, 'bone_siren', 60, 1, 0.6317741090873358],
  ['sun_regent', 100, 'void_sovereign', 100, 0, 0.5039974135018014],
  ['sun_regent', 100, 'void_sovereign', 100, 0.5, 0.6639636159627302],
  ['sun_regent', 100, 'void_sovereign', 100, 1, 0.7934791406808944],
  ['dawn_lancer', 62, 'veil_mimic', 70, 0, 0.3672811883629251],
  ['dawn_lancer', 62, 'veil_mimic', 70, 0.5, 0.5305254083069197],
  ['dawn_lancer', 62, 'veil_mimic', 70, 1, 0.6892383463907418],
  ['veil_mimic', 70, 'crystal_colossus', 150, 0, 0.6336194526275575],
  ['veil_mimic', 70, 'crystal_colossus', 150, 0.5, 0.46947459169308037],
  ['veil_mimic', 70, 'crystal_colossus', 150, 1, 0.3074208888522442],
  ['dawn_spirit', 75, 'shade_reaver', 58, 0, 0.10653869725085671],
  ['dawn_spirit', 75, 'shade_reaver', 58, 0.5, 0.18841922117348828],
  ['dawn_spirit', 75, 'shade_reaver', 58, 1, 0.31254361177075785],
];

test('estimateCombat: the 5-argument results are bit-identical to the base version', () => {
  for (const [a, ha, d, hd, L, p] of ESTIMATE_FIXTURE) {
    assert.equal(estimateCombat(a, ha, d, hd, L), p, `${a} vs ${d} L=${L}`);
    assert.equal(estimateCombat(a, ha, d, hd, L, 0, 0), p, `${a} vs ${d} L=${L} (support 0)`);
  }
});

test('estimateCombat: support raises the chance of its side', () => {
  const base = estimateCombat('dawn_lancer', 62, 'shade_reaver', 58, 0.5);
  const a1 = estimateCombat('dawn_lancer', 62, 'shade_reaver', 58, 0.5, 1, 0);
  const a2 = estimateCombat('dawn_lancer', 62, 'shade_reaver', 58, 0.5, 2, 0);
  const d2 = estimateCombat('dawn_lancer', 62, 'shade_reaver', 58, 0.5, 0, 2);
  assert.ok(a1 > base && a2 > a1, `${base} ${a1} ${a2}`);
  assert.ok(d2 < base);
  assert.ok(a2 - base < 0.2, 'support is a nudge, not a sure win');
});

test('AI makes a poor attack only to break a nexus domination', () => {
  // A hurt Lumen Sentry can attack a full Obsidian Brute on the center nexus (poor odds).
  const position = (duskHoldsThree) => custom([
    ...LEADERS, ['x', 'shade_reaver', 6, 2], ['z', 'obsidian_brute', 4, 4],
    ...(duskHoldsThree ? [['y', 'shade_reaver', 6, 6]] : []),
    ['a', 'lumen_sentry', 2, 4, 30], ['b', 'dawn_lancer', 1, 1],
  ]);
  const hitsCenter = (a) => a.kind === 'move' && a.pieceId === 'a' && a.col === 4 && a.row === 4;
  for (const level of ['normal', 'hard']) {
    seedAI(5);
    assert.ok(hitsCenter(chooseAction(position(true), 'dawn', level)), `${level}: must break 3 vs 0`);
    seedAI(5);
    assert.ok(!hitsCenter(chooseAction(position(false), 'dawn', level)), `${level}: no reason to attack`);
  }
});

test('AI in skirmish takes its hurt leader out of reach of an enemy flyer', () => {
  for (const seed of [1, 2, 3]) {
    const s = custom([
      ['dL', 'sun_regent', 3, 3, 40], ['kL', 'void_sovereign', 8, 8], ['w', 'night_wyrm', 7, 3], ['x', 'shade_reaver', 8, 0],
      ['a', 'dawn_lancer', 1, 1], ['b', 'starhawk', 1, 6], ['c', 'dawn_lancer', 0, 4],
    ], 'skirmish');
    seedAI(seed);
    const a = chooseAction(s, 'dawn', 'normal');
    const t = G.cloneGame(s);
    assert.ok(G.applyAction(t, a).ok);
    const l = t.pieces.dL;
    const reach = l.alive && G.potentialMoves(t, 'w').some((m) => m.col === l.col && m.row === l.row);
    assert.ok(!reach, `seed ${seed}: leader left in reach after ${JSON.stringify(a)}`);
  }
});

// ───────────── small pace sweeps ─────────────

test('pace sweep: skirmish games (8 seeds, fast resolver) all end by round 25', () => {
  for (let seed = 1; seed <= 8; seed++) {
    const g = playGame(seed, { preset: 'skirmish', fast: true });
    assert.ok(g.winner === 'dawn' || g.winner === 'dusk' || g.winner === 'draw', `seed ${seed}: ${g.winner}`);
    assert.ok(g.rounds <= 25, `seed ${seed}: round ${g.rounds}`);
  }
});

// Real arena (the fights a player sees). Guards the skirmish pace against a return to a
// short flyer rush (11 turns, 6 fights, mostly captures before the change).
test('pace sweep: skirmish with the real arena (16 seeds) is not a short rush and has mixed endings', () => {
  const games = [];
  for (let seed = 1; seed <= 16; seed++) games.push(playGame(seed, { preset: 'skirmish' }));
  const S = summarize(games);
  assert.ok(S.rounds.max <= 25, `max round ${S.rounds.max}`);
  assert.ok(S.turns.median >= 16, `median turns ${S.turns.median}`);
  assert.ok(S.combats.median >= 7, `median combats ${S.combats.median}`);
  assert.ok(S.drawShare <= 0.1, `draws ${S.drawShare}`);
  const kinds = ['captures', 'leader', 'domination'].filter((k) => S.reasons[k]);
  assert.equal(kinds.length, 3, `endings ${JSON.stringify(S.reasons)}`);
  assert.ok((S.reasons.captures || 0) <= 0.6 * S.games, `captures endings ${S.reasons.captures}`);
});

test('pace sweep: classic games (4 seeds, fast resolver) end within 900 actions', () => {
  for (let seed = 1; seed <= 4; seed++) {
    const g = playGame(seed, { preset: 'classic', fast: true, maxTurns: 900 });
    assert.notEqual(g.winner, 'none', `seed ${seed} did not end`);
    assert.ok(g.turns < 900);
  }
});

test('nexus squares used by the domination tests are real nexus squares', () => {
  for (const sq of [[2, 2], [2, 6], [4, 4], [6, 2], [6, 6]]) assert.ok(NEXUS.some(([c, r]) => c === sq[0] && r === sq[1]));
});
