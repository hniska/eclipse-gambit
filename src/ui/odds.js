// Win-chance preview for board attacks. Pure logic: no DOM, no three.js.
// predictAttack() asks the board AI combat estimate (estimateCombat) for the chance that a piece
// wins the duel it starts by moving onto (col,row). The UI shows it as a badge and in the hint line.
import { UNITS } from '../data/units.js';

/** Colour bucket of a win chance (0..1). */
export function toneOf(pWin) {
  return pWin >= 0.65 ? 'good' : pWin >= 0.40 ? 'even' : 'risky';
}

/** Percent for display: 1..99 (an estimate is never sure). */
export function pctOf(pWin) {
  return Math.max(1, Math.min(99, Math.round(pWin * 100)));
}

// Luminance HP bonus in percent of base HP (DESIGN.md: about -15..+15).
function lumPctOf(G, piece, L) {
  const aff = typeof G.affinity === 'function' ? G.affinity(piece.side, L) : (piece.side === 'dawn' ? L : 1 - L);
  return Math.round(30 * (aff - 0.5));
}

/**
 * Chance that attackerId wins the duel on (col,row).
 * G = the rules module (luminanceAt, pieceAt, optional supportAt), est = estimateCombat.
 * Returns null when there is no enemy piece on the square.
 * { pWin, pct, tone, support:{att,def}, lumPct:{att,def} }
 */
export function predictAttack(G, est, game, attackerId, col, row) {
  const a = game && game.pieces[attackerId];
  const d = G.pieceAt(game, col, row);
  if (!a || !d || d.side === a.side) return null;
  const L = G.luminanceAt(game, col, row);
  const sup = (side, id) => (typeof G.supportAt === 'function' ? G.supportAt(game, side, col, row, id) || 0 : 0);
  const support = { att: sup(a.side, a.id), def: sup(d.side, d.id) };
  // Extra args (support) are ignored by a 5-arg estimateCombat.
  let pWin = Number(est(a.type, a.hp, d.type, d.hp, L, support.att, support.def));
  if (!Number.isFinite(pWin)) pWin = 0.5;
  pWin = Math.max(0, Math.min(1, pWin));
  return {
    pWin, pct: pctOf(pWin), tone: toneOf(pWin), support,
    lumPct: { att: lumPctOf(G, a, L), def: lumPctOf(G, d, L) },
  };
}

/** The same prediction seen from the defender: chance and tone of the defending side. */
export function defenderView(pred) {
  if (!pred) return null;
  const p = 1 - pred.pWin;
  return { ...pred, pWin: p, pct: pctOf(p), tone: toneOf(p), support: { att: pred.support.def, def: pred.support.att } };
}

const allies = (n) => (n === 1 ? '1 ally' : `${n} allies`);

/** Hint line text, e.g. 'Attack Hex Slinger: 71% chance to win with 2 allies'. */
export function oddsHint(pred, defenderName) {
  if (!pred) return '';
  let s = `Attack ${defenderName}: ${pred.pct}% chance to win`;
  if (pred.support && pred.support.att > 0) s += ` with ${allies(pred.support.att)}`;
  return s;
}

/** Warning when the AI attacks a human piece: 'Dusk attacks your Dawn Lancer. Your chance: 38%'. */
export function aiAttackMessage(attackerSide, defenderType, humanPct) {
  const side = attackerSide === 'dawn' ? 'Dawn' : 'Dusk';
  const name = (UNITS[defenderType] && UNITS[defenderType].name) || 'piece';
  return `${side} attacks your ${name}. Your chance: ${humanPct}%`;
}
