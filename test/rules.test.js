import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/rules/game.js';
import { UNITS, SPIRITS } from '../src/data/units.js';
import { NEXUS, tideLuminance } from '../src/data/board.js';

const mk = () => G.createGame({ seed: 7 });

// Empty board with chosen pieces. spec: [id, type, col, row, hp?]
function custom(spec, opts = {}) {
  const s = mk();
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

test('start position', () => {
  const s = mk();
  assert.equal(G.piecesOf(s, 'dawn').length, 16);
  assert.equal(G.piecesOf(s, 'dusk').length, 16);
  assert.equal(G.pieceAt(s, 0, 4).type, 'sun_regent');
  assert.equal(G.pieceAt(s, 8, 4).type, 'void_sovereign');
  assert.equal(G.pieceAt(s, 1, 1).type, 'dawn_lancer');
  assert.equal(G.pieceAt(s, 7, 3).type, 'bone_siren');
  assert.equal(s.turn, 'dawn');
  assert.equal(s.tidePhase, 2);
  assert.equal(G.pieceAt(s, 4, 4), null);
});

test('luminance of squares and tide math', () => {
  const s = mk();
  assert.equal(G.luminanceAt(s, 1, 4), 1); // sun wedge
  assert.equal(G.luminanceAt(s, 7, 4), 0); // moon wedge
  assert.equal(G.luminanceAt(s, 3, 1), 1); // top wedge, even sum = sun
  assert.equal(G.luminanceAt(s, 4, 1), 0); // top wedge, odd sum = moon
  assert.ok(Math.abs(G.luminanceAt(s, 4, 4) - 0.5) < 1e-9); // tide phase 2
  s.tidePhase = 4;
  assert.ok(Math.abs(G.luminanceAt(s, 2, 2) - 1) < 1e-9);
  s.tidePhase = 0;
  assert.ok(Math.abs(G.luminanceAt(s, 6, 2)) < 1e-9);
  assert.ok(Math.abs(tideLuminance(6)) - 0.5 < 1e-9);
});

test('ground moves: orthogonal, blocked by pieces, attack on last square', () => {
  const s = L([['a', 'dawn_lancer', 3, 3], ['b', 'dawn_lancer', 4, 3], ['e', 'shade_reaver', 3, 5]]);
  const m = G.legalMoves(s, 'a');
  const has = (c, r) => m.find((x) => x.col === c && x.row === r);
  assert.ok(has(3, 2) && has(3, 4));
  assert.ok(!has(4, 3), 'no move onto a friend');
  assert.ok(!has(4, 4) || has(4, 4).path.length === 3, 'diagonal square needs 2 steps');
  assert.ok(has(3, 5).attack, 'enemy square is an attack');
  assert.ok(!has(3, 6), 'cannot pass through enemy');
  assert.ok(!has(5, 3), 'cannot pass through friend');
  assert.deepEqual(has(3, 4).path, [[3, 3], [3, 4]]);
  assert.ok(m.every((x) => Math.abs(x.col - 3) + Math.abs(x.row - 3) <= 3));
});

test('flyers ignore blockers and use Chebyshev distance', () => {
  const s = L([['h', 'starhawk', 3, 3], ['b', 'dawn_lancer', 4, 3], ['e', 'shade_reaver', 8, 3]]);
  const m = G.legalMoves(s, 'h');
  const has = (c, r) => m.find((x) => x.col === c && x.row === r);
  assert.ok(has(5, 3), 'jumps over friend');
  assert.ok(has(8, 3).attack);
  assert.ok(has(8, 8), 'chebyshev 5');
  assert.ok(!has(4, 3), 'not onto friend');
  assert.ok(!has(3, 3));
  assert.deepEqual(has(8, 8).path, [[3, 3], [8, 8]]);
});

test('turn passes after a move; wrong side is refused', () => {
  const s = mk();
  assert.equal(G.applyMove(s, 'dusk0', 8, 0).ok, false);
  const id = G.pieceAt(s, 1, 1).id;
  const r = G.applyMove(s, id, 2, 1);
  assert.ok(r.ok);
  assert.equal(r.combat, null);
  assert.equal(s.turn, 'dusk');
  assert.equal(r.events[0].type, 'move');
  assert.equal(G.applyMove(s, id, 3, 1).ok, false);
});

test('combat setup and bonus math', () => {
  // Dawn lancer attacks dusk reaver on a sun square: dawn +, dusk -.
  const s = L([['a', 'dawn_lancer', 2, 4], ['e', 'shade_reaver', 3, 4, 40]]);
  const r = G.applyMove(s, 'a', 3, 4);
  assert.ok(r.combat && s.pendingCombat);
  const c = r.combat;
  assert.equal(c.luminance, 1);
  assert.equal(c.attacker.bonus, Math.round(0.3 * 62 * 0.5));
  assert.equal(c.defender.bonus, Math.round(0.3 * 58 * -0.5));
  assert.equal(c.attacker.hp, 62 + c.attacker.bonus);
  assert.equal(c.attacker.hpMax, 62 + c.attacker.bonus);
  assert.equal(c.defender.hp, 40 + c.defender.bonus);
  assert.equal(c.isSpirit, false);
  assert.deepEqual(G.combatHpFor(s, 'e', 3, 4), { hp: c.defender.hp, hpMax: c.defender.hpMax, bonus: c.defender.bonus });
  assert.equal(s.turn, 'dawn', 'turn waits for the combat');
  assert.deepEqual(G.legalSpells(s), []);
  assert.equal(G.applyMove(s, 'a', 2, 5).ok, false);
});

test('resolveCombat: attacker wins, carry-over HP and square', () => {
  const s = L([['a', 'dawn_lancer', 2, 4], ['e', 'shade_reaver', 3, 4]]);
  const c = G.applyMove(s, 'a', 3, 4).combat;
  const r = G.resolveCombat(s, { attackerHp: 30, defenderHp: 0 });
  assert.ok(r.ok);
  assert.equal(s.pieces.e.alive, false);
  assert.equal(s.pieces.a.col, 3);
  assert.equal(s.board[4][3], 'a');
  assert.equal(s.board[4][2], null);
  assert.equal(s.pieces.a.hp, 30 - c.attacker.bonus);
  assert.ok(r.events.some((e) => e.type === 'death' && e.pieceId === 'e'));
  assert.equal(s.turn, 'dusk');
  assert.equal(s.pendingCombat, null);
});

test('resolveCombat: defender wins; HP is clamped to 1..base', () => {
  const s = L([['a', 'dawn_lancer', 2, 4], ['e', 'shade_reaver', 3, 4]]);
  G.applyMove(s, 'a', 3, 4);
  G.resolveCombat(s, { attackerHp: 0, defenderHp: 1 });
  assert.equal(s.pieces.a.alive, false);
  assert.equal(s.board[4][2], null);
  assert.equal(s.board[4][3], 'e');
  assert.ok(s.pieces.e.hp >= 1 && s.pieces.e.hp <= 58);
  // survivor with big bonus cannot exceed base HP
  const s2 = L([['a', 'dawn_lancer', 2, 4], ['e', 'shade_reaver', 3, 4]]);
  G.applyMove(s2, 'a', 3, 4);
  G.resolveCombat(s2, { attackerHp: 999, defenderHp: 0 });
  assert.equal(s2.pieces.a.hp, 62);
});

test('resolveCombat: both die', () => {
  const s = L([['a', 'dawn_lancer', 2, 4], ['e', 'shade_reaver', 3, 4]]);
  G.applyMove(s, 'a', 3, 4);
  G.resolveCombat(s, { attackerHp: 0, defenderHp: 0 });
  assert.equal(s.pieces.a.alive, false);
  assert.equal(s.pieces.e.alive, false);
  assert.equal(s.board[4][3], null);
  assert.equal(s.board[4][2], null);
});

test('resolveCombat without pending combat fails', () => {
  assert.equal(G.resolveCombat(mk(), { attackerHp: 1, defenderHp: 0 }).ok, false);
});

test('round end: tide advances, regen', () => {
  const s = L([['a', 'dawn_lancer', 2, 3, 20], ['n', 'dawn_lancer', 2, 2, 20], ['e', 'shade_reaver', 6, 5]]);
  G.applyMove(s, 'a', 2, 4); // dawn
  assert.equal(s.tidePhase, 2);
  assert.equal(s.round, 1);
  G.applyMove(s, 'kL', 8, 5); // dusk ends the round
  assert.equal(s.round, 2);
  assert.equal(s.tidePhase, 3);
  assert.equal(s.pieces.a.hp, 20 + Math.round(62 * 0.04));
  assert.equal(s.pieces.n.hp, 20 + Math.round(62 * 0.12), 'nexus heals 12%');
  s.tidePhase = 7;
  G.applyMove(s, 'a', 2, 5);
  G.applyMove(s, 'kL', 8, 4);
  assert.equal(s.tidePhase, 0);
});

test('regen never exceeds base HP', () => {
  const s = L([['a', 'dawn_lancer', 2, 3, 61]]);
  G.applyMove(s, 'a', 2, 4);
  G.applyMove(s, 'kL', 8, 5);
  assert.equal(s.pieces.a.hp, 62);
});

// ───────────── spells ─────────────

test('blink: moves friend to empty square, once per game', () => {
  const s = L([['a', 'dawn_lancer', 2, 3], ['e', 'shade_reaver', 6, 5]]);
  assert.ok(G.legalSpells(s).includes('blink'));
  assert.ok(G.spellTargets(s, 'blink', {}).some((t) => t.pieceId === 'a'));
  assert.ok(!G.spellTargets(s, 'blink', {}).some((t) => t.pieceId === 'e'));
  const sq = G.spellTargets(s, 'blink', { pieceId: 'a' });
  assert.ok(sq.every((q) => !G.pieceAt(s, q.col, q.row)));
  assert.equal(G.castSpell(s, 'blink', { pieceId: 'a', col: 8, row: 8 }).ok, true);
  assert.equal(s.pieces.a.col, 8);
  assert.equal(s.board[3][2], null);
  assert.equal(s.turn, 'dusk');
  G.applyMove(s, 'e', 6, 4);
  assert.ok(!G.legalSpells(s).includes('blink'));
  assert.equal(G.castSpell(s, 'blink', { pieceId: 'a', col: 7, row: 7 }).ok, false);
});

test('blink: bound piece, occupied target, enemy piece are refused', () => {
  const s = L([['a', 'dawn_lancer', 2, 3], ['b', 'dawn_lancer', 3, 3]]);
  s.pieces.a.bound = true;
  assert.equal(G.castSpell(s, 'blink', { pieceId: 'a', col: 5, row: 5 }).ok, false);
  assert.equal(G.castSpell(s, 'blink', { pieceId: 'b', col: 2, row: 3 }).ok, false);
  assert.equal(G.castSpell(s, 'blink', { pieceId: 'kL', col: 5, row: 5 }).ok, false);
  assert.equal(s.turn, 'dawn');
  assert.deepEqual(s.spellsUsed.dawn, []);
});

test('mend restores full HP; only hurt pieces are targets', () => {
  const s = L([['a', 'dawn_lancer', 2, 3, 10], ['b', 'dawn_lancer', 3, 3]]);
  assert.deepEqual(G.spellTargets(s, 'mend', {}), [{ pieceId: 'a' }, { pieceId: 'dL' }].filter((t) => s.pieces[t.pieceId].hp < UNITS[s.pieces[t.pieceId].type].hp));
  assert.ok(G.castSpell(s, 'mend', { pieceId: 'a' }).ok);
  assert.equal(s.pieces.a.hp, 62);
});

test('bind: piece stays bound (no turn counter)', () => {
  const s = L([['a', 'dawn_lancer', 2, 3], ['e', 'shade_reaver', 6, 5]]);
  assert.ok(G.castSpell(s, 'bind', { pieceId: 'e' }).ok);
  assert.equal(s.pieces.e.bound, true);
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(G.legalMoves(s, 'e'), [], `turn ${i}`);
    G.applyMove(s, 'kL', 8, 5 - (i % 2));
    G.applyMove(s, 'a', 2, 3 + ((i + 1) % 2));
  }
  assert.equal(s.pieces.e.bound, true);
});

