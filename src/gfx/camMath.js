// Pure camera maths for the board and arena views. No three.js and no DOM, so node tests can check it.
//
// Board camera: an orbit camera around a target point on the board.
//   state = { yaw, pitch, zoom, tx, tz }
//   yaw   radians around +y (0 = camera on the +z side, the view from before the camera control)
//   pitch radians above the board plane (limits keep it from going edge-on or past top-down)
//   zoom  camera distance / default fit distance (1 = default view)
//   tx,tz look-at point on the board (pan); clamped to the board, and to the centre when zoomed out
//
// Arena camera: a follow camera. zoom z = distance / whole-arena fit distance (1 = whole arena).

export const BOARD_DEFAULT = Object.freeze({ yaw: 0, pitch: 0.97, zoom: 1, tx: 0, tz: 0 });
export const BOARD_LIMITS = Object.freeze({
  pitchMin: 0.5,     // ~29 deg: low, but the board never goes edge-on
  pitchMax: 1.45,    // ~83 deg: almost top-down, never flips over
  nearDist: 3.5,     // closest camera distance in world units (a piece fills a good part of the screen)
  farMargin: 1.1,    // far limit = whole-board fit at any yaw * this
  panHalf: 4.5,      // pan target stays on the board (tiles are at -4..4)
});

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const TAU = Math.PI * 2;

// Default board fit distance (the formula of the original fixed camera, so the default view is unchanged).
export function boardDefaultDist(fovDeg, aspect, pitch = BOARD_DEFAULT.pitch) {
  const t = Math.tan((fovDeg * Math.PI) / 360);
  const halfW = 5.2, halfV = 5.2 * Math.sin(pitch) + 0.9 * Math.cos(pitch);
  return Math.max((halfW * 1.18) / (t * aspect), (halfV * 1.18) / t);
}

// Camera basis for an orbit camera. back = unit vector from the target to the camera.
export function orbitBasis(yaw, pitch) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
  const back = [sy * cp, sp, cy * cp];
  const right = [cy, 0, -sy];
  // up = back x right
  const up = [back[1] * right[2] - back[2] * right[1], back[2] * right[0] - back[0] * right[2], back[0] * right[1] - back[1] * right[0]];
  return { back, right, up };
}

// Smallest camera distance so that all points (relative to the look-at target) are inside the view,
// with `margin` (>1 = room around them). tanV = tan(vertical fov / 2).
export function fitDistance(points, yaw, pitch, tanV, aspect, margin = 1) {
  const { back, right, up } = orbitBasis(yaw, pitch);
  const th = tanV * aspect / margin, tv = tanV / margin;
  let d = 0;
  for (const p of points) {
    const x = p[0] * right[0] + p[1] * right[1] + p[2] * right[2];
    const y = p[0] * up[0] + p[1] * up[1] + p[2] * up[2];
    const z = p[0] * back[0] + p[1] * back[1] + p[2] * back[2];
    d = Math.max(d, z + Math.abs(x) / th, z + Math.abs(y) / tv);
  }
  return d;
}

// Corners of the board block: slab edge +-5.05, slab bottom -0.6, piece tops 1.0.
const BOARD_PTS = [];
for (const x of [-5.05, 5.05]) for (const z of [-5.05, 5.05]) for (const y of [-0.6, 1.0]) BOARD_PTS.push([x, y, z]);

// Distance at which the whole board fits for ANY yaw (sampled; the square board is worst near 45 deg).
export function boardFitAnyYaw(fovDeg, aspect, pitch) {
  const t = Math.tan((fovDeg * Math.PI) / 360);
  let d = 0;
  for (let i = 0; i <= 8; i++) d = Math.max(d, fitDistance(BOARD_PTS, (i / 8) * (Math.PI / 2), pitch, t, aspect, 1.04));
  return d;
}

// Zoom limits (as zoom factors relative to the default distance) for this aspect and pitch.
export function boardZoomLimits(fovDeg, aspect, pitch) {
  const d0 = boardDefaultDist(fovDeg, aspect);
  const far = Math.max(d0, boardFitAnyYaw(fovDeg, aspect, pitch)) * BOARD_LIMITS.farMargin;
  return { d0, min: Math.min(1, BOARD_LIMITS.nearDist / d0), max: far / d0 };
}

// How far the target may move from the board centre at this zoom: 0 at the default distance or
// farther (the whole board is in view, so it stays centred), full board half-size at the near limit.
export function boardPanLimit(zoom, zoomMin) {
  if (zoom >= 1) return 0;
  const u = clamp((1 - zoom) / Math.max(1e-6, 1 - zoomMin), 0, 1);
  return BOARD_LIMITS.panHalf * Math.sqrt(u);
}

// Clamp a board camera state in place (and return it).
export function clampBoardState(s, fovDeg, aspect) {
  s.pitch = clamp(s.pitch, BOARD_LIMITS.pitchMin, BOARD_LIMITS.pitchMax);
  const L = boardZoomLimits(fovDeg, aspect, s.pitch);
  s.zoom = clamp(s.zoom, L.min, L.max);
  const p = boardPanLimit(s.zoom, L.min);
  s.tx = clamp(s.tx, -p, p) || 0; s.tz = clamp(s.tz, -p, p) || 0; // (no -0)
  return s;
}

