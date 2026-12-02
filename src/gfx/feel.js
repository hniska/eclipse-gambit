// Pure game-feel rules for the arena view. No three.js and no DOM, so node tests can check them.
// All of this is visual only: it never changes the combat sim (the sim is deterministic and networked).

// Distance along a ray (origin x,y; unit direction dx,dy) to the first solid pillar or the arena wall.
// The beam telegraph uses it, so the player sees where a pillar stops the beam.
export function rayLength(pillars, x, y, dx, dy, maxLen, pierce = false, hx = 18, hy = 11) {
  let best = maxLen;
  if (dx > 1e-6) best = Math.min(best, (hx - x) / dx); else if (dx < -1e-6) best = Math.min(best, (-hx - x) / dx);
  if (dy > 1e-6) best = Math.min(best, (hy - y) / dy); else if (dy < -1e-6) best = Math.min(best, (-hy - y) / dy);
  if (!pierce && pillars) {
    for (const p of pillars) {
      if (!p.solid) continue;
      const ox = p.x - x, oy = p.y - y, along = ox * dx + oy * dy;
      if (along < -p.r || along > best + p.r) continue;
      const perp2 = ox * ox + oy * oy - along * along;
      if (perp2 >= p.r * p.r) continue;
      const t = along - Math.sqrt(p.r * p.r - perp2);
      if (t >= 0 && t < best) best = t;
    }
  }
  return Math.max(0.5, best);
}

// Feedback for one 'hit' event. killed: the target has no HP left (the sim may not set e.kill).
//   stop: hit-stop time in real seconds (0 = none), trauma: camera shake added (0..1), kick: camera punch in units.
export function hitFeel(e, killed = false) {
  const dmg = Math.max(0, +e.damage || 8);
  const soft = e.kind === 'cone';          // breath ticks: small and frequent
  const crit = !!e.crit, kill = !!e.kill || !!killed;
  const heavy = crit || kill || dmg >= 14;
  const stop = heavy && !soft ? (kill ? 0.12 : crit ? 0.1 : dmg >= 25 ? 0.085 : 0.06) : 0;
  const trauma = soft ? 0.03 : Math.min(0.42, 0.06 + dmg / 75) + (crit ? 0.15 : 0);
  const kick = soft ? 0 : Math.min(0.3, dmg / 90) * (crit ? 1.5 : 1);
  return { dmg, soft, crit, kill, heavy, stop, trauma, kick };
}

// Camera shake amplitude in world units. Zero when the user asks for reduced motion.
export function shakeAmplitude(trauma, zoom = 1, reduceMotion = false) {
  if (reduceMotion || !(trauma > 0)) return 0;
  const t = Math.min(1, trauma);
  return t * Math.sqrt(t) * 0.9 * zoom;
}

// Dash cooldown arc fill (0..1, 1 = ready), or null when the fighter has no dash (fields absent).
export function dashReadyFraction(f) {
  if (!f || !(f.dashCdMax > 0)) return null;
  if (!(f.dashCd > 0)) return 1;
  return Math.max(0, Math.min(1, 1 - f.dashCd / f.dashCdMax));
}

// Low HP danger cue: true under 25 % HP while alive.
export function isLowHp(f) {
  return !!f && f.hp > 0 && f.hpMax > 0 && f.hp / f.hpMax < 0.25;
}

// ───────────────────────────── knockout finisher ─────────────────────────────
// Visual time scale after a knockout. t = real seconds since c.over.
// A short freeze (0), then slow motion that eases back to normal speed by 1.6 s.
const smooth = (a, b, x) => { const u = Math.max(0, Math.min(1, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
export function slowmoScale(t) {
  if (!(t >= 0.12)) return 0;
  return Math.min(1, 0.15 + 0.85 * smooth(0.12, 1.6, t));
}
// Real seconds the arena stays on screen after a knockout, before the result banner.
export const FINISH_HOLD = 1.8;

// Name of the finishing blow, by the attack kind of the last hit.
const KILL_WORD = {
  beam: 'PIERCED', nova: 'ERASED', melee: 'CUT DOWN', cone: 'BURNED', wave: 'CRUSHED',
  ally: 'AMBUSHED', zone: 'STRUCK DOWN', bolt: 'SHATTERED', spread: 'SHATTERED', orb: 'SHATTERED',
};
// Knockout callout. info = { winner, winnerHpFrac, winnerTaken, winnerMinHpFrac, killKind, crit, draw }.
// tier: 3 = rare and big, 2 = strong, 1 = normal.
// info.loserView: the only person in the duel lost. Then the praise words for the enemy
// (FLAWLESS, CLUTCH, COMEBACK) change to words that tell the player what happened.
export function finishCallout(info = {}) {
  if (info.draw || info.winner === 'draw') return { text: 'DOUBLE KNOCKOUT', tier: 3 };
  const hp = +info.winnerHpFrac, minHp = info.winnerMinHpFrac != null ? +info.winnerMinHpFrac : hp;
  const lv = !!info.loserView, kill = KILL_WORD[info.killKind] || 'KNOCKOUT';
  if (!(info.winnerTaken > 0)) return lv ? { text: 'NO HITS', tier: 2 } : { text: 'FLAWLESS', tier: 3 };
  if (hp < 0.15) return lv ? { text: 'ALMOST WON', tier: 2 } : { text: 'CLUTCH', tier: 3 };
  if (minHp < 0.25 && hp >= 0.15) return lv ? { text: kill, tier: 1 } : { text: 'COMEBACK', tier: 3 };
  if (info.crit) return { text: 'COUNTER KILL', tier: 2 };
  return { text: kill, tier: 1 };
}

// Times for the end of a duel. hold = real seconds of the knockout finisher in the arena;
// resultMs = how long the result banner stays; skipMs = a tap or key before this does not close it.
// With no person in the duel (demo, AI only) the end is short. A tip after a loss gets more time,
// and a longer skip guard, because the player can still press fight keys at that moment.
// duel = index of the duel in the game (1 = first): after duel 3 a result with no tip is shorter.
// skipHold = real seconds after the knockout from which a tap or a key may end the hold early.
export function duelEndTiming({ humans = 0, tip = false, duel = 1 } = {}) {
  if (!humans) return { hold: 1.2, resultMs: 1500, skipMs: 700, skipHold: 0.6 };
  if (tip) return { hold: FINISH_HOLD, resultMs: 3400, skipMs: 1500, skipHold: 0.7 };
  return { hold: FINISH_HOLD, resultMs: duel > 3 ? 1800 : 2600, skipMs: 700, skipHold: 0.7 };
}
