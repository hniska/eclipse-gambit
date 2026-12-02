// ECLIPSE GAMBIT - board AI.
// chooseAction() picks a move or spell for one side. estimateCombat() is a fast
// formula (no arena simulation) used to guess the result of a fight.

import { UNITS, LEADER } from '../data/units.js';
import { NEXUS, isNexus } from '../data/board.js';
import {
  cloneGame, castSpell, applyMove, resolveCombat, legalMoves, legalSpells, spellTargets,
  expandSpellArgs, piecesOf, luminanceAt, potentialMoves, nexusControl, affinity, luminanceBonus, maxHpOf, leaderOf,
  other, pieceAt, allActions, rulesOf, supportAt,
} from './game.js';

// ───────────────────────────── Combat estimate ─────────────────────────────

const SHORT_RANGE = new Set(['melee', 'cone', 'nova']);

/** Expected damage per second of a unit in the arena (hit chance included). */
function dpsOf(c) {
  switch (c.attack) {
    case 'melee': return (c.damage / c.cooldown) * 0.85;
    case 'bolt': return (c.damage / c.cooldown) * 0.55 * (c.bounces ? 1.15 : 1) * (c.pierce ? 1.15 : 1);
    case 'spread': {
      const hitShare = Math.max(0.35, Math.min(0.9, 1.2 - c.arc)); // narrow fan = more pellets hit
      return (c.damage * c.count * hitShare * 0.6) / c.cooldown;
    }
    case 'beam': return (c.damage / (c.cooldown + c.charge)) * 0.75; // pierces, but is telegraphed
    case 'nova': return (c.damage / (c.cooldown + c.charge)) * 0.6; // sure hit, but only at close range
    case 'orb': return (c.damage / c.cooldown) * 0.65; // homing
    case 'cone': return c.damage * 0.9; // continuous
    case 'wave': return (c.damage / c.cooldown) * 0.55 * (c.pierce ? 1.1 : 1);
    default: return c.damage / Math.max(0.3, c.cooldown);
  }
}

const PROFILE = {};
for (const [type, u] of Object.entries(UNITS)) {
  PROFILE[type] = {
    base: u.hp, dps: dpsOf(u.combat), speed: u.combat.speed,
    short: SHORT_RANGE.has(u.combat.attack), side: u.side,
    // Strategic piece value (for evaluation): fighting power, mobility, leader bonus.
    value: Math.sqrt(u.hp * dpsOf(u.combat)) / 3 + (u.flies ? 3 : 0) + u.move * 0.5 + (u.leader ? 15 : 0),
  };
}

/** Fighting strength of A against D (HP times damage rate times matchup factors). */
function power(a, hpA, d) {
  let m = Math.pow(a.speed / d.speed, 0.3); // speed helps to dodge and to catch
  if (!a.short && d.short) m *= 1.1; // ranged fighter against close-range fighter
  return hpA * a.dps * m;
}

/**
 * Fast fight model on arena HP (bonus already inside the HP values).
 * Returns the chance that A wins and the expected HP the winner keeps.
 */
function duel(typeA, hpA, typeD, hpD) {
  // A Mimic fights with the profile of its opponent (Mimic against Mimic: own profile).
  const mimA = UNITS[typeA].role === 'mimic';
  const mimD = UNITS[typeD].role === 'mimic';
  const a = mimA && !mimD ? PROFILE[typeD] : PROFILE[typeA];
  const d = mimD && !mimA ? PROFILE[typeA] : PROFILE[typeD];
  // A Mimic's hits scale with base HP (foe / own), like in the arena sim.
  const powA = mimA && !mimD ? UNITS[typeD].hp / UNITS[typeA].hp : 1;
  const powD = mimD && !mimA ? UNITS[typeA].hp / UNITS[typeD].hp : 1;
  const r = (power(a, hpA, d) * powA) / (power(d, hpD, a) * powD);
  const pWin = 1 / (1 + Math.pow(r, -2.2));
  const rw = r >= 1 ? r : 1 / r; // winner strength / loser strength
  const keep = Math.sqrt(Math.max(0.04, 1 - 1 / (rw * rw))); // fraction of HP the winner keeps
  return { pWin, aLeft: hpA * (r >= 1 ? keep : keep * 0.7), dLeft: hpD * (r < 1 ? keep : keep * 0.7) };
}

