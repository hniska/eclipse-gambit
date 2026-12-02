// 3D board scene: floating glass slab, glossy instanced tiles, units, spell visuals.
// Coordinates: world x = col - 4, world z = row - 4, tile top at y = TILE_TOP.
// Unit facing passed to models: radians in sim space (0 = +x, +pi/2 = +z).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SIZE, NEXUS, isNexus, squareKind, luminance } from '../data/board.js';
import { UNITS, LEADER } from '../data/units.js';
import * as MODELS from './models.js';
import * as FX from './fx.js';
import * as ENV from './env.js';
import { getEnvironment, createSparks, glowTexture } from './renderer.js';
import * as CM from './camMath.js';

const TILE_TOP = 0.14;
const HALF = (SIZE - 1) / 2;
const GOLD = new THREE.Color(0xc9a45a);
const VIOLET = new THREE.Color(0x725d83);
const BG = 0x20262b;
const SUN_BODY = new THREE.Color(0xc9ba99);
const MOON_BODY = new THREE.Color(0x454958);
const SIDE_COL = { dawn: 0xe7c77a, dusk: 0xb9a6c8 };
const HL_COL = { move: 0xa9c4a0, attack: 0xd0705f, spell: 0xd9b36a, select: 0xf3e8cc };

const BOARD_MODEL_SCALE = 0.95;
const ease = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const easeOutBack = (u) => { if (u <= 0) return 0; if (u >= 1) return 1; const c = 1.9, v = u - 1; return 1 + (c + 1) * v * v * v + c * v * v; };

function roundedRect(w, h, r, path = new THREE.Shape()) {
  const x = -w / 2, y = -h / 2;
  path.moveTo(x + r, y);
  path.lineTo(x + w - r, y); path.quadraticCurveTo(x + w, y, x + w, y + r);
  path.lineTo(x + w, y + h - r); path.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  path.lineTo(x + r, y + h); path.quadraticCurveTo(x, y + h, x, y + h - r);
  path.lineTo(x, y + r); path.quadraticCurveTo(x, y, x + r, y);
  return path;
}
function frameShape(wo, wi, ro, ri) {
  const s = roundedRect(wo, wo, ro);
  s.holes.push(roundedRect(wi, wi, ri, new THREE.Path()));
  return s;
}

// Rune ring texture (nexus, summoning circle).
let _rune = null;
export function runeTexture() {
  if (_rune) return _rune;
  const S = 256, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d'); g.translate(S / 2, S / 2);
  g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineCap = 'round';
  g.lineWidth = 5; g.beginPath(); g.arc(0, 0, 118, 0, 7); g.stroke();
  g.lineWidth = 2.5; g.beginPath(); g.arc(0, 0, 96, 0, 7); g.stroke();
  g.beginPath(); g.arc(0, 0, 60, 0, 7); g.stroke();
  for (let i = 0; i < 48; i++) { g.save(); g.rotate(i / 48 * Math.PI * 2); g.fillRect(-1.5, 100, 3, i % 4 === 0 ? 14 : 6); g.restore(); }
  for (let i = 0; i < 6; i++) {
    g.save(); g.rotate(i / 6 * Math.PI * 2); g.lineWidth = 3;
    g.beginPath(); g.moveTo(0, 72); g.lineTo(-9, 88); g.lineTo(9, 88); g.closePath(); g.stroke();
    g.beginPath(); g.moveTo(-12, 66); g.lineTo(0, 62); g.lineTo(12, 66); g.stroke();
    g.restore();
  }
  g.lineWidth = 2;
  g.beginPath(); for (let i = 0; i < 3; i++) { const a = i / 3 * Math.PI * 2 - Math.PI / 2; g[i ? 'lineTo' : 'moveTo'](Math.cos(a) * 60, Math.sin(a) * 60); } g.closePath(); g.stroke();
  _rune = new THREE.CanvasTexture(c); _rune.colorSpace = THREE.SRGBColorSpace; _rune.anisotropy = 4;
  return _rune;
}
// Engraved mark textures (white on transparent, tinted per instance).
const _marks = {};
function markTexture(kind) {
  if (_marks[kind]) return _marks[kind];
  const S = 128, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d'); g.translate(S / 2, S / 2);
  g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineCap = 'round'; g.lineWidth = 6;
  if (kind === 'sun') {
    g.beginPath(); g.arc(0, 0, 17, 0, 7); g.stroke();
    for (let i = 0; i < 8; i++) { g.save(); g.rotate(i / 8 * Math.PI * 2); g.beginPath(); g.moveTo(0, 28); g.lineTo(0, 42); g.stroke(); g.restore(); }
  } else if (kind === 'moon') {
    g.beginPath(); g.arc(0, 0, 30, 0, 7); g.fill();
    g.globalCompositeOperation = 'destination-out'; g.beginPath(); g.arc(14, -6, 26, 0, 7); g.fill();
  } else {
    for (const sx of [-1, 1]) { g.beginPath(); g.moveTo(sx * 24, -12); g.lineTo(sx * 24, 12); g.stroke(); g.beginPath(); g.moveTo(sx * 12, 0); g.lineTo(sx * 28, 0); g.stroke(); }
  }
  _marks[kind] = new THREE.CanvasTexture(c); _marks[kind].colorSpace = THREE.SRGBColorSpace; _marks[kind].anisotropy = 4;
  return _marks[kind];
}
// Nexus medallion: four-point star in a ring, with four corner brackets.
let _nexusTex = null;
function nexusTexture() {
  if (_nexusTex) return _nexusTex;
  const S = 256, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d'); g.translate(S / 2, S / 2);
  g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineCap = 'round'; g.lineJoin = 'round';
  g.lineWidth = 7; g.beginPath(); g.arc(0, 0, 70, 0, 7); g.stroke();
  g.lineWidth = 3; g.beginPath(); g.arc(0, 0, 58, 0, 7); g.stroke();
  g.beginPath();
  for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2 - Math.PI / 2, r = i % 2 ? 17 : 52; g[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r); }
  g.closePath(); g.fill();
  g.lineWidth = 9;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    g.beginPath(); g.moveTo(sx * 118, sy * 84); g.lineTo(sx * 118, sy * 118); g.lineTo(sx * 84, sy * 118); g.stroke();
  }
  _nexusTex = new THREE.CanvasTexture(c); _nexusTex.colorSpace = THREE.SRGBColorSpace; _nexusTex.anisotropy = 4;
  return _nexusTex;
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

// Win-chance badge: rounded pill with a small pointer, dark ink text (128x64 canvas).
export const BADGE_TONE = { good: '#9cc08a', even: '#d9b36a', risky: '#d0705f' };
function badgeTexture(text, tone) {
  const c = document.createElement('canvas'); c.width = 128; c.height = 64;
  const g = c.getContext('2d');
  const fill = BADGE_TONE[tone] || BADGE_TONE.even;
  const x = 6, y = 4, w = 116, h = 46, r = 23;
  g.shadowColor = 'rgba(0,0,0,0.55)'; g.shadowBlur = 5; g.shadowOffsetY = 2;
  g.beginPath();
  g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
  g.lineTo(64 + 8, y + h); g.lineTo(64, y + h + 9); g.lineTo(64 - 8, y + h);
  g.lineTo(x + r, y + h); g.arc(x + r, y + r, r, Math.PI / 2, Math.PI * 1.5); g.closePath();
  g.fillStyle = fill; g.fill();
  g.shadowColor = 'transparent';
  g.lineWidth = 2.5; g.strokeStyle = 'rgba(26,20,16,0.55)'; g.stroke();
  g.lineWidth = 1.5; g.strokeStyle = 'rgba(255,255,255,0.45)';
  g.beginPath(); g.moveTo(x + r, y + 2.5); g.lineTo(x + w - r, y + 2.5); g.stroke();
  g.fillStyle = '#1a1410'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = '800 39px Inter, system-ui, -apple-system, "Segoe UI", sans-serif';
  g.fillText(text, 64, y + h / 2 + 1.5, w - 18);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
const reducedMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };

