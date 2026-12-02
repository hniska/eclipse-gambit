// Board announcer: turns board events into short callouts ('FIRST BLOOD', 'DOMINATION BROKEN').
// Pure logic: no DOM. main.js shows the callouts (element .eg-callout) and plays the sfx.
//
// Queue rules: per-key cooldown KEY_COOLDOWN s, global gap GLOBAL_GAP s between two callouts,
// at most QUEUE_MAX waiting (the lowest priority is dropped), items older than MAX_AGE s expire.
import { UNITS, SPELLS } from '../data/units.js';

export const KEY_COOLDOWN = 1.2;
export const GLOBAL_GAP = 0.9;
export const QUEUE_MAX = 3;
export const MAX_AGE = 4;

// Priorities (higher shows first). Tier 2 = big callout with the herald sfx.
export const PRIO = { leader: 9, domWarn: 8, capWin: 7, domBreak: 6, firstBlood: 5, comeback: 4, domTake: 3, tide: 2, spell: 1 };

const SIDE_UP = { dawn: 'DAWN', dusk: 'DUSK' };
const other = (s) => (s === 'dawn' ? 'dusk' : 'dawn');
const defaultNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;

/** Small snapshot of the board used by feed() to see changes (alive pieces, captures). */
export function infoOf(game) {
  const alive = { dawn: 0, dusk: 0 };
  if (game && game.pieces) for (const id in game.pieces) { const p = game.pieces[id]; if (p.alive && alive[p.side] != null) alive[p.side]++; }
  const cap = game && game.captures;
  return { alive, captures: cap ? { dawn: cap.dawn || 0, dusk: cap.dusk || 0 } : null };
}

export function createAnnouncer({ now = defaultNow } = {}) {
  let queue = [];
  let seq = 0;
  let lastKey = {};
  let lastAny = -Infinity;
  let blood = false;

  /** Queue a callout. Returns false when the key is on cooldown. */
  function push(key, text, tier = 1, prio = 0, side = null) {
    const t = now();
    if (t - (lastKey[key] ?? -Infinity) < KEY_COOLDOWN) return false;
    const same = queue.find((q) => q.key === key);
    if (same) { Object.assign(same, { text, tier, prio, side, t }); return true; }
    queue.push({ key, text, tier: tier === 2 ? 2 : 1, prio, side, seq: seq++, t });
    if (queue.length > QUEUE_MAX) {
      let drop = queue[0];
      for (const q of queue) if (q.prio < drop.prio) drop = q; // ties: the oldest goes
      queue.splice(queue.indexOf(drop), 1);
    }
    return queue.some((q) => q.key === key);
  }

  /** The callout to show at time t, or null (gap not over, or nothing waiting). */
  function next(t = now()) {
    queue = queue.filter((q) => t - q.t <= MAX_AGE);
    if (!queue.length || t - lastAny < GLOBAL_GAP) return null;
    let best = null;
    for (const q of queue) {
      if (t - (lastKey[q.key] ?? -Infinity) < KEY_COOLDOWN) continue;
      if (!best || q.prio > best.prio || (q.prio === best.prio && q.seq < best.seq)) best = q;
    }
    if (!best) return null;
    queue.splice(queue.indexOf(best), 1);
    lastKey[best.key] = t;
    lastAny = t;
    const { key, text, tier, prio, side } = best;
    return { key, text, tier, prio, side };
  }

  /** Board events -> callouts. prev = infoOf(game) from before these events (or null). */
  function feed(events, game, prev) {
    if (!Array.isArray(events) || !game) return [];
    const said = [];
    // The game ends in this batch: the win screen opens right after the capture cinematic and
    // would hide any callout, so say nothing (the win screen tells the player).
    if (events.some((e) => e && e.type === 'win')) { queue = []; return said; }
    const say = (key, text, tier, prio, side) => {
      if (push(key, text, tier, prio, side)) said.push(key);
    };
    const deaths = events.filter((e) => e && e.type === 'death');
    for (const e of events) {
      if (!e) continue;
      switch (e.type) {
        case 'death': {
          const p = game.pieces[e.pieceId];
          if (!blood) { blood = true; say('firstBlood', 'FIRST BLOOD', 2, PRIO.firstBlood, p ? other(p.side) : null); }
          const u = p && UNITS[p.type];
          if (u && u.leader) say('leader:' + p.side, `${u.name.toUpperCase()} HAS FALLEN`, 2, PRIO.leader, p.side);
          break;
        }
        case 'dominate': {
          const need = e.need ?? (game.rules && game.rules.dominateRounds);
          if (!need || !SIDE_UP[e.side] || e.count >= need) break;
          if (e.count === need - 1) say('dom:' + e.side, `${SIDE_UP[e.side]} HOLDS THE NEXUS: 1 ROUND LEFT`, 2, PRIO.domWarn, e.side);
          else say('dom:' + e.side, `${SIDE_UP[e.side]} TAKES CONTROL`, 1, PRIO.domTake, e.side);
          break;
        }
        case 'dominateBreak':
          say('domBreak', 'DOMINATION BROKEN', 2, PRIO.domBreak, e.side ? other(e.side) : null);
          break;
        case 'tide':
          if (e.phase === 4) say('tide', 'HIGH TIDE: DAWN RISES', 1, PRIO.tide, 'dawn');
          else if (e.phase === 0) say('tide', 'LOW TIDE: DUSK RISES', 1, PRIO.tide, 'dusk');
          break;
        case 'spell': {
          const sp = SPELLS[e.spell];
          if (sp) say('spell', sp.name.toUpperCase(), 1, PRIO.spell, e.side || null);
          break;
        }
        default: break;
      }
    }
    // One more capture wins (only on the change).
    const R = game.rules;
    if (R && R.winCaptures && game.captures) {
      for (const side of ['dawn', 'dusk']) {
        const n = game.captures[side] || 0, before = prev && prev.captures ? prev.captures[side] : -1;
        if (n === R.winCaptures - 1 && before < n) say('capWin:' + side, `${SIDE_UP[side]}: ONE MORE CAPTURE TO WIN`, 2, PRIO.capWin, side);
      }
    }
    // Comeback: the side with >= 3 fewer living pieces wins a duel.
    if (prev && prev.alive && deaths.length === 1 && events.some((e) => e && e.type === 'combatEnd')) {
      const dead = game.pieces[deaths[0].pieceId];
      if (dead) {
        const win = other(dead.side);
        if (prev.alive[win] <= prev.alive[dead.side] - 3) say('comeback', 'COMEBACK', 1, PRIO.comeback, win);
      }
    }
    return said;
  }

  /** New game: clear the queue and the cooldowns. */
  function reset(game) {
    queue = []; lastKey = {}; lastAny = -Infinity;
    blood = !!(game && game.pieces && Object.values(game.pieces).some((p) => !p.alive));
  }

  return { push, next, feed, reset, get size() { return queue.length; }, get pending() { return queue.map((q) => q.key); } };
}