/**
 * Chance (0..1) that the attacker wins an arena fight.
 * attHp / defHp are the HP of the pieces BEFORE the luminance bonus.
 * luminance is the luminance of the contested square.
 */
export function estimateCombat(attType, attHp, defType, defHp, luminance, supA = 0, supD = 0) {
  const hpA = Math.max(1, attHp + luminanceBonus(attType, luminance)) * supportMul(supA);
  const hpD = Math.max(1, defHp + luminanceBonus(defType, luminance)) * supportMul(supD);
  return duel(attType, hpA, defType, hpD).pWin;
}

/** Support (neighbouring allies, 0..2) counts as extra effective HP: ally strikes in the arena. */
export const SUPPORT_HP = 0.07;
function supportMul(sup) {
  return 1 + SUPPORT_HP * (sup || 0); // exactly 1 for no support (bit-identical results)
}

// ───────────────────────────── Random numbers (AI noise) ─────────────────────────────

let aiSeed = 0x9e3779b9;
export function seedAI(n) { aiSeed = n >>> 0; }
function rnd() {
  aiSeed = (aiSeed + 0x6d2b79f5) >>> 0;
  let t = aiSeed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function gauss() { return (rnd() + rnd() + rnd() - 1.5) * 2; } // about N(0,1)

// ───────────────────────────── Evaluation ─────────────────────────────

const WIN_SCORE = 1e6;
const NEXUS_TABLE = [0, 10, 28, 60, 120]; // value of holding k nexus squares
const DOMINATE_TABLE = [0, 60, 160]; // value of 0, 1, 2+ round ends of nexus domination
const LEADER_KILL_MUL = 3; // leader value when the leader kill wins the game
const SPELL_COST = 9; // extra cost used when valuing a spell in the search

function pieceValue(p, R) {
  const v = PROFILE[p.type].value * (0.35 + 0.65 * (p.hp / PROFILE[p.type].base));
  return R && R.leaderKill && UNITS[p.type].leader ? v * LEADER_KILL_MUL : v;
}

/** Rounds until the tide frees a bound piece of this side (1..8). */
function roundsToFree(s, side) {
  const target = side === 'dawn' ? 4 : 0;
  const d = (target - s.tidePhase + 8) % 8;
  return d === 0 ? 8 : d;
}

/** Value of a piece for the evaluation: a bound piece is worth less, more so while the bind is long. */
function liveValue(s, p) {
  const v = pieceValue(p, rulesOf(s));
  if (!p.bound) return v;
  return v * (1 - 0.4 * Math.min(1, roundsToFree(s, p.side) / 5));
}

/** Time (in turns) a piece needs to reach a square. */
function turnsTo(p, col, row) {
  const u = UNITS[p.type];
  const dc = Math.abs(p.col - col);
  const dr = Math.abs(p.row - row);
  return (u.flies ? Math.max(dc, dr) : dc + dr) / Math.max(1, u.move);
}

/** Threat score of one side: how much it can win by attacking next turn. */
function threatOf(s, side) {
  const R = rulesOf(s);
  const gains = new Map(); // victim id -> best net gain
  const foeDom = s.dominate ? s.dominate[other(side)] > 0 : false;
  for (const p of piecesOf(s, side)) {
    if (p.bound) continue;
    const vA = pieceValue(p, R);
    for (const m of potentialMoves(s, p.id)) {
      if (!m.attack) continue;
      const v = pieceAt(s, m.col, m.row);
      const L = luminanceAt(s, m.col, m.row);
      const pw = estimateCombat(p.type, p.hp, v.type, v.hp, L,
        supportAt(s, side, m.col, m.row, p.id), supportAt(s, v.side, m.col, m.row, v.id));
      // A kill that wins the game (leader kill, last capture) is worth DECISIVE.
      const winKill = decisiveKill(s, R, side, v);
      const loseDeath = decisiveKill(s, R, other(side), p);
      let gain = pw * (winKill ? DECISIVE : pieceValue(v, R)) - (1 - pw) * (loseDeath ? DECISIVE : vA * 0.8);
      // Breaking a nexus domination is worth more.
      if (foeDom && gain > 0 && isNexus(m.col, m.row)) gain *= 1.5;
      if (gain > (gains.get(v.id) ?? 0)) gains.set(v.id, gain);
    }
  }
  let best = 0;
  let sum = 0;
  for (const g of gains.values()) { sum += g; if (g > best) best = g; }
  return best + 0.3 * (sum - best);
}

const DECISIVE = 300; // threat value of a kill that ends the game (keeps leaders guarded)

/** Does the kill of `victim` by `side` end the game (leader kill or the last capture)? */
function decisiveKill(s, R, side, victim) {
  if (R.leaderKill && UNITS[victim.type].leader) return true;
  return !!(R.winCaptures && s.captures && s.captures[side] >= R.winCaptures - 1);
}

/**
 * Nexus domination about to win: `side` holds the condition now and its next
 * check gives the win (the other side has one action to break it).
 */
function dominationDanger(s, R, side, nx) {
  if (!s.dominate || s.dominate[side] < R.dominateRounds - 1) return false;
  return nx[side] >= R.dominateMin && nx[side] > nx[other(side)];
}

/** Can `side` take its last nexus square next turn? (holds 4 of 5) */
function nexusDanger(s, side, nx) {
  if (nx[side] !== NEXUS.length - 1) return false;
  const missing = nx.owners.find((o) => o.side !== side);
  for (const p of piecesOf(s, side)) {
    if (potentialMoves(s, p.id).some((m) => m.col === missing.col && m.row === missing.row)) return true;
  }
  return false;
}

/**
 * Static value of a state for `me` (higher = better for me).
 * opts.threat: add the (more expensive) attack-threat terms.
 */
export function evaluate(s, me, opts = {}) {
  opts = opts || {};
  if (s.winner) return s.winner === me ? WIN_SCORE : s.winner === 'draw' ? 0 : -WIN_SCORE;
  const foe = other(me);
  let score = 0;
  // Material, with luminance affinity of the square.
  for (const id in s.pieces) {
    const p = s.pieces[id];
    if (!p.alive) continue;
    let v = liveValue(s, p);
    v *= 1 + 0.3 * (affinity(p.side, luminanceAt(s, p.col, p.row)) - 0.5);
    score += p.side === me ? v : -v;
  }
  // Nexus control and distance to missing nexus squares.
  const R = rulesOf(s);
  const nx = nexusControl(s);
  score += NEXUS_TABLE[nx[me]] - NEXUS_TABLE[nx[foe]];
  // Nexus domination: a running count is close to a win.
  if (s.dominate) {
    score += DOMINATE_TABLE[Math.min(s.dominate[me], 2)] - DOMINATE_TABLE[Math.min(s.dominate[foe], 2)];
  }
  if (nx[foe] >= R.dominateMin && nx[foe] > nx[me]) score -= 25;
  if (nx[me] >= R.dominateMin && nx[me] > nx[foe]) score += 25;
  // Captures race (skirmish).
  if (R.winCaptures && s.captures) {
    const cm = s.captures[me];
    const cf = s.captures[foe];
    score += 30 * (cm - cf);
    if (cm >= R.winCaptures - 1) score += 60;
    if (cf >= R.winCaptures - 1) score -= 60;
  }
  const mine = piecesOf(s, me);
  const theirs = piecesOf(s, foe);
  for (const o of nx.owners) {
    if (o.side !== me) {
      let t = 9;
      for (const p of mine) t = Math.min(t, turnsTo(p, o.col, o.row));
      score -= 1.4 * t;
    }
    if (o.side !== foe) {
      let t = 9;
      for (const p of theirs) t = Math.min(t, turnsTo(p, o.col, o.row));
      score += 1.4 * t;
    }
  }
  // Spells in reserve: more worth early (do not waste them), only with a living leader.
  const reserve = (side) => {
    const used = s.spellsUsed[side].length;
    const leaderAlive = piecesOf(s, side).some((p) => UNITS[p.type].leader);
    return leaderAlive ? (7 - used) * (5 + Math.max(0, 10 - s.round) * 0.8) : 0;
  };
  score += reserve(me) - reserve(foe);
  // Spell cost: lost max HP of a leader is lost for good. A bound leader cannot cast.
  const lm = leaderOf(s, me);
  const lf = leaderOf(s, foe);
  if (lm && lm.alive) score -= 0.5 * (lm.hpLoss || 0) + (lm.bound ? reserve(me) * 0.2 : 0);
  if (lf && lf.alive) score += 0.5 * (lf.hpLoss || 0) + (lf.bound ? reserve(foe) * 0.2 : 0);
  // Danger: most of my pieces are bound (the side loses when all are bound).
  const boundShare = (list) => (list.length ? list.filter((p) => p.bound).length / list.length : 0);
  const bm = boundShare(mine);
  const bf = boundShare(theirs);
  if (bm > 0.7) score -= 400 * (bm - 0.7);
  if (bf > 0.7) score += 400 * (bf - 0.7);
  if (opts.threat) {
    const tMe = threatOf(s, me);
    const tFoe = threatOf(s, foe);
    // The side to move can use its threats at once; the other side can parry one of them.
    score += s.turn === me ? tMe - 0.5 * tFoe : 0.5 * tMe - tFoe;
    if (nexusDanger(s, foe, nx)) score -= s.turn === foe ? 3000 : 300;
    if (nexusDanger(s, me, nx)) score += s.turn === me ? 3000 : 300;
    if (dominationDanger(s, R, foe, nx)) score -= 300;
    if (dominationDanger(s, R, me, nx)) score += 300;
  }
  return score;
}

// ───────────────────────────── Actions and outcomes ─────────────────────────────

function applyAction(s, a) {
  return a.kind === 'move' ? applyMove(s, a.pieceId, a.col, a.row) : castSpell(s, a.spell, a.args);
}

/**
 * Apply an action to a copy of `s`. For fights the result is split into two
 * outcomes (attacker wins / defender wins) with the chance from the fight model.
 * Returns [{ p, state }].
 */
function outcomes(s, a) {
  const st = cloneGame(s, false);
  const r = applyAction(st, a);
  if (!r.ok) return [];
  if (!r.combat) return [{ p: 1, state: st }];
  const c = r.combat;
  const mA = supportMul(c.attacker.support);
  const mD = supportMul(c.defender.support);
  const d = duel(c.attacker.type, c.attacker.hp * mA, c.defender.type, c.defender.hp * mD);
  d.aLeft = Math.min(c.attacker.hp, d.aLeft / mA);
  d.dLeft = Math.min(c.defender.hp, d.dLeft / mD);
  const out = [];
  const make = (p, result) => {
    const cp = cloneGame(st, false);
    resolveCombat(cp, result);
    out.push({ p, state: cp });
  };
  if (d.pWin > 0.02) make(d.pWin, { attackerHp: Math.max(1, d.aLeft), defenderHp: 0 });
  if (d.pWin < 0.98) make(1 - d.pWin, { attackerHp: 0, defenderHp: Math.max(1, d.dLeft) });
  return out;
}

// Fight outcomes are mixed in win-chance space (a logistic map of the score), so a
// small chance of an instant win does not outweigh a sound position.
const WIN_K = 150;
const toP = (v) => 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, v / WIN_K))));
const fromP = (p) => WIN_K * Math.log(Math.max(1e-12, p) / Math.max(1e-12, 1 - p));

