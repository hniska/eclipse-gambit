// Duel tracker: counts what happens in one arena duel (from the combat events), for the
// in-duel callouts (FIRST BLOOD, COMBO xN) and the result screen (stat line, tip).
// Pure logic: no DOM, no three.js. Presentation only, it never changes the sim.

const SIDES = ['dawn', 'dusk'];
const COMBO_WINDOW = 3;      // seconds: hits of one side inside this window count as a combo
const COMBO_MIN = 3;         // first combo callout at 3 hits
const CALLOUT_GAP = 1.2;     // seconds between two live callouts
const FIRST_BLOOD_DMG = 6;   // the first hit with at least this damage is FIRST BLOOD

function emptySide() {
  return {
    dealt: 0, taken: 0, hits: 0, fires: 0, dodges: 0, dashes: 0, pickups: 0, zoneTaken: 0,
    takenByKind: {}, minHpFrac: 1, hpFrac: 1, hpMax: 0, bestCombo: 0,
  };
}

// c: CombatState (read only: time, fighters). setup: CombatSetup (optional).
export function createDuelTracker(c, setup) {
  const s = { dawn: emptySide(), dusk: emptySide() };
  for (const side of SIDES) {
    const f = c && c.fighters && c.fighters[side];
    if (f) { s[side].hpMax = f.hpMax; s[side].hpFrac = f.hpMax > 0 ? Math.max(0, f.hp / f.hpMax) : 1; s[side].minHpFrac = s[side].hpFrac; }
  }
  const combo = { dawn: [], dusk: [] };     // hit times of the running combo
  const told = { dawn: 0, dusk: 0 };        // highest combo count already called out in this streak
  let firstBlood = null;
  let lastHit = null;
  let killHit = null;   // the hit that took a fighter to 0 HP
  let lastCalloutT = -Infinity;
  let pending = [];
  let lastT = 0;

  const now = (e) => {
    const t = e && e.t != null ? +e.t : c && c.time != null ? +c.time : lastT;
    lastT = t;
    return t;
  };
  function push(t, co) {
    if (t - lastCalloutT < CALLOUT_GAP) return false;
    lastCalloutT = t;
    pending.push(co);
    return true;
  }

  function onEvent(e) {
    if (!e || !e.type) return pending;
    const t = now(e);
    const side = SIDES.includes(e.side) ? e.side : null;
    switch (e.type) {
      case 'hit': {
        const dmg = Math.max(0, +e.damage || 0);
        const tgt = SIDES.includes(e.target) ? e.target : null;
        const zone = e.kind === 'zone' || e.kind === 'ally';
        if (tgt) {
          s[tgt].taken += dmg;
          s[tgt].takenByKind[e.kind || 'other'] = (s[tgt].takenByKind[e.kind || 'other'] || 0) + dmg;
          if (zone) s[tgt].zoneTaken += dmg;
          if (dmg > 0) { combo[tgt].length = 0; told[tgt] = 0; }   // a hit taken breaks the combo of the target
        }
        // Zone hazards have no fighter behind them; an ally strike counts for its side.
        if (side && e.kind !== 'zone') {
          s[side].dealt += dmg;
          if (e.kind !== 'cone') s[side].hits++;
        }
        lastHit = { side, kind: e.kind || null, crit: !!e.crit };
        if (e.kill && !killHit) killHit = { ...lastHit };
        if (!firstBlood && side && dmg >= FIRST_BLOOD_DMG && e.kind !== 'zone') {
          firstBlood = side;
          push(t, { text: 'FIRST BLOOD', tier: 2, side, key: 'firstBlood' });
        }
        // Combo: cone ticks do not count.
        if (side && e.kind !== 'cone' && e.kind !== 'zone' && dmg > 0) {
          const list = combo[side];
          while (list.length && t - list[0] > COMBO_WINDOW) list.shift();
          if (!list.length) told[side] = 0;      // a new streak
          list.push(t);
          const n = list.length;
          if (n > s[side].bestCombo) s[side].bestCombo = n;
          // Call out x3, then only new highs of the streak, 2 or more above the last call.
          if (n >= COMBO_MIN && (told[side] === 0 || n >= told[side] + 2) && push(t, { text: `COMBO x${n}`, tier: n >= 5 ? 2 : 1, side, key: 'combo' })) told[side] = n;
        }
        break;
      }
      case 'fire': if (side) s[side].fires++; break;
      case 'dodge': if (side) s[side].dodges++; break;
      case 'dash': if (side) s[side].dashes++; break;
      case 'pickup': if (side) s[side].pickups++; break;
      default: break;
    }
    return pending;
  }

  return {
    onEvent(e) { onEvent(e); },
    // Feed one event (optional) and return the live callout requests made since the last call:
    // [{ text, tier, side, key }]. At most one callout per 1.2 s.
    callouts(e) {
      if (e) onEvent(e);
      const out = pending; pending = [];
      return out;
    },
    tick(cs) {
      const cc = cs || c;
      if (cc && cc.time != null) lastT = +cc.time;
      for (const side of SIDES) {
        const f = cc && cc.fighters && cc.fighters[side];
        if (!f || !(f.hpMax > 0)) continue;
        const frac = Math.max(0, f.hp / f.hpMax);
        s[side].hpMax = f.hpMax; s[side].hpFrac = frac;
        if (frac < s[side].minHpFrac) s[side].minHpFrac = frac;
      }
    },
    summary() {
      const out = { time: c && c.time != null ? +c.time : lastT, firstBlood, lastHit: lastHit && { ...lastHit }, killHit: killHit && { ...killHit } };
      for (const side of SIDES) out[side] = { ...s[side], takenByKind: { ...s[side].takenByKind } };
      return out;
    },
  };
}
