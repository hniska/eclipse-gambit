// ECLIPSE GAMBIT - board rules engine.
// Pure ES module: no DOM, no three.js. State is a plain JSON object.
// All action functions MUTATE the state they receive. Use cloneGame() for search.
//
// Piece ids are strings like "dawn0" .. "dawn15" and "dusk0" .. "dusk15".
// Dead pieces stay in `state.pieces` with `alive:false` (col/row = -1), so that
// the Rekindle spell can bring them back. Spirits are never stored on the board.

import { UNITS, LEADER, SPIRITS, SPELL_IDS } from '../data/units.js';
import { SIZE, NEXUS, isNexus, luminance, START, START_SKIRMISH, START_TIDE } from '../data/board.js';

export const SIDES = ['dawn', 'dusk'];

// Game presets (s.rules). Old states and net states have no `rules`: use rulesOf(s).
//   dominateMin / dominateRounds: hold at least dominateMin nexus squares, and more
//     than the foe, at dominateRounds checks in a row (one per round) -> win ('domination').
//   quiet: full rounds with no combat -> draw ('quiet').
//   winCaptures: this many combat kills -> win ('captures'); 0 = off.
//   leaderKill: the side whose leader dies loses ('leader').
//   maxRounds: after this round the game is scored ('timeout'); 0 = no limit.
export const PRESETS = {
  classic: Object.freeze({ preset: 'classic', dominateMin: 3, dominateRounds: 6, quiet: 20, winCaptures: 0, leaderKill: false, maxRounds: 0 }),
  skirmish: Object.freeze({ preset: 'skirmish', dominateMin: 3, dominateRounds: 4, quiet: 8, winCaptures: 6, leaderKill: true, maxRounds: 24 }),
};
export const QUIET_ROUNDS_FOR_DRAW = PRESETS.classic.quiet;
export const SUPPORT_MAX = 2; // max neighbouring allies that count as support in a combat

/** Rules of a game state (old and net states have none: classic). */
export function rulesOf(s) {
  return s.rules || PRESETS.classic;
}
export const REGEN_RATE = 0.04;
export const REGEN_RATE_NEXUS = 0.12;
export const REKINDLE_HP = 0.6;
export const SPELL_HP_COST = 8; // each cast lowers the max HP of the leader by this much
export const LEADER_MIN_HP = 40;
// A bound piece is freed when the tide favours its side: Dawn at tidePhase 4, Dusk at 0.
export const UNBIND_PHASE = { dawn: 4, dusk: 0 };
const LOG_LIMIT = 60;

export function other(side) {
  return side === 'dawn' ? 'dusk' : 'dawn';
}

// ───────────────────────────── PRNG ─────────────────────────────

