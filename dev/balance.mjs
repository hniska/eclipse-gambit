// Dev tool: AI-vs-AI balance matrix and duel length statistics.
// Usage: node dev/balance.mjs [seeds=40] [hpShift=0] [level=normal] [levelDusk=level]
//   hpShift: +0.15 gives Dawn +15% HP and Dusk -15% HP (luminance test).
//   Env: TIMES=1 prints the median duel time per cell. LUM=1 also counts the
//   cells that stay one-sided when the underdog gets the full luminance bonus
//   (+15% HP for the underdog, -15% for the favourite). JSON=1 prints the
//   summary as JSON (for before/after compares). SEED0=n starts the seeds at n.
//   TWISTS=1 turns on the arena twists (pickups + last stand); MUTATOR=none|vents|storm|auto
//   also sets the arena mutator (and turns the twists on). SUPPORT=a,d gives ally support
//   (0..2) to the attacker (Dawn) and the defender (Dusk).
// Output: win matrix (Dawn win % per cell), one-sided cell count, per-unit mean
// win rate, side win rate, duel time percentiles, shortest/longest/one-sided cells.
// The module also exports `runMatrix` and `summarize` (used by test/combat.test.js).
import { UNITS } from '../src/data/units.js';
import { createCombat, stepCombat } from '../src/combat/sim.js';
import { combatInput } from '../src/combat/ai.js';

export const DAWN = Object.keys(UNITS).filter((k) => UNITS[k].side === 'dawn');
export const DUSK = Object.keys(UNITS).filter((k) => UNITS[k].side === 'dusk');

// One AI-vs-AI duel. shift > 0 gives Dawn more HP and Dusk less (luminance).
// twists: createCombat opts.twists ({pickups, lastStand, mutator}); support: {att, def} (0..2).
export function fight(a, b, seed, { shift = 0, levelA = 'normal', levelB = levelA, maxTime = 90, twists = null, support = null } = {}) {
  const ha = Math.round(UNITS[a].hp * (1 + shift)), hb = Math.round(UNITS[b].hp * (1 - shift));
  const sup = support || {};
  const c = createCombat({
    attacker: { pieceId: 'a', type: a, side: 'dawn', hp: ha, hpMax: ha, bonus: 0, support: sup.att || 0 },
    defender: { pieceId: 'd', type: b, side: 'dusk', hp: hb, hpMax: hb, bonus: 0, support: sup.def || 0 },
    col: 4, row: 4, luminance: 0.5, isSpirit: false,
  }, twists ? { seed, twists } : { seed });
  let dashes = 0;
  const picks = { dawn: 0, dusk: 0 }, zone = { dawn: 0, dusk: 0 }, ally = { dawn: 0, dusk: 0 };
  while (!c.over && c.time < maxTime) {
    const ev = stepCombat(c, 1 / 30, { dawn: combatInput(c, 'dawn', levelA), dusk: combatInput(c, 'dusk', levelB) });
    for (const e of ev) {
      if (e.type === 'dash') dashes++;
      else if (e.type === 'pickup') picks[e.side]++;
      else if (e.type === 'hit' && e.kind === 'zone') zone[e.target] += e.damage / c.fighters[e.target].hpMax;
      else if (e.type === 'hit' && e.kind === 'ally') ally[e.side]++;
    }
  }
  return { winner: c.over ? c.winner : 'draw', time: c.time, dashes, picks, zone, ally, mutator: c.mutator };
}

// Full Dawn x Dusk matrix. m[a][b] = Dawn win rate (draw = 0.5), t[a][b] = sorted duel times.
// r.twist: pickups per duel, pickups by side, zone damage per fighter per duel (share of hpMax), ally hits.
export function runMatrix({ seeds = 40, shift = 0, levelA = 'normal', levelB = levelA, dawn = DAWN, dusk = DUSK, seed0 = 1, twists = null, support = null } = {}) {
  const m = {}, t = {}, times = [];
  let dashes = 0;
  const tw = { pickDawn: 0, pickDusk: 0, zone: 0, allyHits: 0 };
  for (const a of dawn) {
    m[a] = {}; t[a] = {};
    for (const b of dusk) {
      let w = 0; const ct = [];
      for (let s = seed0; s < seed0 + seeds; s++) {
        const r = fight(a, b, s, { shift, levelA, levelB, twists, support });
        w += r.winner === 'dawn' ? 1 : r.winner === 'draw' ? 0.5 : 0;
        ct.push(r.time); times.push(r.time); dashes += r.dashes;
        tw.pickDawn += r.picks.dawn; tw.pickDusk += r.picks.dusk;
        tw.zone += (r.zone.dawn + r.zone.dusk) / 2; tw.allyHits += r.ally.dawn + r.ally.dusk;
      }
      m[a][b] = w / seeds; t[a][b] = ct.sort((x, y) => x - y);
    }
  }
  times.sort((x, y) => x - y);
  const n = times.length;
  const twist = {
    pickups: (tw.pickDawn + tw.pickDusk) / n,
    pickShareDawn: tw.pickDawn / Math.max(1, tw.pickDawn + tw.pickDusk),
    zoneShare: tw.zone / n, allyHits: tw.allyHits / n,
  };
  return { m, t, times, dawn, dusk, seeds, shift, levelA, levelB, dashes: dashes / n, twists, support, twist };
}

export const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(p * arr.length))];
export const ONE_SIDED = (w) => w <= 0.2 || w >= 0.8;