test('tideturn shifts phase by 4', () => {
  const s = L();
  G.castSpell(s, 'tideturn', {});
  assert.equal(s.tidePhase, 6);
  const s2 = L([], { tidePhase: 5 });
  G.castSpell(s2, 'tideturn', {});
  assert.equal(s2.tidePhase, 1);
});

test('transpose swaps two pieces, never leaders', () => {
  const s = L([['a', 'dawn_lancer', 2, 3], ['e', 'shade_reaver', 6, 5]]);
  assert.equal(G.castSpell(s, 'transpose', { pieceA: 'dL', pieceB: 'e' }).ok, false);
  assert.ok(G.castSpell(s, 'transpose', { pieceA: 'a', pieceB: 'e' }).ok);
  assert.deepEqual([s.pieces.a.col, s.pieces.a.row], [6, 5]);
  assert.deepEqual([s.pieces.e.col, s.pieces.e.row], [2, 3]);
  assert.equal(s.board[5][6], 'a');
  assert.equal(s.board[3][2], 'e');
});

test('rekindle: dead piece returns next to leader with 60% HP', () => {
  const s = L([['a', 'dawn_lancer', 2, 3]]);
  s.pieces.dead = { id: 'dead', type: 'crystal_colossus', side: 'dawn', col: -1, row: -1, hp: 0, alive: false, bound: false, hpLoss: 0 };
  assert.deepEqual(G.spellTargets(s, 'rekindle', {}), [{ pieceId: 'dead' }]);
  const sq = G.spellTargets(s, 'rekindle', { pieceId: 'dead' });
  assert.ok(sq.length && sq.every((q) => Math.max(Math.abs(q.col - 0), Math.abs(q.row - 4)) === 1));
  assert.equal(G.castSpell(s, 'rekindle', { pieceId: 'dead', col: 5, row: 5 }).ok, false);
  assert.ok(G.castSpell(s, 'rekindle', { pieceId: 'dead', col: 1, row: 4 }).ok);
  assert.equal(s.pieces.dead.alive, true);
  assert.equal(s.pieces.dead.hp, 90);
  assert.equal(s.board[4][1], 'dead');
});