/** Seeded PRNG (mulberry32). The seed lives in `s.seed` and advances on each call. */
export function random(s) {
  s.seed = (s.seed + 0x6d2b79f5) >>> 0;
  let t = s.seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ───────────────────────────── Create / clone ─────────────────────────────

export function createGame(opts = {}) {
  const seed = (opts.seed ?? Math.floor(Math.random() * 4294967296)) >>> 0;
  const preset = PRESETS[opts.preset] || PRESETS.classic;
  const s = {
    turn: 'dawn',
    round: 1,
    tidePhase: START_TIDE,
    pieces: {},
    board: Array.from({ length: SIZE }, () => Array(SIZE).fill(null)),
    spellsUsed: { dawn: [], dusk: [] },
    pendingCombat: null,
    winner: null,
    winReason: null,
    quietRounds: 0,
    roundActive: false, // true when a combat or capture happened in this round
    log: [],
    seed,
    rules: { ...preset },
    dominate: { dawn: 0, dusk: 0 }, // domination checks in a row (see checkDomination)
    captures: { dawn: 0, dusk: 0 }, // enemy pieces killed in combat
  };
  const counters = { dawn: 0, dusk: 0 };
  for (const [type, col, row] of preset.preset === 'skirmish' ? START_SKIRMISH : START) {
    const side = UNITS[type].side;
    const id = side + counters[side]++;
    s.pieces[id] = { id, type, side, col, row, hp: UNITS[type].hp, alive: true, bound: false, hpLoss: 0 };
    s.board[row][col] = id;
  }
  return s;
}

/** Fast deep copy. Pass keepLog=false in AI search to skip copying the log. */
export function cloneGame(s, keepLog = true) {
  const pieces = {};
  for (const id in s.pieces) pieces[id] = { ...s.pieces[id] };
  const c = {
    turn: s.turn,
    round: s.round,
    tidePhase: s.tidePhase,
    pieces,
    board: s.board.map((r) => r.slice()),
    spellsUsed: { dawn: s.spellsUsed.dawn.slice(), dusk: s.spellsUsed.dusk.slice() },
    pendingCombat: s.pendingCombat ? JSON.parse(JSON.stringify(s.pendingCombat)) : null,
    winner: s.winner,
    winReason: s.winReason || null,
    quietRounds: s.quietRounds,
    roundActive: s.roundActive,
    log: keepLog ? s.log.slice() : [],
    seed: s.seed,
  };
  // Optional fields (old and net states may not have them). `rules` is never mutated.
  if (s.rules) c.rules = s.rules;
  if (s.dominate) c.dominate = { dawn: s.dominate.dawn, dusk: s.dominate.dusk };
  if (s.captures) c.captures = { dawn: s.captures.dawn, dusk: s.captures.dusk };
  return c;
}

function addLog(s, text) {
  s.log.push(text);
  if (s.log.length > LOG_LIMIT) s.log.shift();
}

// ───────────────────────────── Queries ─────────────────────────────

export function luminanceAt(s, col, row) {
  return luminance(col, row, s.tidePhase);
}

export function pieceAt(s, col, row) {
  if (col < 0 || row < 0 || col >= SIZE || row >= SIZE) return null;
  const id = s.board[row][col];
  return id ? s.pieces[id] : null;
}

/** Living pieces of one side (array). */
export function piecesOf(s, side) {
  const out = [];
  for (const id in s.pieces) {
    const p = s.pieces[id];
    if (p.alive && p.side === side) out.push(p);
  }
  return out;
}

export function leaderOf(s, side) {
  for (const id in s.pieces) {
    const p = s.pieces[id];
    if (p.side === side && UNITS[p.type].leader) return p;
  }
  return null;
}

/** Nexus ownership: { dawn: n, dusk: n, owners: [{col,row,side|null}] }. */
export function nexusControl(s) {
  const res = { dawn: 0, dusk: 0, owners: [] };
  for (const [col, row] of NEXUS) {
    const p = pieceAt(s, col, row);
    const side = p ? p.side : null;
    if (side) res[side]++;
    res.owners.push({ col, row, side });
  }
  return res;
}

/** Affinity of a side for a luminance value (Dawn likes light, Dusk likes dark). */
export function affinity(side, L) {
  return side === 'dawn' ? L : 1 - L;
}

/** Effective max HP of a piece (a leader loses max HP for each spell cast). */
export function maxHpOf(p) {
  const base = UNITS[p.type].hp;
  return p.hpLoss ? Math.max(Math.min(base, LEADER_MIN_HP), base - p.hpLoss) : base;
}

/** HP bonus for a unit of `type` fighting on luminance L. */
export function luminanceBonus(type, L, side) {
  const u = UNITS[type];
  return Math.round(0.3 * u.hp * (affinity(side || u.side, L) - 0.5));
}

/** Arena HP of a piece on the square (col,row): { hp, hpMax, bonus }. */
export function combatHpFor(s, pieceId, col, row) {
  const p = s.pieces[pieceId];
  const base = maxHpOf(p);
  const bonus = luminanceBonus(p.type, luminanceAt(s, col, row));
  const hpMax = base + bonus;
  const hp = Math.max(1, Math.min(hpMax, p.hp + bonus));
  return { hp, hpMax, bonus };
}

/**
 * Support of `side` for a combat on (col,row): the number of living pieces of
 * that side that are not bound, in the 8 squares around the square, without
 * `excludeId` (the fighter itself). Capped at SUPPORT_MAX.
 */
export function supportAt(s, side, col, row, excludeId) {
  let n = 0;
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (!dc && !dr) continue;
      const p = pieceAt(s, col + dc, row + dr);
      if (p && p.alive && !p.bound && p.side === side && p.id !== excludeId) n++;
    }
  }
  return Math.min(SUPPORT_MAX, n);
}