// Summary numbers of a matrix.
export function summarize(r) {
  const { m, times, dawn, dusk } = r;
  const unit = {};
  for (const a of dawn) unit[a] = dusk.reduce((s, b) => s + m[a][b], 0) / dusk.length;
  for (const b of dusk) unit[b] = dawn.reduce((s, a) => s + 1 - m[a][b], 0) / dawn.length;
  let sum = 0, oneSided = 0;
  for (const a of dawn) for (const b of dusk) { sum += m[a][b]; if (ONE_SIDED(m[a][b])) oneSided++; }
  const vals = Object.values(unit);
  const n = times.length;
  return {
    cells: dawn.length * dusk.length, oneSided,
    dawnWin: sum / (dawn.length * dusk.length),
    unit, unitMin: Math.min(...vals), unitMax: Math.max(...vals),
    mean: times.reduce((s, x) => s + x, 0) / n,
    p10: pct(times, 0.1), p25: pct(times, 0.25), median: pct(times, 0.5), p75: pct(times, 0.75), p90: pct(times, 0.9),
    under5: times.filter((x) => x < 5).length / n,
    over30: times.filter((x) => x > 30).length / n,
    in8to20: times.filter((x) => x >= 8 && x <= 20).length / n,
  };
}

// Cells that stay one-sided when the underdog gets the full luminance bonus.
export function hopeless(r, bonus = 0.15) {
  const out = [];
  for (const a of r.dawn) for (const b of r.dusk) {
    const w = r.m[a][b];
    if (!ONE_SIDED(w)) continue;
    const dawnUnder = w < 0.5;
    const s = runMatrix({ seeds: r.seeds, shift: dawnUnder ? bonus : -bonus, levelA: r.levelA, levelB: r.levelB, dawn: [a], dusk: [b] });
    const w2 = s.m[a][b];
    if (dawnUnder ? w2 <= 0.2 : w2 >= 0.8) out.push({ a, b, win: w, withBonus: w2 });
  }
  return out;
}

function print(r) {
  const S = summarize(r);
  const { m, t, dawn, dusk } = r;
  const short = (k) => k.slice(0, 7).padStart(8);
  console.log(' '.repeat(18) + dusk.map(short).join(''));
  for (const a of dawn) console.log(a.padEnd(18) + dusk.map((b) => String(Math.round(m[a][b] * 100)).padStart(8)).join(''));
  const p = (x) => (x * 100).toFixed(0) + '%';
  console.log(`levels dawn=${r.levelA} dusk=${r.levelB}, ${r.seeds} seeds, hpShift ${r.shift}`);
  if (r.twists || r.support) {
    const T = r.twist;
    console.log(`twists ${JSON.stringify(r.twists)} support ${JSON.stringify(r.support)}: pickups/duel ${T.pickups.toFixed(2)} (dawn ${(T.pickShareDawn * 100).toFixed(0)}%), zone dmg/fighter ${(T.zoneShare * 100).toFixed(1)}% hpMax, ally hits/duel ${T.allyHits.toFixed(2)}`);
  }
  console.log(`one-sided cells (<=20% or >=80%): ${S.oneSided} of ${S.cells}`);
  console.log(`dawn side win ${(S.dawnWin * 100).toFixed(1)}%   unit mean range ${p(S.unitMin)}-${p(S.unitMax)}   dashes/duel ${r.dashes.toFixed(1)}`);
  console.log(`duel s: mean ${S.mean.toFixed(1)} p10 ${S.p10.toFixed(1)} p25 ${S.p25.toFixed(1)} median ${S.median.toFixed(1)} p75 ${S.p75.toFixed(1)} p90 ${S.p90.toFixed(1)} | <5s ${p(S.under5)} 8-20s ${p(S.in8to20)} >30s ${p(S.over30)}`);
  console.log('unit mean win %:', Object.entries(S.unit).map(([k, v]) => `${k}:${Math.round(v * 100)}`).join(' '));
  const cells = [];
  for (const a of dawn) for (const b of dusk) cells.push({ a, b, win: m[a][b], med: pct(t[a][b], 0.5) });
  const fmt = (c) => `${c.a}-${c.b} ${Math.round(c.win * 100)}% ${c.med.toFixed(1)}s`;
  console.log('shortest median:', [...cells].sort((x, y) => x.med - y.med).slice(0, 5).map(fmt).join(', '));
  console.log('longest median: ', [...cells].sort((x, y) => y.med - x.med).slice(0, 5).map(fmt).join(', '));
  console.log('one-sided:      ', cells.filter((c) => ONE_SIDED(c.win)).sort((x, y) => Math.abs(y.win - 0.5) - Math.abs(x.win - 0.5)).map(fmt).join(', '));
  if (process.env.TIMES) {
    console.log('median duel seconds per cell:');
    console.log(' '.repeat(18) + dusk.map(short).join(''));
    for (const a of dawn) console.log(a.padEnd(18) + dusk.map((b) => pct(t[a][b], 0.5).toFixed(1).padStart(8)).join(''));
  }
  if (process.env.LUM) {
    const h = hopeless(r);
    console.log(`one-sided even with +15% HP for the underdog: ${h.length}`, h.map((c) => `${c.a}-${c.b} ${Math.round(c.win * 100)}%->${Math.round(c.withBonus * 100)}%`).join(', '));
  }
  if (process.env.JSON) console.log(JSON.stringify({ ...S, matrix: m }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const seeds = +process.argv[2] || 40;
  const shift = +process.argv[3] || 0;
  const levelA = process.argv[4] || 'normal';
  const levelB = process.argv[5] || levelA;
  const env = process.env;
  const twists = env.TWISTS || env.MUTATOR ? { pickups: true, lastStand: true, mutator: env.MUTATOR || 'none' } : null;
  const sp = env.SUPPORT ? env.SUPPORT.split(',').map((v) => +v || 0) : null;
  const support = sp ? { att: sp[0], def: sp[1] || 0 } : null;
  print(runMatrix({ seeds, shift, levelA, levelB, seed0: +env.SEED0 || 1, twists, support }));
}