test('rekindle needs a dead non-leader piece', () => {
  const s = L();
  assert.ok(!G.legalSpells(s).includes('rekindle'));
  s.pieces.dL.alive = false;
  assert.deepEqual(G.legalSpells(s), []);
});

test('spirit: combat with no placed attacker; spirit win kills target', () => {
  const s = L([['e', 'shade_reaver', 6, 5, 30]]);
  const r = G.castSpell(s, 'spirit', { pieceId: 'e' });
  assert.ok(r.ok && r.combat && r.combat.isSpirit);
  assert.equal(r.combat.attacker.pieceId, null);
  assert.ok(SPIRITS.includes(r.combat.attacker.type));
  assert.equal(r.combat.attacker.side, 'dawn');
  assert.equal(r.combat.defender.pieceId, 'e');
  assert.equal(s.turn, 'dawn');
  const before = Object.keys(s.pieces).length;
  G.resolveCombat(s, { attackerHp: 20, defenderHp: 0 });
  assert.equal(s.pieces.e.alive, false);
  assert.equal(Object.keys(s.pieces).length, before, 'spirit never placed');
  assert.equal(s.board.flat().filter(Boolean).length, 2);
  assert.equal(s.turn, 'dusk');
});

test('spirit: enemy survives with carry-over HP', () => {
  const s = L([['e', 'shade_reaver', 6, 5]]);
  const c = G.castSpell(s, 'spirit', { pieceId: 'e' }).combat;
  G.resolveCombat(s, { attackerHp: 0, defenderHp: c.defender.hp - 10 });
  assert.equal(s.pieces.e.alive, true);
  assert.equal(s.pieces.e.hp, c.defender.hp - 10 - c.defender.bonus);
});