// ───────────────────────────── Movement ─────────────────────────────

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/**
 * Moves of a piece, ignoring whose turn it is and any pending combat
 * (the AI uses this to compute threats). Bound pieces have no moves.
 */
export function potentialMoves(s, pieceId) {
  const p = s.pieces[pieceId];
  if (!p || !p.alive || p.bound) return [];
  const u = UNITS[p.type];
  const out = [];
  if (u.flies) {
    for (let r = Math.max(0, p.row - u.move); r <= Math.min(SIZE - 1, p.row + u.move); r++) {
      for (let c = Math.max(0, p.col - u.move); c <= Math.min(SIZE - 1, p.col + u.move); c++) {
        if (c === p.col && r === p.row) continue;
        const occ = s.board[r][c];
        if (occ && s.pieces[occ].side === p.side) continue;
        out.push({ col: c, row: r, attack: !!occ, path: [[p.col, p.row], [c, r]] });
      }
    }
    return out;
  }
  // Ground: breadth-first search over empty squares.
  const seen = Array.from({ length: SIZE }, () => Array(SIZE).fill(false));
  seen[p.row][p.col] = true;
  let frontier = [{ c: p.col, r: p.row, path: [[p.col, p.row]] }];
  for (let step = 1; step <= u.move; step++) {
    const next = [];
    for (const f of frontier) {
      for (const [dc, dr] of DIRS) {
        const c = f.c + dc;
        const r = f.r + dr;
        if (c < 0 || r < 0 || c >= SIZE || r >= SIZE || seen[r][c]) continue;
        seen[r][c] = true;
        const occ = s.board[r][c];
        const path = f.path.concat([[c, r]]);
        if (!occ) {
          out.push({ col: c, row: r, attack: false, path });
          next.push({ c, r, path });
        } else if (s.pieces[occ].side !== p.side) {
          out.push({ col: c, row: r, attack: true, path }); // attack ends the path
        }
      }
    }
    frontier = next;
  }
  return out;
}

/** Legal moves of a piece of the side to move. */
export function legalMoves(s, pieceId) {
  const p = s.pieces[pieceId];
  if (!p || s.winner || s.pendingCombat || p.side !== s.turn) return [];
  return potentialMoves(s, pieceId);
}

// ───────────────────────────── Turn flow ─────────────────────────────

function kill(s, p, events) {
  p.alive = false;
  p.hp = 0;
  p.bound = false;
  if (p.col >= 0 && s.board[p.row][p.col] === p.id) s.board[p.row][p.col] = null;
  const col = p.col;
  const row = p.row;
  p.col = -1;
  p.row = -1;
  events.push({ type: 'death', pieceId: p.id, col, row });
  addLog(s, `${UNITS[p.type].name} (${p.side}) fell.`);
}

/** A piece fell in combat: the other side gets a capture. */
function capture(s, p, events) {
  kill(s, p, events);
  if (!s.captures) s.captures = { dawn: 0, dusk: 0 };
  s.captures[other(p.side)]++;
}

function checkWin(s, events) {
  if (s.winner) return;
  const nx = nexusControl(s);
  for (const side of SIDES) {
    if (nx[side] === NEXUS.length) return setWinner(s, side, 'nexus', events);
  }
  const a = piecesOf(s, 'dawn').length;
  const b = piecesOf(s, 'dusk').length;
  if (a === 0 && b === 0) return setWinner(s, 'draw', 'elimination', events);
  if (a === 0) return setWinner(s, 'dusk', 'elimination', events);
  if (b === 0) return setWinner(s, 'dawn', 'elimination', events);
  const R = rulesOf(s);
  if (R.winCaptures && s.captures) {
    for (const side of SIDES) {
      if (s.captures[side] >= R.winCaptures) return setWinner(s, side, 'captures', events);
    }
  }
  if (R.leaderKill) {
    const dead = SIDES.filter((side) => { const l = leaderOf(s, side); return l && !l.alive; });
    if (dead.length === 2) return setWinner(s, 'draw', 'leader', events);
    if (dead.length === 1) return setWinner(s, other(dead[0]), 'leader', events);
  }
}

