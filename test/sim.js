// Test helper: stochastic combat resolver driven by estimateCombat.
import { resolveCombat } from '../src/rules/game.js';
import { estimateCombat } from '../src/rules/ai.js';

/** Resolve s.pendingCombat with a random result. `rng` returns 0..1. */
export function resolveRandom(s, rng = Math.random) {
  const c = s.pendingCombat;
  const a = c.attacker;
  const d = c.defender;
  // estimateCombat wants HP without the bonus, so remove the bonus first.
  const p = estimateCombat(a.type, a.hp - a.bonus, d.type, d.hp - d.bonus, c.luminance);
  const attWins = rng() < p;
  const keep = 0.15 + 0.6 * rng();
  return attWins
    ? resolveCombat(s, { attackerHp: Math.max(1, Math.round(a.hp * keep)), defenderHp: 0 })
    : resolveCombat(s, { attackerHp: 0, defenderHp: Math.max(1, Math.round(d.hp * keep)) });
}