test('nexus immunity: pieces on a nexus cannot be targeted', () => {
  const s = L([['n', 'shade_reaver', 4, 4, 10], ['m', 'dawn_lancer', 2, 2, 10], ['x', 'shade_reaver', 6, 5]]);
  const ids = (sp) => G.spellTargets(s, sp, {}).map((t) => t.pieceId ?? t.pieceA);
  assert.ok(!ids('bind').includes('n'));
  assert.ok(!ids('spirit').includes('n'));
  assert.ok(!ids('mend').includes('m'));
  assert.ok(!ids('blink').includes('m'));
  assert.ok(!ids('transpose').includes('n'));
  assert.equal(G.castSpell(s, 'bind', { pieceId: 'n' }).ok, false);
  assert.ok(ids('bind').includes('x'));
});

test('dead leader cannot cast', () => {
  const s = L([['a', 'dawn_lancer', 2, 3, 5]]);
  s.pieces.dL.alive = false;
  s.board[4][0] = null;
  assert.deepEqual(G.legalSpells(s), []);
  assert.equal(G.castSpell(s, 'tideturn', {}).ok, false);
});

test('each spell once per side; the other side has its own', () => {
  const s = L([['e', 'shade_reaver', 6, 5], ['a', 'dawn_lancer', 2, 3]]);
  G.castSpell(s, 'tideturn', {});
  assert.ok(G.legalSpells(s).includes('tideturn'), 'dusk can still cast it');
  G.castSpell(s, 'tideturn', {});
  assert.ok(!G.legalSpells(s).includes('tideturn'));
});

