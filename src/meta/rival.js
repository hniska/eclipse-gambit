// Named rivals, adaptive duel skill and rate-limited barks. Pure logic (no DOM).
//
// A single-player game gets one rival. The rival has an arena fighting style
// (deltas on the arena AI knobs, see styleKnobs in src/combat/ai.js) and a
// voice (src/data/barks.js). The duel skill follows the player inside a band
// around the chosen level.

import { BARKS } from '../data/barks.js';

export const RIVALS = [
  {
    id: 'warden', name: 'Warden Oriel', title: 'The patient wall', sigilColor: '#7fcfc2',
    tip: 'Defends and waits for your mistake.',
    style: { dodge: 0.1, engage: -0.15, dashUse: 0.05 },
  },
  {
    id: 'gambler', name: 'Vex the Bold', title: 'All in, every time', sigilColor: '#ff7a4d',
    tip: 'Rushes in and trades hits. Dash away.',
    style: { engage: 0.25, dodge: -0.1, fireOk: 0.2 },
  },
  {
    id: 'caller', name: 'Sable Tidecaller', title: 'Reads the tide', sigilColor: '#8f9cff',
    tip: 'Aims where you go. Change your path.',
    style: { lead: 0.15, dashErr: -0.02, dashUse: 0.1 },
  },
];

export const rivalById = (id) => RIVALS.find((r) => r.id === id) || null;

// Integer hash -> uint32 (deterministic, spreads close seeds).
function mix(n) {
  let h = (Number(n) | 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

// Seeded RNG (mulberry32), 0..1.
export function rng(seed) {
  let a = mix(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic rival for a seed. */
export function pickRival(seed) {
  return RIVALS[mix(seed) % RIVALS.length];
}

// ── adaptive skill (0 = easy, 0.5 = normal, 1 = hard) ──
export const SKILL_START = { easy: 0.2, normal: 0.5, hard: 0.8 };
export const SKILL_STEP = 0.07;
export const SKILL_BAND = 0.2;

export function skillStart(level) {
  return SKILL_START[level] ?? SKILL_START.normal;
}

/** After a duel: the AI gets better when the human wins, and worse when the human loses. */
export function updateSkill(skill, base, humanWon) {
  const next = skill + (humanWon ? SKILL_STEP : -SKILL_STEP);
  const lo = Math.max(0.05, base - SKILL_BAND), hi = Math.min(0.95, base + SKILL_BAND);
  return Math.round(Math.max(lo, Math.min(hi, next)) * 1e6) / 1e6;
}

/**
 * Who won a board duel. events: the events of G.resolveCombat; combat: the
 * combat setup of that duel (from the 'combat' event); aiSide: the rival side.
 * Returns 'human' | 'ai' | 'both' (both fighters fell) | null (no duel result).
 * Human won = only AI-side pieces died (a spirit that falls has no piece: the
 * combatEnd flags then tell).
 */
export function duelOutcome(events, combat, aiSide, sideOf) {
  const end = events.find((e) => e.type === 'combatEnd');
  const deaths = events.filter((e) => e.type === 'death').map((e) => sideOf(e.pieceId)).filter(Boolean);
  if (!end && !deaths.length) return null;
  const aiDied = deaths.includes(aiSide), humanDied = deaths.some((s) => s !== aiSide);
  if (aiDied && humanDied) return 'both';
  if (aiDied) return 'human';
  if (humanDied) return 'ai';
  if (end && combat) {
    const win = end.attackerWon ? combat.attacker.side : end.defenderWon ? combat.defender.side : null;
    if (win) return win === aiSide ? 'ai' : 'human';
  }
  return null;
}

/**
 * The bark key for a duel result (out: 'human' | 'ai').
 * hero: the human fighter piece after the duel ({hp}) or null (it died, or a spirit).
 * hpBefore: its board HP before the duel. regen: HP it got back from round regen
 * in the same event batch (not counted). leader: the AI fighter after the duel,
 * {isLeader, alive, hp, maxHp} or null.
 * - playerFlawless: the human won and its piece has all the HP it had before.
 * - aiLeaderHurt: the AI won with its leader, but the leader has < 40% HP.
 */
export const LEADER_HURT_FRAC = 0.4;
export function duelBarkKey({ out, hero = null, hpBefore = null, regen = 0, leader = null } = {}) {
  if (out === 'human') {
    if (hero && hpBefore != null && hero.hp - (regen || 0) >= hpBefore) return 'playerFlawless';
    return 'aiLosesDuel';
  }
  if (out === 'ai') {
    if (leader && leader.isLeader && leader.alive && leader.hp < leader.maxHp * LEADER_HURT_FRAC) return 'aiLeaderHurt';
    return 'aiWinsDuel';
  }
  return null;
}

// ── barks ──
export const FORCED_KEYS = ['intro', 'gameWinAi', 'gameWinPlayer'];
export const DUEL_KEYS = ['aiWinsDuel', 'aiLosesDuel', 'playerFlawless'];
export const BARK_GAP_TURNS = 2;
export const DUEL_BARK_CHANCE = 0.6;
const MEMORY = 3;

/**
 * Returns say(key, {turn, force}) -> line or null.
 * - Never one of the last 3 lines.
 * - A normal bark needs >= 2 board turns since the last bark. The intro does
 *   not count, so the first duel can get a bark.
 * - Forced keys (intro, game end) and force:true always speak.
 * - Duel-result keys speak with a 60% chance (seeded).
 */
export function createBarker({ rival, seed = 1, lines = BARKS } = {}) {
  const book = (rival && lines[rival.id]) || {};
  const rand = rng(seed);
  const recent = [];
  let lastTurn = -Infinity;
  return function say(key, { turn = 0, force = false } = {}) {
    const pool = book[key];
    if (!pool || !pool.length) return null;
    const forced = force || FORCED_KEYS.includes(key);
    if (!forced) {
      if (turn - lastTurn < BARK_GAP_TURNS) return null;
      if (DUEL_KEYS.includes(key) && rand() >= DUEL_BARK_CHANCE) return null;
    }
    let free = pool.filter((l) => !recent.includes(l));
    if (!free.length) free = pool; // a pool smaller than the memory: allow a repeat
    const line = free[Math.floor(rand() * free.length)];
    recent.push(line);
    if (recent.length > MEMORY) recent.shift();
    if (key !== 'intro') lastTurn = Math.max(lastTurn, turn);
    return line;
  };
}
