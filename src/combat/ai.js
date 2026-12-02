// Arena AI for ECLIPSE GAMBIT. Pure logic, cheap enough to run every frame.
//
// combatInput(c, side, level) -> { moveX, moveY, aimX, aimY, fire, dash }
//
// The AI keeps a small memory per (combat, side) in a WeakMap, so the
// combat state itself stays clean. It sees the enemy with a reaction delay
// that depends on the level.

import { UNITS } from '../data/units.js';
import { segmentBlocked } from './sim.js';

const HX = 18, HY = 11;

// Level tuning.
//   react   seconds of delay in what the AI sees
//   lead    how much of the target lead is used (0..1)
//   noise   aim error (radians, random walk)
//   dodge   chance (0..1) that a threat is noticed and dodged
//   fireOk  chance per decision that the AI fires when it can
//   cover   uses pillars as cover
//   dashUse chance (0..1) that a noticed threat is answered with a dash
//   dashErr timing error of that dash (seconds, +-)
//   engage  chance per 0.5 s window to use the dash to attack or escape
export const LEVELS = {
  easy:   { react: 0.3,  lead: 0.0, noise: 0.22, dodge: 0.25, fireOk: 0.6, cover: false, dashUse: 0.25, dashErr: 0.14, engage: 0.15 },
  normal: { react: 0.12, lead: 0.7, noise: 0.06, dodge: 0.5,  fireOk: 1.0, cover: true,  dashUse: 0.55, dashErr: 0.06, engage: 0.4 },
  hard:   { react: 0.04, lead: 1.0, noise: 0.0,  dodge: 0.7,  fireOk: 1.0, cover: true,  dashUse: 0.65, dashErr: 0.04, engage: 0.6 },
};
// Adaptive skill: a number 0..1 maps piecewise-linearly onto the levels
// (0 = easy, 0.5 = normal, 1 = hard). The end points give exact level values.
const LERP_KEYS = ['react', 'lead', 'noise', 'dodge', 'fireOk', 'dashUse', 'dashErr', 'engage'];
export function lerpLevel(skill) {
  const k = Math.max(0, Math.min(1, Number(skill) || 0));
  const [a, b, t] = k <= 0.5 ? [LEVELS.easy, LEVELS.normal, k * 2] : [LEVELS.normal, LEVELS.hard, (k - 0.5) * 2];
  const out = { cover: k >= 0.35 };
  for (const key of LERP_KEYS) out[key] = a[key] * (1 - t) + b[key] * t;
  return out;
}
// Fighting style: add the style deltas, then clamp probabilities to 0..1 and react to >= 0.03.
export function styleKnobs(base, style = {}) {
  const out = { ...base };
  for (const [key, d] of Object.entries(style || {})) if (typeof out[key] === 'number' && typeof d === 'number') out[key] += d;
  for (const key of ['lead', 'dodge', 'fireOk', 'dashUse', 'engage']) out[key] = Math.max(0, Math.min(1, out[key]));
  out.noise = Math.max(0, out.noise);
  out.dashErr = Math.max(0, out.dashErr);
  out.react = Math.max(0.03, out.react);
  return out;
}
// Dash when the predicted impact is this many seconds away (the burst is
// 0.18 s, so impact then falls inside the invulnerable time).
const DASH_LEAD_MIN = 0.02, DASH_LEAD_MAX = 0.12;

const memory = new WeakMap();

function mem(c, side) {
  let m = memory.get(c);
  if (!m) { m = {}; memory.set(c, m); }
  if (!m[side]) m[side] = { hist: [], strafe: side === 'dawn' ? 1 : -1, strafeUntil: 0, coverUntil: 0, noiseA: 0, noiseUntil: 0, gate: 1, gateUntil: 0, dashPrev: false, engage: 0, engageUntil: 0 };
  return m[side];
}