// ───────────── win conditions ─────────────

test('win: five nexus squares', () => {
  const s = L([
    ['n1', 'dawn_lancer', 4, 4], ['n2', 'dawn_lancer', 2, 2], ['n3', 'dawn_lancer', 6, 2],
    ['n4', 'dawn_lancer', 2, 6], ['m', 'dawn_lancer', 6, 5], ['e', 'shade_reaver', 8, 8],
  ]);
  assert.equal(G.nexusControl(s).dawn, 4);
  const r = G.applyMove(s, 'm', 6, 6);
  assert.equal(s.winner, 'dawn');
  assert.ok(r.events.some((e) => e.type === 'win' && e.side === 'dawn'));
  assert.equal(G.applyMove(s, 'kL', 8, 5).ok, false);
});

test('win: blink onto the last nexus', () => {
  const s = L([
    ['n1', 'dawn_lancer', 4, 4], ['n2', 'dawn_lancer', 2, 2], ['n3', 'dawn_lancer', 6, 2],
    ['n4', 'dawn_lancer', 2, 6], ['m', 'dawn_lancer', 1, 1],
  ]);
  G.castSpell(s, 'blink', { pieceId: 'm', col: 6, row: 6 });
  assert.equal(s.winner, 'dawn');
});

test('win: elimination via combat', () => {
  const s = L([['a', 'dawn_lancer', 2, 4]]);
  s.pieces.kL.hp = 5;
  s.pieces.kL.col = 3; s.pieces.kL.row = 4;
  s.board[4][8] = null; s.board[4][3] = 'kL';
  G.applyMove(s, 'a', 3, 4);
  G.resolveCombat(s, { attackerHp: 10, defenderHp: 0 });
  assert.equal(s.winner, 'dawn');
});

test('win: both sides eliminated is a draw', () => {
  const s = custom([['a', 'dawn_lancer', 2, 4], ['e', 'shade_reaver', 3, 4]]);
  G.applyMove(s, 'a', 3, 4);
  G.resolveCombat(s, { attackerHp: 0, defenderHp: 0 });
  assert.equal(s.winner, 'draw');
});

test('draw: quiet rounds (classic preset)', () => {
  // Design change: stalemates are shorter (G.PRESETS.classic.quiet rounds).
  const Q = G.PRESETS.classic.quiet;
  const s = L([['a', 'dawn_lancer', 1, 1], ['e', 'shade_reaver', 7, 7]]);
  for (let i = 0; i < Q - 1; i++) {
    G.applyMove(s, 'a', 1, i % 2 ? 1 : 2);
    G.applyMove(s, 'e', 7, i % 2 ? 7 : 6);
  }
  assert.equal(s.winner, null);
  assert.equal(s.quietRounds, Q - 1);
  G.applyMove(s, 'a', 1, 1);
  G.applyMove(s, 'e', 7, 7);
  assert.equal(s.winner, 'draw');
});

