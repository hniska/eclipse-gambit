// Duel Rush: an arcade chain of arena duels. Pure logic (no DOM, no three.js).
//
// The player picks one champion, then fights one duel after another. HP stays
// between duels (a win heals 25% of max HP). After each win the player picks one
// boon. Enemies get stronger. A loss or a draw ends the run. The score goes up
// with each win; the best score is kept in the profile (see profile.js).
//
// A run is a plain object (plus the seeded rng function):
//   { side, seed, rng, duel, champion, hp, boons:{vigor,fury,swift,ally}, score, won, history, over? }
//   duel = the number of duels fought; the next duel has the number duel + 1.
import { UNITS, LEADER } from '../data/units.js';

const other = (side) => (side === 'dawn' ? 'dusk' : 'dawn');

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Player-visible text: ASD-STE100 simple English.
export const BOONS = {
  vigor: { id: 'vigor', name: 'Vigor', max: 3, desc: '+15% max HP. You also get this HP now.' },
  fury: { id: 'fury', name: 'Fury', max: 3, desc: '+12% damage for all your attacks.' },
  swift: { id: 'swift', name: 'Swift', max: 3, desc: '+8% speed. Your dash is ready 15% sooner.' },
  ally: { id: 'ally', name: 'Ally', max: 2, desc: 'An ally hits your enemy one more time in each duel.' },
  mend: { id: 'mend', name: 'Mend', max: Infinity, desc: 'Get all your HP back now.' },
};
export const BOON_IDS = Object.keys(BOONS);

export const BOSS_EVERY = 5;
export const WIN_HEAL = 0.25;

function pick(rng, list) { return list[Math.floor(rng() * list.length) % list.length]; }
function pickN(rng, list, n) {
  const pool = list.slice();
  const out = [];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(rng() * pool.length) % pool.length, 1)[0]);
  return out;
}

export function createRun({ side = 'dawn', seed } = {}) {
  const s = seed != null ? seed >>> 0 : (Math.random() * 2 ** 32) >>> 0;
  return {
    side, seed: s, rng: mulberry32(s),
    duel: 0, champion: null, hp: 0,
    boons: { vigor: 0, fury: 0, swift: 0, ally: 0 },
    score: 0, won: 0, history: [], over: false,
  };
}

/** Units that a player can pick as a champion on `side` (no leader, no spirit). */
export function championPool(side) {
  return Object.keys(UNITS).filter((t) => {
    const u = UNITS[t];
    return u.side === side && !u.leader && u.role !== 'spirit';
  });
}

/** Three distinct champion types of run.side. */
export function championOffers(run) {
  return pickN(run.rng, championPool(run.side), 3);
}

export function pickChampion(run, type) {
  const u = UNITS[type];
  if (!u || u.side !== run.side || u.leader || u.role === 'spirit') throw new Error('bad champion ' + type);
  run.champion = type;
  run.hp = u.hp;
  return run;
}

export function maxHp(run) {
  return Math.round(UNITS[run.champion].hp * (1 + 0.15 * run.boons.vigor));
}

export const hpMultFor = (n) => Math.min(1.4, 0.8 + 0.06 * (n - 1));
export const levelFor = (n) => (n <= 2 ? 'easy' : n <= 5 ? 'normal' : 'hard');
export const isBossDuel = (n) => n % BOSS_EVERY === 0;

/** Enemy pool for duel n: other-side units (no leader). Spirits of the other side from duel 3. */
export function enemyPool(side, n) {
  const foe = other(side);
  return Object.keys(UNITS).filter((t) => {
    const u = UNITS[t];
    if (u.side !== foe || u.leader) return false;
    if (u.role === 'spirit') return n >= 3;
    return true;
  });
}

/** The enemy of the next duel: { type, hpMult, level, boss, n }. Call it once for each duel (it uses the rng). */
export function nextEnemy(run) {
  const n = run.duel + 1;
  const level = levelFor(n);
  if (isBossDuel(n)) {
    return { type: LEADER[other(run.side)], hpMult: hpMultFor(n) + 0.2, level, boss: true, n };
  }
  const recent = run.history.slice(-2).map((h) => h.type);
  let pool = enemyPool(run.side, n).filter((t) => !recent.includes(t));
  if (!pool.length) pool = enemyPool(run.side, n);
  return { type: pick(run.rng, pool), hpMult: hpMultFor(n), level, boss: false, n };
}

