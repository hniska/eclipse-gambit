// Arena combat simulation for ECLIPSE GAMBIT.
// Pure logic: no DOM, no three.js. Deterministic for the same seed + inputs
// (and the same sequence of dt values; leftover time is kept in c._acc).
//
// Coordinates: x in [-18, 18], y in [-11, 11]. Dawn starts at x = -13,
// Dusk at x = +13.
//
// Notes on choices (see also the report in the task):
//  * Beam: blocked by solid pillars unless the unit stat `pierce: true`.
//  * Wave: is a travelling HAZARD (kind 'wave'), not a projectile.
//  * Sudden death: after SUDDEN_DEATH_AT seconds both fighters lose HP
//    every second, so a fight cannot last forever.
//  * Dash: input `dash` (press, edge triggered, short buffer). A fast burst
//    of DASH_TIME s in the move direction (or facing). The fighter cannot be
//    hit during the burst. An attack that the dash avoids is a "perfect
//    dodge": the attack cooldown is ready at once and the next hit within
//    COUNTER_TIME s is a counter hit (x COUNTER_MULT damage, `crit: true`).
//  * Balance mechanics: guard (less damage from shots) and weak (more damage
//    from close attacks, heavies); a slow is not refreshed while it runs and
//    is followed by SLOW_IMMUNE s of immunity; a Mimic's hits scale with the
//    base HP ratio (fighter.power); a nova caster keeps 90% speed in its charge.

import { UNITS } from '../data/units.js';

export const ARENA_W = 36;
export const ARENA_H = 22;
const HX = ARENA_W / 2;
const HY = ARENA_H / 2;
const SUB = 1 / 120;            // internal fixed step (seconds)
const SPAWN_X = 13;
const SUDDEN_DEATH_AT = 45;     // seconds
const SUDDEN_DEATH_DPS = 0.05;  // fraction of hpMax per second
const SLOW_FACTOR = 0.55;       // speed multiplier while slowed
const SOLID_AT = 0.5;           // pillar is solid above this height
const PILLAR_RISE = 1.6;        // seconds for a pillar to rise or sink
const TURN_RATE = 16;           // rad/s, facing smoothing
const ACTIVE_TIME = { beam: 0.2, nova: 0.28, melee: 0.18 }; // visual "active" time
export const DASH_TIME = 0.18;  // seconds of burst and invulnerability
export const DASH_CD = 1.6;     // default dash cooldown (unit stat `dashCd`)
const DASH_DIST = 4.2;          // default dash distance (unit stat `dashDist`)
const DASH_BUFFER = 0.15;       // a press this early before the dash is ready still counts
export const COUNTER_TIME = 1.2; // seconds after a perfect dodge: next hit is a counter
export const COUNTER_MULT = 1.4; // counter hit damage multiplier
const DODGE_CONE_FUEL = 0.35;   // cone units get fuel back on a perfect dodge
const CONE_REFILL = 1.1;        // an empty tank refills in fuel time x this (after 0.35 s idle)
const RANGED_KINDS = new Set(['bolt', 'spread', 'orb', 'wave', 'beam']);
const CLOSE_KINDS = new Set(['melee', 'nova', 'cone']);
const RECOIL_TIME = 0.22;       // after a shot (bolt/spread/orb/wave) the shooter moves slower...
const RECOIL_SLOW = 0.6;        // ...with this speed multiplier (shoot or run: a decision)
const SLOW_IMMUNE = 0.8;        // after a slow ends, no new slow for this long (no slow-lock)
const WAVE_GROW = 2.0;          // a shockwave widens to this x its start radius at full range

// Arena twists (opt-in with opts.twists; DESIGN.md 2.1). Ally strikes run when setup support > 0.
export const TWIST = {
  pickFirst: 2.5, pickEvery: 5.5, pickMax: 2, pickLife: 8, pickR: 0.9,
  pickWeights: [['heal', 0.30], ['over', 0.25], ['aegis', 0.25], ['haste', 0.20]],
  healFirst: 0.2, healMore: 0.08,
  overTime: 6, overMult: 1.3, overCd: 0.75, overCounterCap: 1.9,
  aegisShare: 0.15, aegisTime: 8,
  hasteTime: 5, hasteSpeed: 1.3, hasteDash: 2,
  lastAt: 0.25, lastDmg: 1.2, lastSpeed: 1.12, lastDash: 0.75,
  allyFirst: 3.5, allyEvery: 4.5, allyDefDelay: 0.7, allyR: 1.8, allyTele: 0.9, allyLead: 0.35,
  allyShare: 0.09, allyMin: 6, allyMax: 14,
  allyRepeat: true, allyEvery2: 3.0, // allies keep calling: every 4.5 s with 1 ally, every 3.0 s with 2
  allyTrack: 0.5, allyTrackSpeed: 7, // the circle follows the target this long, then it locks
  ventPeriod: 7, ventFirst: 4, ventWarn: 1.0, ventActive: 1.2, ventR: 2.2, ventShare: 0.1, ventMin: 5, ventKnock: 5,
  stormFirst: 3.0, stormEvery: 2.8, stormTele: 0.9, stormR: 2.0, stormShare: 0.08, stormMin: 4, stormSpread: 2.5, stormShow: 0.35,
};
export const SUPPORT_MAX = 2;
const MUTATORS = ['none', 'auto', 'vents', 'storm'];

// ───────────────────────────── small helpers ─────────────────────────────