test('a combat resets the quiet counter', () => {
  const s = L([['a', 'dawn_lancer', 2, 4], ['e', 'shade_reaver', 3, 4], ['f', 'shade_reaver', 7, 7]]);
  s.quietRounds = 20;
  G.applyMove(s, 'a', 3, 4);
  G.resolveCombat(s, { attackerHp: 10, defenderHp: 0 });
  G.applyMove(s, 'f', 7, 6);
  assert.equal(s.quietRounds, 0);
});

// ───────────── state hygiene ─────────────

test('cloneGame is independent', () => {
  const s = mk();
  const c = G.cloneGame(s);
  assert.deepEqual(c, s);
  G.applyMove(c, 'dawn0', 0, 0).ok;
  G.applyMove(c, G.pieceAt(c, 1, 1).id, 2, 1);
  c.pieces.dusk0.hp = 1;
  c.spellsUsed.dawn.push('x');
  assert.equal(s.turn, 'dawn');
  assert.equal(s.pieces.dusk0.hp, UNITS.hex_slinger.hp);
  assert.equal(s.board[1][2], null);
  assert.deepEqual(s.spellsUsed.dawn, []);
});

test('JSON round trip keeps the game playable', () => {
  const s = mk();
  G.applyMove(s, G.pieceAt(s, 1, 1).id, 2, 1);
  const t = JSON.parse(JSON.stringify(s));
  assert.deepEqual(t, s);
  assert.ok(G.applyMove(t, G.pieceAt(t, 7, 1).id, 6, 1).ok);
});

test('createGame is deterministic for a seed; PRNG lives in the state', () => {
  assert.deepEqual(G.createGame({ seed: 5 }), G.createGame({ seed: 5 }));
  const a = G.createGame({ seed: 5 });
  const b = G.createGame({ seed: 5 });
  assert.equal(G.random(a), G.random(b));
  assert.notEqual(a.seed, 5);
});

test('replaying the same action list gives identical JSON state', () => {
  const play = (actions) => {
    const s = G.createGame({ seed: 42 });
    for (const a of actions) assert.ok(G.applyAction(s, a).ok, JSON.stringify(a));
    return s;
  };
  // Record a game with simple scripted actions (fights use fixed arena results).
  const rec = G.createGame({ seed: 42 });
  const pick = { seed: 99 };
  const actions = [];
  const step = (a) => { actions.push(a); assert.ok(G.applyAction(rec, a).ok); };
  for (let i = 0; i < 30 && !rec.winner; i++) {
    if (rec.pendingCombat) { step({ kind: 'combat', attackerHp: i % 2 ? 0 : 20, defenderHp: i % 2 ? 15 : 0 }); continue; }
    const all = G.allActions(rec);
    step(all[Math.floor(G.random(pick) * all.length)]); // separate PRNG: do not touch rec.seed
  }
  assert.ok(actions.length > 10);
  const a = JSON.stringify(play(JSON.parse(JSON.stringify(actions))));
  const b = JSON.stringify(play(JSON.parse(JSON.stringify(actions))));
  assert.equal(a, b);
  assert.equal(a, JSON.stringify(rec));
});

test('allActions enumerates moves and spell args, all legal', () => {
  const s = mk();
  const all = G.allActions(s);
  assert.ok(all.some((a) => a.kind === 'move'));
  assert.ok(all.some((a) => a.kind === 'spell' && a.spell === 'tideturn'));
  for (const a of all.slice(0, 400)) {
    const c = G.cloneGame(s);
    assert.ok(G.applyAction(c, a).ok, JSON.stringify(a));
  }
  assert.ok(G.legalSpells(s).includes('blink'));
  assert.ok(!G.legalSpells(s).includes('mend'), 'nobody is hurt');
  assert.ok(!G.legalSpells(s).includes('rekindle'));
});

test('nexusControl counts owners', () => {
  const s = mk();
  assert.deepEqual([G.nexusControl(s).dawn, G.nexusControl(s).dusk], [0, 0]);
  assert.equal(G.nexusControl(s).owners.length, NEXUS.length);
});