export function enemyHp(enemy) {
  return Math.round(UNITS[enemy.type].hp * enemy.hpMult);
}

/** A CombatSetup for the duel. The human champion is the attacker. */
export function duelSetup(run, enemy) {
  const hpMax = maxHp(run);
  const ehp = enemyHp(enemy);
  return {
    attacker: { pieceId: null, type: run.champion, side: run.side, hp: Math.min(run.hp, hpMax), hpMax, bonus: 0, support: run.boons.ally },
    defender: { pieceId: null, type: enemy.type, side: other(run.side), hp: ehp, hpMax: ehp, bonus: 0, support: 0 },
    col: 4, row: 4, luminance: 0.5, isSpirit: false, arcade: true, // arcade: no board (no NEXUS, no roles on the versus card)
  };
}

/** Apply the boons to a combat fighter (after createCombat). Mutates f. */
export function applyBoons(f, boons) {
  if (!f || !boons) return f;
  const fury = boons.fury || 0, swift = boons.swift || 0;
  f.power = (f.power || 1) * (1 + 0.12 * fury);
  f.speed *= 1 + 0.08 * swift;
  f.dashCdMax *= Math.max(0.55, 1 - 0.15 * swift);
  return f;
}

export function duelScore(enemy, n, { flawless = false } = {}) {
  let s = Math.round(UNITS[enemy.type].hp * enemy.hpMult * (1 + 0.1 * n));
  if (flawless) s += 50;
  if (enemy.boss) s += 100;
  return s;
}

/**
 * Book the result of one duel. result = CombatResult {attackerHp, defenderHp} (human = attacker).
 * startHp = the champion HP at the duel start. Returns
 * { win, n, score, flawless, boss, healed, hpLeft }.
 */
export function afterDuel(run, result, enemy, startHp) {
  const n = run.duel + 1;
  run.duel = n;
  const hpLeft = Math.max(0, result.attackerHp);
  const win = result.attackerHp > 0 && result.defenderHp <= 0;
  const draw = !win && (result.attackerHp > 0) === (result.defenderHp > 0); // both fell (or both stand)
  const entry = { n, type: enemy.type, boss: !!enemy.boss, win, draw, hpLeft, score: 0, flawless: false };
  run.history.push(entry);
  if (!win) {
    run.over = true;
    run.hp = hpLeft;
    return { win: false, draw, n, score: 0, flawless: false, boss: !!enemy.boss, healed: 0, hpLeft };
  }
  const flawless = hpLeft >= startHp;
  const score = duelScore(enemy, n, { flawless });
  const mh = maxHp(run);
  const hp = Math.min(mh, hpLeft + Math.round(WIN_HEAL * mh));
  const healed = hp - Math.min(hpLeft, mh);
  run.hp = hp;
  run.score += score;
  run.won++;
  Object.assign(entry, { score, flawless });
  return { win: true, draw: false, n, score, flawless, boss: !!enemy.boss, healed, hpLeft };
}

/** Up to three distinct boon ids. Mend is always one of them when HP is not full. */
export function boonOffers(run) {
  const open = ['vigor', 'fury', 'swift', 'ally'].filter((id) => run.boons[id] < BOONS[id].max);
  const hurt = run.hp < maxHp(run);
  const out = hurt ? ['mend', ...pickN(run.rng, open, 2)] : pickN(run.rng, open, 3);
  if (out.length < 3 && !out.includes('mend')) out.push('mend');
  return out;
}

export function chooseBoon(run, id) {
  const b = BOONS[id];
  if (!b) throw new Error('bad boon ' + id);
  if (id === 'mend') { run.hp = maxHp(run); return run; }
  if (run.boons[id] >= b.max) throw new Error('boon at max ' + id);
  const before = maxHp(run);
  run.boons[id]++;
  if (id === 'vigor') run.hp = Math.min(maxHp(run), run.hp + (maxHp(run) - before));
  return run;
}

/** Short text for a boon stack, e.g. 'Fury 2'. */
export function boonList(run) {
  return ['vigor', 'fury', 'swift', 'ally'].filter((id) => run.boons[id] > 0).map((id) => `${BOONS[id].name} ${run.boons[id]}`);
}