/**
 * Nexus domination check for `side`. It runs once per round for each side, at the
 * end of the OTHER side's turn, so the other side always has one action to answer
 * (Dawn is checked at the round end, Dusk after the Dawn action).
 * Returns true when the game ended.
 */
function checkDomination(s, side, events) {
  if (!s.dominate) s.dominate = { dawn: 0, dusk: 0 };
  const R = rulesOf(s);
  const nx = nexusControl(s);
  if (nx[side] >= R.dominateMin && nx[side] > nx[other(side)]) {
    const count = ++s.dominate[side];
    events.push({ type: 'dominate', side, count, need: R.dominateRounds });
    if (count >= R.dominateRounds) { setWinner(s, side, 'domination', events); return true; }
  } else if (s.dominate[side] > 0) {
    events.push({ type: 'dominateBreak', side, was: s.dominate[side] });
    s.dominate[side] = 0;
  }
  return false;
}

/** Score of a side when the round limit comes: captures, then nexus count, then HP share. */
export function timeoutScore(s, side) {
  let hp = 0;
  for (const p of piecesOf(s, side)) hp += p.hp / maxHpOf(p);
  return [s.captures ? s.captures[side] : 0, nexusControl(s)[side], hp];
}

/** End of round: the round limit. Returns true when the game ended. */
function checkTimeout(s, events) {
  const R = rulesOf(s);
  if (!R.maxRounds || s.round <= R.maxRounds) return false;
  const a = timeoutScore(s, 'dawn');
  const b = timeoutScore(s, 'dusk');
  let winner = 'draw';
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i] - b[i]) > 1e-9) { winner = a[i] > b[i] ? 'dawn' : 'dusk'; break; }
  }
  setWinner(s, winner, 'timeout', events);
  return true;
}

function setWinner(s, side, reason, events) {
  s.winner = side;
  s.winReason = reason;
  events.push({ type: 'win', side, reason });
  addLog(s, side === 'draw' ? 'The game is a draw.' : `${side} wins (${reason}).`);
}

/** Does a side have any legal action? (used to skip a stuck side) */
function canAct(s, side) {
  const saveTurn = s.turn;
  s.turn = side;
  let ok = false;
  for (const id in s.pieces) {
    const p = s.pieces[id];
    if (p.alive && p.side === side && potentialMoves(s, id).length) { ok = true; break; }
  }
  if (!ok) ok = legalSpells(s).length > 0;
  s.turn = saveTurn;
  return ok;
}

function regenerate(s, events) {
  for (const id in s.pieces) {
    const p = s.pieces[id];
    if (!p.alive) continue;
    const base = maxHpOf(p);
    if (p.hp >= base) continue;
    const rate = isNexus(p.col, p.row) ? REGEN_RATE_NEXUS : REGEN_RATE;
    const hp = Math.min(base, p.hp + Math.max(1, Math.round(base * rate)));
    if (hp !== p.hp) {
      events.push({ type: 'regen', pieceId: id, hp, gained: hp - p.hp });
      p.hp = hp;
    }
  }
}

/** Free the bound pieces whose side is favoured by the current tide. */
function releaseBound(s, events) {
  for (const id in s.pieces) {
    const p = s.pieces[id];
    if (p.alive && p.bound && UNBIND_PHASE[p.side] === s.tidePhase) {
      p.bound = false;
      events.push({ type: 'unbind', pieceId: id });
    }
  }
}

/** True when a side has living pieces and all of them are bound. */
function allBound(s, side) {
  let n = 0;
  for (const id in s.pieces) {
    const p = s.pieces[id];
    if (!p.alive || p.side !== side) continue;
    if (!p.bound) return false;
    n++;
  }
  return n > 0;
}