export function createBoardView(gfx) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BG);
  scene.fog = new THREE.FogExp2(BG, 0.012);
  scene.environment = getEnvironment(gfx);
  scene.environmentIntensity = 0.4;
  const camera = new THREE.PerspectiveCamera(38, 1, 0.5, 200);
  const root = new THREE.Group(); scene.add(root);
  let time = 0, vw = 1, vh = 1;

  let backdrop = null;
  try { backdrop = ENV.createBackdrop ? ENV.createBackdrop(scene, { quality: gfx.quality, mode: 'board' }) : null; } catch (e) { console.warn(e); }
  try { if (ENV.setupEnvironment) ENV.setupEnvironment(gfx.renderer, scene); } catch (e) { /* optional */ }

  // ---------- lights ----------
  scene.add(new THREE.HemisphereLight(0xe6e2da, 0x4a4540, 1.0));
  const key = new THREE.DirectionalLight(0xfff1dc, 2.6);
  key.position.set(-5, 11, 7); key.target.position.set(0, 0, 0);
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: 1, far: 30 });
  key.shadow.bias = -0.0004; key.shadow.normalBias = 0.03; key.shadow.radius = 3;
  scene.add(key, key.target);
  const rim = new THREE.DirectionalLight(0xe4e0f0, 0.8); rim.position.set(7, 6, -9); scene.add(rim);
  let shadowOn = null;

  const fx = (() => { try { return FX.createFx ? FX.createFx(scene) : null; } catch (e) { return null; } })();
  const sparks = createSparks(scene, 800);

  // ---------- slab ----------
  const slabGeo = (() => {
    const g = new THREE.ExtrudeGeometry(roundedRect(9.9, 9.9, 0.55), {
      depth: 0.5, bevelEnabled: true, bevelSize: 0.09, bevelThickness: 0.09, bevelSegments: 4, curveSegments: 10,
    });
    g.rotateX(-Math.PI / 2); g.computeBoundingBox(); g.translate(0, -g.boundingBox.max.y, 0); return g;
  })();
  const slab = new THREE.Mesh(slabGeo, new THREE.MeshStandardMaterial({ color: 0x2c2723, metalness: 0.35, roughness: 0.62, envMapIntensity: 0.7 }));
  slab.receiveShadow = true; root.add(slab);
  // dark bronze inlay line around the tile field
  const rimMat = new THREE.MeshStandardMaterial({ color: 0x7a6342, metalness: 0.6, roughness: 0.45 });
  const rimGeo = new THREE.ShapeGeometry(frameShape(9.98, 9.92, 0.6, 0.5)); rimGeo.rotateX(-Math.PI / 2);
  const rimMesh = new THREE.Mesh(rimGeo, rimMat); rimMesh.position.y = 0.004; root.add(rimMesh);
  // soft glow below the slab
  const under = new THREE.Mesh(new THREE.PlaneGeometry(22, 22), new THREE.MeshBasicMaterial({
    map: glowTexture(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.5, color: 0xffffff,
  }));
  under.rotation.x = -Math.PI / 2; under.position.y = -1.3; root.add(under);

  // ---------- tiles (instanced) ----------
  const N = SIZE * SIZE;
  const bodyShape = roundedRect(0.9, 0.9, 0.12);
  const bodyGeo = new THREE.ExtrudeGeometry(bodyShape, { depth: 0.1, bevelEnabled: true, bevelSize: 0.025, bevelThickness: 0.02, bevelSegments: 2, curveSegments: 6 });
  bodyGeo.rotateX(-Math.PI / 2); bodyGeo.computeBoundingBox(); bodyGeo.translate(0, -bodyGeo.boundingBox.min.y, 0);
  const tileH = bodyGeo.boundingBox.max.y - bodyGeo.boundingBox.min.y; // equals TILE_TOP
  const frameGeo = new THREE.ShapeGeometry(frameShape(0.84, 0.78, 0.1, 0.07)); frameGeo.rotateX(-Math.PI / 2);
  const fillGeo = new THREE.ShapeGeometry(roundedRect(0.78, 0.78, 0.07)); fillGeo.rotateX(-Math.PI / 2);
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.0, envMapIntensity: 0.5 });
  const glowMat = () => new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  const bodyI = new THREE.InstancedMesh(bodyGeo, bodyMat, N);
  const frameI = new THREE.InstancedMesh(frameGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false }), N);
  const fillI = new THREE.InstancedMesh(fillGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.0, depthWrite: false }), N);
  fillI.visible = false;
  bodyI.receiveShadow = true;
  for (const m of [bodyI, frameI, fillI]) { m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; root.add(m); }
  const lum = new Float32Array(N), lumT = new Float32Array(N), lift = new Float32Array(N), liftT = new Float32Array(N);
  const glowBoost = new Float32Array(N);
  const tileKick = new Float32Array(N), tileFlash = new Float32Array(N); // capture landing: dip + glow
  let tide = 2, hover = -1;
  const tmpM = new THREE.Matrix4(), tmpC = new THREE.Color();
  function tileLumTarget(i) { return luminance(i % SIZE, Math.floor(i / SIZE), tide); }
  for (let i = 0; i < N; i++) { lum[i] = lumT[i] = tileLumTarget(i); }
  // engraved marks: sun on light squares, crescent on dark squares, paired notches on tide squares
  const markKind = new Array(N).fill(null), markIdx = new Int32Array(N), markCount = { sun: 0, moon: 0, tide: 0 };
  for (let i = 0; i < N; i++) {
    const c = i % SIZE, r = Math.floor(i / SIZE);
    if (isNexus(c, r)) continue;
    const k = squareKind(c, r); markKind[i] = k; markIdx[i] = markCount[k]++;
  }
  const markGeo = new THREE.PlaneGeometry(0.5, 0.5); markGeo.rotateX(-Math.PI / 2);
  const markI = {};
  for (const k of ['sun', 'moon', 'tide']) {
    const m = new THREE.InstancedMesh(markGeo, new THREE.MeshBasicMaterial({ map: markTexture(k), transparent: true, opacity: 0.5, depthWrite: false }), Math.max(1, markCount[k]));
    m.frustumCulled = false; m.renderOrder = 1; root.add(m); markI[k] = m;
    m.setColorAt(0, new THREE.Color(1, 1, 1));
  }
  let tilesDirty = true;
  function writeTiles() {
    for (let i = 0; i < N; i++) {
      const c = i % SIZE, r = Math.floor(i / SIZE), L = lum[i];
      tmpM.makeTranslation(c - HALF, lift[i], r - HALF);
      bodyI.setMatrixAt(i, tmpM);
      tmpM.makeTranslation(c - HALF, lift[i] + TILE_TOP + 0.002, r - HALF);
      frameI.setMatrixAt(i, tmpM); fillI.setMatrixAt(i, tmpM);
      tmpC.copy(MOON_BODY).lerp(SUN_BODY, L); bodyI.setColorAt(i, tmpC);
      const b = 1 + glowBoost[i];
      tmpC.copy(MOON_BODY).lerp(SUN_BODY, L).multiplyScalar((L > 0.5 ? 0.8 : 0.72) * (1 + glowBoost[i] * 0.2)); frameI.setColorAt(i, tmpC);
      fillI.setColorAt(i, tmpC);
      const mk = markKind[i]; if (mk) { tmpC.copy(MOON_BODY).lerp(SUN_BODY, L).multiplyScalar(L > 0.5 ? 0.7 : 1.45); tmpM.makeTranslation(c - HALF, lift[i] + TILE_TOP + 0.004, r - HALF); markI[mk].setMatrixAt(markIdx[i], tmpM); markI[mk].setColorAt(markIdx[i], tmpC); }
    }
    for (const m of [bodyI, frameI, fillI, ...Object.values(markI)]) { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; }
  }

  // ---------- nexus: inset brass medallion + corner brackets ----------
  const BRASS = 0xb08d4e;
  const nexus = NEXUS.map(([c, r]) => {
    const g = new THREE.Group(); g.position.set(c - HALF, TILE_TOP + 0.006, r - HALF); root.add(g);
    const mk = (s, op, col, ox, oy) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(s, s), new THREE.MeshBasicMaterial({
        map: nexusTexture(), transparent: true, depthWrite: false, opacity: op, color: col,
      })); m.rotation.x = -Math.PI / 2; m.position.set(ox, oy, -oy); m.renderOrder = 2; g.add(m); return m;
    };
    const shadow = mk(0.9, 0.5, 0x15120e, 0.012, 0), inner = mk(0.9, 0.95, BRASS, 0, 0.003);
    return { c, r, g, inner, outer: shadow, tint: new THREE.Color(BRASS), tintT: new THREE.Color(BRASS), occ: 0 };
  });

  // ---------- highlights: solid corner brackets plus a soft fill ----------
  const solidMat = (o = 1) => new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: o, depthWrite: false });
  const hlMats = {}; const HLK = 1;
  for (const k of Object.keys(HL_COL)) {
    hlMats[k] = { frame: solidMat(), fill: solidMat(0.2), dot: solidMat() };
    for (const m of Object.values(hlMats[k])) m.color.set(HL_COL[k]);
  }
  const dotGeo = new THREE.CircleGeometry(0.075, 20); dotGeo.rotateX(-Math.PI / 2);
  const bracketGeo = (half, arm, th) => {
    const parts = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const sh = new THREE.Shape(), x = sx * half, y = sy * half, xi = sx * (half - th), yi = sy * (half - th), xa = sx * (half - arm), ya = sy * (half - arm);
      sh.moveTo(x, y); sh.lineTo(xa, y); sh.lineTo(xa, yi); sh.lineTo(xi, yi); sh.lineTo(xi, ya); sh.lineTo(x, ya); sh.closePath();
      parts.push(new THREE.ShapeGeometry(sh));
    }
    const g = mergeGeometries(parts); g.rotateX(-Math.PI / 2); return g;
  };
  const hlFrameGeo = bracketGeo(0.44, 0.2, 0.05);
  const hlRoot = new THREE.Group(); root.add(hlRoot);
  let hlList = [], hlObjs = [];
  // Win-chance badges (sprites above attack targets). Textures cached by text+tone; unused ones are
  // disposed on rebuild.
  const badgeRoot = new THREE.Group(); root.add(badgeRoot);
  const badgeTex = new Map();
  let badges = [], badgeScale = 1;
  const BADGE_W = 0.55, BADGE_H = 0.27, BADGE_Y = TILE_TOP + 0.95;
  function rebuildBadges() {
    for (const b of badges) { badgeRoot.remove(b.s); b.s.material.dispose(); }
    badges = [];
    const want = new Set();
    let i = 0;
    for (const h of hlList) {
      if (!h.label || !h.label.text) continue;
      const key = h.label.text + '|' + (h.label.tone || 'even');
      want.add(key);
      if (!badgeTex.has(key)) badgeTex.set(key, badgeTexture(String(h.label.text), h.label.tone));
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: badgeTex.get(key), depthTest: false, depthWrite: false, transparent: true }));
      s.center.set(0.5, 0.1); s.renderOrder = 20; s.scale.set(0.001, 0.001, 1);
      s.position.set(h.col - HALF, BADGE_Y, h.row - HALF);
      badgeRoot.add(s);
      badges.push({ s, h, t: -0.03 * i++, idx: h.row * SIZE + h.col, ph: Math.random() * 6 });
    }
    for (const [k, t] of badgeTex) if (!want.has(k)) { t.dispose(); badgeTex.delete(k); }
  }
  function rebuildHighlights() {
    for (const o of hlObjs) { hlRoot.remove(o.g); }
    hlObjs = [];
    for (const h of hlList) {
      const M = hlMats[h.kind] || hlMats.move; const g = new THREE.Group();
      g.position.set(h.col - HALF, TILE_TOP + 0.02, h.row - HALF);
      g.add(new THREE.Mesh(hlFrameGeo, M.frame), new THREE.Mesh(fillGeo, M.fill));
      if (h.kind !== 'select') g.add(new THREE.Mesh(dotGeo, M.dot));
      hlRoot.add(g); hlObjs.push({ g, ring: null, h, idx: h.row * SIZE + h.col });
    }
    rebuildBadges();
    applyPieceHighlights();
  }
  // Pixel size of one world unit near the board centre (badges grow on small screens to stay readable).
  const _pa = new THREE.Vector3(), _pb = new THREE.Vector3();
  function unitPixels() {
    _pa.set(-0.5, TILE_TOP, 0).project(camera); _pb.set(0.5, TILE_TOP, 0).project(camera);
    return Math.hypot((_pb.x - _pa.x) * vw / 2, (_pb.y - _pa.y) * vh / 2);
  }
  function updateBadges(dt) {
    if (!badges.length) return;
    badgeScale = Math.max(1, Math.min(2.0, 54 / Math.max(1, BADGE_W * unitPixels())));
    const rm = reducedMotion();
    for (const b of badges) {
      b.t += dt;
      const u = clamp01(b.t / 0.22);
      const pop = rm ? (b.t > 0 ? 1 : 0) : easeOutBack(u);
      const k = Math.max(0.001, pop * badgeScale * (b.idx === hover ? 1.15 : 1));
      b.s.scale.set(BADGE_W * k, BADGE_H * k, 1);
      b.s.position.y = BADGE_Y + lift[b.idx] + (rm ? 0 : Math.sin(time * 2.4 + b.ph) * 0.025);
      b.s.material.opacity = Math.min(1, u * 1.6);
    }
  }
  const hoverMesh = new THREE.Mesh(hlFrameGeo, new THREE.MeshBasicMaterial({ color: 0xf3e8cc, transparent: true, opacity: 0.45, depthWrite: false }));
  hoverMesh.visible = false; root.add(hoverMesh);

  // ---------- pieces ----------
  const pieces = new Map();       // id -> P
  const tiles = (c, r) => new THREE.Vector3(c - HALF, TILE_TOP, r - HALF);
  const blobTex = glowTexture();
  const blobGeo = new THREE.PlaneGeometry(0.95, 0.95); blobGeo.rotateX(-Math.PI / 2);
  const baseDiscGeo = new THREE.CylinderGeometry(0.37, 0.39, 0.025, 40);
  const baseRingGeo2 = new THREE.RingGeometry(0.31, 0.36, 40); baseRingGeo2.rotateX(-Math.PI / 2);
  const barBg = new THREE.PlaneGeometry(0.62, 0.07);
  const barFillGeo = new THREE.PlaneGeometry(0.6, 0.05); barFillGeo.translate(0.3, 0, 0);
  const shardGeo = new THREE.OctahedronGeometry(0.06, 0);
  const chainGeo = new THREE.TorusGeometry(0.4, 0.016, 6, 40);
  const iceMat = new THREE.MeshBasicMaterial({ color: 0xdcd8e6, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });

  function createPiece(pc) {
    let model;
    try { model = MODELS.createUnitModel(pc.type, pc.side); } catch (e) { console.warn('model', e); }
    if (!model) { model = { root: new THREE.Group(), update() {}, setHighlight() {}, dispose() {} }; }
    const holder = new THREE.Group();
    const p = {
      id: pc.id, type: pc.type, side: pc.side, model, holder, col: pc.col, row: pc.row,
      prevCol: null, prevRow: null, lock: 0, hp: pc.hp, bound: pc.bound ? 1 : 0,
      facing: pc.side === 'dawn' ? 0 : Math.PI, wantFacing: pc.side === 'dawn' ? 0 : Math.PI,
      moving: false, dead: 0, dying: false, hurt: 0, mode: 'none', phase: Math.random() * 10,
      hpBar: null, boundFx: null, extraY: 0, scale: 1, appear: 1, shattered: false,
    };
    holder.position.copy(tiles(pc.col, pc.row));
    model.root.scale.setScalar(BOARD_MODEL_SCALE); // keep wings and weapons inside the tile
    holder.add(model.root);
    const blob = new THREE.Mesh(blobGeo, new THREE.MeshBasicMaterial({ map: blobTex, color: 0x000000, transparent: true, opacity: 0.55, depthWrite: false }));
    blob.position.y = 0.006; blob.renderOrder = 1; holder.add(blob); p.blob = blob;
    const sideCol = pc.side === 'dawn' ? 0xa77932 : 0x725d83;
    const base = new THREE.Mesh(baseDiscGeo, new THREE.MeshStandardMaterial({ color: sideCol, roughness: 0.45, metalness: 0.3 }));
    base.position.y = 0.012; base.castShadow = false; base.receiveShadow = true; holder.add(base);
    const baseRing = new THREE.Mesh(baseRingGeo2, new THREE.MeshBasicMaterial({ color: pc.side === 'dawn' ? 0xeee2c8 : 0xb9a6c8, transparent: true, opacity: 0.95, depthWrite: false }));
    baseRing.position.y = 0.016; holder.add(baseRing); p.baseDisc = { base, baseRing };
    model.root.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    // HP bar (shown when damaged)
    const bar = new THREE.Group(); bar.position.set(0, 0.03, 0.46); bar.rotation.x = -0.85;
    const bg = new THREE.Mesh(barBg, new THREE.MeshBasicMaterial({ color: 0x07060c, transparent: true, opacity: 0.8, depthWrite: false }));
    const fill = new THREE.Mesh(barFillGeo, new THREE.MeshBasicMaterial({ color: 0x9cc08a, depthWrite: false }));
    fill.position.set(-0.3, 0, 0.002); bg.renderOrder = 5; fill.renderOrder = 6;
    bar.add(bg, fill); bar.visible = false; holder.add(bar); p.hpBar = { bar, fill };
    // bind effect
    const bf = new THREE.Group(); bf.visible = false;
    const r1 = new THREE.Mesh(chainGeo, iceMat); r1.position.y = 0.3; r1.rotation.x = Math.PI / 2 + 0.35;
    const r2 = new THREE.Mesh(chainGeo, iceMat); r2.position.y = 0.55; r2.rotation.x = Math.PI / 2 - 0.35;
    bf.add(r1, r2);
    for (let i = 0; i < 6; i++) { const s = new THREE.Mesh(shardGeo, iceMat); s.userData.a = i / 6 * Math.PI * 2; bf.add(s); }
    holder.add(bf); p.boundFx = { g: bf, r1, r2 };
    root.add(holder); pieces.set(pc.id, p);
    return p;
  }
  function disposePiece(p) {
    root.remove(p.holder);
    try { p.model.dispose(); } catch (e) { /* ignore */ }
    p.blob.material.dispose();
    pieces.delete(p.id);
  }
  function setHpBar(p, hp) {
    const base = UNITS[p.type] ? UNITS[p.type].hp : 100;
    const ratio = clamp01(hp / base);
    p.hpBar.bar.visible = ratio < 0.995 && !p.dying;
    p.hpBar.fill.scale.x = Math.max(0.02, ratio);
    p.hpBar.fill.material.color.set(ratio > 0.5 ? 0x9cc08a : ratio > 0.25 ? 0xd9b36a : 0xd0705f);
  }
  function applyPieceHighlights() {
    for (const p of pieces.values()) p.want = 'none';
    for (const o of hlObjs) {
      const pc = pieceAtTile(o.h.col, o.h.row);
      if (!pc) continue;
      if (o.h.kind === 'select') pc.want = 'selected';
      else if (o.h.kind === 'attack' || o.h.kind === 'spell') pc.want = 'target';
    }
    if (hover >= 0) { const pc = pieceAtTile(hover % SIZE, Math.floor(hover / SIZE)); if (pc && pc.want === 'none') pc.want = 'hover'; }
    for (const p of pieces.values()) if (p.mode !== p.want) { p.mode = p.want; try { p.model.setHighlight(p.mode); } catch (e) { /* ignore */ } }
  }
  function pieceAtTile(c, r) {
    for (const p of pieces.values()) if (!p.dying && p.col === c && p.row === r) return p;
    return null;
  }
  // tile the piece started from (before the last sync moved it), else its current tile
  function origin(p) {
    return p.prevCol != null ? [p.prevCol, p.prevRow] : [p.col, p.row];
  }

  // ---------- tasks (time based animations) ----------
  const tasks = [];
  function addTask(dur, fn) {
    return new Promise((resolve) => { tasks.push({ t: 0, dur, fn, resolve }); });
  }
  function ringWave(pos, color, r0, r1, dur, op = 0.9) {
    const geo = new THREE.RingGeometry(0.88, 1, 56); geo.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: op, side: THREE.DoubleSide }));
    m.position.copy(pos); m.position.y += 0.03; root.add(m);
    addTask(dur, (t) => { const s = r0 + (r1 - r0) * (1 - (1 - t) * (1 - t)); m.scale.set(s, 1, s); m.material.opacity = op * (1 - t); }).then(() => { root.remove(m); geo.dispose(); m.material.dispose(); });
  }
  function lightPillar(pos, color, h, dur, w = 0.35) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(w, w * 1.3, h, 20, 1, true), new THREE.MeshBasicMaterial({
      map: verticalGradient(), color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, opacity: 1,
    }));
    m.position.copy(pos); m.position.y += h / 2; root.add(m);
    addTask(dur, (t) => { const k = Math.sin(Math.min(1, t * 1.15) * Math.PI); m.scale.set(0.3 + k, 1, 0.3 + k); m.material.opacity = k * 0.22; }).then(() => { root.remove(m); m.geometry.dispose(); m.material.dispose(); });
  }
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  function arcPoint(a, b, t, h) {
    const p = a.clone().lerp(b, t); p.y += Math.sin(t * Math.PI) * h; return p;
  }
  function trailArc(a, b, color, dur, h = 1.4, color2) {
    const e = V(0, 0, 0);
    return addTask(dur, (t) => {
      for (let i = 0; i < 4; i++) {
        arcPoint(a, b, clamp01(t - i * 0.01), h).toArray().forEach((v, k) => { e.setComponent(k, v); });
        sparks.emit({ pos: e, vel: V((Math.random() - 0.5) * 0.6, Math.random() * 0.4, (Math.random() - 0.5) * 0.6), color: i % 2 && color2 ? color2 : color, size: 0.3, life: 0.5, grow: -0.4 });
      }
    });
  }
  function worldOf(p) { return p.holder.position.clone(); }

  // ---------- view API ----------
  let waveT = -1, waveSpeed = 1;
  const view = {
    scene, camera, tileTop: TILE_TOP,
    sync(game) {
      if (!game) return;
      if (game.tidePhase != null && game.tidePhase !== tide) { tide = game.tidePhase; for (let i = 0; i < N; i++) lumT[i] = tileLumTarget(i); }
      const seen = new Set();
      for (const id of Object.keys(game.pieces)) {
        const pc = game.pieces[id];
        let p = pieces.get(id);
        if (!pc.alive) { if (p && p.shattered && !p.lock) { disposePiece(p); continue; } if (p && !p.dying && !p.lock) { p.dying = true; p.dieT = 0; p.hpBar.bar.visible = false; p.boundFx.g.visible = false; } continue; }
        seen.add(id);
        if (!p) { p = createPiece(pc); p.appear = 0; }
        if (p.dying) { p.dying = false; p.dead = 0; }
        if (p.shattered) { p.shattered = false; p.scaleOverride = null; p.hurt = 0; }
        if (!p.lock && (p.col !== pc.col || p.row !== pc.row)) { p.prevCol = p.col; p.prevRow = p.row; p.col = pc.col; p.row = pc.row; }
        p.hp = pc.hp; setHpBar(p, pc.hp); p.bound = pc.bound ? 1 : 0;
      }
      for (const [id, p] of [...pieces]) {
        if (!seen.has(id) && !game.pieces[id]) disposePiece(p);
      }
      // nexus tint by occupant
      for (const n of nexus) {
        const pc = Object.values(game.pieces).find((q) => q.alive && q.col === n.c && q.row === n.r);
        n.occ = pc ? 1 : 0; n.tintT.set(pc ? (pc.side === 'dawn' ? 0xeee2c8 : 0xb9a6c8) : BRASS);
      }
      const L = tideLumAvg(); if (backdrop && backdrop.setLuminance) backdrop.setLuminance(L);
      applyPieceHighlights();
    },
    setHighlights(list) { hlList = (list || []).slice(); rebuildHighlights(); },
    setHover(col, row) {
      const i = col == null || row == null ? -1 : row * SIZE + col;
      if (i === hover) return;
      hover = i; applyPieceHighlights();
    },
    animateMove(pieceId, path) {
      const p = pieces.get(pieceId);
      if (!p || !path || !path.length) return Promise.resolve();
      const pts = path.map(([c, r]) => [c, r]);
      const [oc, or] = origin(p);
      if (pts[0][0] !== oc || pts[0][1] !== or) pts.unshift([oc, or]);
      if (pts.length < 2) return Promise.resolve();
      const last = pts[pts.length - 1];
      const flies = UNITS[p.type] && UNITS[p.type].flies;
      const occupied = pieceAtTile(last[0], last[1]);
      const enemyThere = occupied && occupied !== p && occupied.side !== p.side;
      const w = pts.map(([c, r]) => tiles(c, r));
      if (enemyThere && w.length >= 2) { // stop in front of the enemy
        const a = w[w.length - 2], b = w[w.length - 1];
        w[w.length - 1] = a.clone().lerp(b, 0.55);
      }
      p.lock++; p.prevCol = null; p.prevRow = null;
      let segLen = []; let total = 0;
      for (let i = 1; i < w.length; i++) { const d = w[i].distanceTo(w[i - 1]); segLen.push(d); total += d; }
      const dur = flies ? 0.45 + 0.1 * total : 0.24 * (w.length - 1) + 0.1;
      p.holder.position.copy(w[0]);
      return addTask(dur, (t) => {
        let u = ease(t) * total, i = 0;
        while (i < segLen.length - 1 && u > segLen[i]) { u -= segLen[i]; i++; }
        const s = segLen[i] > 0 ? clamp01(u / segLen[i]) : 1;
        const a = w[i], b = w[i + 1];
        p.holder.position.lerpVectors(a, b, s);
        if (flies) p.extraY = Math.sin(clamp01(t) * Math.PI) * (0.5 + 0.1 * total);
        else p.extraY = Math.sin(s * Math.PI) * 0.16;
        p.wantFacing = Math.atan2(b.z - a.z, b.x - a.x);
        p.moving = true;
      }).then(() => {
        p.lock--; p.moving = false; p.extraY = 0;
        if (!p.lock) { p.col = last[0]; p.row = last[1]; }
        if (!p.lock && !enemyThere) p.holder.position.copy(tiles(p.col, p.row));
      });
    },
    // Debug / test helpers: shown badges and piece view state.
    getBadges() { return badges.map((b) => ({ col: b.h.col, row: b.h.row, text: b.h.label.text, tone: b.h.label.tone, scale: b.s.scale.x })); },
    debugPieces() { return [...pieces.values()].map((p) => ({ id: p.id, col: p.col, row: p.row, lock: p.lock, shattered: p.shattered, dying: p.dying })); },
    // Capture cinematic (plan from capturePlan.js). Call it BEFORE sync(game). opts.sfx(name, o) plays sounds.
    animateCapture(plan, opts = {}) {
      if (!plan || !plan.steps) return Promise.resolve();
      return playCapture(plan, opts);
    },
    animateSpell(spell, args, game) {
      args = args || {};
      const get = (id) => pieces.get(id);
      switch (spell) {
        case 'blink': return spellBlink(args);
        case 'mend': return spellMend(args);
        case 'bind': return spellBind(args, game);
        case 'tideturn': return spellTide();
        case 'transpose': return spellTranspose(args);
        case 'rekindle': return spellRekindle(args, game);
        case 'spirit': return spellSpirit(args, game);
        default: return Promise.resolve();
      }
    },
    pick(clientX, clientY) {
      const rect = gfx.canvas.getBoundingClientRect();
      const nx = ((clientX - rect.left) / rect.width) * 2 - 1, ny = -((clientY - rect.top) / rect.height) * 2 + 1;
      const rc = new THREE.Raycaster(); rc.setFromCamera({ x: nx, y: ny }, camera);
      const hit = new THREE.Vector3();
      if (!rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -TILE_TOP), hit)) return null;
      const col = Math.round(hit.x + HALF), row = Math.round(hit.z + HALF);
      if (col < 0 || row < 0 || col >= SIZE || row >= SIZE) return null;
      return { col, row };
    },
    // screen position (client px) of a tile center; useful for UI popups
    project(col, row) {
      const v = tiles(col, row).project(camera);
      const rect = gfx.canvas.getBoundingClientRect();
      return { x: rect.left + (v.x + 1) / 2 * rect.width, y: rect.top + (1 - v.y) / 2 * rect.height };
    },
    update(dt) {
      dt = Math.min(dt, 0.1); time += dt;
      // shadows follow quality
      const sh = gfx.shadows;
      if (sh !== shadowOn) { shadowOn = sh; key.castShadow = sh; }
      // tile luminance easing + lifts
      let dirty = tilesDirty; tilesDirty = false;
      const ke = 1 - Math.exp(-2.2 * dt), kl = 1 - Math.exp(-14 * dt);
      for (let i = 0; i < N; i++) {
        const c = i % SIZE, r = Math.floor(i / SIZE);
        const dl = lumT[i] - lum[i];
        if (Math.abs(dl) > 0.0005) { lum[i] += dl * ke; dirty = true; }
        let target = (i === hover ? 0.06 : 0) + tileKick[i], gb = tileFlash[i];
        if (tileKick[i] !== 0) { tileKick[i] *= Math.exp(-9 * dt); if (Math.abs(tileKick[i]) < 0.001) tileKick[i] = 0; }
        if (tileFlash[i] > 0) { tileFlash[i] = Math.max(0, tileFlash[i] - dt * 2.5); }
        if (waveT >= 0) {
          const d = Math.hypot(c - HALF, r - HALF), R = waveT * 9.5 * waveSpeed;
          const w = Math.exp(-(((d - R) / 1.1) ** 2));
          const isTide = squareKind(c, r) === 'tide';
          target += w * (isTide ? 0.45 : 0.12); gb += w * (isTide ? 2.2 : 0.5);
        }
        if (Math.abs(target - lift[i]) > 0.0005) { lift[i] += (target - lift[i]) * (waveT >= 0 ? 0.5 : kl); dirty = true; }
        if (glowBoost[i] !== gb) { glowBoost[i] = gb; dirty = true; }
      }
      if (dirty) writeTiles();
      const L = tideLumAvg();
      under.material.opacity = 0.0;

      // nexus
      for (const n of nexus) {
        n.tint.lerp(n.tintT, 1 - Math.exp(-3 * dt));
        n.inner.material.color.copy(n.tint);
        n.inner.material.opacity = 0.9 + 0.1 * n.occ;
      }
      // highlights
      const pulse = 0.5 + 0.5 * Math.sin(time * 3);
      hlMats.move.fill.opacity = 0.14 + 0.06 * pulse; hlMats.attack.fill.opacity = 0.2 + 0.08 * pulse;
      hlMats.spell.fill.opacity = 0.18 + 0.06 * pulse; hlMats.select.fill.opacity = 0.16;
      for (const o of hlObjs) {
        o.g.position.y = TILE_TOP + 0.02 + lift[o.idx];
        if (o.ring) { o.ring.rotation.y = time * (o.h.kind === 'select' ? 0.8 : -1.2); const s = o.h.kind === 'attack' ? 1 + 0.12 * pulse : 1; o.ring.scale.set(s, 1, s); }
      }
      updateBadges(dt);
      if (hover >= 0) {
        hoverMesh.visible = true; hoverMesh.position.set((hover % SIZE) - HALF, TILE_TOP + 0.025 + lift[hover], Math.floor(hover / SIZE) - HALF);
      } else hoverMesh.visible = false;

      // pieces
      const kf = 1 - Math.exp(-12 * dt);
      for (const p of [...pieces.values()]) {
        const t = tiles(p.col, p.row);
        let moving = p.moving;
        if (!p.lock) {
          const d = p.holder.position.distanceTo(t);
          if (d > 0.01) {
            p.wantFacing = Math.atan2(t.z - p.holder.position.z, t.x - p.holder.position.x);
            p.holder.position.lerp(t, kf); moving = d > 0.08;
            if (d < 0.2) p.prevCol = p.prevRow = null;
          }
        }
        if (!moving && !p.lock) p.wantFacing = p.side === 'dawn' ? 0 : Math.PI;
        let df = p.wantFacing - p.facing; df = Math.atan2(Math.sin(df), Math.cos(df));
        p.facing += df * (1 - Math.exp(-10 * dt));
        p.appear = Math.min(1, Math.max(0, p.appear + Math.max(0, dt) * 2.5));
        if (p.dying) { p.dieT += dt; p.dead = clamp01(p.dieT / 0.9); if (Math.random() < 0.6) sparks.emit({ pos: V(p.holder.position.x + (Math.random() - 0.5) * 0.4, p.holder.position.y + 0.1 + Math.random() * 0.6, p.holder.position.z + (Math.random() - 0.5) * 0.4), vel: V(0, 0.8 + Math.random(), 0), color: SIDE_COL[p.side], size: 0.18, life: 0.9, gravity: 0.4 }); if (p.dieT > 1) { disposePiece(p); continue; } }
        const y = TILE_TOP + p.extraY + (p.liftY || 0);
        p.holder.position.y = y;
        const sc = (p.scaleOverride != null ? p.scaleOverride : 1) * (0.6 + 0.4 * ease(p.appear));
        p.holder.scale.setScalar(Math.max(0.001, sc));
        p.blob.material.opacity = 0.55 * (1 - p.dead) / (1 + p.extraY * 1.5);
        if (p.hurt > 0) p.hurt = Math.max(0, p.hurt - dt * 3);
        try { p.model.update(dt, { time: time + p.phase, moving, attacking: 0, hurt: p.hurt || 0, facing: p.facing, dead: p.dead }); } catch (e) { /* ignore */ }
        // bind visuals
        const bf = p.boundFx; bf.g.visible = p.bound > 0 && !p.dying;
        if (bf.g.visible) {
          bf.r1.rotation.z = time * 1.4; bf.r2.rotation.z = -time * 1.1;
          bf.g.children.forEach((c) => { if (c.userData.a != null) { const a = c.userData.a + time * 0.9; c.position.set(Math.cos(a) * 0.42, 0.45 + Math.sin(a * 2 + time) * 0.18, Math.sin(a) * 0.42); c.rotation.y = time * 2; } });
          iceMat.opacity = 0.7 + 0.2 * Math.sin(time * 3);
        }
      }
      // tasks
      for (let i = tasks.length - 1; i >= 0; i--) {
        const k = tasks[i]; k.t += dt;
        const t = clamp01(k.t / k.dur);
        try { k.fn(t, dt); } catch (e) { console.warn(e); }
        if (k.t >= k.dur) { tasks.splice(i, 1); k.resolve(); }
      }
      sparks.update(dt, gfx.renderer);
      if (fx) { try { fx.update(dt); } catch (e) { /* ignore */ } }
      if (backdrop) { try { backdrop.update(dt, time); } catch (e) { /* ignore */ } }
      updateCamera(dt);
      if (shake > 0) shake = Math.max(0, shake - dt * 4);
      placeCamera();
    },
    resize(w, h) { vw = Math.max(2, w); vh = Math.max(2, h); camera.aspect = vw / vh; fitCamera(); camera.updateProjectionMatrix(); },
    dispose() { for (const p of [...pieces.values()]) disposePiece(p); sparks.dispose(); },
  };

  function tideLumAvg() {
    // brightness of the tide squares, used for rim colour and backdrop
    return 0.5 + (tideLumValue() - 0.5) * 0.6;
  }
  function tideLumValue() { return lum[4 * SIZE + 4]; }

  // ---------- camera ----------
  // Orbit camera controlled by the player (see camMath.js). goal = where the input wants the camera,
  // cur = what is shown (smoothed towards goal). The view is kept in localStorage.
  const STORE_KEY = 'eg.boardView';
  const goal = (() => { try { return CM.parseBoardState(localStorage.getItem(STORE_KEY)); } catch (e) { return { ...CM.BOARD_DEFAULT }; } })();
  const cur = { ...goal };
  let savedJson = JSON.stringify(goal), saveTimer = 0;
  const gcam = new THREE.PerspectiveCamera(camera.fov, 1, 0.5, 200); // scratch camera at the goal state
  const _ray = new THREE.Raycaster(), _hit = new THREE.Vector3(), _plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -TILE_TOP);
  const lookY = (zoom) => 0.45 * Math.max(0, Math.min(1, 1 - zoom)); // look a bit higher when close to the pieces
  function fitCamera() { CM.clampBoardState(goal, camera.fov, vw / vh); CM.clampBoardState(cur, camera.fov, vw / vh); }
  function applyState(cam, s, sway) {
    const d0 = CM.boardDefaultDist(cam.fov, vw / vh);
    let yaw = s.yaw, pit = s.pitch, d = s.zoom * d0;
    if (sway) { // slow idle drift (as before), smaller when close
      yaw += Math.sin(time * 0.17) * 0.06; pit += Math.sin(time * 0.11) * 0.02;
      d += Math.sin(time * 0.13) * 0.15 * Math.min(1, s.zoom);
    }
    const ly = lookY(s.zoom), cp = Math.cos(pit);
    cam.position.set(s.tx + Math.sin(yaw) * cp * d, ly + Math.sin(pit) * d, s.tz + Math.cos(yaw) * cp * d);
    cam.lookAt(s.tx, ly, s.tz);
    cam.updateMatrixWorld();
  }
  const _shown = { yaw: 0, pitch: 0, zoom: 1, tx: 0, tz: 0 };
  function placeCamera() {
    // Capture push: up to 6% closer and toward the tile. goal / cur (the player's view) do not change.
    if ((camPush && camPush.k > 0) || shake > 0) {
      const k = camPush ? camPush.k * 0.06 : 0;
      Object.assign(_shown, cur);
      if (camPush) { _shown.zoom = cur.zoom * (1 - k); _shown.tx = cur.tx + (camPush.x - cur.tx) * k; _shown.tz = cur.tz + (camPush.z - cur.tz) * k; }
      applyState(camera, _shown, true);
      if (shake > 0) { const a = 0.035 * shake * shake; camera.position.x += rnd(a); camera.position.y += rnd(a); camera.position.z += rnd(a); camera.updateMatrixWorld(); }
    } else applyState(camera, cur, true);
  }
  // Board-plane point under a screen point for a camera (null if the ray misses).
  function groundAt(cam, clientX, clientY) {
    const rect = gfx.canvas.getBoundingClientRect();
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1, ny = -((clientY - rect.top) / rect.height) * 2 + 1;
    _ray.setFromCamera({ x: nx, y: ny }, cam);
    return _ray.ray.intersectPlane(_plane, _hit) ? _hit.clone() : null;
  }
  function goalCam() { gcam.fov = camera.fov; gcam.aspect = camera.aspect; gcam.updateProjectionMatrix(); applyState(gcam, goal, false); return gcam; }
  // remember the view: shortly after the last change, and when the page is hidden or closed
  function saveView() {
    clearTimeout(saveTimer); saveTimer = 0;
    const j = JSON.stringify({ yaw: +CM.wrapAngle(goal.yaw).toFixed(4), pitch: +goal.pitch.toFixed(4), zoom: +goal.zoom.toFixed(4), tx: +goal.tx.toFixed(3), tz: +goal.tz.toFixed(3) });
    if (j !== savedJson) { savedJson = j; try { localStorage.setItem(STORE_KEY, j); } catch (e) { /* private mode */ } }
  }
  try { addEventListener('pagehide', saveView); addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveView(); }); } catch (e) { /* no DOM */ }
  function clampGoal() { CM.clampBoardState(goal, camera.fov, vw / vh); if (!saveTimer) saveTimer = setTimeout(saveView, 250); }
  function updateCamera(dt) { CM.dampBoardState(cur, goal, dt, 12); }
  Object.assign(view, {
    // Drag in pixels: x turns the board (yaw), y tilts it (pitch).
    orbit(dx, dy) { goal.yaw -= dx * 0.005; goal.pitch += dy * 0.004; clampGoal(); },
    rotate(dYaw) { goal.yaw += dYaw; clampGoal(); },
    tilt(dPitch) { goal.pitch += dPitch; clampGoal(); },
    // factor < 1 = closer. With a screen point, the board point under it stays under it (zoom to cursor).
    zoomBy(factor, clientX, clientY) {
      const before = clientX != null && factor < 1 ? groundAt(goalCam(), clientX, clientY) : null;
      goal.zoom *= factor; clampGoal();
      if (before) {
        const after = groundAt(goalCam(), clientX, clientY);
        if (after) { goal.tx += before.x - after.x; goal.tz += before.z - after.z; clampGoal(); }
      }
    },
    // Drag in pixels: the board follows the finger / cursor (when zoomed in; the target is clamped).
    pan(dx, dy) {
      const d = goal.zoom * CM.boardDefaultDist(camera.fov, vw / vh);
      const upp = (2 * Math.tan((camera.fov * Math.PI) / 360) * d) / vh; // world units per pixel at the target
      const cy = Math.cos(goal.yaw), sy = Math.sin(goal.yaw), k = 1 / Math.max(0.35, Math.sin(goal.pitch));
      goal.tx += (-cy * dx - sy * dy * k) * upp;
      goal.tz += (sy * dx - cy * dy * k) * upp;
      clampGoal();
    },
    resetView() { Object.assign(goal, CM.BOARD_DEFAULT); clampGoal(); saveView(); },
    // Current camera state (goal), the shown state, and the real camera distance to the target.
    getView() {
      const d0 = CM.boardDefaultDist(camera.fov, vw / vh);
      return { ...goal, shown: { ...cur }, dist: cur.zoom * d0, limits: CM.boardZoomLimits(camera.fov, vw / vh, goal.pitch), isDefault: CM.isDefaultBoardState(goal) };
    },
    setView(s, instant = false) { Object.assign(goal, s || {}); clampGoal(); if (instant) Object.assign(cur, goal); },
  });

  // ---------- capture cinematic ----------
  let camPush = null, shake = 0;
  const LOSER_BODY = { dawn: 0xf0e6d0, dusk: 0x3a2f48 };
  function shatterPiece(p, sfx) {
    const side = p.side, col = SIDE_COL[side];
    const o = p.holder.position.clone(); o.y = TILE_TOP + 0.35;
    p.hurt = 1; p.hpBar.bar.visible = false; p.boundFx.g.visible = false;
    sfx('capture_crash', { side });
    sparks.burst(V(o.x, o.y, o.z), col, 20, 3.2, 0.26, 0.7, -3, 0.6);
    ringWave(V(o.x, TILE_TOP, o.z), 0xfff4e0, 0.1, 0.9, 0.3, 0.8);
    // physical shards in the loser colours
    const mat = new THREE.MeshStandardMaterial({ color: LOSER_BODY[side], emissive: col, emissiveIntensity: 0.55, roughness: 0.3, metalness: 0.25, transparent: true });
    const shards = [];
    for (let i = 0; i < 18; i++) {
      const m = new THREE.Mesh(shardGeo, mat);
      const a = (i / 18) * Math.PI * 2 + rnd(0.4), sp = 1.4 + Math.random() * 1.9;
      m.position.set(o.x + Math.cos(a) * 0.08, o.y + rnd(0.4), o.z + Math.sin(a) * 0.08);
      m.scale.setScalar(0.8 + Math.random() * 1.3);
      m.userData = { v: V(Math.cos(a) * sp, 1.6 + Math.random() * 2.2, Math.sin(a) * sp), w: V(rnd(16), rnd(16), rnd(16)) };
      root.add(m); shards.push(m);
    }
    const floor = TILE_TOP + 0.04;
    addTask(1.0, (t, dt) => {
      for (const m of shards) {
        const d = m.userData; d.v.y -= 9.8 * dt;
        m.position.addScaledVector(d.v, dt);
        if (m.position.y < floor) { m.position.y = floor; d.v.y *= -0.35; d.v.x *= 0.6; d.v.z *= 0.6; d.w.multiplyScalar(0.6); }
        m.rotation.x += d.w.x * dt; m.rotation.y += d.w.y * dt; m.rotation.z += d.w.z * dt;
      }
      mat.opacity = 1 - clamp01((t - 0.55) / 0.45);
    }).then(() => { for (const m of shards) root.remove(m); mat.dispose(); });
    // the model pops a little, then collapses to nothing
    return addTask(0.35, (t) => {
      p.scaleOverride = t < 0.3 ? 1 + 0.14 * Math.sin((t / 0.3) * Math.PI / 2) : Math.max(0.001, 1.14 * (1 - ease((t - 0.3) / 0.7)));
    }).then(() => { p.scaleOverride = 0.001; p.shattered = true; p.hpBar.bar.visible = false; });
  }
  function landPiece(p, to, dur, sfx, idx) {
    const from = p.holder.position.clone(); from.y = to.y;
    const far = from.distanceTo(to) > 0.05;
    return addTask(dur, (t) => {
      p.holder.position.lerpVectors(from, to, ease(t));
      p.extraY = Math.sin(t * Math.PI) * 0.25;
      if (far) { p.wantFacing = Math.atan2(to.z - from.z, to.x - from.x); p.moving = t < 0.9; }
    }).then(() => {
      p.extraY = 0; p.moving = false; p.holder.position.copy(to);
      sfx('capture_land', { side: p.side });
      tileKick[idx] = -0.08; tileFlash[idx] = 1.4; tilesDirty = true;
      ringWave(to, 0xf3e8cc, 0.25, 0.95, 0.35, 0.55);
      for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; sparks.emit({ pos: V(to.x + Math.cos(a) * 0.3, TILE_TOP + 0.05, to.z + Math.sin(a) * 0.3), vel: V(Math.cos(a) * 1.2, 0.3, Math.sin(a) * 1.2), color: SIDE_COL[p.side], size: 0.16, life: 0.4 }); }
      if (!reducedMotion()) shake = 1;
    });
  }
  function playCapture(plan, opts) {
    const sfx = typeof opts.sfx === 'function' ? (n, o) => { try { opts.sfx(n, o); } catch (e) { /* ignore */ } } : () => {};
    const pos = tiles(plan.col, plan.row), idx = plan.row * SIZE + plan.col;
    const wCol = plan.winnerSide ? SIDE_COL[plan.winnerSide] : 0xf3e8cc;
    const rm = reducedMotion();
    const locked = [];
    const lockP = (p) => { if (p && !locked.includes(p)) { p.lock++; locked.push(p); } };
    for (const id of plan.loserIds || []) lockP(pieces.get(id));
    const winner = plan.winnerId ? pieces.get(plan.winnerId) : null;
    lockP(winner);
    const subs = [];
    const run = (st) => {
      switch (st.kind) {
        case 'shatter': { const p = pieces.get(st.pieceId); if (p) subs.push(shatterPiece(p, sfx)); break; }
        case 'ring': ringWave(pos, wCol, 0.3, 2.6, st.dur || 0.7); break;
        case 'pillar': lightPillar(pos, wCol, 3, st.dur || 0.9); break;
        case 'land': if (winner) subs.push(landPiece(winner, pos, st.dur || 0.3, sfx, idx)); break;
        case 'bigRing': {
          ringWave(pos, wCol, 0.5, 6, st.dur || 1.0, 0.85);
          ringWave(pos, SIDE_COL[plan.loserSide] || 0xb9a6c8, 0.3, 4.2, (st.dur || 1.0) * 0.85, 0.6);
          lightPillar(pos, wCol, 5, st.dur || 1.0, 0.55);
          sparks.burst(V(pos.x, TILE_TOP + 0.6, pos.z), wCol, 30, 4, 0.3, 1.0, -1.5, 1.2);
          sfx('death', { side: plan.loserSide });
          break;
        }
        default: break;
      }
    };
    const started = new Set();
    camPush = { x: pos.x, z: pos.z, k: 0 };
    const total = Math.max(0.05, plan.total || 1);
    return addTask(total, (t) => {
      const el = t * total;
      plan.steps.forEach((st, i) => { if (!started.has(i) && el >= st.at - 1e-6) { started.add(i); run(st); } });
      if (camPush) camPush.k = rm ? 0 : Math.sin(Math.PI * t);
    }).then(() => Promise.all(subs)).then(() => {
      camPush = null;
      for (const p of locked) p.lock = Math.max(0, p.lock - 1);
      if (winner && plan.attackerWon) { winner.col = plan.col; winner.row = plan.row; winner.prevCol = winner.prevRow = null; winner.holder.position.copy(pos); }
    });
  }

  // ---------- spell visuals ----------
  const rnd = (a = 1) => (Math.random() - 0.5) * a;
  function spellBlink(a) {
    const p = pieces.get(a.pieceId); if (!p) return Promise.resolve();
    const [oc, or] = origin(p); const from = tiles(oc, or), to = tiles(a.col, a.row);
    p.lock++; p.holder.position.copy(from); p.prevCol = null;
    const col = SIDE_COL[p.side]; let moved = false;
    lightPillar(from, col, 2.4, 0.7); ringWave(from, col, 0.2, 1.3, 0.7);
    return addTask(1.25, (t) => {
      const s = t < 0.3 ? 1 - ease(t / 0.3) : t < 0.45 ? 0 : Math.min(1, ease((t - 0.45) / 0.35) * 1.0 + Math.sin(clamp01((t - 0.45) / 0.45) * Math.PI) * 0.12);
      if (t < 0.3) for (let i = 0; i < 4; i++) sparks.emit({ pos: V(from.x + rnd(0.8), from.y + 0.1 + Math.random() * 0.8, from.z + rnd(0.8)), vel: V(-rnd(0.8) * 0, 1 + Math.random(), 0), color: col, size: 0.22, life: 0.5 });
      if (t >= 0.4 && !moved) {
        moved = true; p.holder.position.copy(to); lightPillar(to, col, 2.4, 0.7); ringWave(to, col, 0.2, 1.3, 0.7);
        sparks.burst(V(to.x, to.y + 0.4, to.z), col, 26, 3, 0.25, 0.8);
      }
      p.scaleOverride = Math.max(0.001, s);
    }).then(() => { p.lock--; p.scaleOverride = null; p.col = a.col; p.row = a.row; p.holder.position.copy(tiles(p.col, p.row)); });
  }
  function spellMend(a) {
    const p = pieces.get(a.pieceId); if (!p) return Promise.resolve();
    const pos = worldOf(p);
    ringWave(pos, 0x9cc08a, 0.2, 1.1, 0.9); setTimeout(() => ringWave(pos, 0xe7c77a, 0.2, 1.3, 0.9), 350);
    lightPillar(pos, 0xb8d0a8, 2.2, 1.4, 0.4);
    return addTask(1.5, (t, dt) => {
      if (t < 0.85) for (let i = 0; i < 3; i++) {
        const an = Math.random() * 6.28, rr = 0.15 + Math.random() * 0.4;
        sparks.emit({ pos: V(pos.x + Math.cos(an) * rr, pos.y + 0.05, pos.z + Math.sin(an) * rr), vel: V(0, 0.9 + Math.random() * 0.9, 0), color: Math.random() < 0.5 ? 0x9cc08a : 0xe7c77a, size: 0.2, life: 1.0, gravity: 0.2 });
      }
      p.scaleOverride = 1 + 0.08 * Math.sin(t * Math.PI);
    }).then(() => { p.scaleOverride = null; });
  }
  function leaderPos(side, game) {
    const lp = game && Object.values(game.pieces).find((q) => q.type === LEADER[side]);
    const lv = lp && pieces.get(lp.id);
    return lv ? worldOf(lv).add(V(0, 0.7, 0)) : V(0, 2, 0);
  }
  function spellBind(a, game) {
    const p = pieces.get(a.pieceId); if (!p) return Promise.resolve();
    const pos = worldOf(p); const caster = p.side === 'dawn' ? 'dusk' : 'dawn';
    const from = leaderPos(caster, game); const col = 0xd6c8e6;
    const rings = [0, 1, 2].map((i) => {
      const m = new THREE.Mesh(chainGeo, new THREE.MeshBasicMaterial({ color: 0xe4dcef, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 }));
      m.rotation.x = Math.PI / 2 + (i - 1) * 0.3; root.add(m); return m;
    });
    let flashed = false;
    trailArc(from, pos.clone().add(V(0, 0.6, 0)), 0x8f7aa6, 0.6, 1.8, col);
    return addTask(2.0, (t) => {
      const u = clamp01((t - 0.3) / 0.5);
      rings.forEach((m, i) => {
        const e = ease(clamp01(u * 1.3 - i * 0.15));
        const sc = 2.4 - 1.4 * e; m.scale.set(sc, sc, sc);
        m.position.set(pos.x, pos.y + 1.6 - e * (1.3 - i * 0.35), pos.z); m.rotation.z = time * (2 + i);
        m.material.opacity = Math.min(1, u * 3) * (t > 0.8 ? 1 - (t - 0.8) * 3 : 1) * 1.2;
      });
      if (u >= 1 && !flashed) { flashed = true; ringWave(pos, col, 0.2, 1.4, 0.7); sparks.burst(V(pos.x, pos.y + 0.5, pos.z), col, 28, 3, 0.2, 0.8); }
    }).then(() => { rings.forEach((m) => { root.remove(m); m.material.dispose(); }); });
  }
  function spellTide() {
    const c = V(0, TILE_TOP, 0);
    waveT = 0; waveSpeed = 1;
    const col = new THREE.Color(0xd9b36a);
    ringWave(c, 0xe7c77a, 0.3, 9.5, 2.0, 0.8); ringWave(c, 0xb9a6c8, 0.1, 8.5, 2.0, 0.6);
    lightPillar(c, 0xf3e8cc, 3.0, 1.2, 0.3);
    return addTask(2.2, (t) => {
      waveT = t;
      const R = t * 9.5;
      for (let i = 0; i < 5; i++) { const a = Math.random() * 6.28; sparks.emit({ pos: V(Math.cos(a) * R, 0.3, Math.sin(a) * R), vel: V(0, 0.6 + Math.random(), 0), color: Math.random() < 0.5 ? 0xe7c77a : 0xb9a6c8, size: 0.2, life: 0.8 }); }
    }).then(() => { waveT = -1; });
  }
  function spellTranspose(a) {
    const A = pieces.get(a.pieceA), B = pieces.get(a.pieceB);
    if (!A || !B) return Promise.resolve();
    const [ac, ar] = origin(A), [bc, br] = origin(B);
    const pa = tiles(ac, ar), pb = tiles(bc, br);
    A.lock++; B.lock++; A.prevCol = B.prevCol = null;
    ringWave(pa, 0xe7c77a, 0.2, 1.2, 0.7); ringWave(pb, 0xb9a6c8, 0.2, 1.2, 0.7);
    return addTask(1.5, (t) => {
      const u = ease(clamp01((t - 0.15) / 0.7));
      A.holder.position.copy(arcPoint(pa, pb, u, 0)); B.holder.position.copy(arcPoint(pb, pa, u, 0));
      A.extraY = Math.sin(u * Math.PI) * 1.3; B.extraY = Math.sin(u * Math.PI) * 1.0;
      const e = V(0, 0, 0);
      for (const [pp, c] of [[A, 0xe7c77a], [B, 0xb9a6c8]]) {
        if (u > 0 && u < 1) for (let i = 0; i < 3; i++) { e.copy(pp.holder.position); e.y += 0.4 + pp.extraY; sparks.emit({ pos: e, vel: V(rnd(0.6), rnd(0.6), rnd(0.6)), color: c, size: 0.28, life: 0.6, grow: -0.3 }); }
      }
      A.moving = B.moving = u > 0 && u < 1;
    }).then(() => {
      A.lock--; B.lock--; A.extraY = B.extraY = 0; A.moving = B.moving = false;
      A.col = bc; A.row = br; B.col = ac; B.row = ar;
      A.holder.position.copy(tiles(A.col, A.row)); B.holder.position.copy(tiles(B.col, B.row));
      ringWave(tiles(A.col, A.row), 0xe7c77a, 0.2, 1.2, 0.6); ringWave(tiles(B.col, B.row), 0xb9a6c8, 0.2, 1.2, 0.6);
    });
  }
  function wingMesh(flip) {
    const s = new THREE.Shape();
    s.moveTo(0, 0); s.quadraticCurveTo(0.5, 0.95, 1.6, 0.8); s.lineTo(1.15, 0.5); s.lineTo(1.5, 0.3); s.lineTo(1.0, 0.18); s.lineTo(1.2, -0.05); s.lineTo(0.5, 0);
    const m = new THREE.Mesh(new THREE.ShapeGeometry(s), new THREE.MeshBasicMaterial({ color: 0xd9a35a, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, opacity: 0 }));
    m.scale.x = flip ? -1 : 1; return m;
  }
  function spellRekindle(a, game) {
    let p = pieces.get(a.pieceId);
    if (!p) {
      const pc = (game && game.pieces && game.pieces[a.pieceId]) || {};
      if (!pc.type) return Promise.resolve();
      p = createPiece({ id: a.pieceId, type: pc.type, side: pc.side, col: a.col, row: a.row, hp: pc.hp || 1, bound: false });
      p.appear = 1;
    }
    p.dying = false; p.lock++; p.col = a.col; p.row = a.row; p.prevCol = null;
    const pos = tiles(a.col, a.row); p.holder.position.copy(pos);
    const wL = wingMesh(false), wR = wingMesh(true); const wg = new THREE.Group(); wg.add(wL, wR); wg.position.copy(pos); wg.position.y += 0.35; root.add(wg);
    lightPillar(pos, 0xc99a4a, 3.2, 1.6, 0.4); ringWave(pos, 0xe7c77a, 0.2, 1.5, 1.0); setTimeout(() => ringWave(pos, 0xb07a45, 0.2, 1.8, 1.0), 400);
    return addTask(2.2, (t) => {
      const u = clamp01((t - 0.15) / 0.55);
      p.dead = 1 - ease(u); p.scaleOverride = 0.3 + 0.7 * ease(u); p.liftY = (1 - ease(u)) * 0.35;
      const fl = Math.sin(t * 14) * 0.5;
      wL.rotation.z = 0.2 + fl * 0.5; wR.rotation.z = -(0.2 + fl * 0.5);
      const wo = Math.sin(clamp01(t / 0.9) * Math.PI) * 1.0; wL.material.opacity = wR.material.opacity = wo;
      wg.scale.setScalar(0.4 + 0.8 * ease(clamp01(t / 0.6))); wg.rotation.y = 0;
      for (let i = 0; i < 3; i++) { const an = time * 5 + i * 2.1, rr = 0.5 * (1 - u * 0.5); sparks.emit({ pos: V(pos.x + Math.cos(an) * rr, pos.y + 0.1, pos.z + Math.sin(an) * rr), vel: V(0, 1.4 + Math.random(), 0), color: Math.random() < 0.5 ? 0xc99a4a : 0xe7c77a, size: 0.22, life: 1.0 }); }
    }).then(() => { p.lock--; p.liftY = 0; p.dead = 0; p.scaleOverride = null; root.remove(wg); wL.material.dispose(); wL.geometry.dispose(); wR.material.dispose(); wR.geometry.dispose(); });
  }
  function spellSpirit(a, game) {
    const p = pieces.get(a.pieceId); if (!p) return Promise.resolve();
    const pos = worldOf(p); const caster = p.side === 'dawn' ? 'dusk' : 'dawn';
    const col = caster === 'dawn' ? 0xe7c77a : 0xb9a6c8, col2 = caster === 'dawn' ? 0xf3e8cc : 0xeae0f2;
    const circle = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 2.2), new THREE.MeshBasicMaterial({ map: runeTexture(), color: col, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 }));
    circle.rotation.x = -Math.PI / 2; circle.position.set(pos.x, TILE_TOP + 0.03, pos.z); root.add(circle);
    const halo = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.03, 8, 48), new THREE.MeshBasicMaterial({ color: col, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 }));
    halo.rotation.x = Math.PI / 2; root.add(halo); let flashed = false;
    return addTask(2.2, (t) => {
      const u = clamp01(t / 0.55);
      circle.material.opacity = Math.sin(clamp01(t / 0.9) * Math.PI) * 1.2; circle.rotation.z = time * 1.5; circle.scale.setScalar(0.4 + 0.8 * ease(u));
      // spiral converging motes
      if (t < 0.7) for (let i = 0; i < 6; i++) {
        const an = time * 6 + i * 1.05, rr = 1.8 * (1 - t / 0.75) + 0.2, h = 2.2 * (1 - t / 0.75) + 0.6;
        sparks.emit({ pos: V(pos.x + Math.cos(an) * rr, pos.y + h, pos.z + Math.sin(an) * rr), vel: V(0, -0.4, 0), color: i % 2 ? col : col2, size: 0.22, life: 0.35 });
      }
      halo.position.set(pos.x, pos.y + 1.4 - 0.9 * ease(clamp01(t / 0.7)), pos.z);
      halo.scale.setScalar(1.6 - 0.9 * ease(clamp01(t / 0.7))); halo.rotation.z = time * 4;
      halo.material.opacity = Math.sin(clamp01(t / 0.9) * Math.PI);
      if (t >= 0.7 && !flashed) { flashed = true; lightPillar(pos, col, 4, 1.0, 0.45); ringWave(pos, col, 0.2, 2.0, 0.8); ringWave(pos, col2, 0.1, 1.4, 0.6); sparks.burst(V(pos.x, pos.y + 0.6, pos.z), col, 40, 4, 0.28, 0.9); }
    }).then(() => { for (const m of [circle, halo]) { root.remove(m); m.geometry.dispose(); m.material.dispose(); } });
  }

  view.resize(window.innerWidth, window.innerHeight);
  placeCamera();
  return view;
}