// Read a saved state (JSON text or object). Bad or missing values give the default.
export function parseBoardState(v) {
  let o = v;
  if (typeof v === 'string') { try { o = JSON.parse(v); } catch { o = null; } }
  const s = { ...BOARD_DEFAULT };
  if (o && typeof o === 'object') {
    for (const k of Object.keys(BOARD_DEFAULT)) if (typeof o[k] === 'number' && Number.isFinite(o[k])) s[k] = o[k];
  }
  s.yaw = wrapAngle(s.yaw);
  return s;
}

// Angle to (-pi, pi].
export function wrapAngle(a) {
  a = a % TAU;
  if (a > Math.PI) a -= TAU; else if (a <= -Math.PI) a += TAU;
  return a;
}

// Is the state (near) the default view?
export function isDefaultBoardState(s, eps = 0.01) {
  return Math.abs(wrapAngle(s.yaw - BOARD_DEFAULT.yaw)) < eps && Math.abs(s.pitch - BOARD_DEFAULT.pitch) < eps
    && Math.abs(s.zoom - 1) < eps && Math.abs(s.tx) < 0.05 && Math.abs(s.tz) < 0.05;
}

// Exponential smoothing towards a goal state (frame-rate independent). The yaw takes the short way.
export function dampBoardState(cur, goal, dt, rate = 10) {
  const k = 1 - Math.exp(-rate * Math.max(0, dt));
  const dy = wrapAngle(goal.yaw - cur.yaw);
  cur.yaw += dy * k;
  cur.pitch += (goal.pitch - cur.pitch) * k;
  // zoom in log space, so zoom speed feels the same near and far
  cur.zoom = Math.exp(Math.log(cur.zoom) + (Math.log(goal.zoom) - Math.log(cur.zoom)) * k);
  cur.tx += (goal.tx - cur.tx) * k; cur.tz += (goal.tz - cur.tz) * k;
  return cur;
}

// ---------------------------------------------------------------- arena

// Closest follow zoom (z = distance / whole-arena distance). Desktop: at most ~17 % closer.
// Phone portrait: the fighters are small, so a bit more. pref (0..1): 0 = always the whole arena, 1 = follow.
export function arenaZoomMin(portrait, pref = 1) {
  const base = portrait ? 0.76 : 0.83;
  return 1 - (1 - base) * clamp(pref, 0, 1);
}

// Follow camera goal. Everything is in arena coordinates (sim x, y).
//   fighters: [{ x, y, reach }]   reach = distance around the fighter that must stay in view
//   threats:  [{ x, y }]          incoming projectiles / hazards to keep in view
//   hx, hy:   half size of the area that is in view at z = 1 (the whole-arena fit)
//   zMin:     closest zoom
// Returns { x, y, z }: the point to look at and the zoom.
// How far (arena units) the follow view may look past the whole-arena view on the near side (the
// side of the camera). Fighters there are drawn larger and lean towards the screen edge; without it
// their wings and rings were cut off at the bottom of the screen.
export const NEAR_PAD = 2.5;

// near = { x, y }: extra room past the clamp on the near side only (sign = direction), e.g.
// { x: 0, y: NEAR_PAD } in landscape (camera at +y), { x: -NEAR_PAD, y: 0 } in portrait.
export function arenaFollowGoal(fighters, threats, hx, hy, zMin, near = null) {
  if (!fighters || !fighters.length) return { x: 0, y: 0, z: 1 };
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const f of fighters) {
    const r = f.reach || 0;
    x0 = Math.min(x0, f.x - r); x1 = Math.max(x1, f.x + r);
    y0 = Math.min(y0, f.y - r); y1 = Math.max(y1, f.y + r);
  }
  for (const p of threats || []) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  const need = Math.max((x1 - x0) / 2 / hx, (y1 - y0) / 2 / hy);
  const z = clamp(need, Math.min(1, zMin), 1);
  // centre on the box, but never look past the whole-arena view: the view at zoom z around c stays
  // inside the z = 1 view when |c| <= (1 - z) * half size (the footprint scales about the focus point)
  const lx = hx * (1 - z), ly = hy * (1 - z);
  const nx = (near && near.x) || 0, ny = (near && near.y) || 0;
  return { x: clamp((x0 + x1) / 2, -lx + Math.min(0, nx), lx + Math.max(0, nx)), y: clamp((y0 + y1) / 2, -ly + Math.min(0, ny), ly + Math.max(0, ny)), z };
}

// Distance around a fighter that the camera keeps in view: its body plus its short attack range.
// Long ranged attacks are not counted (they would always need the whole arena); their projectiles are.
export function fighterReach(r, attackRange, attack) {
  const melee = attack === 'melee' || attack === 'cone' || attack === 'nova';
  return (r || 0.8) * 2 + 1.5 + (melee ? Math.min(7, attackRange || 0) : 2.5);
}

// Projectiles that threaten a fighter (near it), so the camera keeps them in view.
export function incomingThreats(projectiles, fighters, maxDist = 14) {
  const out = [];
  for (const p of projectiles || []) {
    for (const f of fighters) {
      if (f.side === p.side) continue;
      const dx = f.x - p.x, dy = f.y - p.y, d = Math.hypot(dx, dy);
      if (d > maxDist) continue;
      if ((p.vx || 0) * dx + (p.vy || 0) * dy < 0 && d > 3) continue; // moving away
      out.push({ x: p.x, y: p.y });
      break;
    }
  }
  return out;
}

// Saved arena zoom preference (0 = whole arena, 1 = follow). Default 1.
export function parseArenaPref(v) {
  const n = Number(v);
  return v === null || v === undefined || v === '' || !Number.isFinite(n) ? 1 : clamp(n, 0, 1);
}