// Small seeded PRNG (mulberry32). State is one integer kept in c.rng.
function rand(c) {
  c.rng = (c.rng + 0x6d2b79f5) | 0;
  let t = c.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (t) => t * t * (3 - 2 * t);
function angleDiff(a, b) { // signed shortest difference a - b
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}
const other = (side) => (side === 'dawn' ? 'dusk' : 'dawn');

// ───────────────────────────── creation ─────────────────────────────

function makeFighter(side, spec, setup, form) {
  const own = UNITS[spec.type];
  const u = UNITS[form || spec.type]; // a Mimic fights with the stats of its form
  const s = u.combat;
  const charge = s.charge || 0;
  const hpMax = spec.hpMax != null ? spec.hpMax : own.hp;
  const hp = spec.hp != null ? spec.hp : hpMax;
  // A Mimic keeps its own HP; its hits scale with the base HP ratio, so the
  // mirror duel is even at equal health share.
  const power = form && form !== spec.type ? u.hp / own.hp : 1;
  return {
    side, type: spec.type, form: form || spec.type, pieceId: spec.pieceId ?? null,
    x: side === 'dawn' ? -SPAWN_X : SPAWN_X, y: 0, r: s.radius,
    vx: 0, vy: 0,
    facing: side === 'dawn' ? 0 : Math.PI,
    hp, hpMax, speed: s.speed, guard: s.guard || 0, weak: s.weak || 0, power,
    flies: !!u.flies,
    attack: s.attack,
    cooldown: 0, cooldownMax: (s.cooldown || 0) + charge,
    attacking: 0, hurt: 0, moving: false,
    status: { slow: 0, slowLock: 0 }, // slowLock > 0: a new slow cannot start
    // cone fuel: 1 = full, overheated until it refills past 0.45
    fuel: 1, overheated: false, idle: 0, coneAcc: 0, coneTick: 0,
    act: null,        // running wind-up (hazard id) for melee / beam / nova
    coneHaz: null,    // active cone hazard
    aimAngle: side === 'dawn' ? 0 : Math.PI, hasAim: false,
    firing: false,
    // dash: dashT = burst time left (invulnerable while > 0), dashCd = time to ready
    dashT: 0, dashCd: 0, dashCdMax: s.dashCd || DASH_CD,
    dashSpeed: (s.dashDist || DASH_DIST) / DASH_TIME, dashX: 0, dashY: 0,
    dashHeld: false, dashBuf: 0, dodged: [], // attack ids dodged in the current burst
    counterT: 0, // > 0: the next hit is a counter hit
    recoil: 0,   // > 0: shot recoil, slower movement
    // arena twists: buff timers (s), aegis shield HP and time, heal pickups taken, last stand on
    buffs: { over: 0, haste: 0 }, shield: 0, shieldT: 0, heals: 0, lastStand: false,
  };
}

function makePillars(c) {
  const n = 6 + Math.floor(rand(c) * 3); // 6, 7 or 8
  const pairs = n >> 1;
  const centre = n & 1;
  const placed = []; // all pillars incl. mirrors, used for spacing
  const out = [];
  const spawnClear = (x, y, r) => Math.hypot(x - SPAWN_X, y) >= r + 5 && Math.hypot(x + SPAWN_X, y) >= r + 5;
  const fits = (x, y, r, gap) =>
    Math.abs(y) + r <= HY - 0.6 && Math.abs(x) + r <= HX - 1 &&
    spawnClear(x, y, r) && placed.every((p) => Math.hypot(p.x - x, p.y - y) >= p.r + r + gap);

  const timing = () => {
    const period = 8 + rand(c) * 5;
    const hold = period - 2 * PILLAR_RISE;
    const duty = 0.35 + rand(c) * 0.3;
    return { period, offset: rand(c) * period, up: hold * duty, down: hold * (1 - duty) };
  };
  const add = (x, y, r, tm) => {
    const p = { id: out.length, x, y, r, height: 0, solid: false, telegraph: 0, _tm: tm };
    out.push(p);
    placed.push(p);
  };

  for (let i = 0; i < pairs; i++) {
    for (let gap = 3.0, tries = 0; tries < 200; tries++) {
      if (tries === 100) gap = 2.4; // relax if the layout is crowded
      const r = 1.1 + rand(c) * 0.6;
      const x = 2.6 + rand(c) * 11;
      const y = (rand(c) * 2 - 1) * 8.8;
      if (!fits(x, y, r, gap)) continue;
      if (2 * x < 2 * r + gap) continue; // mirror must not touch
      const tm = timing();
      add(x, y, r, tm);
      add(-x, y, r, tm);
      break;
    }
  }
  if (centre) {
    for (let tries = 0; tries < 100; tries++) {
      const r = 1.1 + rand(c) * 0.6;
      const y = (rand(c) < 0.5 ? -1 : 1) * (3 + rand(c) * 5);
      if (!fits(0, y, r, 3.0)) continue;
      add(0, y, r, timing());
      break;
    }
  }
  // Fixed ids in array order; pairs share one timing so the arena stays fair.
  out.forEach((p, i) => { p.id = i; });
  return out;
}

// Pillar height from its cycle: down, rise, up, sink.
function pillarHeightAt(tm, time) {
  const s = (time + tm.offset) % tm.period;
  if (s < tm.down) return 0;
  if (s < tm.down + PILLAR_RISE) return smooth((s - tm.down) / PILLAR_RISE);
  if (s < tm.down + PILLAR_RISE + tm.up) return 1;
  return 1 - smooth((s - tm.down - PILLAR_RISE - tm.up) / PILLAR_RISE);
}

export function createCombat(setup, opts = {}) {
  const seed = opts.seed != null ? opts.seed : 1;
  const c = {
    seed, time: 0, over: false, winner: null,
    luminance: setup.luminance != null ? setup.luminance : 0.5,
    arena: { w: ARENA_W, h: ARENA_H },
    fighters: {},
    projectiles: [], hazards: [], pillars: [],
    attackerSide: setup.attacker.side,
    isSpirit: !!setup.isSpirit,
    rng: (seed * 2654435761) | 0, _acc: 0, _id: 1, _ev: null,
  };
  // A Mimic takes the form of its opponent. Mimic against Mimic: no change.
  const formOf = (me, foe) => (UNITS[me.type].role === 'mimic' && UNITS[foe.type].role !== 'mimic' ? foe.type : me.type);
  c.fighters[setup.attacker.side] = makeFighter(setup.attacker.side, setup.attacker, setup, formOf(setup.attacker, setup.defender));
  c.fighters[setup.defender.side] = makeFighter(setup.defender.side, setup.defender, setup, formOf(setup.defender, setup.attacker));
  c.pillars = makePillars(c);
  // Small random start offset so fights with different seeds differ.
  for (const side of ['dawn', 'dusk']) c.fighters[side].y = (rand(c) * 2 - 1) * 2.5;
  for (const p of c.pillars) {
    p.height = pillarHeightAt(p._tm, 0);
    p.solid = p.height > SOLID_AT;
  }
  // A pillar that is solid at time 0 may not sit on a fighter: spawn zones are
  // already clear, so nothing more to do here.
  setupTwists(c, setup, opts.twists); // all twist rand() calls come after the pillars and offsets
  return c;
}

// Normalized twists: { pickups, lastStand, mutator: 'none'|'auto'|'vents'|'storm' }. Missing = all off.
export function normalizeTwists(t) {
  if (!t || typeof t !== 'object') return { pickups: false, lastStand: false, mutator: 'none' };
  return { pickups: !!t.pickups, lastStand: !!t.lastStand, mutator: MUTATORS.includes(t.mutator) ? t.mutator : 'none' };
}
// Support (number of allies next to the fighter on the board): int 0..SUPPORT_MAX.
export const supportOf = (spec) => clamp(Math.floor(+(spec && spec.support) || 0), 0, SUPPORT_MAX);

function setupTwists(c, setup, twists) {
  const tw = normalizeTwists(twists);
  c.twists = tw;
  let mut = tw.mutator;
  if (mut === 'auto') { const r = rand(c); mut = r < 0.4 ? 'none' : r < 0.7 ? 'vents' : 'storm'; }
  c.mutator = mut;
  c.pickups = []; c.zones = []; c.strikes = [];
  c.support = { [setup.attacker.side]: supportOf(setup.attacker), [setup.defender.side]: supportOf(setup.defender) };
  // Ally strike calls: the first at 3.5 s (the defender 0.7 s later); updateStrikes plans the next ones.
  const plan = [];
  for (const side of ['dawn', 'dusk']) {
    if (c.support[side] > 0) plan.push({ side, at: TWIST.allyFirst + (side === c.attackerSide ? 0 : TWIST.allyDefDelay), k: 0 });
  }
  plan.sort((p, q) => p.at - q.at || (p.side < q.side ? -1 : 1));
  c.twistClock = {
    plan,
    pickNext: tw.pickups ? TWIST.pickFirst : -1,
    stormNext: mut === 'storm' ? TWIST.stormFirst : -1, stormN: 0,
  };
  if (mut === 'vents') makeVents(c);
  if (mut === 'vents' && !c.zones.length) { // no room for a vent: a storm arena instead
    c.mutator = 'storm';
    c.twistClock.stormNext = TWIST.stormFirst;
  }
}

// Four fire vents at (+-6, +-5.5). A vent near a pillar moves along y toward 0 in 0.5 steps
// (the pillars are mirrored in x, so the vents stay symmetric). If that does not clear it, try
// farther out in y, then other x columns. Vents keep apart from each other.
const VENT_X = [6, 7.5, 4.5, 9];
const VENT_Y = [5.5, 5, 4.5, 4, 3.5, 3, 6, 6.5, 7, 7.5, 8];
function makeVents(c) {
  const clear = (x, y) => c.pillars.every((p) => Math.hypot(p.x - x, p.y - y) >= p.r + 2.4) &&
    c.zones.every((z) => Math.hypot(z.x - x, z.y - y) >= 2 * TWIST.ventR + 1);
  for (const sy of [-1, 1]) {
    for (const sx of [-1, 1]) {
      let spot = null;
      for (const ax of VENT_X) {
        for (const ay of VENT_Y) if (clear(ax * sx, ay * sy)) { spot = [ax * sx, ay * sy]; break; }
        if (spot) break;
      }
      if (spot) c.zones.push({ id: c._id++, kind: 'vent', x: spot[0], y: spot[1], r: TWIST.ventR, phase: 'idle', t: 0, tele: TWIST.ventWarn, act: 0, n: 0, hit: [] });
    }
  }
}

export function combatResult(c) {
  const a = c.fighters[c.attackerSide];
  const d = c.fighters[other(c.attackerSide)];
  // A living fighter keeps at least 1 HP (rounding must not kill the winner).
  const hpOut = (f) => (f.hp > 0 ? Math.max(1, Math.round(f.hp)) : 0);
  return { attackerHp: hpOut(a), defenderHp: hpOut(d) };
}

// ───────────────────────────── geometry ─────────────────────────────

// Distance along a ray (origin x,y, unit direction dx,dy) to the first solid
// pillar, or Infinity.
function rayToPillar(c, x, y, dx, dy, maxLen) {
  let best = Infinity;
  for (const p of c.pillars) {
    if (!p.solid) continue;
    const ox = p.x - x, oy = p.y - y;
    const along = ox * dx + oy * dy;
    if (along < -p.r || along > maxLen + p.r) continue;
    const perp2 = ox * ox + oy * oy - along * along;
    if (perp2 >= p.r * p.r) continue;
    const t = along - Math.sqrt(p.r * p.r - perp2);
    if (t >= 0 && t < best) best = t;
  }
  return best;
}

// True if a solid pillar lies between two points. Exported for the AI.
export function segmentBlocked(c, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return false;
  return rayToPillar(c, x1, y1, dx / len, dy / len, len) < len;
}

// ───────────────────────────── events and damage ─────────────────────────────

function emit(c, ev) { c._ev.push(ev); }

// Invulnerable target: emit one 'dodge' per attack id, give the dodge reward
// and return true (the caller skips the hit).
// reward false: no perfect-dodge reward (an ally strike is not an attack of the enemy fighter).
function dodged(c, target, atkId, reward = true) {
  if (target.dashT <= 0) return false;
  if (!target.dodged.includes(atkId)) {
    target.dodged.push(atkId);
    emit(c, { type: 'dodge', side: target.side, x: target.x, y: target.y });
    if (!reward) return true;
    // Perfect dodge reward: attack ready now, next hit is a counter hit.
    target.cooldown = 0;
    target.counterT = COUNTER_TIME;
    if (target.attack === 'cone') { target.fuel = Math.min(1, target.fuel + DODGE_CONE_FUEL); target.overheated = false; }
  }
  return true;
}

// Twist damage multiplier of a source (overcharge, last stand), not counter hits.
function twistMult(f) {
  return (f.buffs && f.buffs.over > 0 ? TWIST.overMult : 1) * (f.lastStand ? TWIST.lastDmg : 1);
}

// opts.flat: a fixed damage (ally strike, arena zone): no power, counter, overcharge, last stand,
// guard or weak spot. Returns the damage that the aegis shield absorbed.
function damage(c, src, target, dmg, kind, dirx, diry, opts = {}) {
  let crit = false;
  if (!opts.flat) {
    dmg *= src.power || 1;
    let mult = 1;
    if (src.counterT > 0 && !opts.quiet && kind !== 'cone') { // a counter hit (discrete attacks only)
      mult = COUNTER_MULT; crit = true; src.counterT = 0;
    }
    if (src.buffs && src.buffs.over > 0) mult = Math.min(crit ? TWIST.overCounterCap : Infinity, mult * TWIST.overMult);
    dmg *= mult;
    if (src.lastStand) dmg *= TWIST.lastDmg;
    // Guard: close-range units take less damage from ranged attacks.
    if (RANGED_KINDS.has(kind)) dmg *= 1 - (target.guard || 0);
    // Weak spot: heavies take more damage from close attacks (melee, nova, cone).
    else if (CLOSE_KINDS.has(kind)) dmg *= 1 + (target.weak || 0);
  }
  const alive = target.hp > 0;
  const total = dmg;
  let absorbed = 0;
  if (target.shield > 0 && dmg > 0) { // aegis: the shield takes the damage first
    absorbed = Math.min(target.shield, dmg);
    target.shield -= absorbed;
    dmg -= absorbed;
    if (!opts.quiet) emit(c, { type: 'shieldHit', side: target.side, absorbed, x: target.x, y: target.y });
    if (target.shield <= 1e-9) {
      target.shield = 0; target.shieldT = 0;
      emit(c, { type: 'shieldBreak', side: target.side, x: target.x, y: target.y });
    }
  }
  target.hp -= dmg;
  target.hurt = Math.max(target.hurt, opts.soft ? 0.45 : absorbed > 0 && dmg <= 0 ? 0.3 : 1);
  if (!opts.noKnock) {
    const kick = Math.min(5, (total * 0.18) / (target.r * target.r));
    target.vx += dirx * kick;
    target.vy += diry * kick;
  }
  // A slow is not refreshed while it runs, and a short immunity follows it.
  if (opts.slow && target.status.slowLock <= 0) {
    target.status.slow = opts.slow;
    target.status.slowLock = opts.slow + SLOW_IMMUNE;
  }
  // A hit that the shield took fully is only a 'shieldHit' (no damage number).
  if (!opts.quiet && !(absorbed > 0 && dmg <= 0)) {
    const ev = { type: 'hit', side: src.side, target: target.side, kind, x: target.x, y: target.y, damage: dmg };
    if (alive && target.hp <= 0) ev.kill = true;
    if (crit) ev.crit = true;
    if (absorbed > 0) ev.absorbed = absorbed;
    emit(c, ev);
  }
  return absorbed;
}

// ───────────────────────────── attacks ─────────────────────────────

function newHazard(c, f, kind, extra) {
  const h = Object.assign({
    id: c._id++, kind, side: f.side, x: f.x, y: f.y, angle: 0,
    length: 0, width: 0, radius: 0, t: 0, duration: 0, phase: 'active',
  }, extra);
  c.hazards.push(h);
  return h;
}

function spawnProjectile(c, f, kind, angle, s, atk) {
  const sp = s.projSpeed;
  const r = s.projRadius || 0.3;
  const off = f.r + r + 0.05;
  const id = c._id++;
  c.projectiles.push({
    id, kind, side: f.side,
    x: f.x + Math.cos(angle) * off, y: f.y + Math.sin(angle) * off,
    vx: Math.cos(angle) * sp, vy: Math.sin(angle) * sp, r,
    life: s.range / sp, age: 0,
    damage: s.damage, slow: s.slow || 0,
    bounces: s.bounces || 0, pierce: !!s.pierce, homing: s.homing || 0,
    atk: atk ?? id, ghost: false, // ghost: dodged, passes through and cannot hit
  });
}

// Start an attack (cooldown is ready and fighter is not busy).
function startAttack(c, f, s) {
  const angle = f.hasAim ? f.aimAngle : f.facing;
  f.cooldown = f.buffs && f.buffs.over > 0 ? f.cooldownMax * TWIST.overCd : f.cooldownMax;
  switch (s.attack) {
    case 'melee': {
      const windup = s.windup != null ? s.windup : 0.11;
      const h = newHazard(c, f, 'melee', {
        angle, length: s.range, width: s.arc, radius: s.range, arc: s.arc,
        phase: 'charge', duration: windup,
      });
      f.act = h.id;
      emit(c, { type: 'charge', side: f.side, kind: 'melee', x: f.x, y: f.y, angle, duration: windup });
      break;
    }
    case 'beam': case 'nova': {
      const h = newHazard(c, f, s.attack, {
        angle, length: s.attack === 'beam' ? s.range : 0, width: s.attack === 'beam' ? 0.7 : 0,
        radius: s.attack === 'nova' ? s.range : 0,
        phase: 'charge', duration: s.charge || 0.3,
      });
      f.act = h.id;
      emit(c, { type: 'charge', side: f.side, kind: s.attack, x: f.x, y: f.y, angle, duration: h.duration });
      break;
    }
    case 'bolt': case 'orb':
      spawnProjectile(c, f, s.attack, angle, s);
      f.attacking = 1;
      f.recoil = Math.min(RECOIL_TIME, f.cooldownMax * 0.6);
      emit(c, { type: 'fire', side: f.side, kind: s.attack, x: f.x, y: f.y, angle });
      break;
    case 'spread': {
      const n = s.count || 3;
      const atk = c._id++; // one attack id for the whole volley
      for (let i = 0; i < n; i++) {
        const off = n > 1 ? (i / (n - 1) - 0.5) * s.arc : 0;
        spawnProjectile(c, f, 'spread', angle + off, s, atk);
      }
      f.attacking = 1;
      f.recoil = Math.min(RECOIL_TIME, f.cooldownMax * 0.6);
      emit(c, { type: 'fire', side: f.side, kind: 'spread', x: f.x, y: f.y, angle });
      break;
    }
    case 'wave': {
      const dx = Math.cos(angle), dy = Math.sin(angle);
      const pr = s.projRadius || 1;
      newHazard(c, f, 'wave', {
        x: f.x + dx * (f.r + 0.3), y: f.y + dy * (f.r + 0.3), angle,
        length: s.range, width: pr * 2, radius: pr,
        vx: dx * s.projSpeed, vy: dy * s.projSpeed,
        duration: s.range / s.projSpeed, hit: false, r0: pr,
      });
      f.attacking = 1;
      f.recoil = Math.min(RECOIL_TIME, f.cooldownMax * 0.6);
      emit(c, { type: 'fire', side: f.side, kind: 'wave', x: f.x, y: f.y, angle });
      break;
    }
    default: break;
  }
}

// A wind-up hazard finished its charge: apply the instant hit.
function activateHazard(c, h) {
  const f = c.fighters[h.side];
  const e = c.fighters[other(h.side)];
  const s = UNITS[f.form || f.type].combat;
  h.phase = 'active';
  h.t = 0;
  h.duration = ACTIVE_TIME[h.kind] || 0.2;
  h.x = f.x; h.y = f.y;
  f.act = null;
  emit(c, { type: 'fire', side: f.side, kind: h.kind, x: f.x, y: f.y, angle: h.angle });

  const dx = e.x - f.x, dy = e.y - f.y;
  const dist = Math.hypot(dx, dy) || 1e-6;
  const nx = dx / dist, ny = dy / dist;

  if (h.kind === 'melee') {
    // Small lunge forward on the strike.
    f.vx += Math.cos(h.angle) * f.speed * 0.5;
    f.vy += Math.sin(h.angle) * f.speed * 0.5;
    const tol = Math.asin(Math.min(1, e.r / dist));
    if (dist <= s.range + e.r && Math.abs(angleDiff(Math.atan2(dy, dx), h.angle)) <= s.arc / 2 + tol && !dodged(c, e, h.id)) {
      damage(c, f, e, s.damage, 'melee', nx, ny, { slow: s.slow });
    }
  } else if (h.kind === 'nova') {
    if (dist <= s.range + e.r && !dodged(c, e, h.id)) damage(c, f, e, s.damage, 'nova', nx, ny, { slow: s.slow });
  } else if (h.kind === 'beam') {
    const dx2 = Math.cos(h.angle), dy2 = Math.sin(h.angle);
    let len = s.range;
    if (!s.pierce) {
      const t = rayToPillar(c, f.x, f.y, dx2, dy2, len);
      if (t < len) {
        len = t;
        emit(c, { type: 'block', side: f.side, kind: 'beam', x: f.x + dx2 * t, y: f.y + dy2 * t });
      }
    }
    h.length = len;
    const along = dx * dx2 + dy * dy2;
    const perp = Math.abs(-dx * dy2 + dy * dx2);
    if (along >= 0 && along <= len + e.r && perp <= e.r + h.width / 2 && !dodged(c, e, h.id)) {
      damage(c, f, e, s.damage, 'beam', dx2, dy2, { slow: s.slow });
    }
  }
}

// Continuous breath: damage per second, fuel limited.
function updateCone(c, f, s, dt) {
  const e = c.fighters[other(f.side)];
  const fuelSec = s.fuel || 2.2;
  const want = f.firing && !f.overheated && f.fuel > 0;
  if (want) {
    const angle = f.hasAim ? f.aimAngle : f.facing;
    if (!f.coneHaz) {
      const h = newHazard(c, f, 'cone', {
        angle, length: s.range, radius: s.range, arc: s.arc,
        width: 2 * s.range * Math.tan(s.arc / 2), duration: 0,
      });
      f.coneHaz = h.id;
      emit(c, { type: 'fire', side: f.side, kind: 'cone', x: f.x, y: f.y, angle });
    }
    const h = c.hazards.find((q) => q.id === f.coneHaz);
    h.x = f.x; h.y = f.y; h.angle = angle; h.t += dt;
    f.fuel = Math.max(0, f.fuel - dt / fuelSec);
    f.idle = 0;
    f.attacking = 1;
    // Damage if the target is in the cone and no pillar is between.
    const dx = e.x - f.x, dy = e.y - f.y;
    const dist = Math.hypot(dx, dy) || 1e-6;
    const tol = Math.asin(Math.min(1, e.r / dist));
    if (dist <= s.range + e.r * 0.6 && Math.abs(angleDiff(Math.atan2(dy, dx), angle)) <= s.arc / 2 + tol &&
        !segmentBlocked(c, f.x, f.y, e.x, e.y) && !dodged(c, e, f.coneHaz)) {
      const d = s.damage * dt;
      const alive = e.hp > 0;
      const abs = damage(c, f, e, d, 'cone', 0, 0, { soft: true, noKnock: true, quiet: true });
      f.coneAcc += abs > 0 ? Math.max(0, d * twistMult(f) - abs) : d * twistMult(f);
      f.coneTick += dt;
      const kill = alive && e.hp <= 0;
      if (f.coneTick >= 0.2 || kill) {
        const ev = { type: 'hit', side: f.side, target: e.side, kind: 'cone', x: e.x, y: e.y, damage: f.coneAcc };
        if (kill) ev.kill = true;
        emit(c, ev);
        f.coneAcc = 0; f.coneTick = 0;
      }
    }
    if (f.fuel <= 0) f.overheated = true;
  } else {
    if (f.coneHaz) {
      c.hazards = c.hazards.filter((q) => q.id !== f.coneHaz);
      f.coneHaz = null;
    }
    f.idle += dt;
    if (f.idle > 0.35) f.fuel = Math.min(1, f.fuel + dt / (fuelSec * CONE_REFILL));
    if (f.overheated && f.fuel >= 0.45) f.overheated = false;
  }
}

// ───────────────────────────── per-fighter step ─────────────────────────────

function controlFighter(c, f, inp, dt) {
  const s = UNITS[f.form || f.type].combat;
  let mx = +inp.moveX || 0, my = +inp.moveY || 0;
  const ml = Math.hypot(mx, my);
  if (ml > 1) { mx /= ml; my /= ml; }
  const ax = +inp.aimX || 0, ay = +inp.aimY || 0;
  f.hasAim = Math.hypot(ax, ay) > 0.01;
  if (f.hasAim) f.aimAngle = Math.atan2(ay, ax);
  f.firing = !!inp.fire;
  const dashPress = !!inp.dash;
  if (dashPress && !f.dashHeld) f.dashBuf = DASH_BUFFER; // press edge
  f.dashHeld = dashPress;

  // Facing turns toward aim, or toward the move direction.
  let want = null;
  if (f.hasAim) want = f.aimAngle;
  else if (ml > 0.1) want = Math.atan2(my, mx);
  if (want != null) {
    const d = angleDiff(want, f.facing);
    const step = TURN_RATE * dt;
    f.facing += Math.abs(d) <= step ? d : Math.sign(d) * step;
    f.facing = angleDiff(f.facing, 0);
  }

  // Timers.
  f.cooldown = Math.max(0, f.cooldown - dt);
  f.status.slow = Math.max(0, f.status.slow - dt);
  f.status.slowLock = Math.max(0, (f.status.slowLock || 0) - dt);
  f.hurt = Math.max(0, f.hurt - dt * 4);
  f.dashCd = Math.max(0, f.dashCd - (f.buffs && f.buffs.haste > 0 ? dt * TWIST.hasteDash : dt));
  f.dashBuf = Math.max(0, f.dashBuf - dt);
  f.counterT = Math.max(0, f.counterT - dt);
  f.recoil = Math.max(0, f.recoil - dt);
  if (f.buffs) { f.buffs.over = Math.max(0, f.buffs.over - dt); f.buffs.haste = Math.max(0, f.buffs.haste - dt); }
  if (f.shieldT > 0) { f.shieldT = Math.max(0, f.shieldT - dt); if (f.shieldT === 0) f.shield = 0; }
  if (f.dashT > 0) {
    f.dashT = Math.max(0, f.dashT - dt);
    if (f.dashT === 0) { // burst ends: back to normal top speed, no long slide
      f.dodged = [];
      f.vx = f.dashX * f.speed; f.vy = f.dashY * f.speed;
    }
  }

  // Dash start: not during the own wind-up (the buffer keeps the press).
  if (f.dashBuf > 0 && f.dashCd <= 0 && f.dashT <= 0 && !f.act) {
    let dx = mx, dy = my;
    if (ml <= 0.1) { dx = Math.cos(f.facing); dy = Math.sin(f.facing); }
    const dl = Math.hypot(dx, dy);
    f.dashX = dx / dl; f.dashY = dy / dl;
    f.dashT = DASH_TIME;
    f.dashCd = f.dashCdMax;
    f.dashBuf = 0;
    f.dodged = [];
    emit(c, { type: 'dash', side: f.side, x: f.x, y: f.y, angle: Math.atan2(f.dashY, f.dashX) });
  }

  // Attack (not during the dash burst).
  if (s.attack === 'cone') updateCone(c, f, s, dt);
  else if (f.firing && f.cooldown <= 0 && !f.act && f.dashT <= 0) startAttack(c, f, s);

  // Attack anim value.
  if (f.act) {
    const h = c.hazards.find((q) => q.id === f.act);
    f.attacking = h ? clamp(h.t / h.duration, 0, 1) : 0;
  } else if (s.attack !== 'cone' || !f.coneHaz) {
    f.attacking = Math.max(0, f.attacking - dt / 0.22);
  }

  // Dash burst: fixed velocity, no steering. Slow status shortens it.
  if (f.dashT > 0) {
    const v = f.dashSpeed * (f.status.slow > 0 ? 0.75 : 1);
    f.vx = f.dashX * v; f.vy = f.dashY * v;
    f.moving = true;
    return;
  }

  // Movement target.
  let mult = 1;
  if (f.status.slow > 0) mult *= SLOW_FACTOR;
  // Wind-up speed: a nova is a burst around the caster, so it keeps chasing;
  // a beam caster stands to aim; a melee striker steps in.
  if (f.act) mult *= s.attack === 'melee' ? 0.7 : s.attack === 'nova' ? 0.9 : 0.4;
  if (f.coneHaz) mult *= 0.85;
  if (f.recoil > 0) mult *= RECOIL_SLOW;
  if (f.buffs && f.buffs.haste > 0) mult *= TWIST.hasteSpeed;
  if (f.lastStand) mult *= TWIST.lastSpeed;
  const maxV = f.speed * mult;
  const tx = mx * maxV, ty = my * maxV;
  const dvx = tx - f.vx, dvy = ty - f.vy;
  const dv = Math.hypot(dvx, dvy);
  const step = f.speed * 12 * dt;
  if (dv <= step) { f.vx = tx; f.vy = ty; } else { f.vx += (dvx / dv) * step; f.vy += (dvy / dv) * step; }
  f.moving = Math.hypot(f.vx, f.vy) > 0.5;
}

// Push a circle out of a circle; remove the velocity going into it.
function pushOut(f, cx, cy, cr) {
  let dx = f.x - cx, dy = f.y - cy;
  let d = Math.hypot(dx, dy);
  const min = f.r + cr;
  if (d >= min) return;
  if (d < 1e-4) { dx = f.x >= 0 ? 1 : -1; dy = 0; d = 1; }
  const nx = dx / d, ny = dy / d;
  f.x = cx + nx * min;
  f.y = cy + ny * min;
  const vn = f.vx * nx + f.vy * ny;
  if (vn < 0) { f.vx -= vn * nx; f.vy -= vn * ny; }
}

function moveFighters(c, dt) {
  const list = [c.fighters.dawn, c.fighters.dusk];
  for (const f of list) {
    f.x += f.vx * dt;
    f.y += f.vy * dt;
  }
  for (let iter = 0; iter < 2; iter++) {
    for (const f of list) {
      if (!f.flies) for (const p of c.pillars) if (p.solid) pushOut(f, p.x, p.y, p.r);
    }
    // Fighter vs fighter: split the overlap by mass.
    const a = list[0], b = list[1];
    const dx = b.x - a.x, dy = b.y - a.y;
    const d = Math.hypot(dx, dy);
    const min = a.r + b.r;
    if (d < min) {
      const nx = d > 1e-4 ? dx / d : 1, ny = d > 1e-4 ? dy / d : 0;
      const ma = a.r * a.r, mb = b.r * b.r;
      const over = min - d;
      a.x -= nx * over * (mb / (ma + mb)); a.y -= ny * over * (mb / (ma + mb));
      b.x += nx * over * (ma / (ma + mb)); b.y += ny * over * (ma / (ma + mb));
      const rv = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      if (rv < 0) { // closing: remove closing speed (inelastic)
        a.vx += nx * rv * (mb / (ma + mb)); a.vy += ny * rv * (mb / (ma + mb));
        b.vx -= nx * rv * (ma / (ma + mb)); b.vy -= ny * rv * (ma / (ma + mb));
      }
    }
    // Arena bounds.
    for (const f of list) {
      if (f.x < -HX + f.r) { f.x = -HX + f.r; if (f.vx < 0) f.vx = 0; }
      if (f.x > HX - f.r) { f.x = HX - f.r; if (f.vx > 0) f.vx = 0; }
      if (f.y < -HY + f.r) { f.y = -HY + f.r; if (f.vy < 0) f.vy = 0; }
      if (f.y > HY - f.r) { f.y = HY - f.r; if (f.vy > 0) f.vy = 0; }
    }
  }
}

// ───────────────────────────── projectiles and hazards ─────────────────────────────

function updateProjectiles(c, dt) {
  const keep = [];
  for (const p of c.projectiles) {
    const e = c.fighters[other(p.side)];
    const src = c.fighters[p.side];
    // Homing: turn the velocity toward the enemy.
    if (p.homing > 0) {
      const sp = Math.hypot(p.vx, p.vy);
      const cur = Math.atan2(p.vy, p.vx);
      const want = Math.atan2(e.y - p.y, e.x - p.x);
      const d = angleDiff(want, cur);
      const step = p.homing * dt;
      const na = cur + (Math.abs(d) <= step ? d : Math.sign(d) * step);
      p.vx = Math.cos(na) * sp; p.vy = Math.sin(na) * sp;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.life -= dt;
    p.age += dt;
    let dead = p.life <= 0;

    // Fighter hit.
    if (!dead && !p.ghost) {
      const dx = e.x - p.x, dy = e.y - p.y;
      if (dx * dx + dy * dy < (e.r + p.r) ** 2) {
        if (dodged(c, e, p.atk)) p.ghost = true; // passes through, cannot hit later
        else {
          const sp = Math.hypot(p.vx, p.vy) || 1;
          damage(c, src, e, p.damage, p.kind, p.vx / sp, p.vy / sp, { slow: p.slow });
          dead = true;
        }
      }
    }
    // Walls.
    if (!dead) {
      let hitWall = false;
      if (p.x < -HX + p.r) { p.x = -HX + p.r; if (p.vx < 0) p.vx = -p.vx; hitWall = true; }
      else if (p.x > HX - p.r) { p.x = HX - p.r; if (p.vx > 0) p.vx = -p.vx; hitWall = true; }
      if (p.y < -HY + p.r) { p.y = -HY + p.r; if (p.vy < 0) p.vy = -p.vy; hitWall = true; }
      else if (p.y > HY - p.r) { p.y = HY - p.r; if (p.vy > 0) p.vy = -p.vy; hitWall = true; }
      if (hitWall) {
        emit(c, { type: 'block', side: p.side, kind: p.kind, x: p.x, y: p.y, bounce: p.bounces > 0 });
        if (p.bounces > 0) p.bounces--; else dead = true;
      }
    }
    // Pillars (solid only, unless the projectile pierces).
    if (!dead && !p.pierce) {
      for (const q of c.pillars) {
        if (!q.solid) continue;
        let dx = p.x - q.x, dy = p.y - q.y;
        const d = Math.hypot(dx, dy);
        if (d >= q.r + p.r) continue;
        emit(c, { type: 'block', side: p.side, kind: p.kind, x: p.x, y: p.y, bounce: p.bounces > 0 });
        if (p.bounces > 0) {
          p.bounces--;
          if (d < 1e-4) { dx = 1; dy = 0; }
          const nn = Math.hypot(dx, dy);
          const nx = dx / nn, ny = dy / nn;
          p.x = q.x + nx * (q.r + p.r + 0.01);
          p.y = q.y + ny * (q.r + p.r + 0.01);
          const vn = p.vx * nx + p.vy * ny;
          if (vn < 0) { p.vx -= 2 * vn * nx; p.vy -= 2 * vn * ny; }
        } else dead = true;
        break;
      }
    }
    if (!dead) keep.push(p);
  }
  c.projectiles = keep;
}

function updateHazards(c, dt) {
  const keep = [];
  for (const h of c.hazards) {
    const f = c.fighters[h.side];
    let dead = false;
    if (h.kind === 'cone') { keep.push(h); continue; } // managed by updateCone
    h.t += dt;
    if (h.kind === 'wave') {
      const e = c.fighters[other(h.side)];
      h.x += h.vx * dt; h.y += h.vy * dt;
      // The shockwave widens as it travels: hard to side-step at range.
      h.radius = h.r0 * (1 + (WAVE_GROW - 1) * Math.min(1, h.t / h.duration));
      h.width = h.radius * 2;
      const pierce = !!UNITS[f.form || f.type].combat.pierce;
      if (h.t >= h.duration) dead = true;
      if (!dead && !h.hit) {
        const dx = e.x - h.x, dy = e.y - h.y;
        if (dx * dx + dy * dy < (e.r + h.radius) ** 2) {
          if (dodged(c, e, h.id)) h.hit = true; // dodged: this wave cannot hit any more
          else {
            const sp = Math.hypot(h.vx, h.vy) || 1;
            const s = UNITS[f.form || f.type].combat;
            damage(c, f, e, s.damage, 'wave', h.vx / sp, h.vy / sp, { slow: s.slow });
            h.hit = true;
          }
        }
      }
      if (!dead && (Math.abs(h.x) > HX || Math.abs(h.y) > HY + h.radius)) {
        emit(c, { type: 'block', side: h.side, kind: 'wave', x: clamp(h.x, -HX, HX), y: clamp(h.y, -HY, HY) });
        dead = true;
      }
      if (!dead && !pierce) {
        for (const q of c.pillars) {
          if (q.solid && Math.hypot(h.x - q.x, h.y - q.y) < q.r + h.radius * 0.6) {
            emit(c, { type: 'block', side: h.side, kind: 'wave', x: h.x, y: h.y });
            dead = true;
            break;
          }
        }
      }
    } else if (h.phase === 'charge') {
      // Follow the caster; beam aim locks shortly before the shot.
      h.x = f.x; h.y = f.y;
      const lockAt = h.kind === 'beam' ? h.duration - 0.12 : h.duration;
      if (h.t < lockAt) h.angle = f.hasAim ? f.aimAngle : f.facing;
      if (h.t >= h.duration) activateHazard(c, h);
    } else if (h.t >= h.duration) dead = true;
    if (!dead) keep.push(h);
  }
  c.hazards = keep;
}

function updatePillars(c) {
  for (const p of c.pillars) {
    const h = pillarHeightAt(p._tm, c.time);
    const was = p.solid;
    p.height = h;
    p.solid = h > SOLID_AT;
    // Telegraph: rising pillar below solid height. 0..1 while h < 0.5 and rising.
    const prev = pillarHeightAt(p._tm, c.time - 0.05);
    p.telegraph = !p.solid && h > prev ? Math.min(1, h / SOLID_AT) : 0;
    if (p.solid && !was) emit(c, { type: 'pillarUp', id: p.id, x: p.x, y: p.y });
    if (!p.solid && was) emit(c, { type: 'pillarDown', id: p.id, x: p.x, y: p.y });
  }
}

// ───────────────────────────── arena twists ─────────────────────────────

function pickKind(r) {
  let acc = 0;
  for (const [k, w] of TWIST.pickWeights) { acc += w; if (r < acc) return k; }
  return TWIST.pickWeights[TWIST.pickWeights.length - 1][0];
}

function spawnPickup(c) {
  const fs = [c.fighters.dawn, c.fighters.dusk];
  for (let i = 0; i < 30; i++) {
    const x = (rand(c) * 2 - 1) * 4, y = (rand(c) * 2 - 1) * 7.5;
    if (c.pillars.some((p) => Math.hypot(p.x - x, p.y - y) < p.r + 1.2)) continue;
    if (fs.some((f) => Math.hypot(f.x - x, f.y - y) < 4.5)) continue;
    if (c.pickups.some((q) => Math.hypot(q.x - x, q.y - y) < 3)) continue;
    const kind = pickKind(rand(c));
    const p = { id: c._id++, kind, x, y, r: TWIST.pickR, t: 0, life: TWIST.pickLife };
    c.pickups.push(p);
    emit(c, { type: 'pickupSpawn', id: p.id, kind, x, y });
    return;
  }
}

function applyPickup(c, f, kind) {
  if (kind === 'heal') {
    f.hp = Math.min(f.hpMax, f.hp + f.hpMax * (f.heals > 0 ? TWIST.healMore : TWIST.healFirst));
    f.heals++;
  } else if (kind === 'over') {
    f.buffs.over = TWIST.overTime;
  } else if (kind === 'aegis') {
    f.shield = Math.round(TWIST.aegisShare * f.hpMax);
    f.shieldT = TWIST.aegisTime;
  } else if (kind === 'haste') {
    f.buffs.haste = TWIST.hasteTime;
  }
}

function updatePickups(c, dt) {
  const T = c.twistClock;
  if (T.pickNext >= 0 && c.time >= T.pickNext - 1e-9) {
    T.pickNext += TWIST.pickEvery;
    if (c.pickups.length < TWIST.pickMax) spawnPickup(c);
  }
  const keep = [];
  for (const p of c.pickups) {
    p.t += dt;
    // The nearest living fighter that touches the orb takes it (flyers and dashing fighters too).
    let best = null, bd = Infinity;
    for (const f of [c.fighters.dawn, c.fighters.dusk]) {
      if (f.hp <= 0 || !f.buffs) continue;
      const d = Math.hypot(f.x - p.x, f.y - p.y);
      if (d < f.r + TWIST.pickR && d < bd) { bd = d; best = f; }
    }
    if (best) {
      applyPickup(c, best, p.kind);
      emit(c, { type: 'pickup', id: p.id, side: best.side, kind: p.kind, x: p.x, y: p.y });
    } else if (p.t >= p.life) {
      emit(c, { type: 'pickupFade', id: p.id, x: p.x, y: p.y });
    } else keep.push(p);
  }
  c.pickups = keep;
}

function callStrike(c, side) {
  const e = c.fighters[other(side)];
  if (!e || e.hp <= 0) return;
  const m = 1;
  const x = clamp(e.x + e.vx * TWIST.allyLead, -HX + m, HX - m);
  const y = clamp(e.y + e.vy * TWIST.allyLead, -HY + m, HY - m);
  const s = { id: c._id++, side, x, y, r: TWIST.allyR, t: 0, tele: TWIST.allyTele, lock: Math.min(TWIST.allyTele, TWIST.allyTrack) };
  c.strikes.push(s);
  emit(c, { type: 'allyCall', id: s.id, side, x, y, r: s.r, tele: s.tele });
}

function updateStrikes(c, dt) {
  const T = c.twistClock;
  while (T.plan.length && c.time >= T.plan[0].at - 1e-9) {
    const p = T.plan.shift();
    callStrike(c, p.side);
    const n = c.support[p.side];
    if (TWIST.allyRepeat || p.k + 1 < n) {
      T.plan.push({ side: p.side, at: p.at + (n >= 2 ? TWIST.allyEvery2 : TWIST.allyEvery), k: p.k + 1 });
      T.plan.sort((a, b) => a.at - b.at || (a.side < b.side ? -1 : 1));
    }
  }
  if (!c.strikes.length) return;
  const keep = [];
  for (const s of c.strikes) {
    const e = c.fighters[other(s.side)];
    if (s.t < s.lock && e.hp > 0) { // tracking: move toward the lead point at a limited speed
      const m = 1;
      const tx = clamp(e.x + e.vx * TWIST.allyLead, -HX + m, HX - m) - s.x;
      const ty = clamp(e.y + e.vy * TWIST.allyLead, -HY + m, HY - m) - s.y;
      const tl = Math.hypot(tx, ty), step = TWIST.allyTrackSpeed * dt;
      if (tl <= step) { s.x += tx; s.y += ty; } else { s.x += (tx / tl) * step; s.y += (ty / tl) * step; }
    }
    s.t += dt;
    if (s.t < s.tele) { keep.push(s); continue; }
    let hit = false;
    const dx = e.x - s.x, dy = e.y - s.y, d = Math.hypot(dx, dy);
    if (e.hp > 0 && d < s.r + e.r && !dodged(c, e, s.id, false)) {
      const dmg = clamp(TWIST.allyShare * e.hpMax, TWIST.allyMin, TWIST.allyMax);
      damage(c, c.fighters[s.side], e, dmg, 'ally', d > 1e-4 ? dx / d : 1, d > 1e-4 ? dy / d : 0, { flat: true });
      hit = true;
    }
    emit(c, { type: 'allyStrike', id: s.id, side: s.side, x: s.x, y: s.y, hit });
  }
  c.strikes = keep;
}

// Arena zone damage: no source fighter.
const ZONE_SRC = { side: null };

function updateVents(c, dt) {
  const s = c.time - TWIST.ventFirst;
  const ph = s < 0 ? -1 : s % TWIST.ventPeriod;
  const phase = ph < 0 ? 'idle' : ph < TWIST.ventWarn ? 'warn' : ph < TWIST.ventWarn + TWIST.ventActive ? 'active' : 'idle';
  for (const z of c.zones) {
    if (z.kind !== 'vent') continue;
    if (phase !== z.phase) {
      z.phase = phase; z.t = 0;
      if (phase === 'warn') { z.n++; emit(c, { type: 'zoneWarn', id: z.id, kind: 'vent', x: z.x, y: z.y, r: z.r, tele: TWIST.ventWarn }); }
      if (phase === 'active') { z.act = c._id++; z.hit = []; }
    } else z.t += dt;
    if (phase !== 'active') continue;
    const sides = [];
    for (const f of [c.fighters.dawn, c.fighters.dusk]) {
      if (f.flies || f.hp <= 0 || z.hit.includes(f.side)) continue;
      const dx = f.x - z.x, dy = f.y - z.y, d = Math.hypot(dx, dy);
      if (d >= z.r + f.r || dodged(c, f, z.act)) continue;
      z.hit.push(f.side);
      sides.push(f.side);
      const nx = d > 1e-4 ? dx / d : 1, ny = d > 1e-4 ? dy / d : 0;
      damage(c, ZONE_SRC, f, Math.max(TWIST.ventMin, TWIST.ventShare * f.hpMax), 'zone', nx, ny, { flat: true, noKnock: true });
      f.vx += nx * TWIST.ventKnock; f.vy += ny * TWIST.ventKnock;
    }
    // One burst event when the vent opens, then one per fighter that walks in.
    if (z.t === 0 || sides.length) emit(c, { type: 'zoneHit', id: z.id, kind: 'vent', x: z.x, y: z.y, sides });
  }
}

function updateStorm(c, dt) {
  const T = c.twistClock;
  if (T.stormNext >= 0 && c.time >= T.stormNext - 1e-9) {
    T.stormNext += TWIST.stormEvery;
    const target = T.stormN++ % 2 === 0 ? 'dawn' : 'dusk';
    const f = c.fighters[target];
    const a = rand(c) * Math.PI * 2, d = Math.sqrt(rand(c)) * TWIST.stormSpread;
    const r = TWIST.stormR;
    const x = clamp(f.x + Math.cos(a) * d, -HX + r * 0.5, HX - r * 0.5);
    const y = clamp(f.y + Math.sin(a) * d, -HY + r * 0.5, HY - r * 0.5);
    const z = { id: c._id++, kind: 'storm', x, y, r, phase: 'warn', t: 0, tele: TWIST.stormTele, target };
    c.zones.push(z);
    emit(c, { type: 'zoneWarn', id: z.id, kind: 'storm', x, y, r, tele: z.tele, target });
  }
  const keep = [];
  for (const z of c.zones) {
    if (z.kind !== 'storm') { keep.push(z); continue; }
    z.t += dt;
    if (z.phase === 'warn' && z.t >= z.tele) {
      z.phase = 'active'; z.t = 0;
      const sides = [];
      for (const f of [c.fighters.dawn, c.fighters.dusk]) { // flyers too
        const dx = f.x - z.x, dy = f.y - z.y, d = Math.hypot(dx, dy);
        if (f.hp <= 0 || d >= z.r + f.r || dodged(c, f, z.id)) continue;
        sides.push(f.side);
        damage(c, ZONE_SRC, f, Math.max(TWIST.stormMin, TWIST.stormShare * f.hpMax), 'zone', d > 1e-4 ? dx / d : 1, d > 1e-4 ? dy / d : 0, { flat: true });
      }
      emit(c, { type: 'zoneHit', id: z.id, kind: 'storm', x: z.x, y: z.y, sides });
    }
    if (z.phase === 'active' && z.t >= TWIST.stormShow) continue;
    keep.push(z);
  }
  c.zones = keep;
}

function updateTwists(c, dt) {
  if (c.twists && c.twists.pickups) updatePickups(c, dt);
  updateStrikes(c, dt);
  if (c.mutator === 'vents') updateVents(c, dt);
  else if (c.mutator === 'storm') updateStorm(c, dt);
}

// ───────────────────────────── main step ─────────────────────────────

function substep(c, dt, inputs) {
  c.time += dt;
  updatePillars(c);
  const idle = { moveX: 0, moveY: 0, aimX: 0, aimY: 0, fire: false, dash: false };
  for (const side of ['dawn', 'dusk']) controlFighter(c, c.fighters[side], (inputs && inputs[side]) || idle, dt);
  moveFighters(c, dt);
  updateProjectiles(c, dt);
  updateHazards(c, dt);
  if (c.twistClock) updateTwists(c, dt);

  if (c.time > SUDDEN_DEATH_AT) {
    for (const f of [c.fighters.dawn, c.fighters.dusk]) f.hp -= f.hpMax * SUDDEN_DEATH_DPS * dt;
  }
  const a = c.fighters.dawn, b = c.fighters.dusk;
  // Last stand: once per fighter, the first time it drops below 25% HP.
  if (c.twists && c.twists.lastStand) {
    for (const f of [a, b]) {
      if (f.lastStand || f.hp <= 0 || f.hp >= f.hpMax * TWIST.lastAt) continue;
      f.lastStand = true;
      f.dashCdMax *= TWIST.lastDash;
      emit(c, { type: 'lastStand', side: f.side, x: f.x, y: f.y });
    }
  }
  if (a.hp <= 0 || b.hp <= 0) {
    c.over = true;
    c.winner = a.hp <= 0 && b.hp <= 0 ? 'draw' : a.hp <= 0 ? 'dusk' : 'dawn';
    for (const f of [a, b]) if (f.hp <= 0) emit(c, { type: 'death', side: f.side, x: f.x, y: f.y });
    c.hazards = [];
    c.projectiles = [];
    a.coneHaz = null; b.coneHaz = null; a.act = null; b.act = null;
    a.dashT = 0; b.dashT = 0;
    if (c.strikes) c.strikes = [];
    if (c.zones) c.zones = c.zones.filter((z) => z.kind === 'vent').map((z) => Object.assign(z, { phase: 'idle', t: 0 }));
  }
}

export function stepCombat(c, dt, inputs) {
  c._ev = [];
  const events = c._ev;
  if (c.over) return events;
  c._acc += dt;
  while (c._acc >= SUB - 1e-9 && !c.over) {
    c._acc -= SUB;
    substep(c, SUB, inputs);
  }
  c._ev = null;
  return events;
}

// CombatState is plain JSON data (no classes, Maps or functions), and the PRNG
// state is c.rng. So a snapshot is a JSON clone.
export function serializeCombat(c) {
  const copy = JSON.parse(JSON.stringify(c));
  copy._ev = null;
  return copy;
}
export function deserializeCombat(obj) {
  return JSON.parse(JSON.stringify(obj));
}