/** Finish the action of s.turn: bound counters, pass turn, end of round work. */
function endTurn(s, events) {
  if (s.winner) return;
  for (let guard = 0; guard < 2; guard++) {
    if (checkDomination(s, other(s.turn), events)) return;
    if (s.turn === 'dusk') {
      // A full round is over.
      s.quietRounds = s.roundActive ? 0 : s.quietRounds + 1;
      s.roundActive = false;
      s.round++;
      s.tidePhase = (s.tidePhase + 1) % 8;
      events.push({ type: 'tide', phase: s.tidePhase });
      releaseBound(s, events);
      regenerate(s, events);
      events.push({ type: 'round', round: s.round });
      if (checkTimeout(s, events)) return;
      if (s.quietRounds >= rulesOf(s).quiet) {
        setWinner(s, 'draw', 'quiet', events);
        return;
      }
    }
    s.turn = other(s.turn);
    if (allBound(s, s.turn)) {
      addLog(s, `Every ${s.turn} piece is bound.`);
      setWinner(s, other(s.turn), 'bound', events);
      return;
    }
    if (canAct(s, s.turn)) return;
    addLog(s, `${s.turn} has no action and passes.`);
    events.push({ type: 'pass', side: s.turn });
    if (guard === 1) setWinner(s, 'draw', 'stuck', events);
  }
}

function fail(error) {
  return { ok: false, error, combat: null, events: [] };
}

function checkReady(s) {
  if (s.winner) return 'Game is over.';
  if (s.pendingCombat) return 'A combat must be resolved first.';
  return null;
}

// ───────────────────────────── Moves and combat ─────────────────────────────

export function applyMove(s, pieceId, col, row) {
  const err = checkReady(s);
  if (err) return fail(err);
  const p = s.pieces[pieceId];
  if (!p || !p.alive) return fail('No such piece.');
  if (p.side !== s.turn) return fail('Not your turn.');
  const mv = legalMoves(s, pieceId).find((m) => m.col === col && m.row === row);
  if (!mv) return fail('Illegal move.');
  const events = [{ type: 'move', pieceId, path: mv.path, attack: mv.attack }];
  if (!mv.attack) {
    s.board[p.row][p.col] = null;
    p.col = col;
    p.row = row;
    s.board[row][col] = pieceId;
    addLog(s, `${UNITS[p.type].name} moves to ${col},${row}.`);
    checkWin(s, events);
    endTurn(s, events);
    return { ok: true, combat: null, events };
  }
  // Attack: the attacker stays on its square until the combat is resolved.
  const defender = pieceAt(s, col, row);
  const a = combatHpFor(s, p.id, col, row);
  const d = combatHpFor(s, defender.id, col, row);
  const combat = {
    attacker: {
      pieceId: p.id, type: p.type, side: p.side, hp: a.hp, hpMax: a.hpMax, bonus: a.bonus,
      support: supportAt(s, p.side, col, row, p.id),
    },
    defender: {
      pieceId: defender.id, type: defender.type, side: defender.side, hp: d.hp, hpMax: d.hpMax, bonus: d.bonus,
      support: supportAt(s, defender.side, col, row, defender.id),
    },
    col, row, luminance: luminanceAt(s, col, row), isSpirit: false,
  };
  s.pendingCombat = combat;
  events.push({ type: 'combat', combat });
  addLog(s, `${UNITS[p.type].name} attacks ${UNITS[defender.type].name}.`);
  return { ok: true, combat, events };
}