function valueAfter(s, a, me, opts) {
  const outs = outcomes(s, a);
  if (outs.length === 1 && outs[0].p === 1) return evaluate(outs[0].state, me, opts);
  let p = 0;
  for (const o of outs) p += o.p * toP(evaluate(o.state, me, opts));
  return fromP(p);
}

/**
 * Candidate spell actions. Moves are always all included; spells are filtered
 * so the search does not explode (blink and transpose have many choices).
 * `light` skips blink and transpose.
 */
function spellCandidates(s, light) {
  const out = [];
  const side = s.turn;
  const nx = nexusControl(s);
  for (const spell of legalSpells(s)) {
    if (spell === 'blink') {
      if (light || nx[side] < 2) continue;
      const free = emptyNexus(s);
      for (const { pieceId } of spellTargets(s, 'blink', {})) {
        for (const q of free) out.push({ kind: 'spell', spell, args: { pieceId, col: q.col, row: q.row } });
      }
    } else if (spell === 'transpose') {
      if (light || s.round < 4) continue;
      // Only the strongest pieces: swap one of mine with one enemy piece.
      const mineTop = piecesOf(s, side).filter((p) => !UNITS[p.type].leader && !isNexus(p.col, p.row))
        .sort((a, b) => pieceValue(b) - pieceValue(a)).slice(0, 5);
      const foeTop = piecesOf(s, other(side)).filter((p) => !UNITS[p.type].leader && !isNexus(p.col, p.row))
        .sort((a, b) => pieceValue(b) - pieceValue(a)).slice(0, 5);
      for (const a of mineTop) for (const b of foeTop) out.push({ kind: 'spell', spell, args: { pieceA: a.id, pieceB: b.id } });
    } else {
      for (const args of expandSpellArgs(s, spell)) {
        // Bind is long lasting: do not use it in the opening.
        if (spell === 'bind' && s.round < 4) continue;
        // Do not waste Spirit early: use it late in the game or on a hurt target.
        if (spell === 'spirit' && s.round < 5) {
          const v = s.pieces[args.pieceId];
          if (v.hp > 0.7 * UNITS[v.type].hp) continue;
        }
        out.push({ kind: 'spell', spell, args });
      }
    }
  }
  return out;
}