// Cheap deterministic hash -> 0..1.
function hash(a, b, seed = 0) {
  let h = Math.imul((a * 1000) | 0, 374761393) ^ Math.imul((b | 0) + Math.imul(seed | 0, 40503), 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Preferred distance to the enemy by attack type.
function preferredRange(s) {
  switch (s.attack) {
    case 'melee': return s.range * 0.5;
    case 'cone': return s.range * 0.6;
    case 'nova': return s.range * 0.65;
    case 'beam': return 11;
    // Projectiles: stay where the flight time is short enough to hit a strafing
    // target (about 0.4 s), else ranged duels drag on with few hits.
    case 'bolt': return Math.min(s.range * 0.5, s.projSpeed * 0.4, 11);
    case 'spread': return Math.min(s.range * 0.55, s.projSpeed * 0.5, 10);
    case 'orb': return 10;
    case 'wave': return 8;
    default: return 8;
  }
}

// True when my health share is clearly below the enemy's (used for cover).
// Health share, not raw HP: a full light unit is not "weaker" than a full heavy.
export function isWeaker(me, foe) {
  return me.hp / (me.hpMax || 1) < (foe.hp / (foe.hpMax || 1)) * 0.75;
}

// Time to hit a target moving with constant velocity (lead aim).
function interceptTime(dx, dy, vx, vy, speed) {
  const a = vx * vx + vy * vy - speed * speed;
  const b = 2 * (dx * vx + dy * vy);
  const cc = dx * dx + dy * dy;
  if (Math.abs(a) < 1e-6) return b < 0 ? -cc / b : 0;
  const disc = b * b - 4 * a * cc;
  if (disc < 0) return 0;
  const sq = Math.sqrt(disc);
  const t1 = (-b - sq) / (2 * a), t2 = (-b + sq) / (2 * a);
  const t = Math.min(t1 > 0 ? t1 : Infinity, t2 > 0 ? t2 : Infinity);
  return Number.isFinite(t) ? Math.min(t, 1.5) : 0;
}

export function combatInput(c, side, level = 'normal') {
  const out = { moveX: 0, moveY: 0, aimX: 0, aimY: 0, fire: false, dash: false };
  if (c.over) return out;
  const L = level && typeof level === 'object' ? level : typeof level === 'number' ? lerpLevel(level) : (LEVELS[level] || LEVELS.normal);
  const me = c.fighters[side];
  const foe = c.fighters[side === 'dawn' ? 'dusk' : 'dawn'];
  const s = UNITS[me.form || me.type].combat;
  const fs = UNITS[foe.form || foe.type].combat;
  const m = mem(c, side);
  const t = c.time;

  // Perceived enemy: a snapshot that is `react` seconds old.
  m.hist.push({ t, x: foe.x, y: foe.y, vx: foe.vx, vy: foe.vy });
  while (m.hist.length > 2 && m.hist[1].t <= t - L.react) m.hist.shift();
  const seen = m.hist[0];
  const ex = seen.x, ey = seen.y;

  const dx = ex - me.x, dy = ey - me.y;
  const dist = Math.hypot(dx, dy) || 1e-6;
  const nx = dx / dist, ny = dy / dist;

  // ── Aim with lead ──
  let ax = ex, ay = ey;
  const projSpeed = s.projSpeed || 0;
  if (L.lead > 0) {
    let tl = 0;
    if (projSpeed > 0) tl = interceptTime(dx, dy, seen.vx, seen.vy, projSpeed);
    else if (s.attack === 'beam') tl = (s.charge || 0.3) - 0.1;
    else if (s.attack === 'melee') tl = 0.08;
    tl *= L.lead;
    ax += seen.vx * tl; ay += seen.vy * tl;
  }
  let aimA = Math.atan2(ay - me.y, ax - me.x);
  if (L.noise > 0) {
    if (t >= m.noiseUntil) {
      m.noiseA = (hash(t, side === 'dawn' ? 1 : 2, c.seed) * 2 - 1) * L.noise;
      m.noiseUntil = t + 0.35;
    }
    aimA += m.noiseA;
  }
  out.aimX = Math.cos(aimA); out.aimY = Math.sin(aimA);

  // ── Fire decision ──
  const clear = !segmentBlocked(c, me.x, me.y, foe.x, foe.y);
  const canThrough = s.pierce || (s.bounces > 0);
  let inRange = false;
  switch (s.attack) {
    case 'melee': inRange = dist < s.range + foe.r - 0.1; break;
    case 'cone': inRange = dist < s.range + foe.r * 0.4 && clear && (!me.overheated); break;
    case 'nova': inRange = dist < s.range * 0.8 + foe.r - 0.4; break; // not at the edge: the target walks out during the charge
    case 'beam': inRange = dist < s.range && (clear || s.pierce); break;
    case 'wave': inRange = dist < s.range && (clear || s.pierce); break;
    default: inRange = dist < s.range * 0.95 && (clear || canThrough); break;
  }
  if (t >= m.gateUntil) { m.gate = hash(t * 7, side === 'dawn' ? 3 : 4, c.seed) < L.fireOk ? 1 : 0; m.gateUntil = t + 0.4; }
  out.fire = inRange && m.gate === 1;
  // Do not waste a cone burst when the fuel is nearly empty.
  if (s.attack === 'cone' && me.fuel < 0.12 && !me.coneHaz) out.fire = false;

  // ── Movement: range keeping + strafe ──
  const pref = preferredRange(s);
  // Ranged units keep more distance from rushers.
  const rushEnemy = fs.attack === 'melee' || fs.attack === 'cone' || fs.attack === 'nova';
  let want = s.attack === 'melee' || s.attack === 'cone' || s.attack === 'nova' ? pref : pref * (rushEnemy ? 1.15 : 1);
  // Melee spacing: while my strike recovers, step out of a close-range enemy's reach.
  if (s.attack === 'melee' && rushEnemy && me.cooldown > 0.25 && L.cover) want = Math.max(want, fs.range + foe.r + me.r * 0.5);
  const rad = Math.max(-1, Math.min(1, (dist - want) / 2.5));
  if (t >= m.strafeUntil) {
    const h = hash(t * 3, side === 'dawn' ? 5 : 6, c.seed);
    if (h < 0.4) m.strafe = -m.strafe;
    m.strafeUntil = t + 0.8 + h * 1.6;
  }
  const meleeLike = s.attack === 'melee' || s.attack === 'cone' || s.attack === 'nova';
  const strafeAmt = meleeLike ? (dist > pref + 3 ? 0.25 : 0.5) : 0.85;
  let mx = nx * rad - ny * m.strafe * strafeAmt * (1 - Math.abs(rad) * 0.4);
  let my = ny * rad + nx * m.strafe * strafeAmt * (1 - Math.abs(rad) * 0.4);

  // Cornered ranged unit: push through instead of dying on the wall.
  const wallNear = Math.min(HX - Math.abs(me.x), HY - Math.abs(me.y));
  if (wallNear < 2.5 && rad < 0 && dist < want * 0.7) { mx += nx * 0.9; my += ny * 0.9; }

  // ── Line of sight: a pillar blocks my shot, so step sideways around it ──
  if (L.cover && !meleeLike && !canThrough && !clear) {
    let bp = null, bAlong = Infinity;
    for (const p of c.pillars) {
      if (!p.solid) continue;
      const ox = p.x - me.x, oy = p.y - me.y;
      const along = ox * nx + oy * ny;
      if (along <= 0 || along >= dist) continue;
      const perp = -ox * ny + oy * nx;
      if (Math.abs(perp) < p.r + 0.4 && along < bAlong) { bAlong = along; bp = perp; }
    }
    if (bp != null) {
      const sgn = bp >= 0 ? -1 : 1; // away from the pillar centre, across the line
      mx += -ny * sgn * 1.4; my += nx * sgn * 1.4;
    }
  }

  // ── Cover: step behind a pillar when the enemy shoots and I am weaker ──
  if (L.cover && !meleeLike && fs.projSpeed) {
    if (t >= m.coverUntil && isWeaker(me, foe) && me.cooldown > me.cooldownMax * 0.4 && hash(t * 5, side === 'dawn' ? 7 : 8, c.seed) < 0.5) {
      m.coverUntil = t + 1.2;
    }
    if (t < m.coverUntil) {
      let best = null, bd = 9;
      for (const p of c.pillars) {
        if (!p.solid) continue;
        const d = Math.hypot(p.x - me.x, p.y - me.y);
        if (d < bd) { bd = d; best = p; }
      }
      if (best) {
        const ox = best.x - ex, oy = best.y - ey;
        const ol = Math.hypot(ox, oy) || 1;
        const px = best.x + (ox / ol) * (best.r + me.r + 0.6);
        const py = best.y + (oy / ol) * (best.r + me.r + 0.6);
        const cx = px - me.x, cy = py - me.y;
        const cl = Math.hypot(cx, cy);
        if (cl > 0.5) { mx = mx * 0.2 + (cx / cl) * 1.2; my = my * 0.2 + (cy / cl) * 1.2; }
      }
    }
  }

  // ── Obstacle and wall steering ──
  for (const p of c.pillars) {
    if (!p.solid || me.flies) continue;
    const ox = me.x - p.x, oy = me.y - p.y;
    const d = Math.hypot(ox, oy);
    const lim = p.r + me.r + 1.2;
    if (d < lim && d > 1e-3) {
      const k = (lim - d) / 1.2;
      // away + tangent (slide around, direction by current wish)
      const tx = -oy / d, ty = ox / d;
      const sgn = (mx * tx + my * ty) >= 0 ? 1 : -1;
      mx += (ox / d) * k * 1.2 + tx * sgn * k * 0.8;
      my += (oy / d) * k * 1.2 + ty * sgn * k * 0.8;
    }
  }
  const wm = 2.2;
  if (me.x < -HX + wm) mx += (-HX + wm - me.x) / wm * 1.5;
  if (me.x > HX - wm) mx -= (me.x - (HX - wm)) / wm * 1.5;
  if (me.y < -HY + wm) my += (-HY + wm - me.y) / wm * 1.5;
  if (me.y > HY - wm) my -= (me.y - (HY - wm)) / wm * 1.5;

  // ── Arena twists: go for an orb (pickup) that I can reach first ──
  if (c.pickups && c.pickups.length) {
    let pk = null, pd = 10;
    for (const q of c.pickups) { const d = Math.hypot(q.x - me.x, q.y - me.y); if (d < pd) { pd = d; pk = q; } }
    if (pk) {
      const value = pk.kind === 'heal' ? (me.hp / (me.hpMax || 1) < 0.7 ? 1.5 : 0.25) : 1.0;
      const pickWeight = 0.35 + 0.65 * Math.max(0, Math.min(1, (0.3 - L.react) / 0.26));
      const foeD = Math.hypot(pk.x - ex, pk.y - ey);
      if (value * pickWeight > 0.5 && pd < foeD + 2) {
        const k = 1.2 * value * pickWeight, pl = pd || 1;
        mx = mx * 0.4 + ((pk.x - me.x) / pl) * k;
        my = my * 0.4 + ((pk.y - me.y) / pl) * k;
      }
    }
  }

  // ── Dodge incoming attacks (overrides the plan when a threat is close) ──
  // Also find the threat to dash through: `dashIn` = seconds to impact.
  const sc = side === 'dawn' ? 0 : 1;
  let bestT = 1e9, dvx = 0, dvy = 0;
  let dashIn = 1e9, ddx = 0, ddy = 0;
  // A threat is dashed when its hash says so (dashUse) and the impact time,
  // moved by a per-threat timing error, is in the dash window.
  const dashThreat = (id, tImp, px, py) => {
    if (hash(id, 21 + sc, c.seed) > L.dashUse) return;
    const err = (hash(id, 23 + sc, c.seed) * 2 - 1) * L.dashErr;
    const tt = tImp - err;
    if (tt >= DASH_LEAD_MIN && tt <= DASH_LEAD_MAX && tImp < dashIn) { dashIn = tImp; ddx = px; ddy = py; }
  };
  const horizon = 0.75;
  for (const p of c.projectiles) {
    if (p.side === side || p.age < L.react) continue;
    const rx = p.x - me.x, ry = p.y - me.y;
    const v2 = p.vx * p.vx + p.vy * p.vy;
    let tc = -(rx * p.vx + ry * p.vy) / v2;
    if (tc < 0 || tc > horizon) continue;
    const cx = rx + p.vx * tc, cy = ry + p.vy * tc; // offset at closest approach
    const cd = Math.hypot(cx, cy);
    const need = me.r + p.r + 0.5;
    if (cd >= need || p.ghost) continue;
    const sp = Math.sqrt(v2);
    // Perpendicular to the projectile path, away from where it would pass.
    let px = -p.vy / sp, py = p.vx / sp;
    if (px * cx + py * cy > 0) { px = -px; py = -py; }
    const R = me.r + p.r;
    if (cd < R) dashThreat(p.atk ?? p.id, Math.max(0, tc - Math.sqrt(R * R - cd * cd) / sp), px, py);
    if (tc >= bestT || hash(p.id, side === 'dawn' ? 9 : 10, c.seed) > L.dodge) continue;
    bestT = tc; dvx = px; dvy = py;
  }
  for (const h of c.hazards) {
    if (h.side === side) continue;
    if (h.kind === 'wave') {
      const rx = h.x - me.x, ry = h.y - me.y;
      const v2 = h.vx * h.vx + h.vy * h.vy;
      const tc = -(rx * h.vx + ry * h.vy) / v2;
      if (tc < 0 || tc > 1.0) continue;
      const cx = rx + h.vx * tc, cy = ry + h.vy * tc;
      if (Math.hypot(cx, cy) >= me.r + h.radius + 0.6 || h.hit || h.t < L.react) continue;
      const sp = Math.sqrt(v2);
      let px = -h.vy / sp, py = h.vx / sp;
      if (px * cx + py * cy > 0) { px = -px; py = -py; }
      const cd = Math.hypot(cx, cy), R = me.r + h.radius;
      if (cd < R) dashThreat(h.id, Math.max(0, tc - Math.sqrt(R * R - cd * cd) / sp), px, py);
      if (tc >= bestT || hash(h.id, side === 'dawn' ? 11 : 12, c.seed) > L.dodge) continue;
      bestT = tc; dvx = px; dvy = py;
    } else if (h.phase !== 'charge' || h.t < L.react) {
      continue; // not a wind-up, or not seen yet
    } else if (h.kind === 'beam') {
      const bx = Math.cos(h.angle), by = Math.sin(h.angle);
      const ox = me.x - h.x, oy = me.y - h.y;
      const along = ox * bx + oy * by;
      const perp = -ox * by + oy * bx;
      if (along > 0 && Math.abs(perp) < me.r + 1.3) {
        const px = -by * (perp >= 0 ? 1 : -1), py = bx * (perp >= 0 ? 1 : -1);
        if (hash(h.id, side === 'dawn' ? 13 : 14, c.seed) <= L.dodge) { bestT = 0.1; dvx = px; dvy = py; }
        dashThreat(h.id, h.duration - h.t, px, py);
      }
    } else if (h.kind === 'nova' && dist < h.radius + me.r + 1) {
      // Flee from the nova centre unless I am also a close-range unit.
      if (hash(h.id, side === 'dawn' ? 15 : 16, c.seed) <= L.dodge && (!meleeLike || hash(h.id, 17, c.seed) < 0.5)) { bestT = 0.1; dvx = -nx; dvy = -ny; }
      dashThreat(h.id, h.duration - h.t, -nx, -ny);
    } else if (h.kind === 'melee' && dist < fs.range + me.r + 1.5) {
      // Melee wind-up: dash sideways (a melee unit stays close for the counter), else away.
      const sgn = hash(h.id, 19, c.seed) < 0.5 ? 1 : -1;
      const px = meleeLike ? -ny * sgn : -nx * 0.6 - ny * sgn * 0.8;
      const py = meleeLike ? nx * sgn : -ny * 0.6 + nx * sgn * 0.8;
      dashThreat(h.id, h.duration - h.t, px, py);
    }
  }
  // Arena twists: step out of warned floor zones (vents, storm) and called ally strikes.
  const twistThreat = (zx, zy, r, tImp, id) => {
    const ox = me.x - zx, oy = me.y - zy, d = Math.hypot(ox, oy);
    if (d >= r + me.r + 0.8) return;
    // In the centre: flee across the line to the enemy.
    const fx = d > 0.05 ? ox / d : -ny, fy = d > 0.05 ? oy / d : nx;
    if (hash(id, 27 + sc, c.seed) <= L.dodge) { bestT = Math.min(bestT, 0.1); dvx = fx; dvy = fy; }
    if (tImp != null) dashThreat(id, tImp, fx, fy);
  };
  for (const z of c.zones || []) {
    if (z.phase === 'idle' || (z.kind === 'vent' && me.flies)) continue;
    const zid = z.kind === 'vent' ? z.id * 64 + (z.n || 0) : z.id;
    twistThreat(z.x, z.y, z.r, z.phase === 'warn' ? z.tele - z.t : null, zid);
    if (z.kind === 'vent' && !me.flies) { // repulsion: do not walk into a hot vent
      const ox = me.x - z.x, oy = me.y - z.y, d = Math.hypot(ox, oy) || 1e-3, lim = z.r + me.r + 1.5;
      if (d < lim) { const k = (lim - d) / 1.5 * 1.6; mx += (ox / d) * k; my += (oy / d) * k; }
    }
  }
  // An ally strike is seen after a reaction time (it is called at the feet, without a wind-up to watch).
  const strikeSee = 0.15 + 2 * L.react;
  for (const st of c.strikes || []) {
    if (st.side !== side && st.t >= strikeSee) twistThreat(st.x, st.y, st.r, st.tele - st.t, st.id);
  }
  if (bestT < 1e8) {
    mx = mx * 0.15 + dvx * 1.5;
    my = my * 0.15 + dvy * 1.5;
  }

  // ── Dash ──
  // Only when ready; the AI releases the button between presses (edge input).
  const dashReady = me.dashCd <= 0 && me.dashT <= 0 && !me.act;
  let dash = false;
  if (dashReady && dashIn < 1e8) {
    dash = true; mx = ddx; my = ddy;
  } else if (dashReady) {
    if (t >= m.engageUntil) { m.engage = hash(t * 11, 25 + sc, c.seed) < L.engage ? 1 : 0; m.engageUntil = t + 0.5; }
    if (m.engage) {
      const foeRush = fs.attack === 'melee' || fs.attack === 'cone' || fs.attack === 'nova';
      if (meleeLike && me.cooldown <= 0 && !me.overheated && dist > s.range + foe.r && dist < s.range + foe.r + 4.5 && clear) {
        dash = true; mx = nx; my = ny; // gap closer
      } else if (!meleeLike && foeRush && dist < fs.range + foe.r + 1.2) {
        // Escape a rusher: away and to the side, toward the arena centre.
        let ex2 = -nx - ny * m.strafe * 0.7, ey2 = -ny + nx * m.strafe * 0.7;
        if (ex2 * -me.x + ey2 * -me.y < -0.3 * Math.hypot(me.x, me.y)) { ex2 = -nx + ny * m.strafe * 0.7; ey2 = -ny - nx * m.strafe * 0.7; }
        dash = true; mx = ex2; my = ey2;
      }
    }
  }
  if (dash && m.dashPrev) dash = false; // release for one frame so the press is an edge
  m.dashPrev = dash;
  out.dash = dash;

  const ml = Math.hypot(mx, my);
  if (ml > 1) { mx /= ml; my /= ml; }
  out.moveX = mx; out.moveY = my;
  return out;
}