/** Apply the arena result of s.pendingCombat. HP values are arena HP (<= 0 = dead). */
export function resolveCombat(s, result) {
  const c = s.pendingCombat;
  if (!c) return fail('No combat pending.');
  const events = [];
  const def = s.pieces[c.defender.pieceId];
  let attDead = result.attackerHp <= 0;
  let defDead = result.defenderHp <= 0;
  if (!attDead && !defDead) {
    // Arena should not end like this. Fallback: the fighter with the lower HP ratio loses.
    if (result.attackerHp / c.attacker.hpMax < result.defenderHp / c.defender.hpMax) attDead = true;
    else defDead = true;
  }
  const survive = (piece, info, hpLeft) => {
    piece.hp = Math.max(1, Math.min(maxHpOf(piece), Math.round(hpLeft - info.bonus)));
  };
  s.pendingCombat = null;
  s.roundActive = true;
  s.quietRounds = 0;

  if (c.isSpirit) {
    if (defDead) capture(s, def, events);
    else survive(def, c.defender, result.defenderHp);
  } else {
    const att = s.pieces[c.attacker.pieceId];
    if (attDead && defDead) {
      capture(s, att, events);
      capture(s, def, events);
    } else if (defDead) {
      const from = [att.col, att.row];
      capture(s, def, events);
      s.board[from[1]][from[0]] = null;
      att.col = c.col;
      att.row = c.row;
      s.board[c.row][c.col] = att.id;
      survive(att, c.attacker, result.attackerHp);
    } else {
      capture(s, att, events);
      survive(def, c.defender, result.defenderHp);
    }
  }
  events.unshift({ type: 'combatEnd', attackerWon: defDead && !attDead, defenderWon: attDead && !defDead });
  checkWin(s, events);
  endTurn(s, events);
  return { ok: true, combat: null, events };
}

// ───────────────────────────── Spells ─────────────────────────────

function emptySquares(s) {
  const out = [];
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) if (!s.board[r][c]) out.push({ col: c, row: r });
  return out;
}

function untargetable(p) {
  return isNexus(p.col, p.row);
}

function deadFriends(s, side) {
  return Object.values(s.pieces).filter((p) => !p.alive && p.side === side && !UNITS[p.type].leader);
}

/** Argument steps for each spell: which keys are chosen at each step. */
const SPELL_STEPS = {
  blink: [['pieceId'], ['col', 'row']],
  mend: [['pieceId']],
  bind: [['pieceId']],
  tideturn: [],
  transpose: [['pieceA'], ['pieceB']],
  rekindle: [['pieceId'], ['col', 'row']],
  spirit: [['pieceId']],
};

/**
 * Valid next choices for a spell, given the arguments chosen so far.
 *
 * Shapes (each result item holds only the keys of the NEXT step):
 *   blink:     {}            -> [{pieceId}]       (friendly, not bound, not on a nexus)
 *              {pieceId}     -> [{col,row}]       (every empty square)
 *   mend:      {}            -> [{pieceId}]       (hurt friendly piece)
 *   bind:      {}            -> [{pieceId}]       (enemy piece, not already bound)
 *   tideturn:  {}            -> [{}]              (no arguments needed)
 *   transpose: {}            -> [{pieceA}]        (non-leader pieces of any side)
 *              {pieceA}      -> [{pieceB}]        (another non-leader piece)
 *   rekindle:  {}            -> [{pieceId}]       (dead friendly non-leader piece)
 *              {pieceId}     -> [{col,row}]       (empty squares next to the leader)
 *   spirit:    {}            -> [{pieceId}]       (enemy piece)
 * Pieces on a nexus are never listed. Returns [] when the spell is not castable
 * now, or when the partial arguments are not valid.
 */
