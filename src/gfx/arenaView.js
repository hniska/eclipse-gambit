// 3D arena scene: floating platform, crystal pillars, fighters, projectiles, hazards.
// Coordinates: sim (x, y) -> world (x, 0, y). One sim unit = one world unit.
// Facing / angles: sim radians (0 = +x, +pi/2 = +world z). Models get anim.facing in that space.
// Portrait screens: the camera turns 90 degrees so the long axis (sim x) runs up the screen.
//   Landscape: screen right = sim +x, screen down = sim +y.
//   Portrait : screen right = sim +y, screen up = sim +x (Dusk at the top, Dawn at the bottom).
import * as THREE from 'three';
import { UNITS } from '../data/units.js';
import * as MODELS from './models.js';
import * as FX from './fx.js';
import * as ENV from './env.js';
import { getEnvironment, createSparks, glowTexture } from './renderer.js';
import { rayLength, hitFeel, shakeAmplitude, dashReadyFraction, isLowHp } from './feel.js';
import * as CM from './camMath.js';
import { createTwistView } from './arenaTwists.js';
import { createWordQueue, isNumberText, clampLabel } from './arenaWords.js';

const AW = 36, AH = 22;
const MODEL_SCALE = 4.0; // unit models are ~1 unit high; the arena is 36x22
const FLOOR_WARM = new THREE.Color(0x45423d);
const FLOOR_COLD = new THREE.Color(0x373b45);
const BG = 0x20262b;
const SIDE = {
  dawn: { main: 0xf0d78c, glow: 0xd9a64a },
  dusk: { main: 0xc9b4e0, glow: 0xa07ac0 },
};
// Effect palette (sculpted eclipse garden): brass / ivory for Dawn, plum / lavender for Dusk. No neon.
const PAL = {
  dawn: { spark: [0xe7c77a, 0xf3e8cc], ring: 0xd9b36a, ghost: 0xe9cf8e, dust: 0xcfc4ad, text: '#ecd08a', textHot: '#fff4dc' },
  dusk: { spark: [0xc9b4e0, 0xeae0f2], ring: 0xb9a6c8, ghost: 0xb9a6c8, dust: 0xb9b1c2, text: '#e0d2f2', textHot: '#f8f2ff' },
};
const IVORY = 0xf3e8cc;
const DANGER = new THREE.Color(0xd0705f);
const _ivory = new THREE.Color(0xf3e8cc);
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const ease = (t) => t * t * (3 - 2 * t);
const easeOut = (t) => 1 - (1 - t) * (1 - t) * (1 - t);
const otherSide = (s) => (s === 'dawn' ? 'dusk' : 'dawn');

function roundedRect(w, h, r, path = new THREE.Shape()) {
  const x = -w / 2, y = -h / 2;
  path.moveTo(x + r, y);
  path.lineTo(x + w - r, y); path.quadraticCurveTo(x + w, y, x + w, y + r);
  path.lineTo(x + w, y + h - r); path.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  path.lineTo(x + r, y + h); path.quadraticCurveTo(x, y + h, x, y + h - r);
  path.lineTo(x, y + r); path.quadraticCurveTo(x, y, x + r, y);
  return path;
}
function frameShape(wo, ho, wi, hi, ro, ri) {
  const s = roundedRect(wo, ho, ro);
  s.holes.push(roundedRect(wi, hi, ri, new THREE.Path()));
  return s;
}

