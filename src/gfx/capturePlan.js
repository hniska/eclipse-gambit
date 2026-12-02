// Capture cinematic plan. Pure logic: no DOM, no three.js.
// planCapture() reads the events of resolveCombat and the CombatSetup and returns a timeline that
// boardView.animateCapture() plays: the loser shatters, a ring and a light pillar rise in the
// winner colour, and the winner lands on the square. A fallen leader adds a big ring.
import { UNITS } from '../data/units.js';

const other = (s) => (s === 'dawn' ? 'dusk' : 'dawn');

// Timeline (seconds). Normal capture <= 1.2 s, leader <= 2.0 s.
export const STEP = {
  shatter: { at: 0, dur: 0.35 },
  shatter2: { at: 0.12, dur: 0.35 },
  ring: { at: 0.05, dur: 0.7 },
  pillar: { at: 0.05, dur: 0.9 },
  land: { at: 0.45, dur: 0.3 },
  bigRing: { at: 0.8, dur: 1.0 },
};

/**
 * events: ActionResult.events of resolveCombat. game: state after the combat. combat: the CombatSetup.
 * Returns null when nothing died (no capture to show).
 */
export function planCapture(events, game, combat) {
  if (!combat || !Array.isArray(events)) return null;
  const deaths = events.filter((e) => e && e.type === 'death');
  if (!deaths.length) return null;
  const end = events.find((e) => e && e.type === 'combatEnd') || {};
  const typeOf = (id) => (game && game.pieces && game.pieces[id] && game.pieces[id].type) || null;
  const sideOf = (id) => (game && game.pieces && game.pieces[id] && game.pieces[id].side) || null;
  const both = deaths.length >= 2;
  const attackerWon = !both && (end.attackerWon != null ? !!end.attackerWon : deaths[0].pieceId === combat.defender.pieceId);
  const winnerSide = both ? null : attackerWon ? combat.attacker.side : combat.defender.side;
  const loserIds = deaths.map((e) => e.pieceId);
  const loserSide = both ? sideOf(loserIds[0]) || combat.defender.side : other(winnerSide);
  const loserType = both ? combat.defender.type : (typeOf(loserIds[0]) || (attackerWon ? combat.defender.type : combat.attacker.type));
  const leaderFell = loserIds.some((id) => { const t = typeOf(id); return !!(t && UNITS[t] && UNITS[t].leader); });
  const winnerId = both ? null : attackerWon ? combat.attacker.pieceId || null : combat.defender.pieceId || null;

  const steps = [];
  const add = (kind, s, extra) => steps.push({ kind, at: s.at, dur: s.dur, ...extra });
  add('shatter', STEP.shatter, { pieceId: loserIds[0] });
  if (both && loserIds[1]) add('shatter', STEP.shatter2, { pieceId: loserIds[1] });
  add('ring', STEP.ring);
  add('pillar', STEP.pillar);
  if (!both && winnerId) add('land', STEP.land, { pieceId: winnerId });
  if (leaderFell) add('bigRing', STEP.bigRing);
  steps.sort((a, b) => a.at - b.at);
  const total = Math.round(Math.max(...steps.map((s) => s.at + s.dur)) * 1000) / 1000;

  return {
    col: combat.col, row: combat.row, winnerSide, loserSide, loserType, attackerWon, both, leaderFell,
    winnerId, loserIds, steps, total,
  };
}