function emptyNexus(s) {
  return NEXUS.filter(([c, r]) => !pieceAt(s, c, r)).map(([col, row]) => ({ col, row }));
}

function moveCandidates(s) {
  const out = [];
  for (const p of piecesOf(s, s.turn)) {
    for (const m of legalMoves(s, p.id)) out.push({ kind: 'move', pieceId: p.id, col: m.col, row: m.row, attack: m.attack });
  }
  return out;
}

// ───────────────────────────── Search ─────────────────────────────

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Best reply value for the opponent (lowest value for `me`), using the light eval. */
function replyValue(state, me, deadline) {
  if (state.winner) return evaluate(state, me);
  const replies = [...moveCandidates(state), ...spellCandidates(state, false)];
  let worst = Infinity;
  for (const a of replies) {
    if (now() > deadline && worst < Infinity) break;
    const v = valueAfter(state, a, me, null);
    if (v < worst) worst = v;
  }
  return worst === Infinity ? evaluate(state, me) : worst;
}

/**
 * Choose an action for `side`.
 * Returns { kind:'move', pieceId, col, row } or { kind:'spell', spell, args },
 * or null when the side has no legal action at all.
 * Levels: 'easy' (noisy, shallow), 'normal' (1 ply + threats), 'hard' (2 ply).
 */