// Floor texture: carved stone slabs (2 units square) with grout lines and a faint engraved centre mark.
function makeFloorTexture() {
  const PX = 28; // pixels per unit
  const c = document.createElement('canvas'); c.width = AW * PX; c.height = AH * PX;
  const g = c.getContext('2d');
  const X = (x) => (x + AW / 2) * PX, Y = (y) => (y + AH / 2) * PX;
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const T = 3; // slab size in units
  for (let x = 0; x < AW / T; x++) for (let y = 0; y < AH / T; y++) {
    const v = Math.floor(205 + rnd() * 40);
    g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(x * T * PX, y * T * PX, T * PX, T * PX);
  }
  g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = 2;
  for (let x = 0; x <= AW; x += T) { g.beginPath(); g.moveTo(x * PX, 0); g.lineTo(x * PX, c.height); g.stroke(); }
  for (let y = 0; y <= AH; y += T) { g.beginPath(); g.moveTo(0, y * PX); g.lineTo(c.width, y * PX); g.stroke(); }
  g.strokeStyle = 'rgba(255,255,255,0.12)'; g.lineWidth = 1;
  for (let x = 0; x <= AW; x += T) { g.beginPath(); g.moveTo(x * PX + 2, 0); g.lineTo(x * PX + 2, c.height); g.stroke(); }
  // speckle
  for (let i = 0; i < 5000; i++) { const v = rnd() < 0.5 ? 0 : 255; g.fillStyle = `rgba(${v},${v},${v},0.06)`; g.fillRect(rnd() * c.width, rnd() * c.height, 2, 2); }
  // faint engravings
  g.strokeStyle = 'rgba(0,0,0,0.22)'; g.lineWidth = 2;
  g.beginPath(); g.arc(X(0), Y(0), 3.2 * PX, 0, 7); g.stroke();
  g.beginPath(); g.moveTo(X(0), Y(-AH / 2)); g.lineTo(X(0), Y(AH / 2)); g.stroke();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

let _vgrad = null;
function verticalGradient() {
  if (_vgrad) return _vgrad;
  const c = document.createElement('canvas'); c.width = 4; c.height = 128;
  const g = c.getContext('2d'); const gr = g.createLinearGradient(0, 0, 0, 128);
  gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(1, 'rgba(255,255,255,1)');
  g.fillStyle = gr; g.fillRect(0, 0, 4, 128);
  _vgrad = new THREE.CanvasTexture(c); return _vgrad;
}

const addMat = (color, opacity = 1, extra = {}) => new THREE.MeshBasicMaterial({
  color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, ...extra,
});

export function createArenaView(gfx) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BG);
  scene.fog = new THREE.FogExp2(BG, 0.004);
  scene.environment = getEnvironment(gfx);
  scene.environmentIntensity = 0.5;
  const camera = new THREE.PerspectiveCamera(38, 1, 1, 400);
  const root = new THREE.Group(); scene.add(root);
  const dyn = new THREE.Group(); scene.add(dyn); // objects that belong to one combat
  let time = 0, vw = 1, vh = 1, rotated = false, camDist = 50;
  const camFocus = { x: 0, y: 0, z: 1 }, camGoal = { x: 0, y: 0, z: 1 }; // pan (sim coords) and zoom factor
  let lumShown = 0.5, lumTarget = 0.5;
  let shadowOn = null;
  // Game feel state. All of it is visual only: the sim is not changed (it is deterministic and networked).
  // rtime / rdt: real time (hit-stop, shake and the kill camera do not slow down with the sim).
  let rtime = 0, rlast = performance.now();
  let trauma = 0, punch = 0, stopT = 0, killT = -1, killX = 0, killZ = 0;
  // Screen space covered by the HUD (px): the camera centres the fight in the free part of the screen.
  let insetTop = 0, insetBottom = 0;
  let fitHX = AW / 2 + 1.5, fitHY = AH / 2 + 1.5; // arena half size that is in view at zoom 1
  // Player zoom setting: 0 = always the whole arena, 1 = gentle follow (default). Kept in localStorage.
  const ZOOM_KEY = 'eg.arenaZoom';
  let zoomPrefV = (() => { try { return CM.parseArenaPref(localStorage.getItem(ZOOM_KEY)); } catch (e) { return 1; } })();
  const saveZoomPref = () => { try { localStorage.setItem(ZOOM_KEY, zoomPrefV.toFixed(3)); } catch (e) { /* private mode */ } };
  let humanSides = [];
  const kick = { x: 0, z: 0 };
  let reduceMotion = false;
  const readMotionPref = () => { try { reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { reduceMotion = false; } };
  readMotionPref();
  const lowQ = () => gfx.quality === 'low';
  const PITCH = 1.08; // about 62 degrees

  let backdrop = null;
  try { backdrop = ENV.createBackdrop ? ENV.createBackdrop(scene, { quality: gfx.quality, mode: 'arena' }) : null; } catch (e) { console.warn(e); }
  try { if (ENV.setupEnvironment) ENV.setupEnvironment(gfx.renderer, scene); } catch (e) { /* optional */ }
  const fx = (() => { try { return FX.createFx ? FX.createFx(scene) : null; } catch (e) { return null; } })();
  const sparks = createSparks(scene, 600);

  // ---------- lights ----------
  scene.add(new THREE.HemisphereLight(0xe6e2da, 0x4a4540, 0.9));
  const key = new THREE.DirectionalLight(0xfff1dc, 2.4);
  key.position.set(-10, 28, 14); key.target.position.set(0, 0, 0);
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -24, right: 24, top: 16, bottom: -16, near: 5, far: 70 });
  key.shadow.bias = -0.0004; key.shadow.normalBias = 0.05; key.shadow.radius = 3;
  scene.add(key, key.target);
  const rim = new THREE.DirectionalLight(0xe4e0f0, 1.0); rim.position.set(12, 10, -20); scene.add(rim);
  const fLights = { dawn: new THREE.PointLight(SIDE.dawn.main, 0, 12, 1.6), dusk: new THREE.PointLight(SIDE.dusk.main, 0, 12, 1.6) };
  scene.add(fLights.dawn, fLights.dusk);

  // ---------- platform ----------
  const slabGeo = new THREE.ExtrudeGeometry(roundedRect(AW + 3, AH + 3, 1.2), {
    depth: 1.6, bevelEnabled: true, bevelSize: 0.2, bevelThickness: 0.2, bevelSegments: 4, curveSegments: 10,
  });
  slabGeo.rotateX(-Math.PI / 2); slabGeo.computeBoundingBox(); slabGeo.translate(0, -slabGeo.boundingBox.max.y - 0.02, 0);
  const slab = new THREE.Mesh(slabGeo, new THREE.MeshStandardMaterial({ color: 0x2c2723, metalness: 0.3, roughness: 0.65 }));
  slab.receiveShadow = true; root.add(slab);

  const floorTex = makeFloorTexture();
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x40434c, map: floorTex, roughness: 0.85, metalness: 0.0, envMapIntensity: 0.35 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(AW, AH), floorMat);
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; root.add(floor);

  // border: dark bronze inlay frame on the floor edge + low stone walls
  const bronze = new THREE.MeshStandardMaterial({ color: 0x7a6342, metalness: 0.6, roughness: 0.45 });
  const rimGeo = new THREE.ShapeGeometry(frameShape(AW + 0.5, AH + 0.5, AW, AH, 0.5, 0.2)); rimGeo.rotateX(-Math.PI / 2);
  const rimMesh = new THREE.Mesh(rimGeo, bronze); rimMesh.position.y = 0.03; rimMesh.receiveShadow = true; root.add(rimMesh);
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x3a3733, roughness: 0.85, metalness: 0 });
  for (const [w, d, x, z] of [[AW + 0.5, 0.3, 0, -AH / 2 - 0.15], [AW + 0.5, 0.3, 0, AH / 2 + 0.15], [0.3, AH + 0.6, -AW / 2 - 0.15, 0], [0.3, AH + 0.6, AW / 2 + 0.15, 0]]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.5, d), wallMat); m.position.set(x, 0.25, z); m.castShadow = true; m.receiveShadow = true; root.add(m);
    const t = new THREE.Mesh(new THREE.BoxGeometry(w, 0.05, d * 0.5), bronze); t.position.set(x, 0.52, z); root.add(t);
  }

  // ---------- pillars ----------
  const pillarGeo = (() => {
    const pts = [[1.0, 0], [0.95, 0.06], [0.8, 0.12], [0.72, 0.9], [0.66, 0.96], [0.6, 1.0], [0, 1.0]].map(([r, y]) => new THREE.Vector2(r, y));
    return new THREE.LatheGeometry(pts, 6);
  })();
  const baseRingGeo = new THREE.RingGeometry(0.95, 1.35, 6); baseRingGeo.rotateX(-Math.PI / 2);
  const pillars = new Map();
  function makePillar(pl) {
    const g = new THREE.Group(); g.position.set(pl.x, 0, pl.y);
    const glass = new THREE.Mesh(pillarGeo, new THREE.MeshStandardMaterial({
      color: 0x8a847a, transparent: true, opacity: 1, roughness: 0.9, metalness: 0.0, flatShading: true, envMapIntensity: 0.4, depthWrite: true,
    }));
    glass.castShadow = true; glass.receiveShadow = true; glass.renderOrder = 3;
    const core = { material: { opacity: 0, color: new THREE.Color(), dispose() {} }, scale: new THREE.Vector3() };
    const ring = new THREE.Mesh(baseRingGeo, new THREE.MeshBasicMaterial({ color: 0x1c1b1a, transparent: true, opacity: 0.35, depthWrite: false }));
    ring.position.y = 0.04;
    g.add(glass, ring); dyn.add(g);
    return { g, glass, core, ring, shown: pl.height, solid: pl.solid };
  }


  // ---------- fighters / projectiles / hazards ----------
  const fighters = {};
  const projs = new Map();
  const hazards = new Map();
  const blobGeo = new THREE.PlaneGeometry(2.4, 2.4); blobGeo.rotateX(-Math.PI / 2);
  const ringGeo = new THREE.RingGeometry(0.85, 1, 48); ringGeo.rotateX(-Math.PI / 2);
  const fDiscGeo = new THREE.CircleGeometry(0.85, 40); fDiscGeo.rotateX(-Math.PI / 2);
  // Dash cooldown arc: drawn with a draw range (no new geometry per frame).
  const CD_SEG = 48;
  const cdGeoBase = new THREE.RingGeometry(1.1, 1.32, CD_SEG, 1, Math.PI / 2, Math.PI * 2); cdGeoBase.rotateX(-Math.PI / 2);

  // A copied form (Veil Mimic): keep the borrowed shape, repaint it in Dusk plum with a dark satin sheen.
  function mimicTint(model) {
    const plum = new THREE.Color(0x5b4a6e), lav = new THREE.Color(0xb9a6c8);
    model.root.traverse((o) => {
      if (!o.isMesh || !o.material || !o.material.color) return;
      const m = o.material;
      const l = (m.color.r + m.color.g + m.color.b) / 3;
      m.color.lerp(plum, 0.7).lerp(lav, Math.min(0.35, l * 0.3));
      if ('metalness' in m) { m.metalness = 0.45; m.roughness = Math.min(m.roughness ?? 0.4, 0.38); }
      if (m.emissive) { m.emissive.set(0x2a2236); m.emissiveIntensity = 0.3; }
      if (m.userData.base) { m.userData.base.col = m.color.clone(); if (m.emissive) { m.userData.base.em = m.emissive.clone(); m.userData.base.ei = 0.3; } }
    });
  }

  function makeFighter(f) {
    let model;
    try { model = MODELS.createUnitModel(f.form || f.type, f.side); if (f.form && f.form !== f.type) mimicTint(model); } catch (e) { console.warn('model', e); }
    if (!model) model = { root: new THREE.Group(), update() {}, setHighlight() {}, dispose() {} };
    const g = new THREE.Group();
    const body = new THREE.Group(); // flinch lean / squash; pivot at the feet
    model.root.scale.multiplyScalar(MODEL_SCALE);
    body.add(model.root); g.add(body);
    const casters = [];
    model.root.traverse((o) => { if (o.isMesh) { o.castShadow = true; casters.push(o); } });
    const blob = new THREE.Mesh(blobGeo, new THREE.MeshBasicMaterial({ map: glowTexture(), color: 0x000000, transparent: true, opacity: 0.6, depthWrite: false }));
    blob.position.y = 0.03; blob.scale.setScalar(Math.max(0.7, f.r * 1.1)); g.add(blob);
    const ringCol = new THREE.Color(f.side === 'dawn' ? 0xd9b36a : 0xb9a6c8), discCol = new THREE.Color(f.side === 'dawn' ? 0xa77932 : 0x725d83);
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: ringCol, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide }));
    const disc = new THREE.Mesh(fDiscGeo, new THREE.MeshBasicMaterial({ color: discCol, transparent: true, opacity: 0.55, depthWrite: false })); disc.position.y = 0.05; disc.scale.setScalar(f.r * 1.25); g.add(disc);
    ring.position.y = 0.06; ring.scale.setScalar(f.r * 1.25); g.add(ring);
    const cd = new THREE.Mesh(cdGeoBase.clone(), new THREE.MeshBasicMaterial({ color: IVORY, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
    cd.position.y = 0.065; cd.visible = false; cd.scale.setScalar(f.r * 1.25); g.add(cd);
    dyn.add(g);
    return {
      g, body, model, ring, disc, blob, cd, ringCol, discCol, dead: 0, lastHurt: 0, casters, castOn: true,
      px: f.x, py: f.y, lean: 0, leanV: 0, squash: 0, ldx: 1, ldz: 0, lowK: 0,
      cdReady: true, cdPulse: 0, dashVis: 0, ghostT: 0, ghosts: null, gi: 0, src: null,
      prevDashT: 0, dashFxAt: -9, prevCounter: 0, counterK: 0,
    };
  }

  // Dash afterimages: a few clones of the model with one flat material each. The pose is copied when a ghost drops.
  function ensureGhosts(v, side) {
    if (v.ghosts) return v.ghosts;
    v.ghosts = [];
    const src = []; v.model.root.traverse((o) => src.push(o)); v.src = src;
    const n = lowQ() ? 2 : 4;
    for (let i = 0; i < n; i++) {
      let root;
      try { root = v.model.root.clone(true); } catch (e) { break; }
      const mat = new THREE.MeshBasicMaterial({ color: (PAL[side] || PAL.dawn).ghost, transparent: true, opacity: 0, depthWrite: false });
      const dst = [];
      root.traverse((o) => {
        dst.push(o);
        if (o.isMesh) {
          // keep only the solid body: no flat glow / shadow / decal planes
          const m0 = Array.isArray(o.material) ? o.material[0] : o.material;
          if (m0 && (m0.map || m0.blending === THREE.AdditiveBlending || m0.depthWrite === false)) o.userData.ghostHide = true;
          o.material = mat; o.castShadow = false; o.receiveShadow = false;
        } else if (o.isSprite || o.isPoints || o.isLine) o.userData.ghostHide = true;
      });
      if (dst.length !== src.length) { mat.dispose(); break; }
      const holder = new THREE.Group(); holder.add(root); holder.visible = false; dyn.add(holder);
      v.ghosts.push({ holder, dst, mat, t: 0, on: false });
    }
    return v.ghosts;
  }
  function dropGhost(v) {
    if (!v.ghosts || !v.ghosts.length) return;
    const gh = v.ghosts[v.gi]; v.gi = (v.gi + 1) % v.ghosts.length;
    const src = v.src;
    for (let i = 0; i < src.length; i++) {
      const a = src[i], b = gh.dst[i];
      b.position.copy(a.position); b.quaternion.copy(a.quaternion); b.scale.copy(a.scale);
      b.visible = a.visible && !b.userData.ghostHide;
    }
    gh.holder.position.copy(v.g.position); gh.holder.quaternion.copy(v.body.quaternion);
    gh.t = 0; gh.on = true; gh.holder.visible = true; gh.mat.opacity = 0.42;
  }

  function projScale(p) {
    return Math.max(0.7, Math.min(2.4, (p.r || 0.4) / 0.4));
  }
  function makeProjectile(p) {
    let o = null;
    try { o = FX.createProjectileVisual ? FX.createProjectileVisual(p.kind, p.side) : null; } catch (e) { /* fallback */ }
    if (!o) {
      o = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 8), addMat(SIDE[p.side].main, 1));
      o.userData.fallback = true;
    }
    const holder = new THREE.Group(); holder.add(o);
    holder.scale.setScalar(projScale(p));
    dyn.add(holder);
    return { holder, o };
  }

  // Telegraph decals (pooled): ground area that a beam / nova / melee / cone will hit.
  const telePool = { beam: [], nova: [], melee: [], cone: [] };
  function acquireTele(kind, side) {
    const pool = telePool[kind]; if (!pool || !FX.createHazardVisual) return null;
    let t = pool.pop();
    if (!t) { try { t = FX.createHazardVisual(kind, side); } catch (e) { return null; } }
    t.setSide(side);
    return t;
  }
  function releaseTele(t) { if (!t) return; t.object.visible = false; if (t.object.parent) t.object.parent.remove(t.object); telePool[t.kind].push(t); }

  // Hazard visuals. All flat shapes face +x locally; group.rotation.y = -angle.
  const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0.5, 0, 0);
  const flatBox = new THREE.PlaneGeometry(1, 1); flatBox.rotateX(-Math.PI / 2); flatBox.translate(0.5, 0, 0);
  function makeHazard(h) {
    const col = SIDE[h.side] ? SIDE[h.side].main : 0xffffff;
    const col2 = SIDE[h.side] ? SIDE[h.side].glow : 0xffffff;
    const g = new THREE.Group(); const parts = {}; const own = [];
    const mat = (c, o) => { const m = addMat(c, o); own.push(m); return m; };
    const add = (name, geo, m, y = 0) => { const mesh = new THREE.Mesh(geo, m); mesh.position.y = y; g.add(mesh); parts[name] = mesh; return mesh; };
    const tele = acquireTele(h.kind, h.side);
    if (tele) g.add(tele.object);
    if (h.kind === 'beam') {
      add('scorch', flatBox, mat(col2, 0), 0.06);
      add('glow', box, mat(col, 0), 1.4);
      add('core', box, mat(IVORY, 0), 1.4);
    } else if (h.kind === 'nova') {
      add('wave', ringGeo, mat(IVORY, 0), 0.9);
      add('dome', new THREE.SphereGeometry(1, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2), mat(col, 0), 0.0);
      own.push(parts.dome.geometry);
    } else if (h.kind === 'cone') {
      parts.half = coneHalf(h);
    } else if (h.kind === 'melee') {
      const half = coneHalf(h, 0.9);
      const arcG = new THREE.RingGeometry(0.35, 1, 24, 1, -half, half * 2); arcG.rotateX(-Math.PI / 2);
      const edge = new THREE.RingGeometry(0.9, 1, 24, 1, -half, half * 2); edge.rotateX(-Math.PI / 2);
      add('arc', arcG, mat(col, 0), 1.2); add('edge', edge, mat(IVORY, 0), 1.22);
      // the swing is drawn over the (large) attacker model, like its telegraph
      for (const m of [parts.arc, parts.edge]) { m.material.depthTest = false; m.renderOrder = 13; }
      parts.half = half; own.push(arcG, edge);
    } else { // wave and unknown kinds
      const half = 0.8;
      const arcG = new THREE.RingGeometry(0.8, 1, 24, 1, -half, half * 2); arcG.rotateX(-Math.PI / 2);
      add('arc', arcG, mat(col, 0.9), 0.6); add('ring', ringGeo, mat(col2, 0.4), 0.08);
      parts.half = half; own.push(arcG);
    }
    dyn.add(g);
    return { g, parts, own, kind: h.kind, col, col2, tele, firedAt: -1 };
  }
  // Cone or melee: width may be an angle (radians) or a width in units.
  function coneHalf(h, def = 0.5) {
    const w = h.arc || h.width || 0;
    if (w > 0 && w <= Math.PI * 2) return Math.min(Math.PI * 0.9, w / 2);
    if (w > 0 && h.length) return Math.min(Math.PI * 0.9, Math.atan2(w / 2, h.length));
    return def;
  }
  const TH = { charge: 0, fire: 0, range: 1, width: 1, arc: 1, lock: 0, alpha: 1, inner: 0 };
  function updateHazard(v, h, c) {
    const g = v.g, P = v.parts;
    g.position.set(h.x, 0, h.y); g.rotation.y = -(h.angle || 0);
    const dur = Math.max(0.001, h.duration || 1);
    const p = clamp01((h.t || 0) / dur);
    const charge = h.phase === 'charge';
    const L = h.length || h.radius || 10, W = h.width || 1;
    // telegraph decal
    if (v.tele) {
      TH.alpha = 1; TH.lock = 0; TH.inner = 0;
      if (charge) { TH.charge = Math.max(0.001, p); TH.fire = 0; }
      else { TH.charge = 1; TH.fire = v.kind === 'cone' ? 0 : Math.max(0, 1 - p * 1.6); }
      if (v.kind === 'beam') {
        const f = c && c.fighters[h.side];
        const pierce = f && UNITS[f.form || f.type] && UNITS[f.form || f.type].combat.pierce;
        TH.range = charge ? rayLength(c && c.pillars, h.x, h.y, Math.cos(h.angle || 0), Math.sin(h.angle || 0), L, pierce, AW / 2, AH / 2) : L;
        TH.width = Math.max(0.9, W);
        TH.lock = charge && h.t >= dur - 0.12 ? 1 : 0;
      } else if (v.kind === 'nova') {
        TH.range = h.radius || L;
      } else if (v.kind === 'melee') {
        // the fill starts at the body edge, so the part outside the model shows the reach
        const f = c && c.fighters[h.side];
        TH.range = L; TH.arc = P.half * 2; TH.inner = Math.max(0.12, Math.min(0.45, ((f && f.r) || 0.8) * 0.9 / Math.max(0.5, L)));
      } else if (v.kind === 'cone') {
        TH.range = L; TH.arc = P.half * 2; TH.alpha = 0.6; TH.inner = 0.08;
      }
      v.tele.update(TH);
    }
    if (v.kind === 'beam') {
      P.scorch.scale.set(L, 1, W); P.scorch.material.opacity = charge ? 0 : 0.45 * (1 - p);
      const open = charge ? 0 : 1, fade = 1 - Math.pow(p, 3);
      const th = W * 0.55 * (0.4 + 0.6 * Math.sin(Math.min(1, p * 5) * Math.PI / 2));
      P.glow.scale.set(L, th * 1.3 * open, th * 1.3 * open); P.glow.material.opacity = open * 0.55 * fade;
      P.core.scale.set(L, th * 0.45 * open, th * 0.45 * open); P.core.material.opacity = open * fade;
      if (charge && Math.random() < 0.8) { const a = Math.random() * 6.28; emitP(h.x + Math.cos(a) * 1.8, 1.4 + Math.sin(a) * 1.2, h.y + Math.sin(a) * 1.8, -Math.cos(a) * 4, -Math.sin(a) * 3, -Math.sin(a) * 4, v.col, 0.3, 0.45, 0, 0, 1.4); }
      if (!charge && Math.random() < 0.9) { const d = Math.random() * L; emitP(h.x + Math.cos(h.angle) * d, 1.4, h.y + Math.sin(h.angle) * d, (Math.random() - 0.5) * 3, (Math.random() - 0.3) * 3, (Math.random() - 0.5) * 3, v.col2, 0.3, 0.5, 0, 0, 1.4); }
    } else if (v.kind === 'nova') {
      const R = h.radius || L;
      const e = charge ? 0 : 1 - Math.pow(1 - p, 2);
      P.wave.scale.set(R * e, 1, R * e); P.wave.material.opacity = charge ? 0 : (1 - p) * 1.1;
      P.dome.scale.set(R * e, R * e * 0.5, R * e); P.dome.material.opacity = charge ? 0 : 0.22 * (1 - p);
      if (!charge && Math.random() < 0.9) { const a = Math.random() * 6.28; emitP(h.x + Math.cos(a) * R * e, 0.6, h.y + Math.sin(a) * R * e, Math.cos(a) * 2, 1.5, Math.sin(a) * 2, v.col2, 0.3, 0.5, 0, 0, 1.4); }
    } else if (v.kind === 'cone') {
      for (let i = 0; i < (lowQ() ? 1 : 2); i++) {
        const a = (h.angle || 0) + (Math.random() - 0.5) * P.half * 2, d = Math.random() * L, s = 6 + Math.random() * 5;
        emitP(h.x + Math.cos(a) * d * 0.3, 0.9, h.y + Math.sin(a) * d * 0.3, Math.cos(a) * s, (Math.random() - 0.3) * 1.5, Math.sin(a) * s, Math.random() < 0.5 ? v.col : v.col2, 0.6, Math.min(0.6, L / 9), 0, 1.5, 1.0);
      }
    } else if (v.kind === 'melee') {
      const sweep = (p - 0.5) * P.half * 0.9;
      P.arc.scale.set(L, 1, L); P.edge.scale.set(L, 1, L); P.arc.rotation.y = P.edge.rotation.y = -sweep;
      const o = charge ? 0 : Math.sin(clamp01(p) * Math.PI);
      P.arc.material.opacity = 0.5 * o; P.edge.material.opacity = 1.0 * o;
    } else {
      const d = L * p, R = (W || 2.8) / 2;
      P.arc.position.x = d; P.arc.scale.set(R * 0.9, 1, R * 0.9);
      P.arc.position.y = 0.6; P.arc.material.opacity = 0.9 * (1 - p * p);
      P.ring.position.x = d; P.ring.scale.set(R, 1, R); P.ring.material.opacity = 0.35 * (1 - p);
    }
  }
  function disposeHazard(v) { releaseTele(v.tele); v.tele = null; dyn.remove(v.g); for (const m of v.own) m.dispose && m.dispose(); }

  // ---------- pooled effect helpers (no allocation per frame) ----------
  const E = { pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, color: 0xffffff, size: 0.3, life: 0.5, gravity: 0, grow: 0, bright: 1.6 };
  function emitP(x, y, z, vx, vy, vz, color, size, life, gravity = 0, grow = 0, bright = 1.6) {
    E.pos.x = x; E.pos.y = y; E.pos.z = z; E.vel.x = vx; E.vel.y = vy; E.vel.z = vz;
    E.color = color; E.size = size; E.life = life; E.gravity = gravity; E.grow = grow; E.bright = bright;
    sparks.emit(E);
  }
  const _p3 = new THREE.Vector3();
  const fxAt = (x, y, z) => _p3.set(x, y, z);
  const transient = [];
  // Flat ground rings (pooled meshes).
  const flatRings = [];
  for (let i = 0; i < 16; i++) {
    const m = new THREE.Mesh(ringGeo, addMat(0xffffff, 0)); m.visible = false; scene.add(m);
    flatRings.push({ m, on: false, t: 0, dur: 1, r0: 0, r1: 1, op: 0.6 });
  }
  function ringFlat(x, z, color, r0, r1, dur, y = 0.1, op = 0.6) {
    const r = flatRings.find((q) => !q.on) || flatRings[0];
    r.on = true; r.t = 0; r.dur = dur; r.r0 = r0; r.r1 = r1; r.op = op;
    r.m.material.color.set(color); r.m.position.set(x, y, z); r.m.visible = true; r.m.scale.set(r0, 1, r0); r.m.material.opacity = op;
  }
  function updateRings(dt) {
    for (const r of flatRings) {
      if (!r.on) continue;
      r.t += dt; const u = clamp01(r.t / r.dur);
      const s = r.r0 + (r.r1 - r.r0) * (1 - (1 - u) * (1 - u));
      r.m.scale.set(s, 1, s); r.m.material.opacity = r.op * (1 - u);
      if (u >= 1) { r.on = false; r.m.visible = false; }
    }
  }
  // Muzzle flashes (pooled sprites, additive).
  const flashes = [];
  for (let i = 0; i < 8; i++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    s.visible = false; s.renderOrder = 11; scene.add(s);
    flashes.push({ s, on: false, t: 0, dur: 0.12, size: 1 });
  }
  function flash(x, y, z, color, size, dur = 0.12) {
    const f = flashes.find((q) => !q.on) || flashes[0];
    f.on = true; f.t = 0; f.dur = dur; f.size = size;
    f.s.material.color.set(color); f.s.position.set(x, y, z); f.s.visible = true; f.s.scale.setScalar(size * 0.4); f.s.material.opacity = 1;
  }
  function updateFlashes(dt) {
    for (const f of flashes) {
      if (!f.on) continue;
      f.t += dt; const u = clamp01(f.t / f.dur);
      f.s.scale.setScalar(f.size * (0.5 + 0.5 * easeOut(Math.min(1, u * 3))));
      f.s.material.opacity = 0.9 * (1 - u) * (1 - u);
      if (u >= 1) { f.on = false; f.s.visible = false; }
    }
  }

  // ---------- DOM layer: damage numbers, DODGE pops, vignette ----------
  // Crisp text at any zoom. Below the UI (#ui z-index 10), above the canvas. Pointer events off.
  const layer = document.createElement('div');
  layer.className = 'eg-arena-fx';
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:5;overflow:hidden;display:none;';
  const vignette = document.createElement('div');
  vignette.style.cssText = 'position:absolute;inset:0;opacity:0;background:radial-gradient(ellipse at 50% 50%,rgba(16,12,20,0) 40%,rgba(16,12,20,.6) 75%,rgba(16,12,20,.95) 100%);';
  layer.appendChild(vignette);
  // Low HP warning for a fighter that a person controls: dark red screen edges that beat like a heart.
  const lowVig = document.createElement('div');
  lowVig.style.cssText = 'position:absolute;inset:0;opacity:0;background:radial-gradient(ellipse at 50% 55%,rgba(96,20,22,0) 52%,rgba(120,30,28,.38) 80%,rgba(92,18,20,.72) 100%);';
  layer.appendChild(lowVig);
  let lowVigShown = 0;
  // Knockout: a short white flash (not with reduced motion).
  const koFlash = document.createElement('div');
  koFlash.style.cssText = 'position:absolute;inset:0;opacity:0;background:radial-gradient(ellipse at 50% 50%,#fffdf6 0%,rgba(255,250,235,.85) 55%,rgba(255,244,220,.6) 100%);';
  layer.appendChild(koFlash);
  const nums = [];
  for (let i = 0; i < 18; i++) {
    const el = document.createElement('div');
    el.style.cssText = 'position:absolute;left:0;top:0;white-space:nowrap;font-weight:700;line-height:1;opacity:0;will-change:transform,opacity;'
      + "font-family:Cinzel,'Trajan Pro',Georgia,serif;font-variant-numeric:tabular-nums;"
      + 'text-shadow:0 1px 0 rgba(10,8,12,.95),0 0 2px rgba(10,8,12,.95),0 0 8px rgba(10,8,12,.7);';
    layer.appendChild(el);
    nums.push({ el, on: false, t: 0, life: 0.9, x: 0, z: 0, h: 3, val: 0, target: null, dx: 0, pop: 1.5 });
  }
  try { document.body.appendChild(layer); } catch (e) { /* no DOM */ }
  let lastLayerShown = false;
  function showLayer(on) { if (on !== lastLayerShown) { lastLayerShown = on; layer.style.display = on ? 'block' : 'none'; } }
  function fontPx(k) { return Math.round(Math.max(16, Math.min(30, vh * 0.03)) * k); }
  // Words (LAST STAND, ALLY STRIKE, pickups, DODGE, DASH) go through a queue: one at a time, by
  // priority, 0.4 s apart, under the fighter's feet (damage numbers rise above the head), never
  // off screen, and none while a big callout shows. Numbers show at once.
  const words = createWordQueue({ gap: 0.4, stale: 0.9 });
  let wordClock = 0, activeWord = null, calloutUntil = 0;
  function spawnText(text, x, z, h, color, sizeK, opts = {}) {
    if (!isNumberText(text)) { words.push({ text, x, z, h, color, sizeK, opts }, wordClock); return null; }
    return spawnNow(text, x, z, h, color, sizeK, opts, false);
  }
  function spawnNow(text, x, z, h, color, sizeK, opts, word) {
    const n = nums.find((q) => !q.on) || nums.reduce((a, b) => (a.t > b.t ? a : b));
    n.on = true; n.t = 0; n.x = x; n.z = z; n.h = h; n.life = opts.life || 0.9; n.pop = opts.pop || 1.6; n.target = opts.target || null;
    n.val = opts.val || 0; n.dx = word ? 0 : opts.dx ?? (Math.random() - 0.5); n.rise = word ? 10 : opts.rise ?? 38; n.word = word;
    const el = n.el, fs = fontPx(sizeK), sp = parseFloat(opts.spacing) || 0.02;
    el.textContent = text;
    el.style.color = color;
    el.style.fontSize = fs + 'px';
    el.style.letterSpacing = opts.spacing || '0.02em';
    el.style.opacity = '0';
    n.w = String(text).length * fs * (0.72 + sp); n.hh = fs * 1.1; // size estimate for the screen clamp (no layout read)
    if (word) {
      // a narrow screen: a smaller font, and a pop-in that stays inside the screen
      const maxW = vw - 24;
      if (n.w > maxW) { const k = maxW / n.w; el.style.fontSize = (fs * k).toFixed(1) + 'px'; n.w = maxW; n.hh *= k; }
      n.pop = Math.max(1, Math.min(n.pop, maxW / n.w));
    }
    return n;
  }
  function pumpWords(dt) {
    wordClock += dt;
    if (wordClock < calloutUntil) return;
    const w = words.take(wordClock);
    if (!w) return;
    if (activeWord && activeWord.on && activeWord.word) { activeWord.on = false; activeWord.el.style.opacity = '0'; } // one word at a time
    activeWord = spawnNow(w.text, w.x, w.z, w.h, w.color, w.sizeK, w.opts, true);
  }
  function damageNumber(targetSide, x, z, dmg, atkSide, crit, kill) {
    const P = PAL[atkSide] || PAL.dawn;
    // Merge fast repeats on the same fighter (cone ticks, spread volleys) into one number.
    const prev = nums.find((q) => q.on && q.target === targetSide && q.t < 0.35 && q.val > 0);
    if (prev && !crit && !kill) {
      prev.val += dmg; prev.t = Math.min(prev.t, 0.05); prev.x = x; prev.z = z;
      prev.el.textContent = String(Math.max(1, Math.round(prev.val)));
      prev.el.style.fontSize = fontPx(Math.min(1.5, 0.9 + prev.val / 60)) + 'px';
      return;
    }
    const k = (crit ? 1.35 : 1) * (kill ? 1.25 : 1) * Math.min(1.45, 0.85 + dmg / 55);
    const txt = String(Math.max(1, Math.round(dmg))) + (crit ? '!' : '');
    spawnText(txt, x, z, 3.2, crit || kill ? P.textHot : P.text, k, { target: targetSide, val: dmg, pop: crit ? 2.1 : kill ? 1.9 : 1.55, life: kill ? 1.2 : 0.9 });
  }
  function updateNums(dt) {
    pumpWords(dt);
    for (const n of nums) {
      if (!n.on) continue;
      n.t += dt; const u = n.t / n.life;
      if (u >= 1) { n.on = false; n.el.style.opacity = '0'; continue; }
      _p3.set(n.x, n.word ? 0 : n.h, n.z).project(camera);
      const e = easeOut(Math.min(1, u * 1.4));
      const below = n.word ? Math.max(26, vh * 0.04) : 0;
      const pop = u < 0.1 ? n.pop + (1 - n.pop) * (u / 0.1) : 1;
      const c0 = clampLabel((_p3.x * 0.5 + 0.5) * vw + n.dx * 26 * e, (-_p3.y * 0.5 + 0.5) * vh + below - n.rise * e, n.w * pop, n.hh * pop, vw, vh, insetTop, insetBottom);
      const sx = c0.x, sy = c0.y;
      const op = u < 0.04 ? u / 0.04 : u > 0.62 ? 1 - (u - 0.62) / 0.38 : 1;
      n.el.style.transform = 'translate3d(' + sx.toFixed(1) + 'px,' + sy.toFixed(1) + 'px,0) translate(-50%,-50%) scale(' + pop.toFixed(3) + ')';
      n.el.style.opacity = op.toFixed(3);
    }
  }

  // ---------- event effects ----------
  function addTrauma(a) { trauma = Math.min(1, trauma + a); }
  function impactSparks(x, z, dx, dz, side, dmg, crit, soft) {
    const P = PAL[side] || PAL.dawn;
    const base = Math.atan2(dz, dx);
    const n = Math.round((soft ? 2 : 6 + Math.min(16, dmg * 0.5)) * (crit ? 1.5 : 1) * (lowQ() ? 0.6 : 1));
    const sp0 = soft ? 3 : 5 + Math.min(6, dmg * 0.15);
    for (let i = 0; i < n; i++) {
      const a = base + (Math.random() - 0.5) * (soft ? 2.4 : 1.5), s = sp0 * (0.5 + Math.random() * 0.9);
      emitP(x, 0.8 + Math.random() * 0.9, z, Math.cos(a) * s, 1 + Math.random() * 4, Math.sin(a) * s, P.spark[i & 1], 0.1 + Math.random() * 0.16, 0.25 + Math.random() * 0.3, -16, 0, 1.5);
    }
    if (!soft) emitP(x, 1.2, z, 0, 0, 0, IVORY, 1.1 + Math.min(1.4, dmg * 0.035) + (crit ? 0.8 : 0), 0.11, 0, 0, 1.1);
  }
  function hurtFighter(sd, dx, dz, dmg, crit, soft) {
    const v = fighters[sd]; if (!v) return;
    const amt = soft ? 0.03 : Math.min(0.34, 0.08 + dmg * 0.008) * (crit ? 1.3 : 1);
    if (amt > v.lean) { v.lean = amt; v.leanV = 0; }
    v.ldx = dx; v.ldz = dz;
    v.squash = Math.max(v.squash, soft ? 0.02 : Math.min(0.22, 0.05 + dmg * 0.006));
  }
  // Dash start: dust ring, back-spray and afterimages. Called by the 'dash' event or by the rising edge of
  // fighter.dashT (online guests get snapshots only, no events). One burst per dash, also when both arrive.
  function dashBurst(side, x, z, ang) {
    const v = side && fighters[side];
    if (v) { if (rtime - v.dashFxAt < 0.15) return; v.dashFxAt = rtime; }
    const P = PAL[side] || PAL.dawn;
    ringFlat(x, z, P.dust, 0.4, 2.4, 0.35, 0.08, 0.5);
    if (fx && fx.dust) { try { fx.dust(fxAt(x, 0.12, z), P.dust, { count: lowQ() ? 4 : 8, speed: 3.2, size: 0.45, life: 0.45 }); } catch (err) { /* ignore */ } }
    for (let i = 0; i < (lowQ() ? 4 : 8); i++) { const a = ang + Math.PI + (Math.random() - 0.5) * 0.9, s = 4 + Math.random() * 5; emitP(x, 0.3 + Math.random() * 1.4, z, Math.cos(a) * s, 0.3, Math.sin(a) * s, P.spark[i & 1], 0.14, 0.3, 0, 0, 1.3); }
    if (v) { ensureGhosts(v, side); v.dashVis = 0.2; v.ghostT = 0; }
  }
  function handleEvent(e, c) {
    if (!e || typeof e.type !== 'string') return;
    const side = e.side && SIDE[e.side] ? e.side : null;
    const col = side ? SIDE[side].main : 0xffffff;
    const P = PAL[side] || PAL.dawn;
    switch (e.type) {
      case 'hit': {
        const tgt = e.target && SIDE[e.target] ? e.target : side ? otherSide(side) : 'dusk';
        const tf = c && c.fighters[tgt], af = side && c && c.fighters[side];
        const x = e.x != null ? e.x : tf ? tf.x : 0, z = e.y != null ? e.y : tf ? tf.y : 0;
        const H = hitFeel(e, !!(tf && tf.hp <= 0));
        const { dmg, soft, crit, kill, heavy } = H;
        let dx = 1, dz = 0;
        if (af) { dx = x - af.x; dz = z - af.y; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l; }
        impactSparks(x, z, dx, dz, side || 'dawn', dmg, crit, soft);
        if (!soft) ringFlat(x, z, P.ring, 0.3, 0.9 + dmg * 0.05, 0.3, 0.12, 0.55);
        if (heavy && fx && fx.dust) { try { fx.dust(fxAt(x, 0.15, z), P.dust, { count: lowQ() ? 4 : 8, speed: 2.4, size: 0.5, life: 0.55 }); } catch (err) { /* ignore */ } }
        if (crit) ringFlat(x, z, IVORY, 0.4, 2.6, 0.32, 0.14, 0.8);
        hurtFighter(tgt, dx, dz, dmg, crit, soft);
        stopT = Math.max(stopT, H.stop);
        addTrauma(H.trauma);
        kick.x += dx * H.kick; kick.z += dz * H.kick;
        if (heavy) punch = Math.max(punch, crit ? 0.03 : 0.018);
        damageNumber(tgt, x, z, dmg, side || 'dawn', crit, kill);
        break;
      }
      case 'block': {
        if (e.x != null) {
          for (let i = 0; i < (lowQ() ? 3 : 6); i++) { const a = Math.random() * 6.283, s = 2 + Math.random() * 3; emitP(e.x, 0.8, e.y, Math.cos(a) * s, 1 + Math.random() * 2, Math.sin(a) * s, i & 1 ? IVORY : P.spark[0], 0.16, 0.3, -8); }
          if (e.kind === 'beam') { flash(e.x, 1.4, e.y, P.spark[0], 2.2, 0.18); ringFlat(e.x, e.y, P.ring, 0.3, 1.4, 0.3, 0.12, 0.5); }
        }
        break;
      }
      case 'death': {
        const f = side && c && c.fighters[side];
        const x = e.x != null ? e.x : f ? f.x : 0, z = e.y != null ? e.y : f ? f.y : 0;
        const n = lowQ() ? 12 : 24;
        for (let i = 0; i < n; i++) {
          const a = Math.random() * 6.283, el = Math.random() * 1.2, s = 4 + Math.random() * 7;
          emitP(x, 1.0, z, Math.cos(a) * s * Math.cos(el), 2 + Math.sin(el) * s, Math.sin(a) * s * Math.cos(el), i % 3 ? P.spark[i & 1] : IVORY, 0.2 + Math.random() * 0.25, 0.7 + Math.random() * 0.6, -6, 0, 1.5);
        }
        emitP(x, 1.4, z, 0, 0, 0, IVORY, 4.2, 0.22, 0, 0, 1.2);
        ringFlat(x, z, P.ring, 0.5, 7, 0.9, 0.1, 0.7); ringFlat(x, z, IVORY, 0.3, 4.5, 0.6, 0.12, 0.8);
        if (fx) { try { fx.ring && fx.ring(fxAt(x, 0, z), P.ring, 3.6, { duration: 0.7, intensity: 0.8 }); fx.dust && fx.dust(fxAt(x, 0.15, z), P.dust, { count: lowQ() ? 8 : 16, speed: 4, size: 0.7, life: 0.9 }); } catch (err) { /* ignore */ } }
        addTrauma(0.55); stopT = Math.max(stopT, 0.12); punch = Math.max(punch, 0.03);
        killT = 0; killX = x; killZ = z;
        if (!reduceMotion && koFlash.animate) { try { koFlash.animate([{ opacity: 0.55 }, { opacity: 0 }], { duration: 120, easing: 'ease-out' }); } catch (err) { /* ignore */ } }
        break;
      }
      case 'fire': {
        const f = side && c && c.fighters[side];
        if (!f) break;
        const ang = e.angle != null ? e.angle : f.facing || 0, ca = Math.cos(ang), sa = Math.sin(ang);
        const k = e.kind;
        const off = f.r * 1.2 + 0.3, mx = f.x + ca * off, mz = f.y + sa * off;
        if (k === 'bolt' || k === 'spread' || k === 'orb') {
          flash(mx, 1.2, mz, P.spark[0], k === 'orb' ? 2.4 : 1.8, 0.1);
          for (let i = 0; i < (lowQ() ? 2 : 4); i++) { const a = ang + (Math.random() - 0.5) * 0.7, s = 5 + Math.random() * 5; emitP(mx, 1.2, mz, Math.cos(a) * s, Math.random() * 1.5, Math.sin(a) * s, P.spark[i & 1], 0.14, 0.18, 0, 0, 1.4); }
        } else if (k === 'beam') {
          flash(mx, 1.4, mz, IVORY, 3.6, 0.2); ringFlat(f.x, f.y, P.ring, 0.6, 2.4, 0.3, 0.1, 0.6);
          kick.x -= ca * 0.12; kick.z -= sa * 0.12; addTrauma(0.08);
        } else if (k === 'nova') {
          flash(f.x, 1.0, f.y, IVORY, 4.2, 0.18);
          if (fx && fx.dust) { try { fx.dust(fxAt(f.x, 0.15, f.y), P.dust, { count: lowQ() ? 6 : 12, speed: 5, size: 0.6, life: 0.6 }); } catch (err) { /* ignore */ } }
          addTrauma(0.12);
        } else if (k === 'melee') {
          for (let i = 0; i < (lowQ() ? 3 : 6); i++) { const a = ang + (Math.random() - 0.5) * 1.4, s = 4 + Math.random() * 4; emitP(f.x + Math.cos(a) * f.r * 1.6, 1.1, f.y + Math.sin(a) * f.r * 1.6, Math.cos(a) * s, 0.5, Math.sin(a) * s, IVORY, 0.12, 0.16, 0, 0, 1.3); }
        } else if (k === 'wave') {
          if (fx && fx.dust) { try { fx.dust(fxAt(mx, 0.15, mz), P.dust, { count: lowQ() ? 4 : 8, speed: 3, size: 0.6, life: 0.6 }); } catch (err) { /* ignore */ } }
          addTrauma(0.06);
        }
        break;
      }
      case 'charge': {
        const f = side && c && c.fighters[side];
        if (f) ringFlat(f.x, f.y, P.ring, 3, 0.4, 0.4, 0.12, 0.5);
        break;
      }
      case 'dash': {
        const f = side && c && c.fighters[side];
        const x = e.x != null ? e.x : f ? f.x : 0, z = e.y != null ? e.y : f ? f.y : 0;
        dashBurst(side, x, z, e.angle != null ? e.angle : f ? f.facing || 0 : 0);
        break;
      }
      case 'dodge': {
        const f = side && c && c.fighters[side];
        const x = e.x != null ? e.x : f ? f.x : 0, z = e.y != null ? e.y : f ? f.y : 0;
        spawnText('DODGE', x, z, 3.6, PAL[side || 'dawn'].textHot, 0.7, { pop: 1.8, life: 0.8, spacing: '0.24em', rise: 30, dx: 0 });
        if (fx && fx.ring) { try { fx.ring(fxAt(x, 0, z), IVORY, 2.2, { duration: 0.35, intensity: 1.0, from: 0.4 }); } catch (err) { /* ignore */ } }
        for (let i = 0; i < (lowQ() ? 4 : 8); i++) { const a = Math.random() * 6.283; emitP(x + Math.cos(a) * 1.1, 0.4 + Math.random() * 2, z + Math.sin(a) * 1.1, 0, 1.5, 0, IVORY, 0.16, 0.45, 0, 0, 1.4); }
        break;
      }
      case 'pillarUp': case 'pillarDown': {
        const pl = c && c.pillars.find((q) => q.id === e.id);
        const x = e.x != null ? e.x : pl ? pl.x : null, z = e.y != null ? e.y : pl ? pl.y : null;
        if (x != null) {
          for (let i = 0; i < (lowQ() ? 4 : 8); i++) { const a = Math.random() * 6.283, s = 1.5 + Math.random() * 2; emitP(x + Math.cos(a) * 0.8, 0.2, z + Math.sin(a) * 0.8, Math.cos(a) * s, 1 + Math.random() * 2, Math.sin(a) * s, 0xb8b2a8, 0.3, 0.6, -1, 0, 1.2); }
          ringFlat(x, z, 0xb8b2a8, 0.8, 2.6, 0.5, 0.1); addTrauma(0.1);
        }
        break;
      }
      default: // unknown event types are ignored
    }
  }

  // ---------- camera ----------
  function fitCamera() {
    // Fit the whole arena into the part of the screen that the HUD does not cover.
    const t = Math.tan((camera.fov * Math.PI) / 360);
    const freeH = Math.max(vh * 0.5, vh - insetTop - insetBottom), tv = t * freeH / vh, th = t * vw / vh;
    const fit = (halfH, halfV) => Math.max((halfH * 1.08) / th, (halfV * 1.0) / tv);
    const sp = Math.sin(PITCH), cp = Math.cos(PITCH);
    // landscape: long axis horizontal; portrait: long axis vertical (screen up)
    const dL = fit(AW / 2 + 1.5, (AH / 2 + 1.5) * sp + 2.5 * cp);
    const dP = fit(AH / 2 + 1.5, (AW / 2 + 1.5) * sp + 2.5 * cp);
    rotated = dP < dL;
    camDist = Math.min(dL, dP);
    // Move the image centre to the centre of the free area.
    const shift = (insetTop - insetBottom) / 2;
    if (Math.abs(shift) > 0.5) camera.setViewOffset(vw, vh, 0, -shift, vw, vh); else camera.clearViewOffset();
  }
  // The near side of the arena (towards the camera): +y in landscape, -x in portrait (rotated).
  const nearPad = () => (rotated ? { x: -CM.NEAR_PAD, y: 0 } : { x: 0, y: CM.NEAR_PAD });
  function placeCamera() {
    const d = camDist * camFocus.z * (1 - punch);
    const drift = Math.sin(time * 0.2) * 0.02;
    const pit = PITCH + drift, spd = Math.sin(pit), cpd = Math.cos(pit);
    if (rotated) camera.position.set(-cpd * d, spd * d, 0); else camera.position.set(0, spd * d, cpd * d);
    camera.position.x += camFocus.x; camera.position.z += camFocus.y;
    camera.up.set(0, 1, 0);
    camera.lookAt(camFocus.x, 0, camFocus.y);
    if (reduceMotion) return;
    // Trauma shake: smooth noise (sum of sines), amplitude ~ trauma^1.5, scaled with the zoom.
    const a = shakeAmplitude(trauma, camFocus.z, reduceMotion);
    if (a > 0.001) {
      const tr = a / (0.9 * camFocus.z);
      camera.position.x += a * (Math.sin(rtime * 53.1) * 0.6 + Math.sin(rtime * 31.7 + 1.1) * 0.4);
      camera.position.z += a * (Math.sin(rtime * 47.3 + 2.3) * 0.6 + Math.sin(rtime * 27.9 + 0.4) * 0.4);
      camera.position.y += a * 0.4 * Math.sin(rtime * 41.9 + 0.7);
      camera.rotateZ(tr * 0.012 * Math.sin(rtime * 37.0 + 0.3));
    }
    camera.position.x += kick.x; camera.position.z += kick.z;
  }

  // ---------- lifecycle ----------
  // At a knockout the fighter model fades out: its materials become transparent, and that is a new
  // shader program (three.js OPAQUE define). Compiled on the KO frame it made a 50-120 ms stall.
  // So each fighter material gets a transparent twin, drawn for a few frames at start (behind the
  // versus card) as a tiny mesh: the program is linked then and stays cached while the twin lives.
  let warm = null;
  function warmDeadMaterials() {
    dropWarm(true);
    const group = new THREE.Group(), mats = [], seen = new Set();
    for (const v of Object.values(fighters)) {
      v.model.root.updateMatrixWorld(true);
      v.model.root.traverse((o) => {
        if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh) return;
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          if (!m || m.transparent || seen.has(m)) continue;
          seen.add(m);
          const mc = m.clone(); mc.transparent = true; mc.opacity = 0.99;
          const mesh = new THREE.Mesh(o.geometry, mc);
          mesh.receiveShadow = o.receiveShadow; mesh.castShadow = false; mesh.frustumCulled = false;
          o.matrixWorld.decompose(mesh.position, mesh.quaternion, mesh.scale);
          mesh.scale.multiplyScalar(0.001);
          group.add(mesh); mats.push(mc);
        }
      });
    }
    if (!mats.length) return;
    dyn.add(group);
    warm = { group, mats, frames: 3 };
  }
  // disposeMats false: hide the tiny meshes, keep the twins (and so the programs) until the duel ends.
  function dropWarm(disposeMats) {
    if (warm) { dyn.remove(warm.group); if (disposeMats) for (const m of warm.mats) m.dispose(); else warm.frames = Infinity; }
    if (disposeMats) warm = null;
  }
  function clearDynamic() {
    twistView.clear();
    for (const f of Object.values(fighters)) {
      dyn.remove(f.g); try { f.model.dispose(); } catch (e) { /* ignore */ }
      f.ring.material.dispose(); f.disc.material.dispose(); f.blob.material.dispose(); f.cd.material.dispose(); f.cd.geometry.dispose();
      if (f.ghosts) for (const gh of f.ghosts) { dyn.remove(gh.holder); gh.mat.dispose(); }
    }
    for (const k of Object.keys(fighters)) delete fighters[k];
    dropWarm(true);
    for (const p of projs.values()) { dyn.remove(p.holder); try { p.o.userData.dispose && p.o.userData.dispose(); } catch (e) { /* ignore */ } }
    projs.clear();
    for (const h of hazards.values()) disposeHazard(h);
    hazards.clear();
    for (const p of pillars.values()) { dyn.remove(p.g); p.glass.material.dispose(); p.ring.material.dispose(); }
    pillars.clear();
    for (const t of transient) t.done();
    transient.length = 0;
    for (const r of flatRings) { r.on = false; r.m.visible = false; }
    for (const f of flashes) { f.on = false; f.s.visible = false; }
    for (const n of nums) { n.on = false; n.el.style.opacity = '0'; }
    words.clear(); activeWord = null; calloutUntil = 0; wordClock = 0;
    vignette.style.opacity = '0'; vigShown = 0;
    showLayer(false);
    sparks.clear();
    if (fx && fx.clear) { try { fx.clear(); } catch (e) { /* ignore */ } }
    trauma = 0; punch = 0; stopT = 0; killT = -1; kick.x = kick.z = 0;
    lowVig.style.opacity = '0'; lowVigShown = 0;
  }

  const _axis = new THREE.Vector3();
  let vigShown = 0;
  const seenP = new Set(), seenPr = new Set(), seenH = new Set();
  const _pv = new THREE.Vector3(), _fv = new THREE.Vector3();

  const twistView = createTwistView({ THREE, group: dyn, emitP, ringFlat, flash, spawnText, PAL, IVORY, lowQ, fx, fxAt });
  const view = {
    scene, camera,
    get rotated() { return rotated; },
    start(c) {
      clearDynamic();
      readMotionPref();
      for (const side of ['dawn', 'dusk']) fighters[side] = makeFighter(c.fighters[side]);
      warmDeadMaterials();
      lumShown = lumTarget = c.luminance != null ? c.luminance : 0.5;
      showLayer(true);
      rlast = performance.now();
      view.update(0, c, []);
    },
    update(dt, c, events) {
      dt = Math.max(0, Math.min(dt || 0, 0.1)); time += dt;
      const now = performance.now();
      const rdt = dt > 0 ? Math.min(0.1, Math.max(0, (now - rlast) / 1000)) : 0;
      rlast = now; rtime += rdt;
      const sh = gfx.shadows; if (sh !== shadowOn) { shadowOn = sh; key.castShadow = sh; }
      if (warm && --warm.frames <= 0) dropWarm(false);
      lumTarget = c.luminance != null ? c.luminance : 0.5;
      lumShown += (lumTarget - lumShown) * (1 - Math.exp(-3 * dt));
      floorMat.color.copy(FLOOR_COLD).lerp(FLOOR_WARM, lumShown);
      if (backdrop && backdrop.setLuminance) { try { backdrop.setLuminance(lumShown); } catch (e) { /* ignore */ } }

      if (events) for (const e of events) { try { handleEvent(e, c); twistView.handleEvent(e, c); } catch (err) { console.warn('arena event', err); } }

      // Hit-stop: for a short real time the fighters and particles hold still (the sim does not stop).
      const frozen = stopT > 0;
      stopT = Math.max(0, stopT - rdt);
      const vdt = frozen ? 0 : dt;

      // camera: shows most of the arena; a gentle zoom follows the pair (fighters, their reach and
      // incoming projectiles stay in view with a margin); a short, mild push-in at a kill
      {
        const fa = c.fighters.dawn, fb = c.fighters.dusk;
        const zMinNow = CM.arenaZoomMin(rotated, zoomPrefV);
        let fl = null;
        if (fa && fb) {
          fl = [fa, fb].map((f) => {
            const u = UNITS[f.form || f.type], cb = u && u.combat;
            return { x: f.x, y: f.y, reach: CM.fighterReach(f.r, cb && cb.range, cb && cb.attack) };
          });
          const g = CM.arenaFollowGoal(fl, CM.incomingThreats(c.projectiles, [fa, fb]), fitHX, fitHY, zMinNow, nearPad());
          camGoal.x = g.x; camGoal.y = g.y; camGoal.z = g.z;
        } else { camGoal.z = 1; camGoal.x = 0; camGoal.y = 0; }
        let rate = 1.6;
        if (killT >= 0) {
          killT += rdt;
          const k = ease(clamp01(killT / 0.6));
          if (!reduceMotion) {
            // knockout push-in: closer than the follow view, still framing both fighters, towards the loser
            const np = nearPad();
            const kg = fl ? CM.arenaFollowGoal(fl.map((f) => ({ x: f.x, y: f.y, reach: 3 })), [], fitHX, fitHY, zMinNow * 0.74, np) : { x: killX, y: killZ, z: zMinNow };
            const zk = Math.min(camGoal.z, kg.z), lx = fitHX * (1 - zk), ly = fitHY * (1 - zk);
            const tx = Math.max(-lx + Math.min(0, np.x), Math.min(lx + Math.max(0, np.x), kg.x + (killX - kg.x) * 0.45));
            const ty = Math.max(-ly + Math.min(0, np.y), Math.min(ly + Math.max(0, np.y), kg.y + (killZ - kg.y) * 0.45));
            camGoal.z += (zk - camGoal.z) * k; camGoal.x += (tx - camGoal.x) * k; camGoal.y += (ty - camGoal.y) * k;
            rate = 1.6 + 2.4 * k;
          }
        }
        const k = 1 - Math.exp(-rate * rdt);
        camFocus.x += (camGoal.x - camFocus.x) * k; camFocus.y += (camGoal.y - camFocus.y) * k; camFocus.z += (camGoal.z - camFocus.z) * k;
        placeCamera(); camera.updateMatrixWorld();
      }
      // pillars
      const occl = (pl) => {
        _pv.set(pl.x, 1.1, pl.y);
        const dc = camera.position.distanceTo(_pv); _pv.project(camera);
        for (const sd of ['dawn', 'dusk']) {
          const f = c.fighters[sd]; if (!f) continue;
          _fv.set(f.x, 1.2, f.y);
          const df = camera.position.distanceTo(_fv); _fv.project(camera);
          if (dc < df && Math.hypot((_pv.x - _fv.x) * camera.aspect, _pv.y - _fv.y) < (pl.r + f.r) * 0.08 * (50 / camDist)) return true;
        }
        return false;
      };
      seenP.clear();
      for (const pl of c.pillars) {
        seenP.add(pl.id);
        let v = pillars.get(pl.id); if (!v) { v = makePillar(pl); pillars.set(pl.id, v); }
        v.shown += (pl.height - v.shown) * (1 - Math.exp(-12 * dt));
        const hgt = Math.max(0.06, v.shown) * 2.2;
        const vr = pl.r * 0.8;
        v.glass.scale.set(vr, hgt * 0.85, vr);
        v.ring.scale.setScalar(vr);
        const solid = pl.solid;
        const want = (solid ? 1 : 0.25) * (occl(pl) ? 0.3 : 1);
        v.glass.material.opacity += (want - v.glass.material.opacity) * (1 - Math.exp(-10 * dt));
        v.glass.material.depthWrite = v.glass.material.opacity > 0.95;
        v.ring.material.opacity = solid ? 0.35 : 0.15;
      }
      for (const [id, v] of pillars) if (!seenP.has(id)) { dyn.remove(v.g); pillars.delete(id); }

      // fighters
      const beat = (() => { const ph = (rtime % 0.9) / 0.9; return Math.exp(-((ph - 0.06) ** 2) / 0.0022) + 0.55 * Math.exp(-((ph - 0.24) ** 2) / 0.0022); })();
      for (const side of ['dawn', 'dusk']) {
        const f = c.fighters[side], v = fighters[side]; if (!f || !v) continue;
        // display position: held during hit-stop, then eases back to the sim position
        if (!frozen) {
          const kc = 1 - Math.exp(-28 * rdt);
          v.px += (f.x - v.px) * kc; v.py += (f.y - v.py) * kc;
          if (Math.abs(f.x - v.px) + Math.abs(f.y - v.py) < 0.02 || rdt === 0) { v.px = f.x; v.py = f.y; }
        }
        v.g.position.set(v.px, 0, v.py);
        if (f.hp <= 0) v.dead = Math.min(1, v.dead + dt / 1.1); else v.dead = Math.max(0, v.dead - dt * 3);
        // A fading (dead) fighter casts no shadow: else its shadow stays on the floor after the model is gone.
        const castOn = v.dead < 0.3;
        if (castOn !== v.castOn) { v.castOn = castOn; for (const m of v.casters) m.castShadow = castOn; }
        try { v.model.update(vdt, { time, moving: !!f.moving, attacking: f.attacking || 0, hurt: (f.hurt || 0) * (f.hurt || 0) * 0.6, facing: f.facing || 0, dead: v.dead }); } catch (e) { /* ignore */ }
        // flinch: damped spring lean away from the hit, plus a short squash
        if (!frozen) {
          // fixed sub-steps keep the spring stable when a frame is long
          for (let left = rdt; left > 1e-5; left -= 1 / 240) {
            const h = Math.min(1 / 240, left);
            v.leanV += (-260 * v.lean - 15 * v.leanV) * h; v.lean += v.leanV * h;
          }
          v.lean = Math.max(-0.45, Math.min(0.45, v.lean));
          v.squash *= Math.exp(-11 * rdt);
        }
        const lean = reduceMotion ? v.lean * 0.4 : v.lean;
        _axis.set(v.ldz, 0, -v.ldx);
        if (_axis.lengthSq() > 1e-6 && Math.abs(lean) > 1e-4) v.body.quaternion.setFromAxisAngle(_axis.normalize(), lean); else v.body.quaternion.identity();
        v.body.scale.set(1 + v.squash * 0.5, 1 - v.squash, 1 + v.squash * 0.5);
        // side ring; low HP (< 25 %) makes it beat red like a heart
        const low = isLowHp(f);
        v.lowK += ((low ? 1 : 0) - v.lowK) * (1 - Math.exp(-4 * rdt));
        const lb = v.lowK * (0.35 + 0.65 * beat);
        v.ring.material.color.copy(v.ringCol).lerp(DANGER, lb);
        v.disc.material.color.copy(v.discCol).lerp(DANGER, lb * 0.8);
        v.ring.material.opacity = 0.95 * (1 - v.dead) * (f.cooldown > 0.05 ? 0.55 + 0.45 * lb : 1);
        v.ring.scale.setScalar(f.r * (1.25 + 0.15 * (f.hurt || 0) + 0.1 * lb));
        v.disc.material.opacity = (0.55 + 0.25 * lb) * (1 - v.dead);
        v.blob.material.opacity = 0.6 * (1 - v.dead);
        // dash cooldown arc (only when the sim has a dash)
        const fr = dashReadyFraction(f);
        if (fr !== null && v.dead < 0.5) {
          const ready = fr >= 1;
          if (ready && !v.cdReady) v.cdPulse = 1;
          v.cdReady = ready;
          v.cdPulse = Math.max(0, v.cdPulse - rdt * 4);
          v.cd.visible = true;
          v.cd.geometry.setDrawRange(0, 6 * Math.max(1, Math.round(CD_SEG * fr)));
          v.cd.material.color.set(ready ? IVORY : (PAL[side] || PAL.dawn).dust);
          v.cd.material.opacity = (ready ? 0.7 : 0.5) + 0.3 * v.cdPulse;
          v.cd.scale.setScalar(f.r * 1.25 * (1 + 0.18 * v.cdPulse));
        } else v.cd.visible = false;
        // dash from the fighter fields alone (no events online): rising edge of dashT
        if (f.dashT > 0 && !(v.prevDashT > 0)) {
          const sp = Math.hypot(f.vx || 0, f.vy || 0);
          dashBurst(side, f.x, f.y, sp > 0.5 ? Math.atan2(f.vy, f.vx) : f.facing || 0);
        }
        v.prevDashT = f.dashT || 0;
        // counter window after a perfect dodge: the fighter is "charged" (bright ivory ring, rising motes)
        const counter = f.counterT > 0 && f.hp > 0;
        if (counter && !(v.prevCounter > 0)) {
          ringFlat(f.x, f.y, IVORY, 0.4, 2.8, 0.35, 0.13, 0.9);
          flash(f.x, 1.4, f.y, IVORY, 3.2, 0.2);
        }
        v.prevCounter = counter ? f.counterT : 0;
        v.counterK += ((counter ? 1 : 0) - v.counterK) * (1 - Math.exp(-14 * rdt));
        if (v.counterK > 0.02) {
          const ck = v.counterK * (0.7 + 0.3 * Math.sin(rtime * 16));
          v.ring.material.color.lerp(_ivory, ck);
          v.ring.material.opacity = Math.max(v.ring.material.opacity, 0.95 * v.counterK);
          v.ring.scale.setScalar(f.r * (1.4 + 0.15 * ck));
          v.disc.material.color.lerp(_ivory, 0.45 * ck);
          if (counter && Math.random() < (lowQ() ? 0.35 : 0.7)) { const a = Math.random() * 6.283, rr = f.r * 1.3; emitP(v.px + Math.cos(a) * rr, 0.2, v.py + Math.sin(a) * rr, 0, 2.6 + Math.random() * 1.5, 0, Math.random() < 0.5 ? IVORY : (PAL[side] || PAL.dawn).spark[0], 0.2, 0.5, 0, 0, 1.5); }
        }
        // dash afterimages
        const dashing = (f.dashT > 0) || v.dashVis > 0;
        v.dashVis = Math.max(0, v.dashVis - rdt);
        if (dashing && v.dead < 0.5) {
          ensureGhosts(v, side);
          v.ghostT -= rdt;
          if (v.ghostT <= 0) { dropGhost(v); v.ghostT = 0.04; }
          if (Math.random() < 0.6) emitP(v.px + (Math.random() - 0.5) * f.r, 0.15, v.py + (Math.random() - 0.5) * f.r, 0, 0.4, 0, (PAL[side] || PAL.dawn).dust, 0.35, 0.35, 0, 1.2, 0.6);
        }
        if (v.ghosts) for (const gh of v.ghosts) {
          if (!gh.on) continue;
          gh.t += rdt; const u = gh.t / 0.26;
          if (u >= 1) { gh.on = false; gh.holder.visible = false; continue; }
          gh.mat.opacity = 0.42 * Math.pow(1 - u, 1.5);
        }
        fLights[side].position.set(f.x, 3.2, f.y); fLights[side].intensity = 0;
        if (f.status && f.status.slow > 0 && Math.random() < 0.3) emitP(f.x + (Math.random() - 0.5) * f.r, 0.3 + Math.random() * 1.5, f.y + (Math.random() - 0.5) * f.r, 0, 0.8, 0, 0xc8c4d8, 0.2, 0.7);
        if (v.dead > 0 && v.dead < 1 && Math.random() < 0.7) emitP(f.x + (Math.random() - 0.5) * f.r, 0.4 + Math.random() * 1.6, f.y + (Math.random() - 0.5) * f.r, 0, 1.6, 0, SIDE[side].main, 0.3, 0.9, 0.5);
      }

      // projectiles: continuous trail on the dark floor
      seenPr.clear();
      const trailEvery = lowQ() ? 2 : 1;
      for (const p of c.projectiles) {
        seenPr.add(p.id);
        let v = projs.get(p.id); if (!v) { v = makeProjectile(p); projs.set(p.id, v); v.n = 0; }
        v.holder.position.set(p.x, 1.1, p.y);
        v.holder.rotation.y = Math.PI / 2 - Math.atan2(p.vy, p.vx); // projectile visuals travel along local +z
        const ud = v.o.userData;
        if (ud && ud.update) { try { ud.update(dt); } catch (e) { /* ignore */ } }
        const P = PAL[p.side] || PAL.dawn, ps = projScale(p);
        if (dt > 0 && (v.n++ % trailEvery) === 0) {
          // two puffs per frame (here and half way back) so the trail reads as one line
          if (v.lx !== undefined) emitP((p.x + v.lx) / 2, 1.1, (p.y + v.lz) / 2, 0, 0, 0, P.spark[0], 0.6 * ps, 0.19, 0, -0.85, 0.7);
          emitP(p.x, 1.1, p.y, 0, 0, 0, P.spark[0], 0.6 * ps, 0.2, 0, -0.85, 0.7);
          v.lx = p.x; v.lz = p.y;
        }
        if (Math.random() < 0.25) emitP(p.x, 1.1, p.y, (Math.random() - 0.5) * 0.8, (Math.random() - 0.5) * 0.8, (Math.random() - 0.5) * 0.8, P.spark[1], 0.14 * ps, 0.35, 0, 0, 1.2);
      }
      for (const [id, v] of projs) if (!seenPr.has(id)) { dyn.remove(v.holder); try { v.o.userData.dispose && v.o.userData.dispose(); } catch (e) { /* ignore */ } projs.delete(id); }

      // hazards
      seenH.clear();
      for (const h of c.hazards) {
        seenH.add(h.id);
        let v = hazards.get(h.id); if (!v) { v = makeHazard(h); hazards.set(h.id, v); }
        updateHazard(v, h, c);
      }
      for (const [id, v] of hazards) if (!seenH.has(id)) { disposeHazard(v); hazards.delete(id); }
      twistView.update(dt, rdt, c);

      for (let i = transient.length - 1; i >= 0; i--) {
        const t = transient[i]; t.t += dt; const u = clamp01(t.t / t.dur); t.fn(u);
        if (t.t >= t.dur) { t.done(); transient.splice(i, 1); }
      }
      updateRings(vdt);
      updateFlashes(rdt);
      updateNums(rdt);
      // kill: darken the screen edges while the camera pushes in
      const vig = killT >= 0 ? 0.45 * ease(clamp01(killT / 0.5)) : 0;
      if (Math.abs(vig - vigShown) > 0.01) { vigShown = vig; vignette.style.opacity = vig.toFixed(2); }
      // low HP of a human fighter: subtle beating edge (off for reduced motion)
      let lv = 0;
      if (!reduceMotion) for (const sd of humanSides) { const v = fighters[sd]; if (v && v.dead < 0.5) lv = Math.max(lv, v.lowK * (0.45 + 0.55 * beat)); }
      lv *= 0.8;
      if (Math.abs(lv - lowVigShown) > 0.01) { lowVigShown = lv; lowVig.style.opacity = lv.toFixed(2); }
      trauma = Math.max(0, trauma - rdt * 1.6);
      const kd = Math.exp(-14 * rdt); kick.x *= kd; kick.z *= kd;
      punch *= Math.exp(-9 * rdt);
      sparks.update(vdt, gfx.renderer);
      if (fx) { try { fx.update(vdt); } catch (e) { /* ignore */ } }
      if (backdrop) { try { backdrop.update(dt, time); } catch (e) { /* ignore */ } }
      placeCamera();
    },
    end() { clearDynamic(); },
    resize(w, h) { vw = Math.max(2, w); vh = Math.max(2, h); camera.aspect = vw / vh; fitCamera(); camera.updateProjectionMatrix(); placeCamera(); },
    // Sides that a person controls (low HP screen warning). main.js calls it at each duel start.
    setHumanSides(list) { humanSides = (list || []).filter((sd) => sd === 'dawn' || sd === 'dusk'); },
    // Big text in the arena (FIRST BLOOD, COMBO x3, knockout names) at 30 % screen height.
    // opts: { tier: 1 small | 2 big | 3 huge, side: 'dawn'|'dusk' colour }. Pop + fade in 1.1 s.
    callout(text, opts = {}) {
      try {
        const tier = Math.max(1, Math.min(3, opts.tier | 0 || 1));
        const el = document.createElement('div');
        el.className = 'eg-arena-callout';
        el.dataset.tier = String(tier);
        if (opts.side === 'dawn' || opts.side === 'dusk') el.dataset.side = opts.side;
        el.textContent = String(text);
        for (const old of layer.querySelectorAll('.eg-arena-callout')) old.remove();
        layer.appendChild(el);
        const ms = opts.ms || 1100;
        // No world word on top of a callout. A big one (knockout, finisher) also drops the waiting words.
        calloutUntil = wordClock + Math.min(0.9, ms / 1000);
        if (tier >= 2) { words.clear(wordClock); if (activeWord && activeWord.on && activeWord.word) { activeWord.on = false; activeWord.el.style.opacity = '0'; } }
        const kf = reduceMotion
          ? [{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }]
          : [{ opacity: 0, transform: 'translate(-50%,-50%) scale(1.9)' }, { opacity: 1, transform: 'translate(-50%,-50%) scale(0.94)', offset: 0.14 },
            { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: 0.24 }, { opacity: 1, transform: 'translate(-50%,-56%) scale(1.02)', offset: 0.72 },
            { opacity: 0, transform: 'translate(-50%,-66%) scale(1.06)' }];
        if (el.animate) { const an = el.animate(kf, { duration: ms, easing: 'ease-out', fill: 'forwards' }); an.onfinish = () => el.remove(); }
        else setTimeout(() => el.remove(), ms);
        return el;
      } catch (e) { return null; }
    },
    // HUD cover in px ({top, bottom}); the arena is fitted into the rest of the screen.
    setInsets(o = {}) {
      const t = Math.max(0, Math.min(vh * 0.35, +o.top || 0)), b = Math.max(0, Math.min(vh * 0.3, +o.bottom || 0));
      if (t === insetTop && b === insetBottom) return;
      insetTop = t; insetBottom = b; fitCamera(); camera.updateProjectionMatrix(); placeCamera();
    },
    // Zoom setting: factor < 1 = closer (more follow), > 1 = farther (towards the whole arena).
    adjustZoom(factor) { zoomPrefV = Math.max(0, Math.min(1, zoomPrefV - Math.log(factor) * 1.6)); saveZoomPref(); },
    resetZoom() { zoomPrefV = 1; saveZoomPref(); },
    get zoomPref() { return zoomPrefV; },
    // Test helper: the zoom now, the fraction of the arena floor in the free screen area, and if each fighter is in it.
    viewInfo(c) {
      camera.updateMatrixWorld();
      const yTop = 1 - (2 * insetTop) / vh, yBot = -1 + (2 * insetBottom) / vh;
      const inView = (x, y, z, m = 0) => { _pv.set(x, y, z).project(camera); return _pv.z < 1 && Math.abs(_pv.x) <= 1 - m && _pv.y <= yTop - m && _pv.y >= yBot + m; };
      let n = 0, inside = 0;
      for (let i = 0; i <= 36; i++) for (let j = 0; j <= 22; j++) { n++; if (inView(-AW / 2 + (AW * i) / 36, 0, -AH / 2 + (AH * j) / 22)) inside++; }
      const fv = {};
      if (c) for (const sd of ['dawn', 'dusk']) { const f = c.fighters[sd]; if (f) fv[sd] = inView(f.x, 0, f.y, 0.02) && inView(f.x, 3.5, f.y, 0.02); }
      const casters = {};
      for (const sd of Object.keys(fighters)) casters[sd] = fighters[sd].casters.filter((m) => m.castShadow).length;
      return { casters, zoom: camFocus.z, goal: camGoal.z, zoomMin: CM.arenaZoomMin(rotated, zoomPrefV), arenaFrac: inside / n, fighters: fv, rotated, insetTop };
    },
    // Screen point (client px) to arena coordinates (sim x, y). null if the ray misses the floor.
    screenToArena(clientX, clientY) {
      const rect = gfx.canvas.getBoundingClientRect();
      const nx = ((clientX - rect.left) / rect.width) * 2 - 1, ny = -((clientY - rect.top) / rect.height) * 2 + 1;
      camera.updateMatrixWorld();
      const rc = new THREE.Raycaster(); rc.setFromCamera({ x: nx, y: ny }, camera);
      const hit = new THREE.Vector3();
      if (!rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit)) return null;
      return { x: Math.max(-AW / 2, Math.min(AW / 2, hit.x)), y: Math.max(-AH / 2, Math.min(AH / 2, hit.z)) };
    },
    // Screen direction (dx right, dy down) to an arena direction (sim x, y). Use for touch sticks.
    screenDirToArena(dx, dy) { return rotated ? { x: -dy, y: dx } : { x: dx, y: dy }; },
    dispose() {
      clearDynamic(); sparks.dispose();
      for (const k of Object.keys(telePool)) for (const t of telePool[k]) t.dispose();
      try { layer.remove(); } catch (e) { /* ignore */ }
    },
  };
  view.resize(window.innerWidth, window.innerHeight);
  return view;
}
