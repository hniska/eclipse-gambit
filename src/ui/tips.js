// One short tip after a lost duel (single human player only). Pure logic, no DOM.
// summary: from createDuelTracker().summary(). humanType / enemyType: unit types as they fought
// (for a Mimic, pass its form). ctx: { bonusPct } = the luminance HP bonus of the human side in percent.
import { UNITS } from '../data/units.js';

export const TIP_MAX = 70;
const RANGED = new Set(['bolt', 'spread', 'orb', 'wave', 'beam']);
const attackOf = (type) => (UNITS[type] && UNITS[type].combat && UNITS[type].combat.attack) || null;

export const TIPS = {
  dash: 'Press Dash to dodge. You cannot be hit while you dash.',
  beam: 'The beam glows before it fires. Dash to the side.',
  melee: 'Keep your distance. Dash away when the blade comes close.',
  guard: 'Shots do less damage to this unit. Use close attacks or orbs.',
  aim: 'Aim in front of a moving target.',
  tide: 'You fought on a bad square. Look at the tide first.',
  pickups: 'Take the orbs in the middle. They can turn a duel.',
  zone: 'Watch the floor. Move out of the glowing circles.',
  counter: 'Dash through an attack at the last moment for a counter hit.',
};

// Returns the key of the first rule that applies (see TIPS).
export function tipKey(summary, humanSide, humanType, enemyType, ctx = {}) {
  const enemySide = humanSide === 'dawn' ? 'dusk' : 'dawn';
  const me = (summary && summary[humanSide]) || {};
  const foe = (summary && summary[enemySide]) || {};
  const myAtk = attackOf(humanType), foeAtk = attackOf(enemyType);
  const ranged = RANGED.has(myAtk);
  const taken = me.taken || 0;
  if (!(me.dashes > 0)) return 'dash';
  if (foeAtk === 'beam' && taken > 0 && ((me.takenByKind && me.takenByKind.beam) || 0) >= 0.4 * taken) return 'beam';
  if (foeAtk === 'melee' && ranged) return 'melee';
  const guard = (UNITS[enemyType] && UNITS[enemyType].combat && UNITS[enemyType].combat.guard) || 0;
  if (guard >= 0.35 && ranged) return 'guard';
  if (ranged && (me.fires || 0) >= 6 && (me.hits || 0) / me.fires < 0.3) return 'aim';
  if (ctx.bonusPct != null && ctx.bonusPct <= -9) return 'tide';
  if ((foe.pickups || 0) >= (me.pickups || 0) + 2) return 'pickups';
  const hpMax = me.hpMax || 0;
  if (hpMax > 0 && (me.zoneTaken || 0) >= 0.15 * hpMax) return 'zone';
  return 'counter';
}

export function tipFor(summary, humanSide, humanType, enemyType, ctx = {}) {
  const t = TIPS[tipKey(summary, humanSide, humanType, enemyType, ctx)] || TIPS.counter;
  return t.length <= TIP_MAX ? t : t.slice(0, TIP_MAX);
}