export function spellTargets(s, spellId, partial = {}) {
  if (checkReady(s) || !SPELL_STEPS[spellId]) return [];
  const side = s.turn;
  if (s.spellsUsed[side].includes(spellId)) return [];
  const leader = leaderOf(s, side);
  if (!leader || !leader.alive || leader.bound) return [];
  const mine = piecesOf(s, side).filter((p) => !untargetable(p));
  const theirs = piecesOf(s, other(side)).filter((p) => !untargetable(p));
  const ids = (list) => list.map((p) => ({ pieceId: p.id }));
  const pick = (id, list) => list.find((p) => p.id === id);
  switch (spellId) {
    case 'blink':
      if (partial.pieceId === undefined) return ids(mine.filter((p) => !p.bound));
      return pick(partial.pieceId, mine.filter((p) => !p.bound)) ? emptySquares(s) : [];
    case 'mend':
      return ids(mine.filter((p) => p.hp < maxHpOf(p)));
    case 'bind':
      return ids(theirs.filter((p) => !p.bound));
    case 'tideturn':
      return [{}];
    case 'transpose': {
      const pool = [...mine, ...theirs].filter((p) => !UNITS[p.type].leader);
      if (partial.pieceA === undefined) return pool.length >= 2 ? pool.map((p) => ({ pieceA: p.id })) : [];
      if (!pick(partial.pieceA, pool)) return [];
      return pool.filter((p) => p.id !== partial.pieceA).map((p) => ({ pieceB: p.id }));
    }
    case 'rekindle': {
      const dead = deadFriends(s, side);
      if (partial.pieceId === undefined) {
        return dead.length && rekindleSquares(s, leader).length ? ids(dead) : [];
      }
      return dead.some((p) => p.id === partial.pieceId) ? rekindleSquares(s, leader) : [];
    }
    case 'spirit':
      // Leader kill rules: a summoned spirit cannot fight the leader (no coin-flip win).
      return ids(rulesOf(s).leaderKill ? theirs.filter((p) => !UNITS[p.type].leader) : theirs);
    default:
      return [];
  }
}

function rekindleSquares(s, leader) {
  const out = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      const c = leader.col + dc;
      const r = leader.row + dr;
      if ((dc || dr) && c >= 0 && r >= 0 && c < SIZE && r < SIZE && !s.board[r][c]) out.push({ col: c, row: r });
    }
  }
  return out;
}

/** Spells the side to move can cast right now. */
export function legalSpells(s) {
  if (checkReady(s)) return [];
  return SPELL_IDS.filter((id) => spellTargets(s, id, {}).length > 0);
}

/** True when `args` is a complete, valid argument object for the spell. */
function argsValid(s, spellId, args) {
  const steps = SPELL_STEPS[spellId];
  if (!steps) return false;
  if (!steps.length) return spellTargets(s, spellId, {}).length > 0;
  const chosen = {};
  for (const keys of steps) {
    const ok = spellTargets(s, spellId, chosen).some((t) => keys.every((k) => t[k] === args[k]));
    if (!ok) return false;
    for (const k of keys) chosen[k] = args[k];
  }
  return true;
}