export function chooseAction(s, side, level = 'normal') {
  const st = s.turn === side ? s : Object.assign(cloneGame(s, false), { turn: side });
  const all = [...moveCandidates(st), ...spellCandidates(st, level === 'easy')];
  if (!all.length) return allActions(st)[0] ?? null;
  const t0 = now();
  const deadline = t0 + 110;
  const spellPenalty = (a) => (a.kind === 'spell' ? SPELL_COST : 0);

  if (level === 'easy') {
    // Shallow: material only, big random noise, often a random pick among moves.
    const moves = all.filter((a) => a.kind === 'move');
    if (moves.length && rnd() < 0.2) return strip(moves[Math.floor(rnd() * moves.length)]);
    let best = null;
    let bestV = -Infinity;
    for (const a of all) {
      const v = valueAfter(st, a, side, null) + gauss() * 10 - spellPenalty(a);
      if (v > bestV) { bestV = v; best = a; }
    }
    return strip(best);
  }

  // Stage 1: one ply with the full (threat) evaluation.
  const noise = level === 'normal' ? 1.5 : 0.3;
  const scored = [];
  for (const a of all) {
    if (scored.length > 8 && now() > deadline) break;
    const v = valueAfter(st, a, side, { threat: true }) + gauss() * noise;
    scored.push({ a, v });
  }
  scored.sort((x, y) => y.v - x.v);
  if (level === 'normal' || scored[0].v > WIN_SCORE / 2) return strip(scored[0].a);

  // Stage 2 (hard): look at the best opponent reply for the top candidates.
  let best = scored[0];
  let bestV = -Infinity;
  for (const cand of scored.slice(0, 8)) {
    if (bestV > -Infinity && now() > deadline) break;
    let v2 = 0;
    for (const o of outcomes(st, cand.a)) v2 += o.p * replyValue(o.state, side, deadline + 25);
    const v = 0.35 * cand.v + 0.65 * v2;
    if (v > bestV) { bestV = v; best = cand; }
  }
  return strip(best.a);
}

function strip(a) {
  return a.kind === 'move'
    ? { kind: 'move', pieceId: a.pieceId, col: a.col, row: a.row }
    : { kind: 'spell', spell: a.spell, args: a.args };
}

export { LEADER };