export function castSpell(s, spellId, args = {}) {
  const err = checkReady(s);
  if (err) return fail(err);
  if (!SPELL_STEPS[spellId]) return fail('Unknown spell.');
  const side = s.turn;
  if (s.spellsUsed[side].includes(spellId)) return fail('Spell already used.');
  const leader = leaderOf(s, side);
  if (!leader || !leader.alive) return fail('The leader is dead.');
  if (leader.bound) return fail('The leader is bound.');
  if (!argsValid(s, spellId, args)) return fail('Invalid spell target.');

  const events = [{ type: 'spell', spell: spellId, side, args: { ...args } }];
  s.spellsUsed[side].push(spellId);
  addLog(s, `${side} casts ${spellId}.`);
  // Spell cost: the leader loses max HP for good.
  leader.hpLoss = Math.min((leader.hpLoss || 0) + SPELL_HP_COST, Math.max(0, UNITS[leader.type].hp - LEADER_MIN_HP));
  leader.hp = Math.min(leader.hp, maxHpOf(leader));
  let combat = null;
  switch (spellId) {
    case 'blink': {
      const p = s.pieces[args.pieceId];
      events.push({ type: 'blink', pieceId: p.id, from: [p.col, p.row], to: [args.col, args.row] });
      s.board[p.row][p.col] = null;
      p.col = args.col;
      p.row = args.row;
      s.board[p.row][p.col] = p.id;
      break;
    }
    case 'mend': {
      const p = s.pieces[args.pieceId];
      p.hp = maxHpOf(p);
      break;
    }
    case 'bind':
      s.pieces[args.pieceId].bound = true;
      break;
    case 'tideturn':
      s.tidePhase = (s.tidePhase + 4) % 8;
      events.push({ type: 'tide', phase: s.tidePhase });
      releaseBound(s, events);
      break;
    case 'transpose': {
      const a = s.pieces[args.pieceA];
      const b = s.pieces[args.pieceB];
      const [ac, ar, bc, br] = [a.col, a.row, b.col, b.row];
      a.col = bc; a.row = br; b.col = ac; b.row = ar;
      s.board[a.row][a.col] = a.id;
      s.board[b.row][b.col] = b.id;
      break;
    }
    case 'rekindle': {
      const p = s.pieces[args.pieceId];
      p.alive = true;
      p.hp = Math.round(maxHpOf(p) * REKINDLE_HP);
      p.bound = false;
      p.col = args.col;
      p.row = args.row;
      s.board[p.row][p.col] = p.id;
      break;
    }
    case 'spirit': {
      const target = s.pieces[args.pieceId];
      const type = SPIRITS[Math.floor(random(s) * SPIRITS.length)];
      events[0].spirit = type;
      const L = luminanceAt(s, target.col, target.row);
      const bonus = luminanceBonus(type, L, side);
      const d = combatHpFor(s, target.id, target.col, target.row);
      const hpMax = UNITS[type].hp + bonus;
      combat = {
        attacker: { pieceId: null, type, side, hp: hpMax, hpMax, bonus, support: 0 },
        defender: {
          pieceId: target.id, type: target.type, side: target.side, hp: d.hp, hpMax: d.hpMax, bonus: d.bonus,
          support: supportAt(s, target.side, target.col, target.row, target.id),
        },
        col: target.col, row: target.row, luminance: L, isSpirit: true,
      };
      s.pendingCombat = combat;
      events.push({ type: 'combat', combat });
      break;
    }
  }
  if (combat) return { ok: true, combat, events };
  checkWin(s, events);
  endTurn(s, events);
  return { ok: true, combat: null, events };
}

// ───────────────────────────── All actions ─────────────────────────────

/**
 * Every legal action of the side to move, with full arguments.
 * Item shapes:
 *   { kind:'move',  pieceId, col, row, attack }
 *   { kind:'spell', spell, args }       (args as in "Spell args" in DESIGN.md)
 * Note: blink and transpose give many items (hundreds). The AI uses its own filter.
 */
export function allActions(s) {
  const out = [];
  if (checkReady(s)) return out;
  for (const p of piecesOf(s, s.turn)) {
    for (const m of legalMoves(s, p.id)) out.push({ kind: 'move', pieceId: p.id, col: m.col, row: m.row, attack: m.attack });
  }
  for (const spell of legalSpells(s)) {
    for (const args of expandSpellArgs(s, spell)) out.push({ kind: 'spell', spell, args });
  }
  return out;
}

/** Full argument objects for a spell (walks the spellTargets steps). */
export function expandSpellArgs(s, spell) {
  let partials = [{}];
  for (let i = 0; i < SPELL_STEPS[spell].length; i++) {
    const next = [];
    for (const part of partials) {
      for (const t of spellTargets(s, spell, part)) next.push({ ...part, ...t });
    }
    partials = next;
  }
  if (!SPELL_STEPS[spell].length) return [{}];
  // transpose is symmetric: keep one order of each pair
  if (spell === 'transpose') return partials.filter((a) => a.pieceA < a.pieceB);
  return partials;
}

/**
 * Apply one plain-JSON action to the state. Useful to replay games or sync
 * two clients by sending only actions. Shapes:
 *   { kind:'move', pieceId, col, row }
 *   { kind:'spell', spell, args }
 *   { kind:'combat', attackerHp, defenderHp }   (the arena result)
 */
export function applyAction(s, a) {
  if (a.kind === 'move') return applyMove(s, a.pieceId, a.col, a.row);
  if (a.kind === 'spell') return castSpell(s, a.spell, a.args);
  if (a.kind === 'combat') return resolveCombat(s, { attackerHp: a.attackerHp, defenderHp: a.defenderHp });
  return fail('Unknown action kind.');
}
