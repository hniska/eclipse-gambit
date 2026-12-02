// Procedural unit models for Eclipse Gambit.
//
// API
//   createUnitModel(type, side?) -> { root, update(dt, anim), setHighlight(mode), dispose() }
//   createPortrait(type, side?)  -> dataURL string (PNG, 256x256, transparent, cached)
//
// Conventions
//   * One board square = 1 world unit. Models stand on y = 0 (flyers are lifted by a hover offset).
//   * Model front is local +z. The model turns on an inner pivot, so root.rotation.y stays free
//     for the caller. Arena facing (radians, direction = (cos f, sin f) on world x/z):
//     pivot.rotation.y = PI/2 - facing. Without anim.facing the model keeps its last direction.
//   * anim = { time, moving, attacking 0..1 (1 = just attacked, decays), hurt 0..1, facing?, dead? 0..1 }
//   * Geometries are cached and shared. Each instance owns a few cloned materials (needed for the
//     hurt flash and the dissolve). The shadow, glow disc and ring materials are shared.
//   * Ground decals (shadow, glow disc, ring) and see-through effect meshes never cast shadows
//     (userData.noShadow = true and castShadow is locked to false). Opaque sculpt meshes receive shadows.
import * as THREE from 'three';
import { UNITS } from '../data/units.js';
import { PALETTE, createGlowTexture, createRingTexture, setupEnvironment, LOOK } from './env.js';
import { hurtFlash, glazeShade } from './look.js';

const PI = Math.PI, TAU = Math.PI * 2;
const GEO = new Map();
function cached(key, make) { let v = GEO.get(key); if (!v) { v = make(); GEO.set(key, v); } return v; }
const V2 = (pts) => pts.map((p) => new THREE.Vector2(p[0], p[1]));
const WHITE = new THREE.Color(1, 1, 1);
const _c = new THREE.Color();

// Shared helper meshes / materials
const SH = {};
function shared() {
  if (SH.ready) return SH;
  SH.ready = true;
  SH.plane = new THREE.PlaneGeometry(1, 1).rotateX(-PI / 2);
  SH.shadow = new THREE.MeshBasicMaterial({ map: createGlowTexture(), color: 0x000000, transparent: true, opacity: 0.55, depthWrite: false });
  SH.glowDisc = {};
  SH.ringTex = createRingTexture();
  SH.cyl = new THREE.CylinderGeometry(1, 1, 1, 10);
  SH.sph = new THREE.SphereGeometry(1, 18, 12);
  SH.ball = new THREE.SphereGeometry(1, 24, 16); // smooth sphere for close-up forms
  SH.ballLo = new THREE.SphereGeometry(1, 14, 10); // small parts (eyes, hands, joints)
  return SH;
}
// Lock castShadow to false (the views set castShadow on every mesh of a model).
function noShadow(o) {
  o.userData.noShadow = true;
  Object.defineProperty(o, 'castShadow', { get: () => false, set() {}, configurable: true });
  return o;
}

// Smooth vertex normals with a crease angle (works on indexed and non-indexed geometry).
// Faces that share a position and differ by less than `crease` degrees are averaged.
function smoothNormals(geo, crease = 55) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const pos = g.attributes.position, n = pos.count, cosC = Math.cos(crease * PI / 180);
  const fn = new Float32Array(n * 3), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < n; i += 3) {
    a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, i + 1); c.fromBufferAttribute(pos, i + 2);
    c.sub(b); a.sub(b); c.cross(a); // area weighted face normal
    for (let k = 0; k < 3; k++) { fn[(i + k) * 3] = c.x; fn[(i + k) * 3 + 1] = c.y; fn[(i + k) * 3 + 2] = c.z; }
  }
  const key = (i) => Math.round(pos.getX(i) * 1e4) + ',' + Math.round(pos.getY(i) * 1e4) + ',' + Math.round(pos.getZ(i) * 1e4);
  const groups = new Map();
  for (let i = 0; i < n; i++) { const k = key(i); let l = groups.get(k); if (!l) groups.set(k, (l = [])); l.push(i); }
  const out = new Float32Array(n * 3), u = new THREE.Vector3(), v = new THREE.Vector3(), s = new THREE.Vector3();
  for (const l of groups.values()) {
    for (const i of l) {
      u.set(fn[i * 3], fn[i * 3 + 1], fn[i * 3 + 2]).normalize(); s.set(0, 0, 0);
      for (const j of l) {
        v.set(fn[j * 3], fn[j * 3 + 1], fn[j * 3 + 2]);
        const len = v.length(); if (len < 1e-12) continue;
        if (v.dot(u) / len >= cosC) s.add(v);
      }
      if (s.lengthSq() < 1e-14) s.copy(u);
      s.normalize(); out[i * 3] = s.x; out[i * 3 + 1] = s.y; out[i * 3 + 2] = s.z;
    }
  }
  g.setAttribute('normal', new THREE.BufferAttribute(out, 3));
  return g;
}
// Compute normals, then average the normals of vertices at the same position (welds seams and poles).
function weld(g) {
  g.computeVertexNormals();
  const p = g.attributes.position, n = g.attributes.normal, acc = new Map();
  const key = (i) => Math.round(p.getX(i) * 2e4) + ',' + Math.round(p.getY(i) * 2e4) + ',' + Math.round(p.getZ(i) * 2e4);
  for (let i = 0; i < p.count; i++) {
    const k = key(i); let v = acc.get(k); if (!v) acc.set(k, (v = [0, 0, 0]));
    v[0] += n.getX(i); v[1] += n.getY(i); v[2] += n.getZ(i);
  }
  for (let i = 0; i < p.count; i++) { const v = acc.get(key(i)), l = Math.hypot(v[0], v[1], v[2]) || 1; n.setXYZ(i, v[0] / l, v[1] / l, v[2] / l); }
  return g;
}
// Split each triangle into four (non-indexed in, non-indexed out).
function subdivide(g) {
  const p = g.attributes.position, out = [], A = new THREE.Vector3(), Bv = new THREE.Vector3(), C = new THREE.Vector3();
  const push = (...vs) => vs.forEach((v) => out.push(v.x, v.y, v.z));
  for (let i = 0; i < p.count; i += 3) {
    A.fromBufferAttribute(p, i); Bv.fromBufferAttribute(p, i + 1); C.fromBufferAttribute(p, i + 2);
    const ab = A.clone().add(Bv).multiplyScalar(0.5), bc = Bv.clone().add(C).multiplyScalar(0.5), ca = C.clone().add(A).multiplyScalar(0.5);
    push(A, ab, ca, ab, Bv, bc, ca, bc, C, ab, bc, ca);
  }
  const r = new THREE.BufferGeometry(); r.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  return r;
}
// Vertex colours: f(x, y, z, nx, ny, nz, t) -> grey k or [r, g, b]; t = height inside the bounds (0..1).
// The glaze materials (porcelain, satin) multiply their colour with this: soft gradient + baked occlusion.
function paint(g, f = glazeShade) {
  const p = g.attributes.position, nr = g.attributes.normal, n = p.count, out = new Float32Array(n * 3);
  g.computeBoundingBox(); const lo = g.boundingBox.min.y, hi = g.boundingBox.max.y;
  for (let i = 0; i < n; i++) {
    const t = (p.getY(i) - lo) / Math.max(1e-5, hi - lo);
    const v = f(p.getX(i), p.getY(i), p.getZ(i), nr ? nr.getX(i) : 0, nr ? nr.getY(i) : 1, nr ? nr.getZ(i) : 0, t);
    if (typeof v === 'number') { out[i * 3] = v; out[i * 3 + 1] = v; out[i * 3 + 2] = v; } else { out[i * 3] = v[0]; out[i * 3 + 1] = v[1]; out[i * 3 + 2] = v[2]; }
  }
  g.setAttribute('color', new THREE.BufferAttribute(out, 3));
  return g;
}
// Scalar Catmull-Rom through values v (uniform), t = 0..1.
function crs(v, t) {
  const n = v.length - 1, x = Math.min(n - 1e-9, Math.max(0, t * n)), i = Math.floor(x), f = x - i;
  const p0 = v[Math.max(0, i - 1)], p1 = v[i], p2 = v[Math.min(n, i + 1)], p3 = v[Math.min(n, i + 2)];
  return 0.5 * (2 * p1 + (-p0 + p2) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (-p0 + 3 * p1 - 3 * p2 + p3) * f * f * f);
}
// Superellipsoid "pebble": rounded box-like blob. Returns surface fn(dir, out).
function pebbleFn(sx, sy, sz, pw = 2.5, f) {
  return (d, out) => {
    const r = Math.pow(Math.abs(d.x) ** pw + Math.abs(d.y) ** pw + Math.abs(d.z) ** pw, -1 / pw);
    out.set(d.x * r * sx, d.y * r * sy, d.z * r * sz);
    if (f) f(d, out);
    return out;
  };
}

// Draw a soft closed outline into a THREE.Shape / Path: the curve passes through the midpoints of
// the polygon edges and uses the corners as control points (all corners become rounded).
function roundPath(sh, pts) {
  const n = pts.length, mid = (i) => { const p = pts[i % n], q = pts[(i + 1) % n]; return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; };
  const m0 = mid(n - 1); sh.moveTo(m0[0], m0[1]);
  for (let i = 0; i < n; i++) { const m = mid(i); sh.quadraticCurveTo(pts[i][0], pts[i][1], m[0], m[1]); }
  return sh;
}

// Soft vertical gradient (UV v: 0 bottom .. 1 top). Kept for callers that still want a UV gradient;
// the glaze materials now use vertex colours (paint()) instead, so tubes get no stripe.
let _grad = null;
function gradTex() {
  if (_grad) return _grad;
  const c = document.createElement('canvas'); c.width = 4; c.height = 128;
  const g = c.getContext('2d'), gr = g.createLinearGradient(0, 128, 0, 0);
  gr.addColorStop(0, '#d9cdbb'); gr.addColorStop(0.3, '#eee6da'); gr.addColorStop(0.65, '#fbf8f2'); gr.addColorStop(1, '#ffffff');
  g.fillStyle = gr; g.fillRect(0, 0, 4, 128);
  _grad = new THREE.CanvasTexture(c); _grad.colorSpace = THREE.SRGBColorSpace;
  _grad.wrapS = _grad.wrapT = THREE.ClampToEdgeWrapping;
  return _grad;
}
// Shared seamless 128x128 roughness variation (data texture, green channel used by three).
// 'glaze': soft blurred mottling; 'metal': fine directional streaks. Values 0.78..1 multiply the scalar.
const _surf = {};
function surfTex(kind) {
  if (_surf[kind]) return _surf[kind];
  const N = 128, c = document.createElement('canvas'); c.width = c.height = N;
  const g = c.getContext('2d'), img = g.createImageData(N, N);
  let s = kind === 'metal' ? 911 : 37; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const W = [];
  for (let i = 0; i < 16; i++) {
    const fx = kind === 'metal' ? 1 + Math.floor(rnd() * 3) : 1 + Math.floor(rnd() * 5);
    const fy = kind === 'metal' ? 6 + Math.floor(rnd() * 14) : Math.floor(rnd() * 9) - 4;
    W.push([fx, fy, rnd() * TAU, 1 / (1 + i * 0.35)]);
  }
  const vals = new Float32Array(N * N); let lo = 1e9, hi = -1e9;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let v = 0; for (const [fx, fy, ph, a] of W) v += a * Math.sin(TAU * (fx * x + fy * y) / N + ph);
    vals[y * N + x] = v; lo = Math.min(lo, v); hi = Math.max(hi, v);
  }
  for (let i = 0; i < N * N; i++) {
    const k = Math.round(255 * (0.78 + 0.22 * (vals[i] - lo) / (hi - lo)));
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = k; img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2, 2);
  return (_surf[kind] = t);
}

// Build context passed to each unit builder.
class B {
  constructor(type, side) {
    this.type = type; this.def = getDef(type); this.side = side = PALETTE[side] ? side : this.def.side;
    this.dawn = side === 'dawn'; this.P = PALETTE[side];
    this.mats = []; this.sprites = []; this.scale = 1;
    this.body = new THREE.Group();
    this.sh = shared();
  }
  g(name, make) { return cached(this.type + ':' + name, make); }
  lathe(name, pts, seg = 24) { return this.g(name, () => new THREE.LatheGeometry(V2(pts), seg)); }
  // Accent color mapped into the side palette: Dawn = ochre .. pale gold, Dusk = plum .. lavender (bronze for warm hues).
  tone(color) {
    const c = new THREE.Color(color), hsl = {}; c.getHSL(hsl);
    const l = Math.min(1, Math.max(0, (hsl.l - 0.3) * 1.6));
    if (this.dawn) return new THREE.Color(0xa77932).lerp(new THREE.Color(0xe7c77a), l);
    if (hsl.s > 0.3 && (hsl.h < 0.12 || hsl.h > 0.94)) return new THREE.Color(0x8a6f4e).lerp(new THREE.Color(0xc2a070), l);
    return new THREE.Color(0x725d83).lerp(new THREE.Color(0xb9a6c8), 0.05 + l * 0.6);
  }
  // kinds: body, trim, glow (brass / lavender bead), crystal (carved stone), wing (satin shell), ghost (faint translucent),
  // porcelain (satin glaze, vertex colour shading), satin (matte cloth, vertex colour shading), brass, enamel, ink, lamp, gem
  mat(kind, color, o = {}) {
    let m;
    const P = this.P;
    const acc = (c) => (o.raw ? new THREE.Color(c) : this.tone(c));
    if (kind === 'body') {
      const col = new THREE.Color(color ?? P.body), hsl = {}; col.getHSL(hsl);
      if (this.dawn) col.setHSL(hsl.h, hsl.s * 0.75, hsl.l);
      else col.setHSL(hsl.h, Math.min(hsl.s, 0.28), Math.min(0.4, Math.max(hsl.l, 0.3)));
      m = this.dawn
        ? new THREE.MeshPhysicalMaterial({ color: col, roughness: 0.5, metalness: 0.0, clearcoat: 0.3, clearcoatRoughness: 0.35, envMapIntensity: 0.5 })
        : new THREE.MeshPhysicalMaterial({ color: col, roughness: 0.48, metalness: 0.05, clearcoat: 0.25, clearcoatRoughness: 0.4, envMapIntensity: 0.8, emissive: 0x2a2236, emissiveIntensity: 0.4 });
    } else if (kind === 'trim') {
      m = new THREE.MeshStandardMaterial({ color: color ? acc(color) : (this.dawn ? 0xa77932 : 0x8a6f4e), roughness: 0.38, metalness: 0.75 });
    } else if (kind === 'glow') {
      const c = acc(color ?? this.def.glow);
      m = new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: Math.min(0.2, (o.ei ?? 1.9) * 0.06), roughness: 0.4, metalness: 0.45 });
    } else if (kind === 'crystal') {
      const c = new THREE.Color(0xcdc4af).lerp(new THREE.Color(color ?? 0xd8f3ff), 0.08);
      m = new THREE.MeshStandardMaterial({ color: c, roughness: 0.68, metalness: 0.0, flatShading: true, envMapIntensity: 0.5 });
    } else if (kind === 'wing') {
      const c = acc(color ?? this.def.glow);
      m = new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.05, roughness: 0.55, metalness: 0.05, transparent: true, opacity: Math.max(0.88, o.opacity ?? 0.8), side: THREE.DoubleSide, depthWrite: true });
    } else if (kind === 'porcelain') {
      // Satin glazed figure body. Shading (soft gradient + baked occlusion) comes from vertex colours (paint()).
      const col = new THREE.Color(color ?? (this.dawn ? 0xf3ece0 : P.body));
      m = new THREE.MeshPhysicalMaterial({ color: col, vertexColors: true, roughness: 0.48, roughnessMap: surfTex('glaze'), metalness: 0, clearcoat: 0.36, clearcoatRoughness: 0.3, envMapIntensity: 0.75, emissive: 0xffc27a, emissiveIntensity: 0 }); // emissive only for hurt / dissolve
    } else if (kind === 'satin') {
      // Matte cloth (capes, scarves, ribbons): rough, soft sheen, no coat. Vertex colour shading like porcelain.
      const col = new THREE.Color(color ?? P.body);
      m = new THREE.MeshPhysicalMaterial({ color: col, vertexColors: true, roughness: 0.74, metalness: 0, sheen: 0.45, sheenColor: new THREE.Color(0xffffff).lerp(col, 0.4), sheenRoughness: 0.55, envMapIntensity: 0.45, emissive: 0x000000, emissiveIntensity: 0, side: o.side2 ? THREE.DoubleSide : THREE.FrontSide });
    } else if (kind === 'brass') {
      // Warm metal, the main dark-value contrast on Dawn figures.
      m = new THREE.MeshPhysicalMaterial({ color: new THREE.Color(color ?? 0xc0903f), roughness: 0.4, roughnessMap: surfTex('metal'), metalness: 0.9, envMapIntensity: 1.0, emissive: 0xffc070, emissiveIntensity: 0 });
    } else if (kind === 'enamel') {
      // Saturated glossy accent colour (kept as given, not side-toned). Very small emissive lift only.
      const c = new THREE.Color(color ?? this.def.glow);
      m = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.34, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.2, envMapIntensity: 0.6, emissive: c, emissiveIntensity: o.ei ?? 0.04 });
    } else if (kind === 'ink') {
      // Deep satin lacquer for face openings, slits and visors: the darkest value of a figure.
      m = new THREE.MeshPhysicalMaterial({ color: new THREE.Color(color ?? 0x2a2129), roughness: 0.46, metalness: 0.05, clearcoat: 0.45, clearcoatRoughness: 0.3, envMapIntensity: 0.6, emissive: 0x000000, emissiveIntensity: 0 });
    } else if (kind === 'lamp') {
      // Small bright point (eyes, cores). Colour as given; keep these parts small.
      const c = new THREE.Color(color ?? this.def.glow);
      m = new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: o.ei ?? 0.9, roughness: 0.3, metalness: 0 });
    } else if (kind === 'gem') {
      // Faceted glossy crystal with a colour as given (flat shading keeps crisp facets).
      const c = new THREE.Color(color ?? this.def.glow);
      m = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.16, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 1.1, emissive: c, emissiveIntensity: o.ei ?? 0.08, flatShading: true, transparent: (o.opacity ?? 1) < 1, opacity: o.opacity ?? 1 });
    } else { // ghost: faint translucent shape, no additive glow
      m = new THREE.MeshBasicMaterial({ color: acc(color ?? this.def.glow).multiplyScalar(0.85), transparent: true, opacity: Math.min(0.5, (o.opacity ?? 0.5) * 0.45), depthWrite: false, side: THREE.DoubleSide });
    }
    if (o.side2) m.side = THREE.DoubleSide;
    if (o.flat) { m.flatShading = true; }
    if (o.rough !== undefined) m.roughness = o.rough;
    if (o.metal !== undefined) m.metalness = o.metal;
    m.userData.base = { em: m.emissive ? m.emissive.clone() : null, ei: m.emissiveIntensity || 0, op: m.opacity, col: m.color.clone(), ghost: kind === 'ghost', tr: m.transparent };
    this.mats.push(m);
    return m;
  }
  // add mesh: add(parent, geo, mat, [x,y,z], scale (number | [x,y,z]), [rx,ry,rz])
  // Vertex-colour materials get a default glaze paint on geometries without colours.
  // Opaque meshes receive shadows; see-through meshes never cast them.
  add(parent, geo, mat, p = [0, 0, 0], s = 1, r) {
    if (mat.vertexColors && !geo.attributes.color) paint(geo);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(p[0], p[1], p[2]);
    if (typeof s === 'number') m.scale.setScalar(s); else m.scale.set(s[0], s[1], s[2]);
    if (r) m.rotation.set(r[0], r[1], r[2]);
    if (mat.transparent && !mat.depthWrite) noShadow(m); else m.receiveShadow = true;
    parent.add(m);
    return m;
  }
  sphere(parent, mat, p, s) { return this.add(parent, this.sh.sph, mat, p, s); }
  // Cylinder segment between two points. Returns mesh with setEnds(a, b).
  limb(parent, mat, a, bb, r) {
    const m = this.add(parent, this.sh.cyl, mat);
    const A = new THREE.Vector3(), Bv = new THREE.Vector3(), D = new THREE.Vector3(), Yv = new THREE.Vector3(0, 1, 0);
    m.setEnds = (p, q) => {
      A.set(p[0], p[1], p[2]); Bv.set(q[0], q[1], q[2]); D.subVectors(Bv, A);
      const len = Math.max(1e-4, D.length());
      m.position.copy(A).addScaledVector(D, 0.5);
      m.quaternion.setFromUnitVectors(Yv, D.multiplyScalar(1 / len));
      m.scale.set(r, len, r);
    };
    m.setEnds(a, bb);
    return m;
  }
  sprite(parent, color, size, op = 0.8, p = [0, 0, 0]) {
    const m = new THREE.SpriteMaterial({ map: createGlowTexture(), color: this.tone(color), blending: THREE.NormalBlending, depthWrite: false, transparent: true, opacity: 0 });
    const s = new THREE.Sprite(m);
    s.scale.setScalar(size * 0.35); s.position.set(p[0], p[1], p[2]);
    s.userData.op = op * 0.08; parent.add(s); this.sprites.push(s);
    return s;
  }
  // Flat extruded polygon (points in XY), then laid flat on XZ: shape +y -> model +z.
  poly(name, pts, depth = 0.015, flat = true) {
    return this.g(name, () => {
      const sh = new THREE.Shape();
      pts.forEach((p, i) => (i ? sh.lineTo(p[0], p[1]) : sh.moveTo(p[0], p[1])));
      const geo = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: true, bevelThickness: depth * 0.4, bevelSize: depth * 0.5, bevelSegments: 1, curveSegments: 6 });
      return flat ? geo.rotateX(PI / 2) : geo;
    });
  }
  // ---- smooth sculpt helpers (cached by name) ----
  // Smooth sphere (more segments than sphere()).
  // Small balls (largest scale < 0.05) use a lighter mesh.
  ball(parent, mat, p, s, r) { const k = typeof s === 'number' ? s : Math.max(...s); return this.add(parent, k < 0.05 ? this.sh.ballLo : this.sh.ball, mat, p, s, r); }
  // Lathe with a Catmull-Rom smoothed profile. pts = [[radius, y], ...] from bottom to top.
  latheS(name, pts, seg = 32, div = 28) {
    return this.g(name, () => {
      const p = new THREE.SplineCurve(V2(pts)).getPoints(div);
      for (const v of p) v.x = Math.max(0, v.x);
      return new THREE.LatheGeometry(p, seg);
    });
  }
  // Tapered smooth tube along a Catmull-Rom curve through pts ([x,y,z] list).
  // r: radius at start (or a function f(t), t = 0..1), r1: radius at end, o.capA / o.capB: rounded end length (0..0.5 of the length).
  // o.flat: squash the cross-section (0..1) on the curve binormal (ribbon-like limbs).
  tube(name, pts, r, r1 = r * 0.25, o = {}) {
    return this.g(name, () => {
      const curve = new THREE.CatmullRomCurve3(pts.map((q) => new THREE.Vector3(q[0], q[1], q[2])));
      const seg = o.seg ?? 20, rad = o.rad ?? 14, ca = o.capA ?? 0.08, cb = o.capB ?? 0.08;
      const rf = typeof r === 'function' ? r : (t) => r + (r1 - r) * (o.ease ? ease(t) : t);
      const geo = new THREE.TubeGeometry(curve, seg, 1, rad, false);
      const pos = geo.attributes.position, P = new THREE.Vector3(), V = new THREE.Vector3();
      const fr = (o.flat || o.flatN) ? curve.computeFrenetFrames(seg, false) : null;
      for (let i = 0; i <= seg; i++) {
        const t = i / seg; curve.getPointAt(t, P);
        let k = rf(t);
        if (ca > 0 && t < ca) k *= Math.sqrt(Math.max(0, 1 - ((ca - t) / ca) ** 2));
        if (cb > 0 && t > 1 - cb) k *= Math.sqrt(Math.max(0, 1 - ((t - (1 - cb)) / cb) ** 2));
        k = Math.max(k, 1e-4);
        for (let j = 0; j <= rad; j++) {
          const idx = i * (rad + 1) + j; V.fromBufferAttribute(pos, idx).sub(P);
          if (o.flat) { const bn = fr.binormals[i], d = V.dot(bn); V.addScaledVector(bn, -d * (1 - o.flat)); }
          if (o.flatN) { const nn = fr.normals[i], d = V.dot(nn); V.addScaledVector(nn, -d * (1 - o.flatN)); }
          V.multiplyScalar(k).add(P); pos.setXYZ(idx, V.x, V.y, V.z);
        }
      }
      return smoothNormals(geo, 70);
    });
  }
  // Bevelled extruded slab from a 2D drawing (draw(shape) uses moveTo / lineTo / quadraticCurveTo),
  // centred on z (thickness `depth`), smooth rounded edges. o.flat: lay it on XZ (shape +y -> model +z).
  // o.fn(v: Vector3): deform the vertices (bulge, curve) before the normals are made.
  slab(name, draw, depth = 0.03, bevel = 0.012, o = {}) {
    return this.g(name, () => {
      const sh = new THREE.Shape(); draw(sh);
      let geo = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel * (o.bs ?? 1), bevelSegments: o.bseg ?? 3, curveSegments: o.cseg ?? 6 });
      geo.translate(0, 0, -depth / 2);
      if (o.fn) { const p = geo.attributes.position, v = new THREE.Vector3(); for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); o.fn(v); p.setXYZ(i, v.x, v.y, v.z); } }
      geo = smoothNormals(geo, o.crease ?? 50);
      // planar UV for the gradient: v from shape bottom to top
      geo.computeBoundingBox(); const bb = geo.boundingBox, pos = geo.attributes.position, uv = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) { uv[i * 2] = (pos.getX(i) - bb.min.x) / (bb.max.x - bb.min.x || 1); uv[i * 2 + 1] = (pos.getY(i) - bb.min.y) / (bb.max.y - bb.min.y || 1); }
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      if (o.flat) geo.rotateX(PI / 2);
      return geo;
    });
  }
  // Rounded capsule between two points (radius r). Same setEnds() contract as limb().
  // Rounded limb between two points: smooth open cylinder + two ball ends. r1 = end radius.
  capsule(parent, mat, a, bb, r, r1 = r) {
    const cyl = cached('kit:capCyl', () => new THREE.CylinderGeometry(1, 1, 1, 14, 1, true));
    const g = new THREE.Group(); parent.add(g);
    const m = this.add(g, r1 === r ? cyl : cached('kit:capCyl' + (r1 / r).toFixed(2), () => new THREE.CylinderGeometry(r1 / r, 1, 1, 14, 1, true)), mat);
    const e0 = this.add(g, this.sh.ballLo, mat), e1 = this.add(g, this.sh.ballLo, mat);
    e0.scale.setScalar(r); e1.scale.setScalar(r1);
    const A = new THREE.Vector3(), Bv = new THREE.Vector3(), D = new THREE.Vector3(), Yv = new THREE.Vector3(0, 1, 0);
    g.setEnds = (p, q) => {
      A.set(p[0], p[1], p[2]); Bv.set(q[0], q[1], q[2]); D.subVectors(Bv, A);
      const len = Math.max(1e-4, D.length());
      m.position.copy(A).addScaledVector(D, 0.5);
      m.quaternion.setFromUnitVectors(Yv, D.multiplyScalar(1 / len));
      m.scale.set(r, len, r); e0.position.copy(A); e1.position.copy(Bv);
    };
    g.setEnds(a, bb);
    return g;
  }
  // Faceted crystal spire (hexagonal prism with a pointed top), base at y = 0.
  crystal(name, r, h, sides = 6) {
    return this.g(name, () => {
      const g = new THREE.LatheGeometry(V2([[0, -0.02], [r * 0.82, 0], [r, h * 0.1], [r, h * 0.72], [0, h]]), sides);
      return g.toNonIndexed();
    });
  }
  // Lofted body with non-round cross-sections. rows: [[y, rx, rzFront, rzBack = rzFront, zOff = 0], ...] bottom -> top,
  // all channels Catmull-Rom smoothed. A radius of 0 closes the end. o: n (rows), seg (around), pw (2 = ellipse,
  // higher = squarer), fn(v, t, a) deform (t = 0..1 along the rows, a = angle, 0 = front +z), shade (paint fn).
  loft(name, rows, o = {}) {
    return this.g(name, () => {
      const n = o.n ?? 24, seg = o.seg ?? 32, pw = o.pw ?? 2, e = 2 / pw;
      const ch = [0, 1, 2, 3, 4].map((k) => rows.map((r) => r[k] ?? (k === 3 ? r[2] : 0)));
      const pos = [], uv = [], idx = [], v = new THREE.Vector3();
      for (let i = 0; i <= n; i++) {
        const t = i / n, y = crs(ch[0], t), rx = Math.max(0, crs(ch[1], t)), rf = Math.max(0, crs(ch[2], t)), rb = Math.max(0, crs(ch[3], t)), zo = crs(ch[4], t);
        for (let j = 0; j <= seg; j++) {
          const a = (j / seg) * TAU, s = Math.sin(a), c = Math.cos(a);
          v.set(Math.sign(s) * Math.abs(s) ** e * rx, y, zo + Math.sign(c) * Math.abs(c) ** e * (c >= 0 ? rf : rb));
          if (o.fn) o.fn(v, t, a > PI ? a - TAU : a);
          pos.push(v.x, v.y, v.z); uv.push(j / seg, t);
        }
      }
      for (let i = 0; i < n; i++) for (let j = 0; j < seg; j++) {
        const a = i * (seg + 1) + j, b2 = a + seg + 1;
        idx.push(a, a + 1, b2, b2, a + 1, b2 + 1);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
      weld(g);
      return paint(g, o.shade);
    });
  }
  // Deformed sphere: f(dir, out) -> surface point. o: ws, hs (segments), shade.
  sculpt(name, f, o = {}) {
    return this.g(name, () => {
      const g = new THREE.SphereGeometry(1, o.ws ?? 32, o.hs ?? 22), p = g.attributes.position, d = new THREE.Vector3(), q = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) { d.fromBufferAttribute(p, i).normalize(); f(d, q); p.setXYZ(i, q.x, q.y, q.z); }
      weld(g);
      return paint(g, o.shade);
    });
  }
  // Thick parametric surface: P(u, v, out) gives the mid surface, the shell has thickness
  // thick * thickFn(u, v) (default lens profile: thin at the v edges). All borders are closed.
  // o: nu, nv, thick, thickFn, shade(u, v, x, y, z) -> k | [r,g,b].
  surf(name, P, o = {}) {
    return this.g(name, () => {
      const nu = o.nu ?? 16, nv = o.nv ?? 8, row = nv + 1, n = (nu + 1) * row;
      const mid = [], q = new THREE.Vector3(), A = new THREE.Vector3(), C = new THREE.Vector3(), N = new THREE.Vector3();
      for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) { P(i / nu, j / nv, q); mid.push(q.clone()); }
      const at = (i, j) => mid[Math.min(nu, Math.max(0, i)) * row + Math.min(nv, Math.max(0, j))];
      const pos = new Float32Array(n * 6), uv = new Float32Array(n * 4), col = new Float32Array(n * 6), idx = [];
      const th = o.thick ?? 0.01, tf = o.thickFn || ((u, v) => Math.sqrt(Math.max(0, Math.sin(PI * v))));
      const lastN = new THREE.Vector3(0, 1, 0);
      for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
        const u = i / nu, v = j / nv, m = at(i, j);
        A.subVectors(at(i + 1, j), at(i - 1, j)); C.subVectors(at(i, j + 1), at(i, j - 1)); N.crossVectors(A, C);
        if (N.lengthSq() < 1e-14) N.copy(lastN); else { N.normalize(); lastN.copy(N); }
        const t = th * tf(u, v), id = i * row + j;
        for (let s = 0; s < 2; s++) {
          const k = (s * n + id) * 3, sg = s ? -1 : 1;
          pos[k] = m.x + N.x * t * sg; pos[k + 1] = m.y + N.y * t * sg; pos[k + 2] = m.z + N.z * t * sg;
          uv[(s * n + id) * 2] = u; uv[(s * n + id) * 2 + 1] = v;
          const c = o.shade ? o.shade(u, v, m.x, m.y, m.z, s) : 1;
          if (typeof c === 'number') { col[k] = col[k + 1] = col[k + 2] = c; } else { col[k] = c[0]; col[k + 1] = c[1]; col[k + 2] = c[2]; }
        }
      }
      const T = (i, j) => i * row + j, Bt = (i, j) => n + i * row + j;
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const a = T(i, j), b2 = T(i + 1, j), c = T(i, j + 1), d = T(i + 1, j + 1);
        idx.push(a, b2, c, c, b2, d);
        idx.push(a + n, c + n, b2 + n, c + n, d + n, b2 + n);
      }
      for (let i = 0; i < nu; i++) {
        idx.push(T(i, 0), Bt(i, 0), T(i + 1, 0), T(i + 1, 0), Bt(i, 0), Bt(i + 1, 0));
        idx.push(T(i, nv), T(i + 1, nv), Bt(i, nv), T(i + 1, nv), Bt(i + 1, nv), Bt(i, nv));
      }
      for (let j = 0; j < nv; j++) {
        idx.push(T(0, j), T(0, j + 1), Bt(0, j), T(0, j + 1), Bt(0, j + 1), Bt(0, j));
        idx.push(T(nu, j), Bt(nu, j), T(nu, j + 1), T(nu, j + 1), Bt(nu, j), Bt(nu, j + 1));
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setIndex(idx); g.computeVertexNormals();
      return g;
    });
  }
  // Curved sheet between a leading edge lead(u) and a trailing edge trail(u) (both -> [x, z]).
  // o.bend(u, v, x, z) -> y (camber, dihedral). Other options as surf().
  sheet(name, lead, trail, o = {}) {
    return this.surf(name, (u, v, out) => {
      const A = lead(u), C = trail(u), x = A[0] + (C[0] - A[0]) * v, z = A[1] + (C[1] - A[1]) * v;
      return out.set(x, o.bend ? o.bend(u, v, x, z) : 0, z);
    }, o);
  }
  // Leaf / petal / feather: grows along +z from the origin, width on x, thin on y.
  // o: cup (edges rise, fraction of the width), curl (tip rises, fraction of the length), peak (where the leaf is widest),
  // wfn(u) width profile 0..1, twist (radians at the tip), thick, shade.
  leaf(name, len, wid, o = {}) {
    const wf = o.wfn || ((u) => Math.sin(PI * Math.pow(u, o.peak ?? 0.62)) ** 0.85);
    return this.surf(name, (u, v, out) => {
      const w = wid * wf(u), s = v * 2 - 1, x = s * w;
      let y = (o.cup ?? 0.25) * wid * s * s + (o.curl ?? 0) * len * u * u;
      const tw = (o.twist ?? 0) * u, cx = Math.cos(tw), sx = Math.sin(tw);
      return out.set(x * cx - y * sx, x * sx + y * cx, u * len);
    }, { nu: o.nu ?? 10, nv: o.nv ?? 5, thick: o.thick ?? wid * 0.08, thickFn: o.thickFn || ((u, v) => Math.sqrt(Math.max(0, Math.sin(PI * v))) * (1 - 0.6 * u)), shade: o.shade });
  }
  // Mark that follows a sculpted surface (face openings, eye cuts). outline: [[yaw, pitch], ...] in radians
  // (yaw 0 / pitch 0 = front +z of the surface centre). surf(dir, out) -> surface point (same fn as sculpt()).
  // o.lift: offset over the surface (fraction of the radius), o.round (soft corners, default true), o.sub (subdivisions).
  facePatch(name, surf, outline, o = {}) {
    return this.g(name, () => {
      const sh = new THREE.Shape();
      if (o.round !== false) roundPath(sh, outline); else outline.forEach((q, i) => (i ? sh.lineTo(q[0], q[1]) : sh.moveTo(q[0], q[1])));
      let g = new THREE.ShapeGeometry(sh, o.cseg ?? 5).toNonIndexed();
      for (let k = 0; k < (o.sub ?? 2); k++) g = subdivide(g);
      const p = g.attributes.position, d = new THREE.Vector3(), q = new THREE.Vector3(), lift = 1 + (o.lift ?? 0.01);
      for (let i = 0; i < p.count; i++) {
        const yaw = p.getX(i), pit = p.getY(i);
        d.set(Math.sin(yaw) * Math.cos(pit), Math.sin(pit), Math.cos(yaw) * Math.cos(pit));
        surf(d, q); q.multiplyScalar(lift); p.setXYZ(i, q.x, q.y, q.z);
      }
      g.computeVertexNormals();
      return g;
    });
  }
  // Closed rounded rim along the same kind of outline (a lip around a face opening).
  faceLip(name, surf, outline, r, o = {}) {
    return this.g(name, () => {
      const sh = roundPath(new THREE.Shape(), outline), d = new THREE.Vector3(), q = new THREE.Vector3(), lift = 1 + (o.lift ?? 0.005);
      const pts = sh.getSpacedPoints(o.n ?? 40).slice(0, -1).map((p2) => {
        d.set(Math.sin(p2.x) * Math.cos(p2.y), Math.sin(p2.y), Math.cos(p2.x) * Math.cos(p2.y));
        return surf(d, q).clone().multiplyScalar(lift);
      });
      return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true), o.seg ?? 64, r, o.rad ?? 6, true);
    });
  }
}

const ROT = (x, y, z) => [x, y, z];
const sm = (a, b, t) => a + (b - a) * Math.min(1, Math.max(0, t));
const ease = (t) => t * t * (3 - 2 * t);

// =============================================================== BUILDERS
// Each builder fills b.body and returns tick(t, a, mv) for pose animation.
const BUILD = {};
const cone = (b, n, r, h, seg = 6) => b.g(n, () => new THREE.ConeGeometry(r, h, seg));

// ---------------------------------------------------------------- DAWN
// Sculpted porcelain + brass figures of a sun garden, ONE saturated enamel accent each.
// Shapes open upward (petal tassets, calyx collars, leaf capes, feather fans). Bodies are lofted
// (broad chest, narrow waist), heads are sculpted with distinct face openings that follow the surface.
// Shared look: 'porcelain' body, 'brass' trim (dark value contrast), 'ink' face openings,
// 'enamel' accent, 'satin' cloth, 'lamp' for very small bright points.
// Neutral cloth tones under the porcelain plates (value blocking: light plate, mid cloth, dark metal, one accent).
const DAWN_CLOTH = { gold: 0xe2c588, sand: 0xc9b597, slate: 0x8a8279 };
const DAWN_ACC = {
  sun_regent: 0xf2761c, dawn_lancer: 0x2d6fd8, lumen_sentry: 0x12a596, crystal_colossus: 0x79cff2,
  starhawk: 0xe2503a, aurora_seraph: 0x38c995, prism_adept: 0x5b55d6, dawn_spirit: 0x24bff2,
};
// Arc of points around the y axis (front = +z), for visors and bands.
const arcPts = (R, a0, a1, y = 0, n = 7) => Array.from({ length: n }, (_, i) => { const a = a0 + (a1 - a0) * i / (n - 1); return [Math.sin(a) * R, y, Math.cos(a) * R]; });
const torus = (b, n, R, r, rs = 12, ts = 48, arc = TAU) => b.g(n, () => new THREE.TorusGeometry(R, r, rs, ts, arc));
const flatTorus = (b, n, R, r) => b.g(n, () => new THREE.TorusGeometry(R, r, 10, 44).rotateX(PI / 2));
// Sculpted head: egg with a narrower chin, a flatter face and an optional brow ridge. fn(dir, out) adds more.
const headFn = (w, h, d, o = {}) => (dir, out) => {
  const x = dir.x, y = dir.y, z = dir.z, ch = o.chin ?? 0.22;
  let sx = w, sz = d;
  if (y < 0) { const k = (-y) ** 1.4; sx *= 1 - ch * k; sz *= 1 - ch * 0.45 * k; }
  if (z > 0) sz *= 1 - (o.flat ?? 0.08) * z * z;
  out.set(x * sx, y * h, z * sz);
  if (o.brow) out.z += o.brow * Math.exp(-(((y - (o.browY ?? 0.22)) / 0.16) ** 2)) * Math.max(0, z) ** 3;
  if (o.fn) o.fn(dir, out);
  return out;
};
// Band around a lofted body: thin ring rows [y, rx, rzF, rzB, zOff] (open ends, hidden inside the body).
const band = (b, name, y, rx, rf, rb, h = 0.012, zo = 0, bulge = 0.008) => b.loft(name, [[y - h, rx, rf, rb, zo], [y, rx + bulge, rf + bulge, rb + bulge, zo], [y + h, rx, rf, rb, zo]], { n: 6, seg: 36 });
// Broad cloth folds on a lofted skirt: n ripples around, strongest at the hem (t = 0), fading by t = top.
const folds = (n, amp, top = 0.5, ph = 0) => (v, t, an) => { const k = Math.max(0, 1 - t / top) ** 1.5, f = 1 + amp * k * Math.sin(an * n + ph); v.x *= f; v.z *= f; };
// Thin crescent outline (closed lid / smile), centre cx, cy (yaw, pitch), half width w, sag h, thickness th.
const crescent = (cx, cy, w, h, th, n = 7) => {
  const lo = [], hi = [];
  for (let i = 0; i <= n; i++) { const s = -1 + 2 * i / n, q = 1 - s * s; lo.push([cx + w * s, cy - h * q - th * Math.sqrt(q)]); hi.push([cx + w * s, cy - h * q + th * 0.25 * Math.sqrt(q)]); }
  return [...lo, ...hi.reverse()];
};
// Almond outline (eye cut) with a tilt (radians) and centre (yaw, pitch).
const almond = (cx, cy, w, h, tilt = 0, n = 6) => {
  const pts = [];
  for (let i = 0; i < n * 2; i++) {
    const a = (i / (n * 2)) * TAU, s = Math.cos(a), up = Math.sin(a) >= 0;
    const x = w * s, y = Math.sin(a) * h * (up ? 1 : 0.7) * (1 - 0.25 * s * s);
    pts.push([cx + x * Math.cos(tilt) - y * Math.sin(tilt), cy + x * Math.sin(tilt) + y * Math.cos(tilt)]);
  }
  return pts;
};
// Mitten hand / gauntlet.
const handFn = (s = 1) => pebbleFn(0.024 * s, 0.032 * s, 0.02 * s, 2.3);
// Shading helpers for vertex colours: warm glaze gradient with a deeper tone near y0 (contact / tuck).
const tuck = (y0, y1, deep = 0.78) => (x, y, z, nx, ny, nz, t) => { const g = glazeShade(x, y, z, nx, ny, nz, t), k = deep + (1 - deep) * ease(Math.min(1, Math.max(0, (y - y0) / (y1 - y0)))); return [g[0] * k, g[1] * k, g[2] * k * 0.98]; };
// Two-arm helper: shoulder -> elbow -> hand (capsules) with a fixed elbow bend outward / back.
function dawnArm(b, parent, matU, matF, r0, r1, side) {
  const up = b.capsule(parent, matU, [0, 0, 0], [0, -0.1, 0], r0, r0 * 0.9);
  const fo = b.capsule(parent, matF, [0, -0.1, 0], [0, -0.2, 0.05], r1, r1 * 0.85);
  const E = [0, 0, 0];
  return (S, H, out = 0.03, back = 0.035) => {
    E[0] = (S[0] + H[0]) / 2 + side * out; E[1] = (S[1] + H[1]) / 2 - 0.01; E[2] = (S[2] + H[2]) / 2 - back;
    up.setEnds(S, E); fo.setEnds(E, H);
  };
}

BUILD.sun_regent = (b) => {
  const body = b.body;
  const por = b.mat('porcelain'), brass = b.mat('brass'), sun = b.mat('enamel', DAWN_ACC.sun_regent, { ei: 0.14 }), ink = b.mat('ink');
  const gilt = b.mat('brass', 0xe6bb62, { rough: 0.5, metal: 0.55 }), cloth = b.mat('satin', DAWN_CLOTH.gold);
  const core = new THREE.Group(); body.add(core);
  // gown: narrow waist, broad shoulders, five petal points at the hem
  const fo = folds(7, 0.05, 0.45, 0.4), hem = (v, t, a) => { fo(v, t, a); const k = Math.max(0, 1 - t / 0.22); v.y -= 0.03 * k * k * (0.5 + 0.5 * Math.cos(a * 7 + 0.4 - PI / 2)); };
  b.add(core, b.loft('gown', [[0.04, 0.2, 0.2, 0.19], [0.1, 0.19, 0.19, 0.18], [0.2, 0.155, 0.15, 0.145], [0.32, 0.115, 0.1, 0.1], [0.42, 0.092, 0.078, 0.072, 0.006], [0.5, 0.112, 0.088, 0.078, 0.014], [0.58, 0.15, 0.098, 0.085, 0.012], [0.635, 0.16, 0.095, 0.088, 0.006], [0.67, 0.11, 0.066, 0.066], [0.685, 0.045, 0.04, 0.04], [0.69, 0, 0, 0]], { fn: hem, shade: tuck(0.0, 0.35, 0.8) }), cloth);
  // outer petal skirt (five overlapping petals opening downward from the waist)
  const petal = b.leaf('rSkirt', 0.32, 0.12, { cup: -0.5, curl: 0.16, peak: 0.5, wfn: (u) => Math.sin(PI * Math.pow(u, 0.62)) ** 0.6, shade: (u) => 1 - 0.12 * u });
  for (let i = 0; i < 5; i++) {
    const g = new THREE.Group(); g.rotation.y = (i / 5) * TAU; core.add(g);
    b.add(g, petal, por, [0, 0.46, 0.085], 1, [PI / 2 - 0.32, 0, 0]);
  }
  b.add(core, band(b, 'belt', 0.43, 0.094, 0.08, 0.074, 0.012, 0.006), brass);
  // calyx collar: brass petals rising behind the shoulders
  const cal = b.leaf('calyx', 0.17, 0.055, { cup: 0.4, curl: -0.15, peak: 0.5 });
  for (let i = 0; i < 5; i++) {
    const a = PI + (i - 2) * 0.55, g = new THREE.Group(); g.rotation.y = a; core.add(g);
    b.add(g, cal, brass, [0, 0.63, 0.06], i === 2 ? 1.1 : 0.9, [-PI / 2 + 0.55, 0, 0]);
  }
  // head: calm porcelain face with closed crescent eyes, brass circlet with petal points
  const head = new THREE.Group(); head.position.set(0, 0.79, 0.015); core.add(head);
  b.add(core, b.tube('neck', [[0, 0.66, 0.01], [0, 0.7, 0.012], [0, 0.75, 0.015]], 0.03, 0.026, { capA: 0, capB: 0, rad: 12, seg: 4 }), por);
  const HF = headFn(0.078, 0.098, 0.084, { chin: 0.32 });
  b.add(head, b.sculpt('head', HF, { ws: 28, hs: 20 }), por);
  for (const s of [-1, 1]) b.add(head, b.facePatch('lid' + s, HF, crescent(s * 0.34, -0.02, 0.17, 0.05, 0.04)), ink);
  b.add(head, b.facePatch('mark', HF, almond(0, 0.36, 0.06, 0.08, 0, 5)), sun);
  b.add(head, band(b, 'circlet', 0.045, 0.076, 0.07, 0.083, 0.009, 0.0, 0.006), brass);
  const crownP = b.leaf('crownP', 0.075, 0.026, { cup: 0.25, peak: 0.45 });
  for (let i = 0; i < 5; i++) {
    const a = (i - 2) * 0.48, g = new THREE.Group(); g.rotation.y = a; head.add(g);
    b.add(g, crownP, brass, [0, 0.05, 0.07], i === 2 ? 1.25 : 1 - Math.abs(i - 2) * 0.12, [-PI / 2 + 0.25, 0, 0]);
  }
  // sunburst halo behind the head (gap around the head): ten broad petal rays + orange disc
  const halo = new THREE.Group(); halo.position.set(0, 0.84, -0.2); halo.rotation.x = -0.22; core.add(halo);
  const rays = [];
  for (let i = 0; i < 20; i++) { const a = (i / 20) * TAU, R = i % 2 ? 0.2 : 0.31; rays.push([Math.cos(a) * R, Math.sin(a) * R]); }
  const burst = b.add(halo, b.slab('burst', (sh) => roundPath(sh, rays), 0.018, 0.009, { fn: (v) => { v.z -= 0.25 * (v.x * v.x + v.y * v.y); } }), gilt);
  b.add(halo, b.slab('disc', (sh) => sh.absarc(0, 0, 0.125, 0, TAU, false), 0.02, 0.01, { cseg: 24, fn: (v) => { v.z += 0.6 * (0.016 - (v.x * v.x + v.y * v.y)); } }), sun, [0, 0, 0.012]);
  // bell sleeves and hands around the sun orb
  const arms = [], hands = [];
  for (const s of [-1, 1]) {
    const g = new THREE.Group(); g.position.set(s * 0.14, 0.62, -0.005); core.add(g); arms.push(g);
    b.add(g, b.tube('sleeve' + s, [[0, 0, 0], [s * 0.035, -0.08, 0.03], [s * 0.0, -0.16, 0.1], [-s * 0.045, -0.18, 0.16]], (t) => 0.036 + 0.04 * t * t, 0, { capA: 0.12, capB: 0.04, seg: 18 }), cloth);
    hands.push(b.add(g, b.sculpt('hand', handFn(1.05)), por, [-s * 0.07, -0.18, 0.21], 1, [0.3, 0, s * 0.5]));
  }
  const orb = new THREE.Group(); orb.position.set(0, 0.46, 0.25); core.add(orb);
  const ob = b.ball(orb, sun, [0, 0, 0], 0.07);
  const ring = b.add(orb, torus(b, 'crescent', 0.096, 0.008, 8, 40, 3.6), brass, [0, 0, 0], 1, [0.5, 0.2, 0.9]);
  return (t, a, mv) => {
    const th = ease(a);
    burst.rotation.z = t * 0.12 + th * 0.8;
    halo.position.y = 0.84 + Math.sin(t * 1.1) * 0.008 + th * 0.03;
    ob.scale.setScalar(0.07 * (1 + th * 0.5 + Math.sin(t * 2.6) * 0.025));
    orb.position.set(0, 0.46 + Math.sin(t * 1.9) * 0.012 + th * 0.12, 0.25 + th * 0.16);
    ring.rotation.z = 0.9 + Math.sin(t * 0.8) * 0.25 + th * 1.2;
    arms[0].rotation.x = -th * 0.7 + Math.sin(t * 1.7) * 0.04; arms[1].rotation.x = -th * 0.7 + Math.sin(t * 1.7 + 1.3) * 0.04;
    head.rotation.x = -th * 0.15 + Math.sin(t * 0.9) * 0.03; head.rotation.z = Math.sin(t * 0.6) * 0.04;
    core.rotation.x = 0.06 * mv;
  };
};

BUILD.dawn_lancer = (b) => {
  const body = b.body;
  const por = b.mat('porcelain'), brass = b.mat('brass'), blue = b.mat('enamel', DAWN_ACC.dawn_lancer), ink = b.mat('ink');
  const cloth = b.mat('satin', DAWN_CLOTH.slate);
  const hipY = 0.3;
  // legs: porcelain greaves, brass knee cops and sabatons
  const legs = [];
  const shin = b.loft('shin', [[-0.27, 0.026, 0.03], [-0.22, 0.03, 0.036], [-0.15, 0.036, 0.044, 0.038], [-0.09, 0.033, 0.038], [-0.04, 0.04, 0.044], [0.02, 0.048, 0.05], [0.04, 0.03, 0.03], [0.05, 0, 0]], { seg: 16, n: 14, shade: tuck(-0.28, -0.1, 0.8) });
  for (const s of [-1, 1]) {
    const l = new THREE.Group(); l.position.set(s * 0.066, hipY, 0); body.add(l); legs.push(l);
    b.add(l, shin, cloth);
    b.add(l, b.sculpt('greave', pebbleFn(0.03, 0.07, 0.022, 2.4), { ws: 14, hs: 10 }), por, [0, -0.19, 0.026]);
    b.add(l, b.sculpt('sabaton', pebbleFn(0.036, 0.024, 0.066, 2.6), { ws: 16, hs: 10 }), brass, [0, -0.278, 0.022]);
    b.add(l, b.sculpt('knee', pebbleFn(0.03, 0.026, 0.018, 2.4), { ws: 12, hs: 8 }), brass, [0, -0.11, 0.036]);
  }
  // cuirass: broad chest, narrow waist, central ridge
  const torso = new THREE.Group(); torso.position.y = hipY; body.add(torso);
  const ridge = (v, t, an) => { v.z += 0.012 * Math.exp(-((an / 0.22) ** 2)) * Math.sin(PI * Math.min(1, t * 1.2)) * (Math.abs(an) < 1.5 ? 1 : 0); };
  b.add(torso, b.loft('cuirass', [[-0.03, 0.084, 0.068, 0.064], [0.04, 0.088, 0.07, 0.064], [0.12, 0.105, 0.085, 0.07, 0.006], [0.2, 0.13, 0.1, 0.075, 0.014], [0.27, 0.145, 0.1, 0.078, 0.014], [0.32, 0.13, 0.085, 0.075, 0.006], [0.355, 0.07, 0.055, 0.055], [0.37, 0, 0, 0]], { pw: 2.4, fn: ridge, shade: tuck(-0.03, 0.12, 0.84) }), por);
  b.add(torso, band(b, 'belt', 0.035, 0.09, 0.072, 0.066, 0.013, 0), brass);
  b.add(torso, band(b, 'gorget', 0.35, 0.05, 0.048, 0.048, 0.016, 0, 0.01), brass);
  // petal tassets (front, left, right)
  const tas = b.leaf('tasset', 0.15, 0.056, { cup: -0.35, curl: 0.12, peak: 0.42 });
  for (const [an, sc] of [[0, 1], [-1.0, 0.92], [1.0, 0.92]]) {
    const g = new THREE.Group(); g.rotation.y = an; torso.add(g);
    b.add(g, tas, brass, [0, 0.03, 0.074], sc, [PI / 2 - 0.1, 0, 0]);
  }
  // flat shoulder shells: porcelain shell + brass lame
  for (const s of [-1, 1]) {
    b.add(torso, b.sculpt('pauld', pebbleFn(0.072, 0.034, 0.078, 2.2, (d, o) => { o.y += 0.012 * (1 - d.x * d.x); }), { ws: 20, hs: 12 }), por, [s * 0.15, 0.31, -0.004], 1, [0, 0, -s * 0.42]);
    b.add(torso, b.sculpt('lame', pebbleFn(0.06, 0.02, 0.066, 2.2), { ws: 16, hs: 10 }), brass, [s * 0.175, 0.265, -0.004], 1, [0, 0, -s * 0.75]);
  }
  // helmet: sculpted armet with a crest ridge and a recessed T-slot
  const head = new THREE.Group(); head.position.set(0, 0.76, 0.0); body.add(head);
  const HF = headFn(0.096, 0.112, 0.11, { chin: 0.18, flat: 0.02, fn: (d, o) => { o.y += 0.016 * Math.exp(-((d.x / 0.2) ** 2)) * Math.max(0, d.y) ** 2; o.z += 0.02 * Math.max(0, d.z) ** 4 * (d.y < 0.3 ? 1 : 0.4); } });
  b.add(head, b.sculpt('helm', HF, { ws: 30, hs: 20, shade: tuck(-0.11, 0.0, 0.86) }), por);
  b.add(head, b.facePatch('tslot', HF, [[-0.62, 0.13], [0.62, 0.13], [0.62, 0.035], [0.1, 0.035], [0.075, -0.42], [-0.075, -0.42], [-0.1, 0.035], [-0.62, 0.035]], { lift: 0.008 }), ink);
  b.add(head, b.tube('crest', [[0, 0.03, 0.115], [0, 0.11, 0.07], [0, 0.135, -0.02], [0, 0.11, -0.1], [0, 0.05, -0.12]], 0.01, 0.008, { capA: 0.1, capB: 0.1, seg: 18, rad: 8 }), brass);
  b.add(head, band(b, 'hrim', -0.085, 0.086, 0.094, 0.094, 0.01, 0.0, 0.006), brass);
  const plume = b.add(head, b.tube('plume', [[0, 0.12, 0.04], [0, 0.17, -0.02], [0, 0.17, -0.1], [0, 0.11, -0.19], [0, 0.02, -0.24]], (t) => 0.016 + 0.03 * Math.sin(Math.min(1, t * 1.1) * PI) ** 0.7, 0, { capA: 0.12, capB: 0.12, flat: 0.45, seg: 22 }), blue);
  // kite shield with a central ridge and a gentle curve
  const shield = new THREE.Group(); shield.position.set(-0.23, 0.43, 0.1); shield.rotation.set(0.08, -0.5, 0.05); body.add(shield);
  const kite = (k) => (sh) => { sh.moveTo(-0.12 * k, 0.12 * k); sh.quadraticCurveTo(0, 0.165 * k, 0.12 * k, 0.12 * k); sh.quadraticCurveTo(0.135 * k, -0.06 * k, 0, -0.2 * k); sh.quadraticCurveTo(-0.135 * k, -0.06 * k, -0.12 * k, 0.12 * k); };
  const bend = (v) => { v.z += 0.016 * Math.max(0, 1 - Math.abs(v.x) / 0.11) - 0.9 * v.x * v.x; };
  b.add(shield, b.slab('kite', kite(1), 0.02, 0.01, { cseg: 10, fn: bend }), brass);
  b.add(shield, b.slab('kiteIn', kite(0.82), 0.012, 0.008, { cseg: 10, fn: bend }), blue, [0, 0.004, 0.016]);
  const star = [];
  for (let i = 0; i < 16; i++) { const a = (i / 16) * TAU, R = i % 2 ? 0.02 : 0.04; star.push([Math.cos(a) * R, Math.sin(a) * R]); }
  b.add(shield, b.slab('sunmark', (sh) => roundPath(sh, star), 0.008, 0.006), brass, [0, 0.01, 0.036]);
  // lance (right): grip is the group origin; leaf blade and a small blue pennon
  const spear = new THREE.Group(); spear.position.set(0.2, 0.4, 0.1); body.add(spear);
  b.add(spear, b.g('shaft', () => new THREE.CylinderGeometry(0.011, 0.014, 0.94, 10)), brass, [0, 0.2, 0]);
  b.ball(spear, brass, [0, -0.27, 0], 0.02);
  b.add(spear, b.sculpt('guard', pebbleFn(0.03, 0.014, 0.03, 2.2), { ws: 12, hs: 8 }), brass, [0, 0.66, 0]);
  b.add(spear, b.leaf('blade', 0.22, 0.042, { cup: 0, peak: 0.35, thick: 0.01 }), por, [0, 0.66, 0], 1, [-PI / 2, 0, 0]);
  const pennon = new THREE.Group(); pennon.position.set(0, 0.6, 0); spear.add(pennon);
  b.add(pennon, b.surf('pennon', (u, v, o) => o.set(u * 0.15, (v - 0.5) * 0.07 * (1 - 0.55 * u) - 0.02 * u + (u > 0.8 ? 0 : 0), 0.012 * Math.sin(u * 5)), { nu: 10, nv: 3, thick: 0.003, thickFn: () => 1 }), blue);
  const handR = b.add(body, b.sculpt('gaunt', handFn(1.15), { ws: 14, hs: 10 }), brass, [0.2, 0.4, 0.1]);
  const handL = b.add(body, b.sculpt('gaunt', handFn(1.15), { ws: 14, hs: 10 }), brass, [-0.2, 0.43, 0.08]);
  const armR = dawnArm(b, body, cloth, brass, 0.028, 0.03, 1), armL = dawnArm(b, body, cloth, brass, 0.028, 0.03, -1);
  armL([-0.15, 0.6, 0], [-0.2, 0.43, 0.08]);
  return (t, a, mv) => {
    legs[0].rotation.x = Math.sin(t * 11) * 0.65 * mv; legs[1].rotation.x = -Math.sin(t * 11) * 0.65 * mv;
    const th = ease(a);
    spear.rotation.x = 0.35 + th * 1.15 + Math.sin(t * 1.8) * 0.02;
    spear.position.set(0.2 - th * 0.05, 0.4 + th * 0.03, 0.1 + th * 0.22);
    handR.position.copy(spear.position);
    armR([0.15, 0.6, 0], [spear.position.x, spear.position.y + 0.01, spear.position.z]);
    torso.rotation.x = 0.1 * mv + th * 0.16; torso.rotation.y = -th * 0.18; head.rotation.x = -0.06 * th + 0.05 * mv;
    plume.rotation.x = Math.sin(t * 2.7) * 0.04 + mv * 0.15;
    pennon.rotation.y = Math.sin(t * 3.1) * 0.35 - 0.2 - mv * 0.5;
    shield.position.y = 0.43 + Math.sin(t * 2.1) * 0.006;
  };
};

BUILD.lumen_sentry = (b) => {
  const body = b.body;
  const por = b.mat('porcelain'), brass = b.mat('brass'), teal = b.mat('satin', DAWN_ACC.lumen_sentry), ink = b.mat('ink');
  const eye = b.mat('lamp', 0x9ffff0, { ei: 1.3 }), leg = b.mat('satin', 0x5a4a43), coat = b.mat('satin', DAWN_CLOTH.sand);
  const legs = [];
  const shin = b.loft('shin', [[-0.26, 0.022, 0.026], [-0.18, 0.028, 0.034], [-0.1, 0.026, 0.03], [-0.02, 0.034, 0.036], [0.03, 0.02, 0.02], [0.04, 0, 0]], { seg: 14, n: 12 });
  for (const s of [-1, 1]) {
    const l = new THREE.Group(); l.position.set(s * 0.056, 0.28, 0); body.add(l); legs.push(l);
    b.add(l, shin, leg);
    b.add(l, b.sculpt('boot', pebbleFn(0.032, 0.03, 0.058, 2.5, (d, o) => { o.y += 0.02 * Math.max(0, d.y); }), { ws: 14, hs: 10 }), brass, [0, -0.255, 0.016]);
  }
  // long coat with a front split, brass belt
  const torso = new THREE.Group(); torso.position.y = 0.0; body.add(torso);
  const fo = folds(5, 0.05, 0.5, 1.0), split = (v, t, an) => { fo(v, t, an); const k = Math.max(0, 1 - t / 0.42); v.z -= 0.03 * Math.exp(-((an / 0.14) ** 2)) * k; v.y += 0.05 * Math.exp(-((an / 0.3) ** 2)) * k * k; };
  b.add(torso, b.loft('coat', [[0.13, 0.12, 0.11, 0.125], [0.22, 0.108, 0.094, 0.108], [0.3, 0.094, 0.078, 0.086], [0.37, 0.088, 0.07, 0.072, 0.004], [0.45, 0.105, 0.082, 0.074, 0.01], [0.53, 0.118, 0.084, 0.074, 0.008], [0.58, 0.09, 0.064, 0.064], [0.6, 0.04, 0.038, 0.038], [0.605, 0, 0, 0]], { fn: split, shade: tuck(0.1, 0.3, 0.82) }), coat);
  b.add(torso, band(b, 'belt', 0.37, 0.088, 0.07, 0.072, 0.012, 0.004), brass);
  // asymmetric leaf cape over the left shoulder, a smaller leaf on the right breast, narrow scarf
  // capelet: wraps from the right breast over the left shoulder to the back, ends in a long leaf point
  const cape = b.add(torso, b.surf('cape', (u, v, o) => {
    const a = 0.55 - 3.3 * u, len = 0.42 + 0.58 * Math.exp(-(((u - 0.62) / 0.2) ** 2)), d = v * len * 0.24;
    const sh = Math.exp(-(((a + 1.4) / 0.7) ** 2)) * 0.02;
    return o.set(Math.sin(a) * (0.072 + 0.62 * d + sh), 0.605 - d - 0.015 * Math.sin(u * PI), Math.cos(a) * (0.058 + 0.42 * d) + 0.004);
  }, { nu: 26, nv: 7, thick: 0.007, thickFn: () => 1, shade: (u, v, x, y, z, s) => (s ? 0.62 : 1 - 0.14 * v) }), teal);
  const scarf = b.add(torso, b.tube('scarf', [[0.0, 0.6, -0.05], [0.02, 0.54, -0.11], [-0.01, 0.44, -0.14], [0.02, 0.32, -0.15]], 0.024, 0.014, { capA: 0, capB: 0.15, flat: 0.4 }), teal);
  // quiver on the back
  const quiver = new THREE.Group(); quiver.position.set(0.07, 0.46, -0.11); quiver.rotation.set(-0.25, 0, -0.35); torso.add(quiver);
  b.add(quiver, b.latheS('quiver', [[0, -0.12], [0.034, -0.118], [0.04, 0.0], [0.036, 0.11], [0, 0.11]], 14, 14), brass);
  for (let i = 0; i < 3; i++) b.add(quiver, b.leaf('fletch', 0.07, 0.02, { cup: 0.1 }), teal, [(i - 1) * 0.02, 0.1, (i % 2) * 0.01], 1, [-PI / 2, i * 0.7, 0]);
  // deep hood: the front of the shell is pushed in, the recess is painted dark; a small face sits inside
  const head = new THREE.Group(); head.position.set(0, 0.68, 0.0); body.add(head);
  const AX = new THREE.Vector3(0, -0.12, 1).normalize();
  const open = (d) => { const c = d.dot(AX); return ease(Math.min(1, Math.max(0, (c - 0.6) / 0.32))); };
  const hoodF = (d, o) => {
    const k = 1 - 0.62 * open(d), back = Math.max(0, d.dot(new THREE.Vector3(0, 0.45, -0.89))) ** 5;
    o.set(d.x * 0.118 * k, d.y * 0.13 * k, d.z * 0.124 * k);
    o.y += 0.035 * back; o.z -= 0.085 * back;
    if (d.y < -0.2) o.y -= 0.03 * (-d.y - 0.2);
    return o;
  };
  const _d = new THREE.Vector3();
  b.add(head, b.sculpt('hood', hoodF, { ws: 34, hs: 24, shade: (x, y, z) => { _d.set(x / 0.118, y / 0.13, z / 0.124).normalize(); const k = 1 - 0.8 * open(_d) ** 0.6; return [0.97 * k + 0.06, 0.94 * k + 0.05, 0.9 * k + 0.06]; } }), por);
  const FF = headFn(0.056, 0.07, 0.05, { chin: 0.35 });
  b.add(head, b.sculpt('face', FF, { ws: 20, hs: 14, shade: (x, y) => { const k = 0.2 + 0.42 * ease(Math.min(1, Math.max(0, (0.0 - y) / 0.08))); return [k, k * 0.95, k * 0.92]; } }), por, [0, -0.028, 0.0]);
  for (const s of [-1, 1]) b.ball(head, eye, [s * 0.023, -0.016, 0.048], [0.012, 0.0075, 0.006], [0, 0, s * 0.25]);
  // recurve bow (left hand), turned so the curve shows from the board camera; flat limbs
  const bow = new THREE.Group(); bow.position.set(-0.17, 0.44, 0.16); bow.rotation.set(0, -0.75, 0.3); bow.scale.setScalar(1.15); body.add(bow);
  const BP = [[0, -0.39, 0.035], [0, -0.36, 0.008], [0, -0.32, 0.0], [0, -0.25, 0.04], [0, -0.13, 0.072], [0, 0, 0.068], [0, 0.13, 0.072], [0, 0.25, 0.04], [0, 0.32, 0.0], [0, 0.36, 0.008], [0, 0.39, 0.035]];
  b.add(bow, b.tube('bow', BP, (t) => 0.008 + 0.011 * (1 - Math.abs(2 * t - 1)), 0, { capA: 0.03, capB: 0.03, seg: 44, rad: 10, flatN: 0.5 }), brass);
  b.capsule(bow, teal, [0, -0.04, 0.07], [0, 0.04, 0.07], 0.017);
  const stringA = b.limb(bow, ink, [0, 0.36, 0.008], [0, 0, 0.0], 0.0035), stringB = b.limb(bow, ink, [0, -0.36, 0.008], [0, 0, 0.0], 0.0035);
  const arrow = new THREE.Group(); bow.add(arrow);
  b.add(arrow, b.g('arrowL', () => new THREE.CylinderGeometry(0.005, 0.005, 0.46, 8).rotateX(PI / 2)), brass, [0, 0, 0.2]);
  b.add(arrow, b.leaf('arrowH', 0.06, 0.018, { cup: 0, thick: 0.006 }), por, [0, 0, 0.42]);
  b.add(arrow, b.leaf('afl', 0.06, 0.014, { cup: 0 }), teal, [0, 0, 0.0], 1, [0, 0, PI / 2]);
  const handL = b.add(body, b.sculpt('hand', handFn(1), { ws: 14, hs: 10 }), por, [-0.17, 0.44, 0.16]);
  const handR = b.add(body, b.sculpt('hand', handFn(1), { ws: 14, hs: 10 }), por, [-0.05, 0.46, 0.12]);
  const armL = dawnArm(b, body, por, por, 0.026, 0.024, -1), armR = dawnArm(b, body, por, por, 0.026, 0.024, 1), _v = new THREE.Vector3();
  armL([-0.1, 0.55, 0], [-0.17, 0.44, 0.16], 0.02, 0.0);
  return (t, a, mv) => {
    legs[0].rotation.x = Math.sin(t * 12) * 0.8 * mv; legs[1].rotation.x = -Math.sin(t * 12) * 0.8 * mv;
    const pull = ease(a), nz = -pull * 0.24;
    stringA.setEnds([0, 0.36, 0.008], [0, 0, nz]); stringB.setEnds([0, -0.36, 0.008], [0, 0, nz]);
    arrow.visible = pull > 0.05; arrow.position.z = nz;
    bow.position.y = 0.44 + Math.sin(t * 2) * 0.006;
    bow.updateMatrix(); _v.set(0, 0, nz).applyMatrix4(bow.matrix);
    armR([0.1, 0.55, 0], [_v.x, _v.y, _v.z], 0.02, 0.03); handR.position.copy(_v);
    torso.rotation.x = 0.08 * mv; scarf.rotation.x = mv * 0.35 + Math.sin(t * 3.3) * 0.05; cape.rotation.x = -mv * 0.06 + Math.sin(t * 2.2) * 0.012;
    head.rotation.y = -pull * 0.25 + Math.sin(t * 0.7) * 0.08;
  };
};

BUILD.crystal_colossus = (b) => {
  const body = b.body;
  const por = b.mat('porcelain'), brass = b.mat('brass'), ice = b.mat('gem', DAWN_ACC.crystal_colossus, { ei: 0.1 }), ink = b.mat('ink');
  const eye = b.mat('lamp', 0xc8f4ff, { ei: 1.4 });
  // short pillar legs and broad feet
  const legs = [];
  const legG = b.loft('leg', [[-0.22, 0.07, 0.075], [-0.15, 0.08, 0.085], [-0.06, 0.075, 0.08], [0.02, 0.09, 0.09], [0.06, 0.06, 0.06], [0.07, 0, 0]], { seg: 20, n: 12, pw: 2.6, shade: tuck(-0.24, -0.08, 0.8) });
  for (const s of [-1, 1]) {
    const l = new THREE.Group(); l.position.set(s * 0.15, 0.3, 0); body.add(l); legs.push(l);
    b.add(l, legG, por);
    b.add(l, b.sculpt('foot', pebbleFn(0.1, 0.05, 0.12, 2.8, (d, o) => { if (d.y < 0) o.y *= 0.5; }), { ws: 20, hs: 12 }), brass, [0, -0.25, 0.03]);
    b.add(l, band(b, 'knee', -0.1, 0.078, 0.084, 0.08, 0.014, 0, 0.008), brass);
  }
  // massive torso: flat chest front, broad shoulders, head sunk forward under them
  const torso = new THREE.Group(); torso.position.y = 0.34; body.add(torso);
  b.add(torso, b.loft('chest', [[-0.04, 0.17, 0.12, 0.12], [0.06, 0.2, 0.15, 0.14, 0.01], [0.18, 0.27, 0.18, 0.15, 0.03], [0.3, 0.33, 0.2, 0.16, 0.04], [0.4, 0.33, 0.17, 0.16, 0.02], [0.46, 0.25, 0.1, 0.14, -0.02], [0.49, 0.12, 0.05, 0.08, -0.03], [0.5, 0, 0, 0, -0.03]], { pw: 3, seg: 36, shade: tuck(-0.04, 0.2, 0.78) }), por);
  b.add(torso, band(b, 'belt', 0.02, 0.19, 0.142, 0.132, 0.022, 0.008, 0.012), brass);
  b.add(torso, torus(b, 'coreRing', 0.07, 0.016, 10, 36), brass, [0, 0.27, 0.235]);
  const coreG = b.add(torso, b.g('coreGem', () => new THREE.OctahedronGeometry(0.06, 0)), ice, [0, 0.27, 0.24], [1, 1.25, 0.6]);
  // shoulder shells (merged pauldrons)
  for (const s of [-1, 1]) b.add(torso, b.sculpt('shell', pebbleFn(0.17, 0.11, 0.17, 3, (d, o) => { if (d.y < 0) o.y *= 0.55; o.x += 0.02 * d.y; }), { ws: 26, hs: 16 }), por, [s * 0.32, 0.4, -0.01], 1, [0, 0, -s * 0.25]);
  // five crystals with a clear height hierarchy, rooted behind the shoulders (head stays clear)
  const spires = [];
  for (const [n, r, h, x, y, z, rx, rz] of [['cBig', 0.085, 0.56, -0.2, 0.42, -0.13, -0.5, 0.3], ['cMid', 0.068, 0.4, 0.24, 0.42, -0.12, -0.55, -0.4], ['cSm1', 0.05, 0.26, -0.4, 0.46, -0.06, -0.2, 0.75], ['cSm2', 0.045, 0.22, 0.4, 0.46, -0.08, -0.25, -0.8], ['cRoot', 0.055, 0.3, 0.02, 0.34, -0.17, -0.95, -0.1]]) {
    spires.push(b.add(torso, b.crystal(n, r, h), ice, [x, y, z], 1, [rx, 0, rz]));
  }
  // head: small, forward, heavy recessed brow and two eyes in the shadow
  const head = new THREE.Group(); head.position.set(0, 0.45, 0.2); torso.add(head);
  const HF = headFn(0.1, 0.085, 0.095, { chin: 0.1, flat: 0.25 });
  b.add(head, b.sculpt('head', HF, { ws: 24, hs: 16 }), por);
  b.add(head, b.facePatch('shade', HF, [[-0.62, 0.12], [0.62, 0.12], [0.5, -0.2], [0, -0.3], [-0.5, -0.2]], { lift: 0.006 }), ink);
  b.add(head, b.sculpt('brow', pebbleFn(0.115, 0.03, 0.06, 2.8, (d, o) => { o.y -= 0.02 * d.x * d.x; }), { ws: 20, hs: 10 }), por, [0, 0.03, 0.045], 1, [0.25, 0, 0]);
  for (const s of [-1, 1]) b.ball(head, eye, [s * 0.04, -0.012, 0.088], [0.016, 0.01, 0.008]);
  // arms: thick upper arm, forearm widening to big fists with a knuckle plane and crystal studs
  const arms = [];
  for (const s of [-1, 1]) {
    const arm = new THREE.Group(); arm.position.set(s * 0.38, 0.34, 0.0); torso.add(arm); arms.push(arm);
    b.capsule(arm, por, [0, 0, 0], [s * 0.03, -0.17, 0.02], 0.075, 0.07);
    b.add(arm, b.loft('fore', [[-0.15, 0.09, 0.095], [-0.06, 0.085, 0.09], [0.0, 0.07, 0.07], [0.02, 0.0, 0.0]], { n: 10, seg: 20, pw: 2.6 }), brass, [s * 0.04, -0.18, 0.03], 1, [0, 0, 0]);
    b.add(arm, b.sculpt('fist', pebbleFn(0.12, 0.1, 0.12, 3.4, (d, o) => { if (d.z > 0) o.z *= 0.9; }), { ws: 24, hs: 16 }), por, [s * 0.05, -0.4, 0.05]);
    for (let k = -1; k <= 1; k += 2) b.add(arm, b.crystal('knk', 0.028, 0.11), ice, [s * 0.05 + k * 0.045, -0.4, 0.15], 1, [PI / 2 - 0.25, 0, 0]);
  }
  return (t, a, mv) => {
    legs[0].rotation.x = Math.sin(t * 6) * 0.42 * mv; legs[1].rotation.x = -Math.sin(t * 6) * 0.42 * mv;
    torso.position.y = 0.34 + Math.abs(Math.sin(t * 6)) * 0.03 * mv + Math.sin(t * 1.6) * 0.004;
    torso.rotation.z = Math.sin(t * 6) * 0.04 * mv;
    const th = ease(a);
    coreG.rotation.y = t * 0.7; coreG.scale.set(1 + th * 0.5, 1.25 + th * 0.6, 0.6 + th * 0.4);
    // alternating weighted blows: the right fist leads, the left follows
    arms[1].rotation.x = -th * 1.4 + Math.sin(t * 1.6) * 0.03 + Math.sin(t * 6) * 0.3 * mv;
    arms[0].rotation.x = -ease(Math.max(0, a * 1.4 - 0.4)) * 0.9 - Math.sin(t * 1.6) * 0.03 - Math.sin(t * 6) * 0.3 * mv;
    torso.rotation.x = th * 0.14; torso.rotation.y = -th * 0.2;
    head.rotation.y = Math.sin(t * 0.5) * 0.12;
    spires.forEach((m, i) => { m.scale.setScalar(1 + th * 0.12 * (i % 2 ? 1 : -0.5)); });
  };
};

BUILD.starhawk = (b) => {
  const body = b.body;
  const por = b.mat('porcelain'), brass = b.mat('brass'), ink = b.mat('ink');
  const coralC = new THREE.Color(DAWN_ACC.starhawk), eyeM = b.mat('lamp', 0xffe2b0, { ei: 0.9 });
  // coral painted into the glaze at the feather tips (soft gradient, no separate patches)
  const tip = (k, base = 1) => { const c = new THREE.Color(base, base, base).lerp(coralC, k); return [c.r * 1.15, c.g * 1.1, c.b * 1.1]; };
  const fus = new THREE.Group(); body.add(fus);
  // bigger, deeper body: puffed chest, tapering to the tail (loft "up" is forward)
  b.add(fus, b.loft('hawkBody', [[-0.3, 0.035, 0.03, 0.025], [-0.2, 0.09, 0.08, 0.06], [-0.05, 0.135, 0.13, 0.095, -0.01], [0.08, 0.14, 0.14, 0.1, -0.02], [0.18, 0.11, 0.1, 0.085, -0.01], [0.26, 0.07, 0.065, 0.06], [0.3, 0, 0, 0]], { seg: 28, shade: (x, y, z, nx, ny, nz, t) => { const k = 0.86 + 0.14 * ease(Math.min(1, Math.max(0, -z / 0.1 * 0.5 + 0.5))); return [k, k * 0.98, k * 0.95]; } }), por, [0, 0, 0], 1, [PI / 2, 0, 0]);
  // head: brow ridge, hooked brass beak, eyes under the brow
  const head = new THREE.Group(); head.position.set(0, 0.07, 0.29); fus.add(head);
  const HF = headFn(0.075, 0.07, 0.085, { chin: 0.2, flat: -0.1, brow: 0.0 });
  b.add(head, b.sculpt('head', HF, { ws: 24, hs: 16 }), por);
  for (const s of [-1, 1]) {
    b.add(head, b.sculpt('brow', pebbleFn(0.05, 0.016, 0.03, 2.4), { ws: 14, hs: 8 }), por, [s * 0.04, 0.035, 0.05], 1, [0.2, s * 0.45, -s * 0.3]);
    b.add(head, b.facePatch('eye' + s, HF, almond(s * 0.6, 0.12, 0.2, 0.13, -s * 0.25)), ink);
    b.ball(head, eyeM, [s * 0.044, 0.012, 0.064], 0.008);
  }
  b.add(head, b.tube('beak', [[0, 0.02, 0.06], [0, 0.015, 0.11], [0, -0.01, 0.135], [0, -0.04, 0.125]], 0.03, 0.004, { capA: 0, capB: 0.1, seg: 18, flat: 0.75 }), brass);
  b.add(head, b.tube('crest', [[0, 0.06, 0.0], [0, 0.085, -0.05], [0, 0.075, -0.11]], 0.022, 0.004, { capA: 0.1, capB: 0.1, seg: 14, flat: 0.5 }), brass);
  // talons tucked under the body
  for (const s of [-1, 1]) b.add(fus, b.sculpt('talon', pebbleFn(0.026, 0.02, 0.05, 2.4), { ws: 12, hs: 8 }), brass, [s * 0.05, -0.1, 0.02], 1, [0.4, 0, 0]);
  // tail fan: three broad feathers with coral tips
  const tail = new THREE.Group(); tail.position.set(0, 0.01, -0.27); fus.add(tail);
  for (let i = -1; i <= 1; i++) b.add(tail, b.leaf('tailF', 0.24, 0.06, { cup: 0.15, curl: 0.05, peak: 0.6, shade: (u) => tip(ease(Math.min(1, Math.max(0, (u - 0.5) / 0.35)))) }), por, [i * 0.02, 0.0, 0.0], 1 - Math.abs(i) * 0.1, [0, PI + i * 0.38, 0]);
  // wings: cambered sheet, thick rounded leading edge, swept tip, three broad feather lobes on the trailing edge
  const SPAN = 0.6;
  const lead = (u) => [0.06 + u * SPAN, 0.12 - 0.02 * u - 0.12 * u * u];
  const chord = (u) => { const base = 0.24 * (1 - u) ** 0.5 + 0.03; const lob = u > 0.12 ? 0.05 * Math.abs(Math.sin(PI * 3 * (u - 0.12) / 0.88)) ** 0.6 : 0; return base + lob * (1 - u * 0.3); };
  const trail = (u) => { const L = lead(u); return [L[0] - 0.05 * u, L[1] - chord(u)]; };
  const wingG = b.sheet('wing', lead, trail, {
    nu: 30, nv: 7, thick: 0.02,
    thickFn: (u, v) => Math.sqrt(Math.max(0, Math.sin(PI * Math.min(1, v * 0.85 + 0.15)))) * (1.2 - 0.85 * u) * (1 + 0.6 * (1 - v) ** 2),
    bend: (u, v) => 0.035 * Math.sin(PI * v) * (1 - 0.6 * u) - 0.02 * v,
    shade: (u, v, x, y, z, s) => { const k = ease(Math.min(1, Math.max(0, (u - 0.5) / 0.3))) * (0.55 + 0.45 * v); const sandK = s ? 0 : 0.5 * (1 - ease(Math.min(1, u / 0.5))) * (1 - v * 0.6); const c = tip(Math.min(1, k), s ? 0.85 : 1); return [c[0] * (1 - 0.1 * sandK), c[1] * (1 - 0.17 * sandK), c[2] * (1 - 0.28 * sandK)]; },
  });
  const wings = [];
  for (const s of [-1, 1]) {
    const mir = new THREE.Group(); mir.scale.x = s; mir.position.set(0, 0.04, 0.03); fus.add(mir);
    const w = new THREE.Group(); w.position.x = 0.02; mir.add(w); wings.push(w);
    b.add(w, wingG, por);
    b.add(w, b.tube('wlead', [[0.05, 0.004, 0.118], [0.25, 0.004, 0.1], [0.45, 0.002, 0.03], [0.62, 0.0, -0.06]], 0.011, 0.004, { capA: 0, capB: 0.1, seg: 18, rad: 8 }), brass);
  }
  return (t, a, mv) => {
    // idle: soaring V (folded span on the board); move / attack: full beats
    const sp = 5 + mv * 4 + a * 5, beat = 0.25 + mv * 0.25 + a * 0.3;
    const f = 0.42 - mv * 0.2 - a * 0.25 + Math.sin(t * sp) * beat;
    wings[0].rotation.z = f; wings[1].rotation.z = f;
    wings[0].rotation.y = wings[1].rotation.y = ease(a) * 0.45 - 0.05;
    fus.rotation.x = -0.08 * mv + ease(a) * 0.35; fus.position.y = Math.sin(t * sp) * 0.015;
    fus.rotation.z = Math.sin(t * 1.3) * 0.05;
    tail.rotation.x = Math.sin(t * sp + 1) * 0.08; head.rotation.y = Math.sin(t * 0.8) * 0.2 * (1 - a);
  };
};

BUILD.aurora_seraph = (b) => {
  const body = b.body;
  const por = b.mat('porcelain'), brass = b.mat('brass'), mint = b.mat('enamel', DAWN_ACC.aurora_seraph, { ei: 0.12 }), ink = b.mat('ink');
  const orbM = b.mat('lamp', 0x8ff2cf, { ei: 0.7 }), rib = b.mat('satin', DAWN_ACC.aurora_seraph);
  const mintC = new THREE.Color(DAWN_ACC.aurora_seraph);
  // tapered gown with a soft scalloped hem, slim bodice
  const fo = folds(6, 0.06, 0.55), hem = (v, t, an) => { fo(v, t, an); const k = Math.max(0, 1 - t / 0.2); v.y -= 0.025 * k * k * (0.5 + 0.5 * Math.sin(an * 6)); };
  b.add(body, b.loft('gown', [[0.06, 0.13, 0.13, 0.13], [0.12, 0.135, 0.13, 0.135], [0.26, 0.12, 0.11, 0.115], [0.4, 0.095, 0.085, 0.085], [0.5, 0.078, 0.066, 0.064, 0.004], [0.58, 0.096, 0.072, 0.064, 0.01], [0.65, 0.11, 0.07, 0.066, 0.008], [0.69, 0.07, 0.05, 0.05], [0.705, 0.03, 0.03, 0.03], [0.71, 0, 0, 0]], { fn: hem, shade: tuck(0.03, 0.3, 0.82) }), por);
  b.add(body, band(b, 'belt', 0.5, 0.078, 0.066, 0.064, 0.01, 0.004), brass);
  // calyx collar (small brass petals at the neckline)
  const cal = b.leaf('collar', 0.07, 0.03, { cup: 0.3, peak: 0.45 });
  for (let i = 0; i < 6; i++) { const g = new THREE.Group(); g.rotation.y = (i - 2.5) * 0.5 + PI; body.add(g); b.add(g, cal, brass, [0, 0.67, 0.05], 1, [-PI / 2 + 0.7, 0, 0]); }
  // head: serene face with two almond cuts, brass cap, mint halo above and behind
  const head = new THREE.Group(); head.position.set(0, 0.8, 0.01); body.add(head);
  b.add(body, b.tube('neck', [[0, 0.68, 0.008], [0, 0.73, 0.01], [0, 0.76, 0.01]], 0.024, 0.022, { capA: 0, capB: 0, rad: 12, seg: 4 }), por);
  const HF = headFn(0.072, 0.088, 0.078, { chin: 0.32 });
  b.add(head, b.sculpt('head', HF, { ws: 26, hs: 18 }), por);
  for (const s of [-1, 1]) b.add(head, b.facePatch('eye' + s, HF, almond(s * 0.33, 0.02, 0.14, 0.065, s * 0.12)), ink);
  b.add(head, b.sculpt('cap', pebbleFn(0.077, 0.084, 0.084, 2.1, (d, o) => { o.multiplyScalar(1 - 0.22 * ease(Math.min(1, Math.max(0, (d.z + 0.05) / 0.45))) - 0.25 * ease(Math.min(1, Math.max(0, -d.y / 0.6)))); }), { ws: 24, hs: 16 }), brass, [0, 0.008, -0.012]);
  const halo = b.add(body, flatTorus(b, 'halo', 0.12, 0.016), mint, [0, 1.0, -0.06], 1, [-0.35, 0, 0]);
  // wings: three overlapping cambered petal feathers per side, fanned upward, a gap from the torso
  const wings = [];
  const FE = [['f0', 0.5, 0.11, 0.45, 0.0], ['f1', 0.44, 0.1, 0.95, -0.014], ['f2', 0.34, 0.09, 1.45, -0.028]];
  for (const s of [-1, 1]) {
    const mir = new THREE.Group(); mir.scale.x = s; mir.position.set(0.07, 0.64, -0.09); body.add(mir);
    const w = new THREE.Group(); w.rotation.y = -0.3; mir.add(w); wings.push(w);
    for (const [n, len, wid, ang, dz] of FE) {
      const g = new THREE.Group(); g.rotation.z = -ang; g.position.z = dz; w.add(g);
      b.add(g, b.leaf('feather' + n, len, wid, { cup: 0.35, curl: 0.18, peak: 0.55, thick: 0.012, shade: (u) => { const c = new THREE.Color(1, 1, 1).lerp(mintC, 0.45 * ease(Math.max(0, (u - 0.55) / 0.45))); return [c.r, c.g, c.b]; } }), por, [0.02, 0, 0], 1, [-PI / 2, 0, 0]);
    }
  }
  // arms and orb
  const orb = new THREE.Group(); orb.position.set(0, 0.52, 0.19); body.add(orb);
  const oc = b.ball(orb, orbM, [0, 0, 0], 0.05);
  const ring = b.add(orb, torus(b, 'oring', 0.078, 0.006, 8, 40, 4.2), brass, [0, 0, 0], 1, [0.4, 0, 0.6]);
  for (const s of [-1, 1]) {
    const arm = dawnArm(b, body, por, por, 0.022, 0.02, s);
    arm([s * 0.08, 0.65, 0], [s * 0.045, 0.53, 0.16], 0.02, 0.0);
    b.add(body, b.sculpt('hand', handFn(0.85), { ws: 12, hs: 8 }), por, [s * 0.045, 0.52, 0.17], 1, [0.3, 0, s * 0.6]);
  }
  // mint satin ribbons from the belt (delayed follow-through)
  const ribbons = [];
  for (const s of [-1, 1]) {
    const g = new THREE.Group(); g.position.set(s * 0.05, 0.5, -0.055); body.add(g);
    b.add(g, b.tube('ribbon' + s, [[0, 0, 0], [s * 0.04, -0.12, -0.06], [s * 0.01, -0.26, -0.08], [s * 0.05, -0.4, -0.06]], 0.024, 0.012, { capA: 0, capB: 0.15, flat: 0.3 }), rib);
    ribbons.push(g);
  }
  return (t, a, mv) => {
    const th = ease(a);
    const fl = Math.sin(t * 1.6 + 0.4) * 0.08 - th * 0.4 + mv * 0.08;
    wings[0].rotation.z = fl; wings[1].rotation.z = fl; wings[0].rotation.y = wings[1].rotation.y = -0.3 + th * 0.35;
    halo.position.y = 1.0 + Math.sin(t * 1.5) * 0.01; halo.rotation.z = Math.sin(t * 1.0) * 0.06;
    oc.scale.setScalar(0.05 * (1 + th * 1.1 + Math.sin(t * 4) * 0.04));
    ring.rotation.z = Math.sin(t * 0.9) * 0.4 + th * 2;
    orb.position.set(0, 0.52 + Math.sin(t * 1.8) * 0.01, 0.19 + th * 0.12);
    ribbons[0].rotation.x = Math.sin(t * 1.6 - 0.9) * 0.08 + mv * 0.25; ribbons[1].rotation.x = Math.sin(t * 1.6 - 1.3) * 0.08 + mv * 0.25;
    ribbons[0].rotation.z = Math.sin(t * 1.1 - 0.7) * 0.06; ribbons[1].rotation.z = -Math.sin(t * 1.1 - 1.1) * 0.06;
    head.rotation.x = -th * 0.12 + Math.sin(t * 0.8) * 0.03;
  };
};

BUILD.prism_adept = (b) => {
  const body = b.body;
  const por = b.mat('porcelain'), brass = b.mat('brass'), ink = b.mat('ink');
  const sand = b.mat('satin', DAWN_CLOTH.sand), hoodM = b.mat('enamel', DAWN_ACC.prism_adept, { ei: 0.03, rough: 0.45 });
  const prismM = b.mat('gem', 0x9d97ff, { ei: 0.14 }), eye = b.mat('lamp', 0xd6dcff, { ei: 1.1 });
  // robe: A-line, narrow shoulders; sand tabard down the front, indigo enamel spathe hood (the accent)
  b.add(body, b.loft('robe', [[0.0, 0.19, 0.18, 0.19], [0.04, 0.2, 0.19, 0.2], [0.14, 0.17, 0.16, 0.165], [0.28, 0.125, 0.11, 0.115], [0.38, 0.1, 0.085, 0.09, 0.004], [0.46, 0.11, 0.085, 0.08, 0.008], [0.51, 0.085, 0.065, 0.065], [0.53, 0.035, 0.035, 0.035], [0.535, 0, 0, 0]], { fn: folds(8, 0.04, 0.6), shade: tuck(0.0, 0.25, 0.8) }), por);
  b.add(body, band(b, 'hem', 0.03, 0.2, 0.19, 0.2, 0.012, 0, 0.006), brass);
  b.add(body, band(b, 'sash', 0.38, 0.1, 0.085, 0.09, 0.012, 0.004), brass);
  b.add(body, b.leaf('tabard', 0.44, 0.065, { cup: -0.5, curl: 0.06, peak: 0.25, thick: 0.008, wfn: (u) => Math.min(1, u * 6) * (1 - 0.35 * u) * (u > 0.9 ? Math.max(0.2, (1 - u) * 10) : 1) }), sand, [0, 0.49, 0.072], 1, [PI / 2 - 0.3, 0, 0]);
  // head: porcelain face, lamp eyes under an ink brow cut, long beard
  const head = new THREE.Group(); head.position.set(0, 0.61, 0.0); body.add(head);
  const HF = headFn(0.066, 0.078, 0.07, { chin: 0.25 });
  b.add(head, b.sculpt('head', HF, { ws: 24, hs: 16 }), por);
  b.add(head, b.facePatch('brow', HF, [[-0.55, 0.18], [0.55, 0.18], [0.5, 0.04], [0.12, -0.02], [0, 0.04], [-0.12, -0.02], [-0.5, 0.04]], { lift: 0.008 }), ink);
  for (const s of [-1, 1]) b.ball(head, eye, [s * 0.026, 0.006, 0.066], [0.011, 0.007, 0.005]);
  b.add(head, b.tube('beard', [[0, -0.04, 0.05], [0, -0.09, 0.07], [0, -0.15, 0.065], [0.01, -0.21, 0.05]], 0.034, 0.004, { capA: 0.15, capB: 0.15, flat: 0.55, seg: 18 }), por);
  // spathe hood: one curled leaf wraps the back of the head, rises and bends back; open front
  const hood = new THREE.Group(); hood.position.set(0, -0.03, -0.012); head.add(hood);
  b.add(hood, b.surf('spathe', (u, v, o) => {
    const half = PI * (0.64 - 0.44 * u * u), a = PI + (v * 2 - 1) * half;
    const r = 0.095 * (1 - u) ** 0.75 + 0.008 + 0.03 * Math.max(0, 0.15 - u) / 0.15;
    const yy = u * 0.27, zb = -0.24 * u * u * u, xb = 0.035 * u * u;
    return o.set(Math.sin(a) * r + xb, yy - 0.025 * u * u * u, Math.cos(a) * r * 1.05 + zb);
  }, { nu: 22, nv: 18, thick: 0.008, thickFn: () => 1, shade: (u, v, x, y, z, s) => (s ? 0.62 : 1 - 0.1 * u) }), hoodM);
  b.add(hood, band(b, 'hband', 0.025, 0.098, 0.1, 0.1, 0.01, 0, 0.004), brass);
  // sleeves and hands; staff with one large suspended prism in a brass fork
  for (const s of [-1, 1]) b.add(body, b.tube('sleeve' + s, [[s * 0.08, 0.5, 0], [s * 0.13, 0.42, 0.05], [s * 0.16, 0.39, 0.12]], (t) => 0.032 + 0.03 * t * t, 0, { capA: 0.15, capB: 0.04, seg: 16 }), por);
  const handL = b.add(body, b.sculpt('hand', handFn(1), { ws: 12, hs: 8 }), por, [-0.165, 0.385, 0.15], 1, [0.4, 0, -0.4]);
  const staff = new THREE.Group(); staff.position.set(0.17, 0.39, 0.14); body.add(staff);
  b.add(staff, b.sculpt('hand', handFn(1), { ws: 12, hs: 8 }), por);
  b.add(staff, b.g('staff', () => new THREE.CylinderGeometry(0.011, 0.014, 0.84, 10)), brass, [0, 0.04, 0]);
  for (const s of [-1, 1]) b.add(staff, b.tube('fork', [[0, 0.44, 0], [s * 0.05, 0.5, 0], [s * 0.07, 0.6, 0], [s * 0.045, 0.69, 0]], 0.011, 0.005, { capA: 0, capB: 0.15, seg: 14, rad: 8 }), brass);
  const pr = new THREE.Group(); pr.position.y = 0.6; staff.add(pr);
  const prism = b.add(pr, b.g('prism', () => new THREE.OctahedronGeometry(0.07, 0).scale(0.75, 1.35, 0.75)), prismM);
  return (t, a, mv) => {
    const th = ease(a);
    prism.rotation.y = t * (0.5 + th * 5); prism.rotation.z = Math.sin(t * 1.2) * 0.08;
    pr.position.y = 0.6 + Math.sin(t * 1.9) * 0.01 + th * 0.04; prism.scale.setScalar(1 + th * 0.45);
    staff.rotation.x = th * 0.5; staff.position.z = 0.14 + th * 0.06; staff.rotation.z = Math.sin(t * 1.1) * 0.02;
    handL.position.y = 0.385 + th * 0.06;
    body.position.y = Math.sin(t * 10) * 0.008 * mv; hood.rotation.z = Math.sin(t * 1.3) * 0.025 + Math.sin(t * 10) * 0.03 * mv;
    head.rotation.x = -th * 0.1;
  };
};

BUILD.dawn_spirit = (b) => {
  const body = b.body;
  const por = b.mat('porcelain'), bolt = b.mat('enamel', DAWN_ACC.dawn_spirit, { ei: 0.25 });
  const eye = b.mat('lamp', 0xc8f8ff, { ei: 1.3 }), ink = b.mat('ink');
  const center = new THREE.Group(); center.position.y = 0.42; body.add(center);
  const cloud = new THREE.Group(); center.add(cloud);
  // one sculpted cloud: three dominant lobes and a calm front lobe for the face; storm-grey belly
  // puffs [x, y, z, radius]: the surface is a soft union of spheres seen from the centre
  const PUFF = [[0, 0, 0.02, 0.15], [-0.11, 0.08, -0.01, 0.115], [0.1, 0.1, -0.03, 0.105], [0, 0.15, -0.07, 0.1], [-0.17, -0.03, 0, 0.085], [0.17, -0.04, 0, 0.08], [0, -0.01, 0.06, 0.12], [0, 0.02, -0.12, 0.1]];
  const CF = (d, o) => {
    let acc = 0;
    for (const [x, y, z, R] of PUFF) {
      const cd = x * d.x + y * d.y + z * d.z, disc = cd * cd - (x * x + y * y + z * z) + R * R;
      if (disc >= 0) { const t = cd + Math.sqrt(disc); if (t > 0) acc += t ** 10; }
    }
    const r = Math.max(0.05, acc ** 0.1);
    o.set(d.x * r * 1.1, d.y * r * (d.y < 0 ? 0.8 : 1), d.z * r);
    return o;
  };
  b.add(cloud, b.sculpt('cloud', CF, { ws: 40, hs: 28, shade: (x, y) => { const k = ease(Math.min(1, Math.max(0, (y + 0.1) / 0.22))); const c = new THREE.Color(0.72, 0.8, 0.9).lerp(new THREE.Color(1, 1, 1), k); return [c.r, c.g, c.b]; } }), por);
  // face on the front lobe: two almond eyes with glints, small brow cut
  const FF = (d, o) => CF(d, o);
  for (const s of [-1, 1]) {
    b.add(cloud, b.facePatch('eye' + s, FF, almond(s * 0.26, 0.02, 0.13, 0.12, s * 0.2)), ink);
    b.ball(cloud, eye, [s * 0.044, 0.018, 0.192], 0.009);
  }
  // tapered swirling tail
  const tailG = new THREE.Group(); center.add(tailG);
  b.add(tailG, b.tube('tail', [[0, -0.06, -0.02], [0.08, -0.15, -0.06], [0.03, -0.25, -0.11], [-0.06, -0.3, -0.06], [-0.02, -0.36, 0.01]], 0.1, 0.006, { capA: 0, capB: 0.08, seg: 30, rad: 14 }), por);
  // one large lightning bolt held at the side, one small one behind
  const zig = (sh) => { const P = [[-0.01, 0.14], [0.065, 0.14], [0.025, 0.035], [0.065, 0.035], [-0.04, -0.15], [-0.008, -0.015], [-0.05, -0.015]]; P.forEach((q, i) => (i ? sh.lineTo(q[0], q[1]) : sh.moveTo(q[0], q[1]))); sh.closePath(); };
  const big = new THREE.Group(); big.position.set(0.25, 0.0, 0.05); center.add(big);
  const bigM = b.add(big, b.slab('bolt', zig, 0.024, 0.008, { bseg: 2 }), bolt, [0, 0, 0], 1.7, [0, -0.5, -0.25]);
  const small = new THREE.Group(); small.position.set(-0.2, 0.1, -0.12); center.add(small);
  b.add(small, b.slab('bolt', zig, 0.024, 0.008, { bseg: 2 }), bolt, [0, 0, 0], 0.9, [0, 0.6, 0.4]);
  return (t, a, mv) => {
    const th = ease(a);
    cloud.scale.set(1 + Math.sin(t * 2.2) * 0.02 + th * 0.06, 1 + Math.sin(t * 2.2 + 1) * 0.025 + th * 0.06, 1 + th * 0.05);
    cloud.rotation.y = Math.sin(t * 0.7) * 0.12;
    tailG.rotation.y = Math.sin(t * 1.3) * 0.3; tailG.rotation.z = Math.sin(t * 1.7) * 0.08;
    big.rotation.z = Math.sin(t * 1.4) * 0.12 - th * 0.9; big.position.z = 0.05 + th * 0.18; big.position.x = 0.25 - th * 0.05;
    const fl = th > 0.05 ? 1 + 0.12 * Math.sin(t * 60) * th : 1; bigM.scale.setScalar(1.7 * fl * (1 + th * 0.25));
    small.position.y = 0.1 + Math.sin(t * 2.0 + 1) * 0.02; small.rotation.y = Math.sin(t * 0.9) * 0.4;
    center.rotation.x = 0.15 * mv; center.position.y = 0.42 + Math.sin(t * 2.6) * 0.012;
  };
};
// ---------------------------------------------------------------- DUSK
// Dusk look: "sculpted eclipse garden". Smooth lacquered forms in ink / plum / aubergine, matte bone,
// aged bronze and ONE small saturated accent per unit. Dusk shapes enclose and hook (calyx collars,
// hooked petals, seed cores). The dusk kit below is local to this section (prefix dusk*).
// * Every dusk material goes into b.mats with the same userData.base record as the shared kit, so hurt
//   flash and dissolve work. Non-glowing materials have emissiveIntensity 0, so the hurt flash stays
//   a soft red on dark lacquer (applyHurtDead uses its weaker branch for them).
// * Material hierarchy: lacquer (satin coat), cloth (rough, no coat), bone and stone (matte, no coat),
//   bronze (metal), ink (dark recess), accent (the one emissive colour).
// * Static parts are merged per parent group and material (duskBatch) to keep draw calls low.
const DK = { ink: 0x120c16, plum: 0x2c1b33, aub: 0x45253f, mauve: 0x6b4f72, lav: 0xc4b6d0, bone: 0xe2dad4, bronze: 0x9a7648 };
const duskClamp = (x) => Math.min(1, Math.max(0, x));
const duskBump = (x, c, w) => Math.exp(-(((x - c) / w) ** 2));

// Small deterministic random generator and seamless value noise (0..1), w x w samples.
function duskRand(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function duskNoise(w, cells, seed) {
  const r = duskRand(seed), grid = Array.from({ length: cells * cells }, r), out = new Float32Array(w * w);
  const G = (i, j) => grid[(j % cells) * cells + (i % cells)], s = (t) => t * t * (3 - 2 * t);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    const fx = (x / w) * cells, fy = (y / w) * cells, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = s(fx - x0), ty = s(fy - y0);
    const a = G(x0, y0) + (G(x0 + 1, y0) - G(x0, y0)) * tx, c = G(x0, y0 + 1) + (G(x0 + 1, y0 + 1) - G(x0, y0 + 1)) * tx;
    out[y * w + x] = a + (c - a) * ty;
  }
  return out;
}
// Shared seamless roughness map per surface family (data texture, no colour space). The material
// roughness is the upper bound; the map lowers it a little in soft blotches (glaze), broad patches
// (stone) or fine grain (metal).
function duskRoughTex(kind) {
  return cached('duskTex:rough:' + kind, () => {
    const w = 128, A = duskNoise(w, kind === 'stone' ? 6 : 8, 7), Bn = duskNoise(w, kind === 'metal' ? 64 : 32, 11);
    const lo = kind === 'stone' ? 0.62 : kind === 'metal' ? 0.7 : 0.8, mix = kind === 'metal' ? 0.6 : 0.3;
    const c = document.createElement('canvas'); c.width = c.height = w;
    const g = c.getContext('2d'), im = g.createImageData(w, w);
    for (let i = 0; i < w * w; i++) { const v = Math.round(255 * (lo + (1 - lo) * (A[i] * (1 - mix) + Bn[i] * mix))); im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = v; im.data[i * 4 + 3] = 255; }
    g.putImageData(im, 0, 0);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2, 2);
    return t;
  });
}

// kinds: lacquer (satin dark body), cloth (rough matte fabric, no coat; cheap on phones), bone (matte pale), stone (matte mineral),
// bronze (aged metal), glass (dark glossy void), ink (dark recess), accent (small saturated emissive),
// flame (map + emissive map), veil (faint translucent). o: vc, map, side, rough, metal, flat, ei.
// Few kinds and no per-unit shader options keep the number of shader programs low.
function duskMat(b, kind, color, o = {}) {
  let m;
  const col = o.vc ? 0xffffff : color;
  if (kind === 'lacquer') {
    m = new THREE.MeshPhysicalMaterial({ color: col ?? DK.plum, roughness: 0.4, metalness: 0, clearcoat: 0.55, clearcoatRoughness: 0.34, roughnessMap: duskRoughTex('glaze'), envMapIntensity: 0.85 });
  } else if (kind === 'cloth') {
    m = new THREE.MeshStandardMaterial({ color: col ?? DK.plum, roughness: 0.72, metalness: 0, roughnessMap: duskRoughTex('glaze'), envMapIntensity: 0.6 });
  } else if (kind === 'bone') {
    m = new THREE.MeshStandardMaterial({ color: col ?? DK.bone, roughness: 0.66, metalness: 0, roughnessMap: duskRoughTex('glaze'), envMapIntensity: 0.6 });
  } else if (kind === 'stone') {
    m = new THREE.MeshStandardMaterial({ color: col ?? 0x8a7d93, roughness: 0.86, metalness: 0, roughnessMap: duskRoughTex('stone'), envMapIntensity: 0.45 });
  } else if (kind === 'bronze') {
    m = new THREE.MeshStandardMaterial({ color: col ?? DK.bronze, roughness: 0.46, metalness: 0.9, roughnessMap: duskRoughTex('metal'), envMapIntensity: 1.0 });
  } else if (kind === 'glass') {
    m = new THREE.MeshPhysicalMaterial({ color: col ?? 0x0d0812, roughness: 0.14, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.06, roughnessMap: duskRoughTex('glaze'), envMapIntensity: 1.3 });
  } else if (kind === 'ink') {
    m = new THREE.MeshStandardMaterial({ color: col ?? 0x0b0710, roughness: 0.45, metalness: 0, roughnessMap: duskRoughTex('glaze'), envMapIntensity: 0.4 });
  } else if (kind === 'accent') {
    const c = new THREE.Color(color);
    m = new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: o.ei ?? 0.8, roughness: 0.35, metalness: 0 });
  } else if (kind === 'flame') {
    m = new THREE.MeshStandardMaterial({ color: 0xffffff, map: o.map, emissive: 0xffffff, emissiveMap: o.map, emissiveIntensity: o.ei ?? 0.5, roughness: 0.65, metalness: 0 });
  } else { // veil
    m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: o.opacity ?? 0.3, depthWrite: false, side: THREE.DoubleSide });
  }
  if (o.vc) m.vertexColors = true;
  if (o.map && kind !== 'flame') m.map = o.map;
  if (o.side !== undefined) m.side = o.side;
  if (o.rough !== undefined) m.roughness = o.rough;
  if (o.metal !== undefined) m.metalness = o.metal;
  if (o.flat) m.flatShading = true;
  if (m.emissive && kind !== 'accent' && kind !== 'flame') m.emissiveIntensity = 0;
  m.userData.base = { em: m.emissive ? m.emissive.clone() : null, ei: m.emissiveIntensity || 0, op: m.opacity, col: m.color.clone(), ghost: kind === 'veil', tr: m.transparent };
  b.mats.push(m);
  return m;
}

const duskSph = () => cached('dusk:sph', () => new THREE.SphereGeometry(1, 20, 12));
const duskBall = (b, parent, mat, p, s, r) => b.add(parent, duskSph(), mat, p, s, r);
// Group mirrored on x (left side): build the right side once, reuse for both.
function duskMirror(parent, s, p = [0, 0, 0]) { const g = new THREE.Group(); g.scale.x = s; g.position.set(p[0], p[1], p[2]); parent.add(g); return g; }

// Vertex colours from stops [[t, hex], ...]; tf(x, y, z, i) -> t (default: height inside the bounds).
function duskPaint(g, stops, tf) {
  const p = g.attributes.position, n = p.count, out = new Float32Array(n * 3);
  g.computeBoundingBox(); const lo = g.boundingBox.min.y, hi = g.boundingBox.max.y;
  const cs = stops.map((s) => [s[0], new THREE.Color(s[1])]), c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    let t = tf ? tf(p.getX(i), p.getY(i), p.getZ(i), i) : (p.getY(i) - lo) / Math.max(1e-5, hi - lo);
    t = Math.min(1, Math.max(0, t));
    let k = 0; while (k < cs.length - 2 && t > cs[k + 1][0]) k++;
    const [t0, c0] = cs[k], [t1, c1] = cs[Math.min(k + 1, cs.length - 1)];
    c.copy(c0).lerp(c1, t1 > t0 ? Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : 0);
    out[i * 3] = c.r; out[i * 3 + 1] = c.g; out[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(out, 3));
  return g;
}

// Vertex normals after a deformation, then one shared normal for vertices at the same position
// (closes the shading seams of lathes, tubes and sphere poles).
function duskNormals(g) {
  g.computeVertexNormals();
  const p = g.attributes.position, nr = g.attributes.normal, map = new Map(), v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    const k = Math.round(p.getX(i) * 2e4) + ',' + Math.round(p.getY(i) * 2e4) + ',' + Math.round(p.getZ(i) * 2e4);
    const l = map.get(k); if (l) l.push(i); else map.set(k, [i]);
  }
  for (const l of map.values()) {
    if (l.length < 2) continue;
    v.set(0, 0, 0); for (const i of l) { v.x += nr.getX(i); v.y += nr.getY(i); v.z += nr.getZ(i); }
    if (v.lengthSq() < 1e-12) continue;
    v.normalize(); for (const i of l) nr.setXYZ(i, v.x, v.y, v.z);
  }
  return g;
}

// Smooth lathe: the [r, y] profile passes through a spline (phi = 0 is +z, the front).
// o: seg, n, phi0, phi, grad (stops), hem [amp, lobes, height] (scalloped hem), fn(v: Vector3) deform.
function duskLathe(name, pts, o = {}) {
  return cached('dusk:' + name, () => {
    const prof = new THREE.SplineCurve(V2(pts)).getPoints(o.n ?? 20);
    prof.forEach((v) => { v.x = Math.max(0.0005, v.x); });
    const g = new THREE.LatheGeometry(prof, o.seg ?? 28, o.phi0 ?? 0, o.phi ?? TAU);
    if (o.hem || o.fn) {
      const p = g.attributes.position, v = new THREE.Vector3();
      let ymin = Infinity; for (let i = 0; i < p.count; i++) ymin = Math.min(ymin, p.getY(i));
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i);
        if (o.hem) {
          const [amp, lobes, h] = o.hem, k = Math.max(0, 1 - (v.y - ymin) / h), w = Math.sin(lobes * Math.atan2(v.x, v.z));
          v.y += amp * k * k * (0.5 + 0.5 * w); const rr = 1 + amp * 0.9 * k * k * (0.5 - 0.5 * w); v.x *= rr; v.z *= rr;
        }
        if (o.fn) o.fn(v);
        p.setXYZ(i, v.x, v.y, v.z);
      }
      duskNormals(g);
    }
    if (o.grad) duskPaint(g, o.grad, o.gradFn);
    return g;
  });
}

// Tapered tube along a smooth curve. r = [r0, r1] or fn(u). A radius of 0 closes the end.
// o.flat: cross-section scale along the side axis (side = tangent x o.up, default up = +y): a flat ribbon,
// rib plate or flame tongue. o.uvLen: uv.y runs along the tube (0..o.uvLen) for gradient maps.
// Normals are computed after the taper (the TubeGeometry normals are wrong after it).
function duskTube(name, pts, r, o = {}) {
  return cached('dusk:' + name, () => {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
    const ts = o.ts ?? 20, rs = o.rs ?? 10;
    const g = new THREE.TubeGeometry(curve, ts, 1, rs, false);
    const rf = typeof r === 'function' ? r : (u) => r[0] + (r[1] - r[0]) * u;
    const fl = o.flat ?? 1, up = new THREE.Vector3(...(o.up ?? [0, 1, 0]));
    const p = g.attributes.position, c = new THREE.Vector3(), v = new THREE.Vector3(), T = new THREE.Vector3(), S = new THREE.Vector3(), U = new THREE.Vector3();
    for (let i = 0; i <= ts; i++) {
      const u = i / ts; curve.getPointAt(u, c); curve.getTangentAt(u, T);
      S.crossVectors(T, up); if (S.lengthSq() < 1e-8) S.set(1, 0, 0); S.normalize(); U.crossVectors(S, T).normalize();
      const k = Math.max(0.0004, rf(u)), f = typeof fl === 'function' ? fl(u) : fl;
      for (let j = 0; j <= rs; j++) {
        const id = i * (rs + 1) + j; v.fromBufferAttribute(p, id).sub(c);
        const ds = v.dot(S), du = v.dot(U), dt = v.dot(T);
        v.copy(S).multiplyScalar(ds * f * k).addScaledVector(U, du * k).addScaledVector(T, dt * k).add(c); p.setXYZ(id, v.x, v.y, v.z);
      }
    }
    duskNormals(g);
    if (o.uvLen) { const uv = g.attributes.uv; for (let i = 0; i <= ts; i++) for (let j = 0; j <= rs; j++) uv.setXY(i * (rs + 1) + j, j / rs, (i / ts) * o.uvLen); }
    if (o.grad) duskPaint(g, o.grad, (x, y, z, i) => Math.floor(i / (rs + 1)) / ts);
    return g;
  });
}

// Sculpted closed form: fn(v) gets a unit direction and sets v to the surface point.
function duskBlob(name, fn, ws = 26, hs = 16, grad) {
  return cached('dusk:' + name, () => {
    const g = new THREE.SphereGeometry(1, ws, hs), p = g.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); fn(v); p.setXYZ(i, v.x, v.y, v.z); }
    duskNormals(g);
    if (grad) duskPaint(g, grad);
    return g;
  });
}
// Superellipsoid (e < 1 = boxier) with radii rx, ry, rz; extra(v) can sculpt it further.
const duskSuper = (rx, ry, rz, e = 0.7, extra) => (v) => {
  const f = (a) => Math.sign(a) * Math.pow(Math.abs(a), e);
  v.set(f(v.x) * rx, f(v.y) * ry, f(v.z) * rz); if (extra) extra(v);
};
// Thin patch on a duskBlob surface (same fn): eye cuts, mouths, face openings, glowing seams.
// Centre at longitude lon0 / latitude lat0 (front = +z), size dl x dt (radians). o.shape(u) = half-height
// profile (default almond), o.slope tilts it, o.lift = distance above the surface.
function duskPatch(name, fn, lon0, lat0, dl, dt, o = {}) {
  return cached('dusk:' + name, () => {
    const nu = o.nu ?? 12, nv = o.nv ?? 4, pos = [], idx = [], v = new THREE.Vector3(), c = new THREE.Vector3();
    const shape = o.shape ?? ((u) => Math.pow(Math.sin(PI * u), 0.75));
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
      const u = i / nu, w = j / nv, lon = lon0 + (u - 0.5) * dl, lat = lat0 + (w - 0.5) * dt * shape(u) + (u - 0.5) * (o.slope ?? 0);
      v.set(Math.sin(lon) * Math.cos(lat), Math.sin(lat), Math.cos(lon) * Math.cos(lat)); c.copy(v); fn(v);
      v.addScaledVector(c, o.lift ?? 0.0015); pos.push(v.x, v.y, v.z);
    }
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const a = i * (nv + 1) + j, d = a + nv + 1; idx.push(a, d, a + 1, a + 1, d, d + 1); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
    return duskNormals(g);
  });
}

// Thick curved membrane between a leading edge lead(u) and a trailing edge trail(u) (both -> [x, z]).
// Lens section (o.sec(v), default thin at both edges). bend(u, v, x, z) -> y. taper(u) scales the thickness. UV = (u, v).
function duskSheet(name, lead, trail, o = {}) {
  return cached('dusk:' + name, () => {
    const nu = o.nu ?? 18, nv = o.nv ?? 8, th = o.thick ?? 0.01, row = nv + 1, half = (nu + 1) * row;
    const sec = o.sec ?? ((v) => Math.sqrt(Math.max(0, Math.sin(PI * v))));
    const pos = new Float32Array(half * 6), uv = new Float32Array(half * 4), idx = [];
    for (let s = 0; s < 2; s++) for (let i = 0; i <= nu; i++) {
      const u = i / nu, A = lead(u), C = trail(u);
      for (let j = 0; j <= nv; j++) {
        const v = j / nv, x = A[0] + (C[0] - A[0]) * v, z = A[1] + (C[1] - A[1]) * v;
        const y = (o.bend ? o.bend(u, v, x, z) : 0) + (s ? -1 : 1) * th * sec(v) * (o.taper ? o.taper(u) : 1);
        const id = s * half + i * row + j; pos[id * 3] = x; pos[id * 3 + 1] = y; pos[id * 3 + 2] = z; uv[id * 2] = u; uv[id * 2 + 1] = v;
      }
    }
    for (let s = 0; s < 2; s++) for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const a = s * half + i * row + j, bq = a + row, c = a + 1, d = bq + 1;
      if (s) idx.push(a, c, bq, c, d, bq); else idx.push(a, bq, c, c, bq, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    return duskNormals(g);
  });
}
// Petal / leaf plate: base at the origin, grows along +z, width on x, top face +y.
// o: base (width share at the root), tip (pointedness), skew (<1 = widest near the root), cup (edges up),
// curl (bend along the length, + = up), hook (tip bend), twist, thick, nu, nv.
function duskPetal(name, len, wid, o = {}) {
  const base = o.base ?? 0.2, w = (u) => wid * (base * (1 - u) + (1 - base) * Math.pow(Math.sin(PI * Math.pow(u, o.skew ?? 0.7)), o.tip ?? 0.9));
  return duskSheet(name, (u) => [-w(u), len * u], (u) => [w(u), len * u], {
    nu: o.nu ?? 12, nv: o.nv ?? 6, thick: o.thick ?? 0.008, taper: (u) => 1 - u * 0.6,
    bend: (u, v, x) => (o.curl ?? 0) * len * u * u + (o.hook ?? 0) * len * Math.pow(u, 4) + (o.cup ?? 0) * (x * x) / wid + (o.twist ?? 0) * x * u,
  });
}

// Smooth extruded outline (shape in the model's z/y plane: shape x -> +z, shape y -> +y), centred on x.
function duskBlade(name, draw, depth = 0.012, bev = 0.008) {
  return cached('dusk:' + name, () => {
    const sh = new THREE.Shape(); draw(sh);
    const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: true, bevelThickness: bev, bevelSize: bev, bevelSegments: 4, curveSegments: 28 });
    g.translate(0, 0, -depth / 2); g.rotateY(-PI / 2); g.computeVertexNormals();
    return g;
  });
}
// Faceted spire (flat-shaded lathe), base at y = 0.
const duskSpire = (name, r, h, sides = 5) => cached('dusk:' + name, () => { const g = new THREE.LatheGeometry(V2([[0, -0.02], [r * 0.8, 0], [r, h * 0.14], [r * 0.82, h * 0.66], [0, h]]), sides).toNonIndexed(); g.computeVertexNormals(); return g; });

// Cached canvas texture. Canvas x = u * w, canvas y = (1 - v) * h.
function duskTex(key, w, h, draw) {
  return cached('duskTex:' + key, () => {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    return t;
  });
}
// 2D curve through points: u in 0..1 -> [x, z]
const duskCurve = (pts) => { const c = new THREE.SplineCurve(V2(pts)); return (u) => { const v = c.getPoint(Math.min(1, Math.max(0, u))); return [v.x, v.y]; }; };
const duskArc = (R, a0, a1, n, y = 0) => Array.from({ length: n + 1 }, (_, i) => { const a = a0 + (a1 - a0) * i / n; return [Math.sin(a) * R, y, Math.cos(a) * R]; });

// Merge parts [{ geo, p, s, r }] into one geometry (position, normal, uv, and color when any part has it).
// r may carry an Euler order as 4th item. A mirrored transform flips the triangle winding.
function duskMerge(list) {
  const M = new THREE.Matrix4(), N3 = new THREE.Matrix3(), q = new THREE.Quaternion(), e = new THREE.Euler(), P = new THREE.Vector3(), S = new THREE.Vector3(), v = new THREE.Vector3();
  let nv = 0, ni = 0;
  const hasC = list.some((x) => x.geo.attributes.color);
  for (const x of list) { const c = x.geo.attributes.position.count; nv += c; ni += x.geo.index ? x.geo.index.count : c; }
  const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), col = hasC ? new Float32Array(nv * 3).fill(1) : null, idx = new Uint32Array(ni);
  let o = 0, oi = 0;
  for (const x of list) {
    const g = x.geo, gp = g.attributes.position, gn = g.attributes.normal, gu = g.attributes.uv, gc = g.attributes.color, r = x.r || [0, 0, 0];
    const s = typeof x.s === 'number' ? [x.s, x.s, x.s] : x.s;
    M.compose(P.set(x.p[0], x.p[1], x.p[2]), q.setFromEuler(e.set(r[0], r[1], r[2], r[3] || 'XYZ')), S.set(s[0], s[1], s[2]));
    if (x.pre) M.premultiply(x.pre);
    N3.getNormalMatrix(M);
    const flip = M.determinant() < 0;
    for (let i = 0; i < gp.count; i++) {
      const k = (o + i) * 3;
      v.fromBufferAttribute(gp, i).applyMatrix4(M); pos[k] = v.x; pos[k + 1] = v.y; pos[k + 2] = v.z;
      if (gn) { v.fromBufferAttribute(gn, i).applyMatrix3(N3).normalize(); nrm[k] = v.x; nrm[k + 1] = v.y; nrm[k + 2] = v.z; }
      if (gu) { uv[(o + i) * 2] = gu.getX(i); uv[(o + i) * 2 + 1] = gu.getY(i); }
      if (gc && col) { col[k] = gc.getX(i); col[k + 1] = gc.getY(i); col[k + 2] = gc.getZ(i); }
    }
    const n = g.index ? g.index.count : gp.count, at = (t) => (g.index ? g.index.getX(t) : t);
    for (let t = 0; t < n; t += 3) { const a = at(t), b1 = at(t + 1), c = at(t + 2); idx[oi++] = o + a; idx[oi++] = o + (flip ? c : b1); idx[oi++] = o + (flip ? b1 : c); }
    o += gp.count;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}
// Static parts batch. K.add() takes the same arguments as b.add() (r may carry an Euler order);
// K.done() adds one mesh per (parent group, material). Merged geometry is cached per unit type.
// K.sub(parent, p, r, s) / K.mirror(parent, s, p) give a static sub-frame: its parts merge into the
// real parent (mirrored parts get their winding flipped), so mirrored pairs cost no extra draw call.
function duskBatch(b, tag) {
  const parts = [], parents = [], mats = [];
  return {
    add(parent, geo, mat, p = [0, 0, 0], s = 1, r) { const v = parent.isDuskSub; parts.push({ parent: v ? parent.parent : parent, pre: v ? parent.m : null, geo, mat, p, s, r }); },
    sub(parent, p = [0, 0, 0], r = [0, 0, 0], s = 1) {
      const sc = typeof s === 'number' ? [s, s, s] : s;
      const m = new THREE.Matrix4().compose(new THREE.Vector3(p[0], p[1], p[2]), new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0], r[1], r[2], r[3] || 'XYZ')), new THREE.Vector3(sc[0], sc[1], sc[2]));
      return parent.isDuskSub ? { isDuskSub: true, parent: parent.parent, m: m.premultiply(parent.m) } : { isDuskSub: true, parent, m };
    },
    mirror(parent, s, p = [0, 0, 0]) { return this.sub(parent, p, [0, 0, 0], [s, 1, 1]); },
    done() {
      const groups = new Map();
      for (const x of parts) {
        let pi = parents.indexOf(x.parent); if (pi < 0) { pi = parents.length; parents.push(x.parent); }
        let mi = mats.indexOf(x.mat); if (mi < 0) { mi = mats.length; mats.push(x.mat); }
        const k = pi + ':' + mi, l = groups.get(k); if (l) l.push(x); else groups.set(k, [x]);
      }
      for (const [k, l] of groups) {
        const geo = cached('dusk:mg:' + b.type + ':' + tag + ':' + k, () => duskMerge(l));
        l[0].parent.add(new THREE.Mesh(geo, l[0].mat));
      }
    },
  };
}

// Shared dusk parts: an almond eye cut (ink) with an accent slit, on a duskBlob face (fn).
function duskEyes(K, parent, name, fn, ink, acc, o) {
  const cut = duskPatch(name + 'Cut', fn, o.lon, o.lat, o.dl, o.dt, { slope: o.slope ?? 0, lift: o.lift ?? 0.0012, shape: o.shape });
  const lit = acc && duskPatch(name + 'Lit', fn, o.lon, o.lat + (o.litY ?? 0), o.dl * (o.litW ?? 0.62), o.dt * (o.litH ?? 0.36), { slope: o.slope ?? 0, lift: (o.lift ?? 0.0012) * 2 });
  for (const s of [-1, 1]) { const g = K.mirror(parent, s); K.add(g, cut, ink); if (lit) K.add(g, lit, acc); }
}
// Small sculpted hand: palm, thumb and a soft finger block (bone).
function duskHand(K, parent, mat, p, s, r) {
  const palm = duskBlob('handPalm', duskSuper(0.024, 0.01, 0.026, 0.8, (v) => { v.z += 0.004 * (1 - (v.x / 0.024) ** 2); }), 14, 10);
  const fing = duskBlob('handFing', duskSuper(0.021, 0.008, 0.022, 0.75, (v) => { v.y -= 0.01 * duskClamp(v.z / 0.022) ** 2; }), 14, 10);
  const g = K.sub(parent, p, r || [0, 0, 0], s);
  K.add(g, palm, mat); K.add(g, fing, mat, [0, -0.002, 0.03], 1, [0.35, 0, 0]); K.add(g, duskSph(), mat, [-0.022, 0.004, 0.006], [0.008, 0.008, 0.016], [0, -0.6, 0]);
  return g;
}

BUILD.void_sovereign = (b) => {
  const body = b.body, K = duskBatch(b, 'vs');
  const robe = duskMat(b, 'lacquer', 0, { vc: true }), dark = duskMat(b, 'lacquer', 0x23172b), petalM = duskMat(b, 'lacquer', 0x6a5073);
  const lav = duskMat(b, 'cloth', 0xbcaccb, { side: THREE.BackSide });
  const bone = duskMat(b, 'bone'), bronze = duskMat(b, 'bronze'), ink = duskMat(b, 'ink'), seedM = duskMat(b, 'glass');
  const acc = duskMat(b, 'accent', 0xc24dff, { ei: 1.1 });
  const rig = new THREE.Group(); body.add(rig);
  // floating robe: a teardrop with an oval section, chest forward, broad sweeping folds, the lower robe trails back
  const robeFn = (v) => {
    const y = v.y, phi = Math.atan2(v.x, v.z), f = duskClamp((0.5 - y) / 0.42);
    const k = 1 + 0.1 * f * Math.pow(0.5 + 0.5 * Math.cos(5 * phi + y * 6), 2) - 0.035 * f;
    v.x *= k * 1.06; v.z *= k * 0.8;
    if (v.z > 0) v.z += 0.018 * duskBump(y, 0.5, 0.08) * duskClamp(v.z / 0.1);
    v.z -= 0.08 * Math.pow(duskClamp(1 - y / 0.48), 2);
  };
  const robePts = [[0.001, 0], [0.02, 0.05], [0.05, 0.16], [0.088, 0.3], [0.12, 0.42], [0.138, 0.51], [0.148, 0.572], [0.14, 0.615], [0.11, 0.64], [0.06, 0.656], [0.001, 0.662]];
  const rb = new THREE.Group(); rig.add(rb);
  K.add(rb, duskLathe('vsRobe', robePts, { seg: 40, n: 30, fn: robeFn, grad: [[0, 0x07050a], [0.45, 0x1e1425], [1, 0x48304f]] }), robe);
  // bone seam down the front (follows the deformed robe)
  const seam = new THREE.SplineCurve(V2(robePts)).getPoints(40).filter((p) => p.y > 0.12 && p.y < 0.58).map((p) => { const v = new THREE.Vector3(0, p.y, p.x); robeFn(v); return [v.x, v.y, v.z + 0.004]; });
  K.add(rb, duskTube('vsSeam', seam, (u) => 0.004 + 0.006 * u, { ts: 24, rs: 6 }), bone);
  // standing collar (dark outside, pale lining, bronze rim); the corners drop toward the front to open the face
  const cfn = (v) => { const d = Math.abs(Math.atan2(v.x, -v.z)), c = duskClamp((d - 0.5) / 0.8); v.y = 0.6 + (v.y - 0.6) * (1 - 0.32 * c); };
  const collarG = duskLathe('vsCollar', [[0.11, 0.6], [0.13, 0.68], [0.17, 0.77], [0.215, 0.85]], { phi0: PI - 1.3, phi: 2.6, seg: 24, n: 12, fn: cfn });
  K.add(rig, collarG, dark); K.add(rig, collarG, lav);
  const rim = duskArc(0.215, PI - 1.3, PI + 1.3, 16, 0.85).map((p) => { const v = new THREE.Vector3(...p); cfn(v); return [v.x, v.y, v.z]; });
  K.add(rig, duskTube('vsCollarRim', rim, [0.01, 0.01], { ts: 28, rs: 8 }), bronze);
  // shoulder calyx: three overlapping hooked petals per side (no more bronze balls)
  const petal = duskPetal('vsPetal', 0.22, 0.075, { curl: -0.16, hook: -0.35, cup: 0.55, thick: 0.01, base: 0.3 });
  for (const s of [-1, 1]) {
    const g = K.mirror(rig, s, [s * 0.07, 0.66, -0.01]);
    [[-0.62, 0.7, 0.78], [0.02, 0.5, 1.0], [0.66, 0.7, 0.78]].forEach(([yaw, tilt, k]) => K.add(g, petal, petalM, [0, 0, 0], k, [tilt, PI / 2 + yaw, 0, 'YXZ']));
  }
  // head: peaked hood, a large calm mask with almond eye cuts, bronze crescent crown
  const head = new THREE.Group(); head.position.set(0, 0.77, 0); rig.add(head);
  K.add(head, duskBlob('vsHood', duskSuper(0.09, 0.104, 0.094, 0.95, (v) => { if (v.z < 0) { v.y += 0.03 * (-v.z / 0.094) ** 2; v.z *= 1.12; } })), dark, [0, 0.008, -0.022]);
  const maskFn = duskSuper(0.074, 0.093, 0.062, 0.92, (v) => {
    const s = duskClamp(-v.y / 0.093); v.x *= 1 - 0.3 * s * s; v.z *= 1 - 0.12 * s;
    v.z += 0.008 * duskBump(v.y, 0.022, 0.014) * (1 - (v.x / 0.074) ** 2);
  });
  const mask = new THREE.Group(); mask.position.set(0, -0.006, 0.03); head.add(mask);
  K.add(mask, duskBlob('vsMask', maskFn), bone);
  duskEyes(K, mask, 'vsEye', maskFn, ink, acc, { lon: 0.4, lat: 0.02, dl: 0.46, dt: 0.2, slope: -0.12 });
  const crown = new THREE.Group(); crown.position.set(0, 0.108, -0.008); crown.rotation.x = -0.12; head.add(crown);
  K.add(crown, duskBlade('vsCrescent', (sh) => { sh.moveTo(-0.1, 0.085); sh.quadraticCurveTo(0, -0.13, 0.1, 0.085); sh.quadraticCurveTo(0, -0.03, -0.1, 0.085); }, 0.012, 0.007), bronze, [0, 0, 0], 1, [0, PI / 2, 0]);
  K.add(crown, duskSph(), bone, [0, 0.0, 0.016], [0.016, 0.016, 0.01]);
  // bell sleeves reaching to the orb, pale cupped hands
  const sleeve = duskTube('vsSleeve', [[0, 0, 0], [0.015, -0.08, 0.06], [-0.035, -0.15, 0.16]], (u) => 0.034 + 0.045 * u * u, { ts: 14, rs: 14, flat: 0.8 });
  const arms = [];
  for (const s of [-1, 1]) {
    const g = duskMirror(rig, s, [s * 0.15, 0.61, 0]); arms.push(g);
    K.add(g, sleeve, dark);
    K.add(g, b.g('vsCuff', () => new THREE.TorusGeometry(0.068, 0.0055, 6, 28)), bronze, [-0.035, -0.15, 0.16], [1, 0.82, 1], [-0.55, 0.3, 0]);
    duskHand(K, g, bone, [-0.06, -0.17, 0.2], 1.05, [0.2, -0.9, -0.5]);
  }
  // the void seed: black glass with a violet slit, held inside a broken bronze crescent
  const orb = new THREE.Group(); orb.position.set(0, 0.45, 0.3); rig.add(orb);
  const seedFn = duskSuper(0.07, 0.084, 0.07, 1, (v) => { const t = duskClamp(v.y / 0.084); v.x *= 1 - 0.38 * t * t; v.z *= 1 - 0.38 * t * t; v.y += 0.012 * t * t; });
  const seed = new THREE.Group(); orb.add(seed);
  b.add(seed, duskBlob('vsSeed', seedFn), seedM);
  const slit = b.add(seed, duskPatch('vsSlit', seedFn, 0, -0.05, 0.17, 1.5, { shape: (u) => Math.pow(Math.sin(PI * u), 0.5), nu: 6, nv: 10, lift: 0.001 }), acc);
  const cres = b.add(orb, duskTube('vsCres', Array.from({ length: 25 }, (_, i) => { const a = 0.55 + (TAU - 1.3) * i / 24; return [Math.cos(a) * 0.118, Math.sin(a) * 0.118, 0]; }), (u) => 0.003 + 0.012 * Math.pow(Math.sin(PI * u), 0.7), { ts: 40, rs: 8, flat: 0.55, up: [0, 0, 1] }), bronze);
  b.sprite(orb, 0xc24dff, 0.6, 0.45);
  K.done();
  return (t, a, mv) => {
    orb.position.set(0, 0.45 + Math.sin(t * 2.2) * 0.02, 0.3 + a * 0.16);
    seed.scale.setScalar(1 + a * 0.35 + Math.sin(t * 3) * 0.02); seed.rotation.y = Math.sin(t * 0.7) * 0.4;
    slit.scale.set(1 + a * 1.2, 1, 1);
    cres.rotation.set(-0.5 + Math.sin(t * 0.9) * 0.08, Math.sin(t * 0.6) * 0.25, t * 0.5 + a * 2.5);
    cres.scale.setScalar(1 + a * 0.35);
    rb.rotation.z = Math.sin(t * 1.3) * 0.035; rb.rotation.x = -0.12 * mv + Math.sin(t * 1.7) * 0.02;
    arms.forEach((g) => { g.rotation.x = -a * 0.45 + Math.sin(t * 1.1 + g.scale.x) * 0.03; g.rotation.z = g.scale.x * a * 0.15; });
    head.rotation.x = a * 0.12 + Math.sin(t * 1.1) * 0.03; head.rotation.y = Math.sin(t * 0.5) * 0.08;
  };
};

BUILD.shade_reaver = (b) => {
  const body = b.body, K = duskBatch(b, 'sr');
  const cloak = duskMat(b, 'cloth', 0, { vc: true }), dark = duskMat(b, 'lacquer', 0x22172b), voidM = duskMat(b, 'glass', 0x050307, { rough: 0.6 });
  const lav = duskMat(b, 'cloth', 0xb3a1c3), lining = duskMat(b, 'cloth', 0xa695b6, { side: THREE.BackSide });
  const steel = duskMat(b, 'bronze', 0xd6d0dc, { rough: 0.3, metal: 0.55 }), bone = duskMat(b, 'bone'), bronze = duskMat(b, 'bronze'), acc = duskMat(b, 'accent', 0xff3fb8, { ei: 1.0 });
  // long cloak: three broad swept folds, the front hem lifts, the back trails on the ground
  const cl = new THREE.Group(); body.add(cl);
  K.add(cl, duskLathe('srCloak', [[0.2, 0], [0.19, 0.06], [0.158, 0.2], [0.13, 0.34], [0.118, 0.44], [0.1, 0.52], [0.05, 0.58], [0.001, 0.6]], {
    seg: 40, n: 26, hem: [0.025, 9, 0.12], grad: [[0, 0x08060b], [0.5, 0x1d1322], [1, 0x3a2742]],
    fn: (v) => {
      const y = v.y, phi = Math.atan2(v.x, v.z), f = duskClamp((0.5 - y) / 0.46);
      const k = 1 + 0.13 * f * Math.pow(0.5 + 0.5 * Math.cos(3 * phi - 0.9 + y * 3), 3) - 0.03 * f;
      v.x *= k; v.z *= k * 0.92;
      v.y += 0.05 * duskClamp(v.z / 0.18) * duskClamp((0.14 - y) / 0.14);
      v.z -= 0.04 * duskClamp((0.2 - y) / 0.2);
    },
  }), cloak);
  const upper = new THREE.Group(); upper.position.set(0, 0.45, 0); body.add(upper);
  // capelet: seven pale hooked petals around the shoulders, open at the front
  const petal = duskPetal('srPetal', 0.18, 0.075, { curl: -0.15, hook: -0.2, cup: 0.55, thick: 0.008, base: 0.35 });
  [1.0, 1.65, 2.3, PI, -2.3, -1.65, -1.0].forEach((phi, i) => K.add(upper, petal, lav, [Math.sin(phi) * 0.07, 0.17, Math.cos(phi) * 0.06], i % 2 ? 0.88 : 1, [0.62 + (i % 2) * 0.12, phi, 0, 'YXZ']));
  // hood: dark outside, pale lining, a void face with two accent eyes, a hooked tip
  const hood = new THREE.Group(); hood.position.set(0, 0.2, 0.03); hood.rotation.x = 0.22; upper.add(hood);
  const hoodG = duskLathe('srHood', [[0.098, -0.075], [0.122, 0.0], [0.12, 0.08], [0.09, 0.155], [0.036, 0.205], [0.001, 0.22]], { phi0: 0.72, phi: TAU - 1.44, seg: 32, n: 18,
    fn: (v) => { const f = duskClamp(v.z / 0.1); v.z += 0.025 * f * duskClamp((v.y + 0.02) / 0.15); } });
  K.add(hood, hoodG, dark); K.add(hood, hoodG, lining);
  K.add(hood, duskTube('srHoodTip', [[0, 0.195, -0.01], [0, 0.245, -0.07], [0, 0.215, -0.15]], [0.042, 0.002], { ts: 12, rs: 10 }), dark);
  K.add(hood, duskSph(), voidM, [0, 0.02, -0.008], [0.088, 0.098, 0.085]);
  for (const s of [-1, 1]) K.add(hood, duskSph(), acc, [s * 0.031, 0.03, 0.073], [0.02, 0.0075, 0.007], [0, 0, -s * 0.3]);
  // bell sleeves; bone claws
  const sleeve = duskTube('srSleeve', [[0, 0, 0], [0.03, -0.06, 0.05], [0.05, -0.15, 0.13]], (u) => 0.036 + 0.03 * u * u, { ts: 12, rs: 12, flat: 0.8 });
  const claw = duskTube('srClaw', [[0, 0, 0], [0, -0.018, 0.028], [0, -0.05, 0.04]], [0.0075, 0.001], { ts: 8, rs: 6 });
  const claws = (g, p, yaw) => { const c = K.sub(g, p, [0, yaw, 0]); K.add(c, duskSph(), bone, [0, 0, 0], [0.02, 0.016, 0.022]); [-0.5, 0, 0.5].forEach((z) => K.add(c, claw, bone, [z * 0.02, 0, 0.012], 1, [0, z * 0.5, 0])); return c; };
  const armR = duskMirror(upper, 1, [0.14, 0.12, 0]), armL = duskMirror(upper, -1, [-0.14, 0.12, 0]);
  K.add(armR, sleeve, dark); K.add(armL, sleeve, dark);
  claws(armL, [0.055, -0.165, 0.15], 0.2);
  // scythe: held out at the side, the blade points forward and leans out, clear of the hood
  const sc = new THREE.Group(); sc.position.set(0.255, -0.03, 0.13); upper.add(sc);
  claws(sc, [-0.018, 0, 0.0], -1.2);
  K.add(sc, duskTube('srHaft', [[0, -0.42, 0], [0, 0.05, 0.012], [0, 0.52, -0.02]], [0.012, 0.015], { ts: 16, rs: 8 }), dark);
  for (const y of [-0.41, 0.02, 0.47]) K.add(sc, b.g('srFerrule', () => new THREE.CylinderGeometry(0.019, 0.019, 0.03, 12)), bronze, [0, y, y > 0.3 ? -0.015 : 0.008]);
  const bh = new THREE.Group(); bh.position.set(0, 0.5, -0.02); bh.rotation.set(-0.3, 0.3, 0.4); bh.scale.setScalar(0.85); sc.add(bh);
  K.add(bh, duskBlob('srSocket', duskSuper(0.026, 0.04, 0.03, 0.8)), bronze);
  K.add(bh, duskSph(), acc, [0.022, 0, 0.012], [0.011, 0.013, 0.011]);
  // blade: thick rounded spine, thin edge, gently convex. Sheet x -> forward (z), sheet z -> up (y), sheet y -> side (x).
  const bLead = duskCurve([[0.0, 0.03], [0.18, 0.1], [0.36, 0.075], [0.5, -0.02], [0.58, -0.16]]), bTrail = duskCurve([[0.0, -0.06], [0.18, -0.01], [0.36, -0.03], [0.5, -0.08], [0.58, -0.16]]);
  const blade = cached('dusk:srBladeX', () => duskSheet('srBlade', bLead, bTrail, { nu: 28, nv: 8, thick: 0.011, sec: (v) => Math.pow(Math.sin(PI * v), 0.5) * (1.35 - v), bend: (u, v) => 0.012 * Math.sin(PI * v) * Math.sqrt(Math.sin(PI * u)) }).clone().applyMatrix4(new THREE.Matrix4().set(0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1)));
  K.add(bh, blade, steel, [0, 0, 0.01]);
  K.done();
  return (t, a, mv) => {
    const sw = ease(a);
    upper.rotation.x = 0.06 + 0.14 * mv + Math.sin(t * 1.6) * 0.02; upper.rotation.y = -sw * 0.45;
    upper.position.y = 0.45 + Math.abs(Math.sin(t * 8)) * 0.02 * mv;
    cl.rotation.z = Math.sin(t * 1.4) * 0.02 + Math.sin(t * 8) * 0.03 * mv; cl.rotation.x = 0.05 * mv;
    sc.rotation.set(sw * 1.55 + Math.sin(t * 1.2) * 0.03, -sw * 0.5, -0.1 + sw * 0.6);
    armR.rotation.x = -sw * 0.6; armL.rotation.x = -0.2 + sw * 0.3;
    hood.rotation.x = 0.22 + sw * 0.15 + Math.sin(t * 1.6 - 0.6) * 0.02;
  };
};

BUILD.hex_slinger = (b) => {
  const body = b.body, K = duskBatch(b, 'hx');
  const robe = duskMat(b, 'lacquer', 0, { vc: true }), dark = duskMat(b, 'lacquer', 0x22172b), petalM = duskMat(b, 'lacquer', 0x6a5073);
  const bone = duskMat(b, 'bone'), bronze = duskMat(b, 'bronze'), ink = duskMat(b, 'ink'), acc = duskMat(b, 'accent', 0xb05cff, { ei: 1.0 });
  const rig = new THREE.Group(); body.add(rig);
  // squat mantle: oval section, leans forward, a skirt of hooked petals at the hem
  K.add(rig, duskLathe('hxMantle', [[0.165, 0], [0.198, 0.04], [0.212, 0.12], [0.2, 0.2], [0.165, 0.27], [0.11, 0.33], [0.04, 0.365], [0.001, 0.37]], {
    seg: 36, n: 24, hem: [0.03, 7, 0.1], grad: [[0, 0x0b080e], [0.5, 0x271a2e], [1, 0x48304f]],
    fn: (v) => { v.x *= 1.06; v.z *= 0.88; v.z += 0.05 * (v.y / 0.37) ** 2; },
  }), robe);
  // calyx collar: hooked petals hold the head like a bud (open at the front for the mask)
  const hp = duskPetal('hxPetal', 0.15, 0.08, { curl: 0.25, hook: 0.3, cup: 0.6, thick: 0.009, base: 0.35 });
  [1.15, 1.95, 2.75, -2.75, -1.95, -1.15].forEach((phi, i) => K.add(rig, hp, petalM, [Math.sin(phi) * 0.13, 0.31, Math.cos(phi) * 0.11 + 0.02], i % 2 ? 0.88 : 1, [-0.3, phi, 0, 'YXZ']));
  K.add(rig, b.g('hxBelt', () => new THREE.TorusGeometry(0.205, 0.012, 8, 40).rotateX(PI / 2)), bronze, [0, 0.165, 0.012], [1.07, 1, 0.9]);
  K.add(rig, duskBlob('hxClasp', duskSuper(0.022, 0.026, 0.01, 0.6)), bone, [0, 0.165, 0.2]);
  // head: dark peaked cowl, broad-browed porcelain mask with a narrow chin, short horns swept out
  const head = new THREE.Group(); head.position.set(0, 0.42, 0.05); rig.add(head);
  K.add(head, duskBlob('hxCowl', duskSuper(0.132, 0.122, 0.118, 0.92, (v) => { if (v.z < 0 && v.y > 0) v.y += 0.04 * (-v.z / 0.118) * (v.y / 0.122); })), dark, [0, 0.0, -0.04]);
  const maskFn = duskSuper(0.104, 0.112, 0.06, 0.9, (v) => {
    const s = v.y / 0.112; v.x *= 1 + 0.08 * duskClamp(s) - 0.36 * Math.pow(duskClamp(-s), 1.5); v.z *= 1 - 0.15 * duskClamp(-s);
    v.z += 0.007 * duskBump(v.y, 0.03, 0.018);
  });
  const mask = new THREE.Group(); mask.position.set(0, -0.008, 0.055); head.add(mask);
  K.add(mask, duskBlob('hxMask', maskFn), bone);
  duskEyes(K, mask, 'hxEye', maskFn, ink, acc, { lon: 0.42, lat: 0.06, dl: 0.5, dt: 0.24, slope: 0.2, litW: 0.55 });
  K.add(mask, duskPatch('hxMouth', maskFn, 0, -0.52, 0.3, 0.06), ink);
  const horn = duskTube('hxHorn', [[0, 0, 0], [0.05, 0.035, -0.01], [0.1, 0.06, -0.035], [0.135, 0.1, -0.035]], (u) => 0.03 * Math.pow(1 - u, 0.8) + 0.003, { ts: 16, rs: 10 });
  for (const s of [-1, 1]) K.add(K.mirror(head, s, [s * 0.08, 0.065, -0.012]), horn, bone);
  // arms: the right hand is open, palm up, under the floating sigil; the left holds the robe
  const sleeve = duskTube('hxSleeve', [[0, 0, 0], [0.025, -0.01, 0.08], [0.035, 0.0, 0.16]], (u) => 0.04 + 0.014 * u, { ts: 10, rs: 12, flat: 0.85 });
  const armR = duskMirror(rig, 1, [0.15, 0.27, 0.03]); K.add(armR, sleeve, dark);
  duskHand(K, armR, bone, [0.035, 0.002, 0.195], 1.15, [0, 0, 0]);
  const armL = duskMirror(rig, -1, [0.15 * -1, 0.25, 0.03]); armL.rotation.x = 0.65; K.add(armL, sleeve, dark);
  duskHand(K, armL, bone, [0.035, 0.0, 0.19], 1.1, [0, 0, 1.2]);
  // sigil: one bronze hex frame around an inset amethyst seed
  const sig = new THREE.Group(); sig.position.set(0.185, 0.39, 0.25); rig.add(sig);
  const frame = new THREE.Group(); frame.rotation.x = -0.75; sig.add(frame);
  K.add(frame, b.g('hxFrame', () => new THREE.TorusGeometry(0.072, 0.011, 6, 6)), bronze, [0, 0, 0], [1, 1, 1.6], [0, 0, PI / 6]);
  const gem = b.add(frame, b.g('hxSeed', () => { const g = new THREE.LatheGeometry(V2([[0, -0.05], [0.026, -0.005], [0.022, 0.015], [0, 0.05]]), 6).toNonIndexed(); g.computeVertexNormals(); return g; }), acc, [0, 0, 0], 1, [PI / 2, 0, 0]);
  const spr = b.sprite(sig, 0xb05cff, 0.55, 0.5);
  K.done();
  return (t, a, mv) => {
    rig.position.y = Math.abs(Math.sin(t * 9)) * 0.035 * mv; rig.rotation.x = 0.08 * mv;
    gem.rotation.y = t * 1.4; frame.rotation.z = Math.sin(t * 0.8) * 0.3;
    sig.scale.setScalar(1 + a * 0.5); sig.position.set(0.185, 0.39 + Math.sin(t * 2.1) * 0.012 + a * 0.03, 0.25 + a * 0.15);
    spr.material.opacity = (0.4 + a * 0.5) * 0.04;
    head.rotation.x = Math.sin(t * 1.5) * 0.04 - a * 0.1; head.rotation.z = Math.sin(t * 0.7) * 0.04;
    armR.rotation.x = -a * 0.3 + Math.sin(t * 2.1) * 0.03;
  };
};

BUILD.obsidian_brute = (b) => {
  const body = b.body, K = duskBatch(b, 'ob');
  const obs = duskMat(b, 'lacquer', 0, { vc: true, rough: 0.42 }); obs.clearcoat = 0.35; obs.clearcoatRoughness = 0.42;
  const stone = duskMat(b, 'stone', 0x4d4357), spire = duskMat(b, 'stone', 0xb3a6bb, { rough: 0.7 });
  const bronze = duskMat(b, 'bronze'), ink = duskMat(b, 'ink'), acc = duskMat(b, 'accent', 0xff6326, { ei: 1.2 });
  const G = [[0, 0x060408], [0.5, 0x191119], [1, 0x3b2941]];
  // legs: one tapered column each (thigh, knee, ankle), flat broad feet
  const legG = duskTube('obLeg', [[0, 0.06, 0], [0, -0.08, 0.03], [0, -0.21, 0.0]], (u) => 0.1 + 0.014 * duskBump(u, 0.35, 0.25) - 0.02 * u, { ts: 12, rs: 16, grad: [[0, 0x3b2941], [1, 0x0b080d]] });
  const footG = duskBlob('obFoot', duskSuper(0.105, 0.055, 0.135, 0.7, (v) => { if (v.y < 0) v.y *= 0.45; v.z += 0.02; }), 22, 14, G);
  const legs = [];
  for (const s of [-1, 1]) {
    const l = new THREE.Group(); l.position.set(s * 0.155, 0.3, -0.04); body.add(l); legs.push(l);
    K.add(l, legG, obs); K.add(l, footG, obs, [0, -0.255, 0.04]);
  }
  const torso = new THREE.Group(); torso.position.set(0, 0.5, 0); body.add(torso);
  // one broad wedge-shaped chest: wide shoulders, narrow waist, forward chest, hunched back
  const torsoFn = (v) => {
    const f = (a) => Math.sign(a) * Math.pow(Math.abs(a), 0.78);
    let x = f(v.x), y = f(v.y), z = f(v.z);
    x *= 0.3 * (1 - 0.32 * duskClamp(-y)); z *= 0.22 * (1 - 0.18 * duskClamp(-y)); y *= 0.27;
    if (z > 0) z += 0.045 * duskBump(y, 0.06, 0.11) * (1 - Math.abs(x) / 0.34);
    if (y > 0) y += 0.05 * (1 - (x / 0.3) ** 2) * (y / 0.27) * (z < 0 ? 1.4 : 0.5);
    v.set(x, y + 0.02, z - 0.02);
  };
  K.add(torso, duskBlob('obTorso', torsoFn, 36, 24, G), obs);
  K.add(torso, duskBlob('obHips', duskSuper(0.2, 0.13, 0.16, 0.85), 24, 16, G), obs, [0, -0.2, -0.02]);
  // kintsugi crack across the chest: bronze seam with an ember line inside, a small ember core
  const onT = (lon, lat, lift) => { const v = new THREE.Vector3(Math.sin(lon) * Math.cos(lat), Math.sin(lat), Math.cos(lon) * Math.cos(lat)), c = v.clone(); torsoFn(v); v.addScaledVector(c, lift); return [v.x, v.y, v.z]; };
  const CR = [[-0.62, 0.62], [-0.42, 0.42], [-0.5, 0.22], [-0.18, 0.08], [-0.24, -0.12], [0.06, -0.3], [0.02, -0.5]];
  K.add(torso, duskTube('obSeam', CR.map(([lo, la]) => onT(lo, la, 0.002)), (u) => 0.0085 * (1 - 0.5 * u) + 0.002, { ts: 40, rs: 6, flat: 0.5, up: [0, 0, 1] }), bronze);
  K.add(torso, duskTube('obEmber', CR.map(([lo, la]) => onT(lo, la, 0.006)), (u) => 0.0042 * (1 - 0.5 * u) + 0.001, { ts: 40, rs: 5 }), acc);
  const core = b.add(torso, duskPatch('obCore', torsoFn, -0.18, 0.08, 0.2, 0.2, { lift: 0.004 }), acc);
  b.sprite(torso, 0xff6326, 0.7, 0.45, [-0.03, 0.04, 0.27]);
  // pale stone spires on the back (five-sided, flat shaded)
  [[0, 0.25, -0.15, 1.15, 0], [-0.13, 0.2, -0.15, 0.85, -0.35], [0.13, 0.2, -0.15, 0.85, 0.35]].forEach(([x, y, z, k, rz]) => K.add(torso, duskSpire('obSpire', 0.055, 0.25), spire, [x, y, z], k, [-0.8, 0, rz]));
  // head: forward and low under one heavy brow; ember eyes in the dark recess; stone horns and tusks
  const head = new THREE.Group(); head.position.set(0, 0.17, 0.265); torso.add(head);
  K.add(head, duskBlob('obSkull', duskSuper(0.088, 0.072, 0.088, 0.85, (v) => { v.x *= 1 + 0.25 * duskClamp(-v.y / 0.072); v.z *= 1 + 0.12 * duskClamp(-v.y / 0.072); }), 24, 16, G), obs);
  K.add(head, duskBlob('obBrow', duskSuper(0.112, 0.03, 0.05, 0.7, (v) => { v.y -= 0.012 * (v.x / 0.112) ** 2; v.z -= 0.012 * (v.x / 0.112) ** 2; }), 22, 12, [[0, 0x0e0a10], [1, 0x2c1f31]]), obs, [0, 0.036, 0.048], 1, [0.3, 0, 0]);
  K.add(head, duskSph(), ink, [0, 0.008, 0.07], [0.078, 0.022, 0.024]);
  for (const s of [-1, 1]) K.add(head, duskSph(), acc, [s * 0.036, 0.009, 0.087], [0.019, 0.0075, 0.008], [0, 0, -s * 0.25]);
  const horn = duskTube('obHorn', [[0, 0, 0], [0.08, 0.015, 0.0], [0.13, 0.07, 0.05], [0.125, 0.14, 0.09]], (u) => 0.038 * Math.pow(1 - u, 0.7) + 0.003, { ts: 16, rs: 10 });
  const tusk = duskTube('obTusk', [[0, 0, 0], [0.02, -0.01, 0.04], [0.035, 0.045, 0.07]], (u) => 0.019 * (1 - u) + 0.002, { ts: 10, rs: 8 });
  for (const s of [-1, 1]) { const g = K.mirror(head, s); K.add(g, horn, stone, [0.078, 0.032, -0.005]); K.add(g, tusk, stone, [0.05, -0.045, 0.065]); }
  // arms: flat angular stone pauldron in two plates, one continuous arm (deltoid, elbow, forearm, wrist), square fist
  const shellG = duskBlob('obShell', duskSuper(1, 1, 1, 0.55, (v) => { if (v.y < 0) v.y *= 0.2; v.y -= 0.3 * (v.x * v.x); }), 26, 14);
  const armG = duskTube('obArm', [[0.01, 0.0, 0], [0.05, -0.24, 0.02], [0.045, -0.43, 0.09]], (u) => 0.085 + 0.035 * duskBump(u, 0.05, 0.2) + 0.02 * duskBump(u, 0.7, 0.15) - 0.012 * u, { ts: 20, rs: 18, grad: [[0, 0x3b2941], [0.6, 0x1a121e], [1, 0x0b080d]] });
  const fistG = duskBlob('obFist', duskSuper(0.1, 0.088, 0.105, 0.6, (v) => { if (v.z > 0.055) v.z = 0.055 + (v.z - 0.055) * 0.45; if (v.x < 0) v.x *= 1.1; v.y -= 0.01 * duskClamp(v.z / 0.06); }), 26, 18, G);
  const arms = [];
  for (const s of [-1, 1]) {
    const arm = duskMirror(torso, s, [s * 0.3, 0.15, 0]); arms.push(arm);
    K.add(arm, armG, obs);
    K.add(arm, shellG, stone, [0.025, 0.055, 0], [0.15, 0.06, 0.145], [0, 0, -0.38]);
    K.add(arm, shellG, stone, [0.07, 0.0, 0.0], [0.12, 0.05, 0.13], [0, 0, -0.8]);
    K.add(arm, b.g('obBand', () => new THREE.TorusGeometry(0.075, 0.016, 10, 32).rotateX(PI / 2)), bronze, [0.045, -0.425, 0.088], 1, [-0.15, 0, 0]);
    K.add(arm, fistG, obs, [0.045, -0.5, 0.105], 1, [0.15, 0, 0]);
    K.add(arm, duskSph(), obs, [-0.05, -0.48, 0.13], [0.03, 0.036, 0.04], [0, 0.5, 0]);
  }
  K.done();
  let prev = 0, hand = 1;
  return (t, a, mv) => {
    if (a > 0.5 && prev <= 0.5) hand ^= 1; prev = a;
    const sl = ease(a), w = Math.sin(t * 5) * mv;
    legs[0].rotation.x = w * 0.4; legs[1].rotation.x = -w * 0.4;
    torso.position.y = 0.5 + Math.abs(Math.sin(t * 5)) * 0.035 * mv; torso.rotation.z = w * 0.05;
    torso.rotation.y = (hand ? -1 : 1) * sl * 0.32;
    core.scale.setScalar(1 + sl * 0.5 + Math.sin(t * 2.4) * 0.08);
    arms.forEach((g, i) => {
      const strike = i === hand, idle = Math.sin(t * 1.5 + i * 1.3) * 0.04;
      g.rotation.x = (strike ? -sl * 1.55 : sl * 0.4) + (i ? -w : w) * 0.4 + idle;
      g.rotation.z = strike ? -sl * 0.15 : 0;
    });
    torso.rotation.x = 0.22 + sl * 0.18 + Math.sin(t * 2.3) * 0.015; head.rotation.x = -0.15 - sl * 0.12;
  };
};

BUILD.night_wyrm = (b) => {
  const body = b.body, K = duskBatch(b, 'wy');
  b.scale = 1.1;
  const skin = duskMat(b, 'lacquer', 0, { vc: true }), headM = duskMat(b, 'lacquer', 0, { vc: true }), bone = duskMat(b, 'bone');
  const acc = duskMat(b, 'accent', 0x3fffd0, { ei: 1.0 });
  const wtex = duskTex('wyrmWing2', 128, 64, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, '#1d1422'); gr.addColorStop(0.6, '#352338'); gr.addColorStop(1, '#55395a');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    const n = duskNoise(64, 8, 3);
    for (let i = 0; i < 64 * 32; i++) { const x = i % 64, y = Math.floor(i / 64); g.fillStyle = `rgba(10,4,14,${(n[i] * 0.22).toFixed(3)})`; g.fillRect(x * 2, y * 2, 2, 2); }
    const e = g.createLinearGradient(0, h, 0, 0); e.addColorStop(0, 'rgba(184,160,206,0.4)'); e.addColorStop(0.12, 'rgba(184,160,206,0)'); g.fillStyle = e; g.fillRect(0, 0, w, h);
  });
  const wingM = duskMat(b, 'lacquer', 0xffffff, { map: wtex, side: THREE.DoubleSide, rough: 0.6 }); wingM.clearcoat = 0.25;
  // body: one smooth tube that bends every frame (own geometry per instance); normals follow the bend
  const N = 40, R = 14, z0 = 0.3, z1 = -0.72;
  const rad = (u) => (u < 0.18 ? 0.056 + 0.03 * Math.sin((u / 0.18) * PI / 2) : 0.086 * Math.pow(Math.max(0, 1 - (u - 0.18) / 0.82), 1.15) + 0.005);
  const base = cached('dusk:wyrmTube', () => {
    const pos = [], col = [], idx = [], c = new THREE.Color(), top = new THREE.Color(0x150e19), mid = new THREE.Color(0x3d2742), bel = new THREE.Color(0xd9cfdc);
    for (let i = 0; i <= N; i++) for (let j = 0; j <= R; j++) {
      const u = i / N, th = (j / R) * TAU, r = rad(u);
      pos.push(Math.cos(th) * r, Math.sin(th) * r * 0.85, z0 + (z1 - z0) * u);
      const s = -Math.sin(th); c.copy(top).lerp(mid, Math.min(1, Math.max(0, s + 0.8))).lerp(bel, Math.min(1, Math.max(0, (s - 0.25) * 2.2)));
      col.push(c.r, c.g, c.b);
    }
    for (let i = 0; i < N; i++) for (let j = 0; j < R; j++) { const a = i * (R + 1) + j, d = a + R + 1; idx.push(a, d, a + 1, a + 1, d, d + 1); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  });
  const geo = base.clone(), bp = base.attributes.position.array, gp = geo.attributes.position, gn = geo.attributes.normal;
  skin.addEventListener('dispose', () => geo.dispose());
  const seamFix = () => { for (let i = 0; i <= N; i++) { const a = i * (R + 1), z = a + R; const x = gn.getX(a) + gn.getX(z), y = gn.getY(a) + gn.getY(z), w = gn.getZ(a) + gn.getZ(z), l = Math.hypot(x, y, w) || 1; gn.setXYZ(a, x / l, y / l, w / l); gn.setXYZ(z, x / l, y / l, w / l); } };
  const root = new THREE.Group(); body.add(root);
  const tube = b.add(root, geo, skin); tube.frustumCulled = false;
  const off = new Float32Array((N + 1) * 2);
  // three large swept dorsal spines and the tail blade follow the bend
  const spineG = duskTube('wySpine', [[0, 0, 0.02], [0, 0.05, -0.02], [0, 0.085, -0.09]], (u) => 0.022 * Math.pow(1 - u, 0.9) + 0.001, { ts: 10, rs: 8, flat: 0.45 });
  const spines = [[0.13, 1.15], [0.27, 0.9], [0.41, 0.65]].map(([u, k]) => { const m = b.add(root, spineG, bone, [0, 0, 0], k); m.userData.i = Math.round(u * N); return m; });
  const tail = b.add(root, duskBlade('wyTail', (sh) => { sh.moveTo(0.02, 0.0); sh.quadraticCurveTo(-0.04, 0.07, -0.13, 0); sh.quadraticCurveTo(-0.04, -0.07, 0.02, 0); }, 0.004, 0.005), wingM);
  tail.rotation.z = PI / 2;
  // head: wedge skull with brow ridges, wide bone jaw, glowing slit eyes, swept horns, a hooked frill
  const head = new THREE.Group(); head.position.set(0, 0.005, z0 + 0.02); head.scale.setScalar(1.3); root.add(head);
  const HG = [[0, 0x150e19], [0.6, 0x2a1b30], [1, 0x4a3252]];
  const skullFn = duskSuper(0.052, 0.04, 0.105, 0.85, (v) => {
    const t = duskClamp(v.z / 0.105); v.x *= 1 - 0.45 * t; v.y *= 1 - 0.28 * t; if (v.y > 0) v.y *= 0.85;
    v.y += 0.013 * duskBump(v.z, 0.005, 0.03) * duskBump(Math.abs(v.x), 0.034, 0.016);
  });
  K.add(head, duskBlob('wySkull', skullFn, 28, 18, HG), headM, [0, 0.006, 0.045]);
  const jaw = new THREE.Group(); jaw.position.set(0, -0.022, 0.01); head.add(jaw);
  K.add(jaw, duskBlob('wyJaw', duskSuper(0.04, 0.014, 0.085, 0.8, (v) => { v.x *= 1 - 0.4 * duskClamp(v.z / 0.085); }), 28, 18, HG), headM, [0, -0.006, 0.062]);
  K.add(jaw, duskSph(), acc, [0, 0.006, 0.058], [0.032, 0.007, 0.055]);
  for (const s of [-1, 1]) K.add(head, duskSph(), acc, [s * 0.036, 0.017, 0.062], [0.01, 0.0065, 0.02], [0.15, -s * 0.45, 0]);
  const horn = duskTube('wyHorn', [[0, 0, 0], [0.02, 0.03, -0.06], [0.04, 0.035, -0.17]], [0.019, 0.002], { ts: 12, rs: 8 });
  const frill = duskPetal('wyFrill', 0.085, 0.035, { curl: 0.25, hook: 0.2, cup: 0.5, thick: 0.006 });
  for (const s of [-1, 1]) { const g = K.mirror(head, s, [s * 0.03, 0.028, 0.0]); K.add(g, horn, bone); K.add(g, frill, bone, [0.015, -0.025, -0.02], 1, [-0.2, PI - 0.7, 0.4, 'YXZ']); }
  // bat wings: curved thick membrane, bone arm and fingers
  const lead = duskCurve([[0.02, 0.06], [0.2, 0.13], [0.36, 0.08], [0.52, -0.08]]);
  const trail0 = duskCurve([[0.02, -0.13], [0.18, -0.24], [0.34, -0.25], [0.48, -0.18], [0.52, -0.08]]);
  const trail = (u) => { const A = lead(u), C = trail0(u), k = 0.28 * Math.pow(Math.sin(3 * PI * u), 2); return [C[0] + (A[0] - C[0]) * k, C[1] + (A[1] - C[1]) * k]; };
  const bend = (u, v) => 0.035 * Math.sin(PI * v) * (1 - u * 0.4) + 0.04 * u * u;
  const wingG = duskSheet('wyWing', lead, trail, { nu: 30, nv: 8, thick: 0.007, bend, taper: (u) => 1 - u * 0.7 });
  const onW = (fn, u, v, dy) => { const A = lead(u), C = fn(u); return [A[0] + (C[0] - A[0]) * v, bend(u, v) + dy, A[1] + (C[1] - A[1]) * v]; };
  const armBone = duskTube('wyArm', [0, 0.25, 0.5, 0.75, 1].map((u) => onW(lead, u, 0, 0.008)), (u) => 0.016 * (1 - u) + 0.004, { ts: 20, rs: 8 });
  const fingers = [1 / 3, 2 / 3].map((u, k) => duskTube('wyFinger' + k, [onW(lead, 0.55, 0, 0.008), onW(trail, (0.55 + u) / 2, 0.5, 0.008), onW(trail, u, 1, 0.004)], [0.008, 0.003], { ts: 12, rs: 6 }));
  const wings = [];
  for (const s of [-1, 1]) {
    const mir = duskMirror(root, s, [s * 0.03, 0.035, 0.12]);
    const w = new THREE.Group(); mir.add(w); wings.push({ w, mir, s });
    K.add(w, wingG, wingM); K.add(w, armBone, bone); fingers.forEach((f) => K.add(w, f, bone));
  }
  K.done();
  const iWing = Math.round(((0.12 - z0) / (z1 - z0)) * N);
  return (t, a, mv) => {
    const ph = t * (3.0 + mv * 1.5);
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      off[i * 2] = Math.sin(ph - i * 0.32) * 0.075 * (0.12 + u * 1.1);
      off[i * 2 + 1] = Math.sin(ph * 0.8 - i * 0.22) * 0.025 * (0.3 + u) - a * 0.06 * (1 - u) * (1 - u);
    }
    for (let i = 0; i <= N; i++) for (let j = 0; j <= R; j++) { const id = i * (R + 1) + j; gp.setXYZ(id, bp[id * 3] + off[i * 2], bp[id * 3 + 1] + off[i * 2 + 1], bp[id * 3 + 2]); }
    gp.needsUpdate = true; geo.computeVertexNormals(); seamFix();
    for (const m of spines) {
      const i = m.userData.i, r = rad(i / N), j = Math.min(N, i + 1);
      m.position.set(off[i * 2], off[i * 2 + 1] + r * 0.75, z0 + (z1 - z0) * i / N);
      m.rotation.set(-(off[j * 2 + 1] - off[i * 2 + 1]) * 8, (off[j * 2] - off[i * 2]) * 10, 0);
    }
    tail.position.set(off[N * 2], off[N * 2 + 1], z1 + 0.01);
    tail.rotation.y = -(off[N * 2] - off[(N - 2) * 2]) * 6;
    head.position.x = off[0]; head.position.y = 0.005 + off[1]; head.position.z = z0 + 0.02 + a * 0.08;
    head.rotation.y = Math.sin(ph + 0.4) * 0.12; head.rotation.x = -a * 0.25;
    jaw.rotation.x = 0.08 + a * 0.6;
    const f = Math.sin(t * (5 + mv * 3 + a * 2)) * 0.5 + 0.1;
    for (const { w, mir, s } of wings) { w.rotation.z = f; mir.position.x = s * 0.03 + off[iWing * 2]; mir.position.y = 0.035 + off[iWing * 2 + 1]; }
    root.rotation.x = -0.04 - a * 0.12;
  };
};

BUILD.dread_moth = (b) => {
  const body = b.body, K = duskBatch(b, 'dm');
  const fur = duskMat(b, 'cloth', 0, { vc: true }), ruff = duskMat(b, 'cloth', 0xd9cce6), eyes = duskMat(b, 'glass');
  const bronze = duskMat(b, 'bronze');
  const FG = [[0, 0x140c18], [0.6, 0x2a1b31], [1, 0x45304d]];
  // wing art: dark root, scale mottling, veins, a pale wavy line, muted rose eyespot; only a thin pale edge
  const nz = duskNoise(128, 16, 5);
  const mottle = (g, w, h, a) => { for (let i = 0; i < 128 * 64; i++) { const x = i % 128, y = Math.floor(i / 128); g.fillStyle = `rgba(${nz[i] > 0.5 ? '214,196,226' : '12,6,18'},${(Math.abs(nz[i] - 0.5) * a).toFixed(3)})`; g.fillRect((x / 128) * w, (y / 64) * h, w / 128 + 0.5, h / 64 + 0.5); } };
  const fore = duskTex('mothFore2', 256, 128, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, '#120a16'); gr.addColorStop(0.35, '#2b1b31'); gr.addColorStop(0.8, '#4a3352'); gr.addColorStop(1, '#5c4264');
    g.fillStyle = gr; g.fillRect(0, 0, w, h); mottle(g, w, h, 0.35);
    g.strokeStyle = 'rgba(12,6,16,0.6)'; g.lineWidth = 1.6;
    for (let k = 0; k < 7; k++) { g.beginPath(); g.moveTo(0, h * 0.55); g.quadraticCurveTo(w * 0.45, h * (0.55 + (k - 3) * 0.09), w, h * (0.06 + k * 0.145)); g.stroke(); }
    g.strokeStyle = 'rgba(205,188,214,0.55)'; g.lineWidth = 2.5; g.beginPath();
    for (let y = 0; y <= h; y += 4) { const x = w * 0.78 + Math.sin(y * 0.25) * 4; if (y) g.lineTo(x, y); else g.moveTo(x, y); } g.stroke();
    g.fillStyle = 'rgba(200,184,214,0.5)'; g.fillRect(0, h * 0.96, w, h * 0.04);
    const ex = w * 0.58, ey = h * 0.5;
    g.fillStyle = '#d8cbc0'; g.beginPath(); g.ellipse(ex, ey, 22, 20, 0, 0, TAU); g.fill();
    g.fillStyle = '#170d1c'; g.beginPath(); g.ellipse(ex, ey, 16, 14.5, 0, 0, TAU); g.fill();
    g.fillStyle = '#9c5670'; g.beginPath(); g.ellipse(ex, ey, 7, 6.5, 0, 0, TAU); g.fill();
    g.fillStyle = 'rgba(255,240,246,0.7)'; g.beginPath(); g.arc(ex - 3, ey - 3, 2, 0, TAU); g.fill();
  });
  const hind = duskTex('mothHind2', 128, 128, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, '#1c1222'); gr.addColorStop(1, '#5e4566');
    g.fillStyle = gr; g.fillRect(0, 0, w, h); mottle(g, w, h, 0.25);
    const rr = g.createLinearGradient(0, h, 0, 0); rr.addColorStop(0, 'rgba(14,6,20,0.7)'); rr.addColorStop(0.35, 'rgba(14,6,20,0)'); g.fillStyle = rr; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(200,184,214,0.45)'; g.fillRect(0, 0, w, h * 0.05);
    g.fillStyle = '#170d1c'; g.beginPath(); g.arc(w * 0.62, h * 0.5, 11, 0, TAU); g.fill();
    g.fillStyle = '#9c5670'; g.beginPath(); g.arc(w * 0.62, h * 0.5, 5.5, 0, TAU); g.fill();
  });
  const foreM = duskMat(b, 'cloth', 0xffffff, { map: fore, side: THREE.DoubleSide });
  const hindM = duskMat(b, 'cloth', 0xffffff, { map: hind, side: THREE.DoubleSide });
  // body: furry thorax, lobed pale ruff, banded abdomen, big glossy eyes
  K.add(body, duskBlob('mThorax', duskSuper(0.08, 0.075, 0.1, 0.95), 24, 16, FG), fur, [0, 0, 0.03]);
  const ruffG = cached('dusk:mRuff2', () => {
    const g = new THREE.TorusGeometry(0.06, 0.042, 14, 36), p = g.attributes.position, v = new THREE.Vector3(), c = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const th = Math.atan2(v.y, v.x); c.set(Math.cos(th) * 0.06, Math.sin(th) * 0.06, 0); v.sub(c).multiplyScalar(1 + 0.16 * Math.sin(th * 11) * (0.5 + 0.5 * Math.sin(th * 3 + 1))).add(c); p.setXYZ(i, v.x, v.y, v.z); }
    return duskNormals(g);
  });
  K.add(body, ruffG, ruff, [0, 0.005, 0.1], [1, 1, 0.8]);
  const head = new THREE.Group(); head.position.set(0, 0.0, 0.15); body.add(head);
  K.add(head, duskBlob('mHead', duskSuper(0.05, 0.048, 0.048, 0.95), 20, 14, FG), fur);
  for (const s of [-1, 1]) K.add(head, duskSph(), eyes, [s * 0.036, 0.008, 0.022], 0.03);
  const ant = duskTube('mAnt', [[0, 0, 0], [0.03, 0.06, 0.03], [0.08, 0.1, 0.05], [0.13, 0.1, 0.02]], [0.0055, 0.003], { ts: 14, rs: 6 });
  const feather = duskPetal('mFeather', 0.1, 0.022, { cup: 0.4, thick: 0.003, base: 0.5 });
  for (const s of [-1, 1]) { const g = K.mirror(head, s, [s * 0.018, 0.035, 0.02]); K.add(g, ant, bronze); K.add(g, feather, bronze, [0.03, 0.06, 0.03], 1, [-0.4, 1.0, 0.2, 'YXZ']); }
  const abd = new THREE.Group(); abd.position.set(0, -0.005, -0.04); abd.rotation.x = -PI / 2 + 0.25; body.add(abd);
  K.add(abd, duskLathe('mAbd', [[0.001, 0], [0.055, 0.03], [0.07, 0.1], [0.06, 0.2], [0.03, 0.28], [0.001, 0.3]], { seg: 28, n: 20, grad: [[0, 0x45304d], [1, 0x140c18]] }), fur);
  K.add(abd, b.g('mBand1', () => new THREE.TorusGeometry(0.07, 0.006, 8, 28).rotateX(PI / 2)), bronze, [0, 0.11, 0]);
  K.add(abd, b.g('mBand2', () => new THREE.TorusGeometry(0.058, 0.005, 8, 28).rotateX(PI / 2)), bronze, [0, 0.19, 0]);
  // wings: hooked (falcate) forewing with the eyespot, rounder hindwing
  const fLead = duskCurve([[0.03, 0.06], [0.2, 0.18], [0.4, 0.25], [0.56, 0.23], [0.62, 0.15]]), fTrail = duskCurve([[0.03, -0.03], [0.25, -0.06], [0.44, -0.01], [0.56, 0.08], [0.62, 0.15]]);
  const hLead = duskCurve([[0.03, -0.0], [0.18, -0.05], [0.34, -0.1]]), hTrail = duskCurve([[0.03, -0.08], [0.09, -0.24], [0.22, -0.31], [0.32, -0.22], [0.34, -0.1]]);
  const wb = (u, v) => 0.03 * Math.sin(PI * v) + 0.03 * u * u;
  const foreG = duskSheet('mFore2', fLead, fTrail, { nu: 26, nv: 12, thick: 0.007, bend: wb, taper: (u) => 1 - u * 0.6 });
  const hindG = duskSheet('mHind2', hLead, hTrail, { nu: 18, nv: 12, thick: 0.006, bend: wb, taper: (u) => 1 - u * 0.6 });
  const wings = [];
  for (const s of [-1, 1]) {
    const mir = duskMirror(body, s, [s * 0.04, 0.03, 0.06]);
    const w = new THREE.Group(); mir.add(w); const w2 = new THREE.Group(); w2.position.y = -0.012; mir.add(w2);
    b.add(w, foreG, foreM); b.add(w2, hindG, hindM); wings.push(w, w2);
  }
  const dust = b.sprite(body, 0xff8ae2, 1.3, 0.0, [0, 0, 0]);
  K.done();
  return (t, a, mv) => {
    const sp = t * (3.6 + mv * 1.5), open = duskClamp(a * 1.8);
    const f = (Math.sin(sp) * 0.5 + 0.12) * (1 - open) + 0.02 * open, f2 = (Math.sin(sp - 0.5) * 0.45 + 0.08) * (1 - open) - 0.04 * open;
    wings[0].rotation.z = wings[2].rotation.z = f; wings[1].rotation.z = wings[3].rotation.z = f2;
    wings[0].rotation.x = wings[2].rotation.x = -0.08 * Math.sin(sp + 1) * (1 - open);
    head.rotation.x = Math.sin(t * 2) * 0.05 - a * 0.15;
    abd.rotation.x = -PI / 2 + 0.25 + Math.sin(t * 2.2 - 0.6) * 0.05;
    dust.material.opacity = a * 0.04; dust.scale.setScalar(1.3 + a * 1.4);
  };
};

BUILD.bone_siren = (b) => {
  const body = b.body, K = duskBatch(b, 'sn');
  const gown = duskMat(b, 'lacquer', 0, { vc: true, rough: 0.5 }); gown.clearcoat = 0.25; gown.clearcoatRoughness = 0.45;
  const dark = duskMat(b, 'lacquer', 0x22172b), hairM = duskMat(b, 'cloth', 0x1d1324), bone = duskMat(b, 'bone'), ink = duskMat(b, 'ink');
  const bronze = duskMat(b, 'bronze'), acc = duskMat(b, 'accent', 0xff4f9a, { ei: 1.0 });
  const fin = duskMat(b, 'bone', 0xd8c8e6, { side: THREE.DoubleSide, rough: 0.5 });
  // mermaid gown: narrow at the hips, flares to a fin-like scalloped hem
  const gw = new THREE.Group(); body.add(gw);
  K.add(gw, duskLathe('snGown', [[0.21, 0], [0.22, 0.03], [0.17, 0.12], [0.11, 0.26], [0.085, 0.38], [0.08, 0.46], [0.072, 0.5]],
    { seg: 36, n: 24, hem: [0.06, 7, 0.16], grad: [[0, 0x0a070d], [0.4, 0x241628], [1, 0x43284a]], fn: (v) => { v.z *= 0.9; } }), gown);
  K.add(body, b.g('snBelt', () => new THREE.TorusGeometry(0.073, 0.009, 8, 32).rotateX(PI / 2)), bronze, [0, 0.5, 0], [1, 1, 0.9]);
  const upper = new THREE.Group(); upper.position.set(0, 0.5, 0); body.add(upper);
  // bodice: wide at the shoulders; rib plates follow its surface, a sternum, collar bones
  const TP = [[0.068, -0.02], [0.074, 0.04], [0.086, 0.1], [0.098, 0.15], [0.09, 0.185], [0.045, 0.212], [0.001, 0.222]], SX = 1.25, SZ = 0.8;
  const prof = new THREE.SplineCurve(V2(TP)).getPoints(60);
  const Rat = (y) => { let best = prof[0]; for (const p of prof) if (Math.abs(p.y - y) < Math.abs(best.y - y)) best = p; return best.x; };
  K.add(upper, duskLathe('snTorso', TP, { seg: 28, n: 18, fn: (v) => { v.x *= SX; v.z *= SZ; } }), dark);
  const sides = [K.mirror(upper, -1), K.mirror(upper, 1)];
  [[0.15, 1.95], [0.118, 2.05], [0.086, 1.95], [0.054, 1.65]].forEach(([y0, a1], k) => {
    const pts = Array.from({ length: 7 }, (_, i) => { const a = 0.16 + (a1 - 0.16) * i / 6, y = y0 - 0.03 * (a - 0.16), r = Rat(y) + 0.004; return [Math.sin(a) * r * SX, y, Math.cos(a) * r * SZ]; });
    const rib = duskTube('snRib' + k, pts, (u) => 0.0115 * (1 - u * 0.65), { ts: 16, rs: 8, flat: 0.45 });
    for (const g of sides) K.add(g, rib, bone);
  });
  K.add(upper, duskTube('snSternum', [0.17, 0.13, 0.09, 0.05].map((y) => [0, y, Rat(y) * SZ + 0.004]), [0.014, 0.008], { ts: 10, rs: 8, flat: 0.45, up: [1, 0, 0] }), bone);
  const clav = duskTube('snClav', [[0, 0.172, Rat(0.172) * SZ], [0.06, 0.182, 0.045], [0.118, 0.178, 0.0]], [0.008, 0.006], { ts: 10, rs: 6 });
  for (const g of sides) { K.add(g, clav, bone); K.add(g, duskSph(), bone, [0.12, 0.172, 0], [0.026, 0.022, 0.026]); }
  const heart = b.add(upper, duskSph(), acc, [-0.02, 0.1, 0.07], [0.02, 0.024, 0.012]);
  K.add(upper, duskTube('snNeck', [[0, 0.2, 0], [0, 0.24, 0.005], [0, 0.28, 0.012]], [0.022, 0.019], { ts: 6, rs: 10 }), bone);
  // head: skull face with deep sockets, an open singing mouth, dark hair, a fan crest of fins
  const head = new THREE.Group(); head.position.set(0, 0.33, 0.012); upper.add(head);
  const skullFn = duskSuper(0.07, 0.08, 0.074, 0.95, (v) => {
    const s = v.y / 0.08; v.x *= 1 + 0.08 * duskBump(s, -0.1, 0.25) - 0.3 * Math.pow(duskClamp(-s - 0.2), 1.4); v.z *= 1 + 0.08 * duskClamp(-s);
  });
  K.add(head, duskBlob('snSkull', skullFn), bone);
  duskEyes(K, head, 'snEye', skullFn, ink, null, { lon: 0.38, lat: 0.04, dl: 0.44, dt: 0.5, shape: (u) => Math.pow(Math.sin(PI * u), 0.5), lift: 0.001 });
  const mouth = new THREE.Group(); head.add(mouth);
  K.add(mouth, duskPatch('snMouth', skullFn, 0, -0.6, 0.5, 0.5, { shape: (u) => Math.pow(Math.sin(PI * u), 0.5), lift: 0.001 }), ink);
  K.add(mouth, duskPatch('snMouthLit', skullFn, 0, -0.63, 0.24, 0.2, { shape: (u) => Math.pow(Math.sin(PI * u), 0.5), lift: 0.002 }), acc);
  K.add(head, duskBlob('snHairCap', duskSuper(0.074, 0.08, 0.072, 0.95, (v) => { if (v.z > 0.03) v.z = 0.03 + (v.z - 0.03) * 0.2; })), hairM, [0, 0.014, -0.02]);
  const lock = duskTube('snLock', [[0, 0, 0], [0, -0.1, -0.05], [0, -0.24, -0.04], [0, -0.4, -0.09]], (u) => 0.03 * (1 - u) + 0.006, { ts: 18, rs: 10, flat: 0.6, up: [0, 0, 1] });
  const hair = [-0.75, 0, 0.75].map((an) => { const g = new THREE.Group(); g.position.set(Math.sin(an) * 0.05, 0.0, -0.05); g.rotation.y = an; head.add(g); b.add(g, lock, hairM, [0, 0, 0], [1, 1 - Math.abs(an) * 0.2, 1]); return g; });
  const finG = duskSheet('snFin', () => [0, 0], (u) => { const an = 1.0 + u * 2.0, R = 0.2 * (1 + 0.14 * Math.cos(u * TAU * 2.5)) * (0.75 + 0.25 * Math.sin(u * PI)); return [Math.sin(an) * R, Math.cos(an) * R]; },
    { nu: 30, nv: 8, thick: 0.006, bend: (u, v) => 0.012 * Math.sin(u * TAU * 2.5) * v });
  for (const s of [-1, 1]) { const g = K.mirror(head, s, [s * 0.045, 0.045, -0.035]); K.add(g, finG, fin, [0, 0, 0], 0.95, [0, -0.6, PI / 2 - 0.85]); }
  // slender bone arms, long fingers
  const arm = duskTube('snArm', [[0, 0, 0], [0.05, -0.08, 0.04], [0.08, -0.04, 0.13], [0.06, 0.01, 0.19]], (u) => 0.016 - 0.006 * u, { ts: 16, rs: 8 });
  const finger = duskTube('snFinger', [[0, 0, 0], [0, 0.012, 0.03], [0, 0.005, 0.055]], [0.0045, 0.0015], { ts: 6, rs: 5 });
  const arms = [];
  for (const s of [-1, 1]) {
    const g = duskMirror(upper, s, [s * 0.12, 0.17, 0]); arms.push(g); K.add(g, arm, bone);
    K.add(g, duskSph(), bone, [0.06, 0.012, 0.192], [0.014, 0.01, 0.018]);
    [-0.45, 0, 0.45].forEach((y) => K.add(g, finger, bone, [0.06 + y * 0.012, 0.012, 0.2], 1, [-0.3, y, 0]));
  }
  // song rings
  const rings = [];
  for (let i = 0; i < 3; i++) rings.push(b.add(body, b.g('snSonic', () => new THREE.TorusGeometry(0.16, 0.009, 8, 48)), duskMat(b, 'veil', 0xff6bb5, { opacity: 0.55 - i * 0.12 }), [0, 0.78, 0.3]));
  K.done();
  return (t, a, mv) => {
    const sp = 0.7 + a * 2;
    rings.forEach((r, i) => { const ph = (t * sp + i / 3) % 1; r.position.z = 0.16 + ph * 0.5; const k = (0.35 + ph * (0.7 + a * 0.8)) * Math.min(1, a * 1.6); r.scale.set(k, k, 1); r.visible = k > 0.04; });
    head.rotation.z = Math.sin(t * 1.3) * 0.06; head.rotation.x = -0.08 - a * 0.12;
    mouth.scale.set(1, 1 + a * 0.4, 1);
    hair.forEach((h, i) => { h.rotation.x = 0.1 + mv * 0.4 + Math.sin(t * 2.2 - 0.7 - i * 0.5) * 0.08; h.rotation.z = -Math.sin(t * 1.3 - 0.9) * 0.1; });
    gw.rotation.y = Math.sin(t * 1.2) * 0.08; gw.position.y = Math.abs(Math.sin(t * 9)) * 0.02 * mv;
    upper.rotation.x = 0.06 * mv - a * 0.08;
    arms.forEach((g) => { g.rotation.x = -a * 0.5 + Math.sin(t * 1.7 + g.scale.x) * 0.04; g.rotation.z = g.scale.x * (0.1 + a * 0.35); });
    heart.scale.set(0.02, 0.024, 0.012).multiplyScalar(1 + Math.sin(t * 4) * 0.1 + a * 0.4);
  };
};

BUILD.dusk_spirit = (b) => {
  const body = b.body, K = duskBatch(b, 'as');
  const ftex = duskTex('ashFlame', 4, 128, (g, w, h) => {
    const gr = g.createLinearGradient(0, h, 0, 0);
    gr.addColorStop(0, '#16101a'); gr.addColorStop(0.38, '#2e1b2c'); gr.addColorStop(0.62, '#8a3328'); gr.addColorStop(0.84, '#e36d30'); gr.addColorStop(1, '#ffcf8a');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
  });
  const flame = duskMat(b, 'flame', 0, { map: ftex, ei: 0.4 }), ash = duskMat(b, 'bone', 0xd8cfcc, { rough: 0.8 }), hole = duskMat(b, 'ink', 0x0a0608);
  const acc = duskMat(b, 'accent', 0xffa040, { ei: 1.1 });
  const root = new THREE.Group(); root.position.y = 0.12; body.add(root);
  // flame body: three-lobed section that twists upward, so the silhouette really spirals
  const f1 = b.add(root, duskLathe('asOuter2', [[0.001, 0], [0.04, 0.04], [0.11, 0.13], [0.155, 0.27], [0.135, 0.43], [0.08, 0.59], [0.03, 0.74], [0.001, 0.86]], {
    seg: 40, n: 26, fn: (v) => {
      const y = v.y, t = y / 0.86, phi = Math.atan2(v.x, v.z), k = 1 + 0.22 * Math.min(1, t * 1.6) * Math.sin(3 * phi + t * 5.5);
      v.x *= k; v.z *= k * 0.88;
      const an = y * 2.2, c = Math.cos(an), s = Math.sin(an), x = v.x * c - v.z * s, z = v.x * s + v.z * c; v.x = x - 0.1 * y * y; v.z = z - 0.12 * y * y;
    },
  }), flame);
  // three unequal flat tongues bending in different directions; only the tall one reaches the bright tip
  const tg = [
    ['asT0', [[0, 0, 0], [0.03, 0.13, -0.02], [0.0, 0.27, -0.08], [-0.06, 0.38, -0.07]], 0.055, 1.0, [0.05, 0.42, -0.02], [1, 0, 0]],
    ['asT1', [[0, 0, 0], [0.05, 0.08, 0.0], [0.11, 0.15, -0.03], [0.12, 0.22, -0.08]], 0.045, 0.82, [0.06, 0.36, 0.02], [0, 0, 1]],
    ['asT2', [[0, 0, 0], [-0.05, 0.07, -0.02], [-0.1, 0.12, -0.06], [-0.1, 0.18, -0.12]], 0.04, 0.74, [-0.07, 0.38, -0.01], [0, 0, 1]],
  ];
  const tongues = tg.map(([n, pts, r0, vl, p, up], i) => { const m = b.add(root, duskTube(n, pts, (u) => r0 * Math.pow(1 - u, 0.85) + 0.001, { ts: 18, rs: 10, flat: 0.5, up, uvLen: vl }), flame, p); m.userData.i = i; return m; });
  // ash mask: a curved plate with a chipped corner, a crack, dark eye holes with ember eyes
  const face = new THREE.Group(); face.position.set(0, 0.335, 0.15); root.add(face);
  const curve = (x, y) => -2.2 * (1.2 * x * x + 0.8 * y * y);
  K.add(face, cached('dusk:asMask', () => {
    const P = [[-0.085, 0.06], [-0.058, 0.108], [0.0, 0.124], [0.036, 0.116], [0.05, 0.088], [0.066, 0.098], [0.092, 0.05], [0.09, -0.02], [0.06, -0.08], [0.02, -0.114], [-0.02, -0.114], [-0.064, -0.076], [-0.094, -0.01]];
    const sh = new THREE.Shape(); sh.moveTo(P[0][0], P[0][1]); for (let i = 1; i < P.length; i++) sh.lineTo(P[i][0], P[i][1]); sh.closePath();
    const g = new THREE.ExtrudeGeometry(sh, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.007, bevelSize: 0.007, bevelSegments: 3, curveSegments: 4 });
    g.translate(0, 0, -0.006); const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) + curve(p.getX(i), p.getY(i)));
    return duskNormals(g);
  }), ash);
  const onMask = (x, y, dz = 0) => [x, y, 0.013 + curve(x, y) + dz];
  for (const s of [-1, 1]) {
    K.add(face, duskSph(), hole, onMask(s * 0.042, 0.02, -0.004), [0.03, 0.021, 0.009], [0, 0, -s * 0.35]);
    K.add(face, duskSph(), acc, onMask(s * 0.04, 0.018, 0.0), [0.013, 0.0085, 0.006], [0, 0, -s * 0.35]);
  }
  K.add(face, duskSph(), hole, onMask(0, -0.055, -0.003), [0.022, 0.01, 0.007]);
  K.add(face, duskTube('asCrack', [[0.058, 0.093], [0.05, 0.07], [0.056, 0.05], [0.047, 0.036]].map(([x, y]) => onMask(x, y, -0.0015)), [0.0028, 0.0012], { ts: 10, rs: 5 }), hole);
  b.sprite(root, 0xff6a2a, 1.0, 0.35, [0, 0.35, 0]);
  const ember = [];
  for (let i = 0; i < 5; i++) ember.push(duskBall(b, root, acc, [0, 0, 0], 0.014));
  K.done();
  return (t, a, mv) => {
    const fl = (m, k, sp, s0) => m.scale.set(s0 * (1 + Math.sin(t * sp) * 0.05 + a * 0.2), s0 * (1 + Math.sin(t * sp * 1.3 + k) * 0.08 + a * 0.25), s0 * (1 + a * 0.2));
    fl(f1, 0, 7, 1); f1.rotation.y = Math.sin(t * 1.3) * 0.25;
    tongues.forEach((m, i) => { fl(m, i, 8 + i * 2.1, 1); m.rotation.set(Math.sin(t * (2.3 + i)) * 0.12, Math.sin(t * 1.1 + i * 2) * 0.3, Math.sin(t * (3.1 + i * 0.7) + i) * 0.14); });
    root.rotation.x = 0.15 * mv + a * 0.35;
    face.position.z = 0.15 + a * 0.04; face.rotation.z = Math.sin(t * 0.9) * 0.05;
    ember.forEach((e, i) => { const ph = (t * 0.5 + i * 0.37) % 1, an = i * 2.4 + t * 0.8; e.position.set(Math.cos(an) * (0.24 - ph * 0.12), 0.1 + ph * 0.9, Math.sin(an) * (0.24 - ph * 0.12) - ph * 0.1); e.scale.setScalar(0.016 * (1 - ph) + 0.002); });
  };
};

// ---------------------------------------------------------------- SPIRITS & MIMIC (original designs)
// Spirits are neutral: they keep their own colors; the side only tints a small accent.
// Style: sculpted miniatures in the Dawn / Dusk family. Static masses are single sculpted meshes
// (signed distance fields with smooth unions, meshed once and cached), so no sphere joints show.
// Colour blocking, cavity shading (AO) and mottling are baked into vertex colours.
const sideTint = (b, dawnC, duskC) => (b.dawn ? dawnC : duskC);
const spClamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
const spStep = (e0, e1, x) => { const t = spClamp((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
const spMix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// Material with neutral colors (no side remap). Registered like b.mat, so hurt flash and dissolve work.
function spiritMat(b, o) {
  const m = new THREE.MeshPhysicalMaterial({
    color: o.color, roughness: o.rough ?? 0.45, metalness: o.metal ?? 0,
    clearcoat: o.cc ?? 0.2, clearcoatRoughness: o.ccr ?? 0.35, envMapIntensity: o.env ?? 0.7,
    emissive: o.em ?? 0x000000, emissiveIntensity: o.em !== undefined ? (o.ei ?? 0.6) : 0,
    sheen: o.sheen ?? 0, sheenColor: new THREE.Color(o.sheenColor ?? 0xffffff), sheenRoughness: o.sheenRough ?? 0.5,
    vertexColors: !!o.vc, side: o.side ?? THREE.FrontSide,
    bumpMap: o.bump ?? null, bumpScale: o.bs ?? 1, roughnessMap: o.rmap ?? null,
    transparent: (o.op ?? 1) < 1, opacity: o.op ?? 1, depthWrite: (o.op ?? 1) >= 1,
  });
  m.userData.base = { em: m.emissive.clone(), ei: m.emissiveIntensity, op: m.opacity, col: m.color.clone(), ghost: false, tr: m.transparent };
  b.mats.push(m);
  return m;
}

// ---- noise (deterministic) ----
function spiritHash(i, j, k) {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function spiritNoise(x, y, z) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), H = spiritHash;
  let u = x - i, v = y - j, w = z - k; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v); w = w * w * (3 - 2 * w);
  const l = (a, c, t) => a + (c - a) * t;
  return l(l(l(H(i, j, k), H(i + 1, j, k), u), l(H(i, j + 1, k), H(i + 1, j + 1, k), u), v),
    l(l(H(i, j, k + 1), H(i + 1, j, k + 1), u), l(H(i, j + 1, k + 1), H(i + 1, j + 1, k + 1), u), v), w);
}
const spiritFbm = (x, y, z) => 0.55 * spiritNoise(x, y, z) + 0.3 * spiritNoise(x * 2.1 + 5.2, y * 2.1, z * 2.1) + 0.15 * spiritNoise(x * 4.3, y * 4.3 + 1.7, z * 4.3);

// Seamless grain map (data texture for bump / roughness): soft mineral mottling, no scratches.
let _spGrain = null;
function spiritGrain() {
  if (_spGrain) return _spGrain;
  const N = 128, c = document.createElement('canvas'); c.width = c.height = N;
  const g = c.getContext('2d'), img = g.createImageData(N, N);
  const per = (x, y, p, s) => { // tileable value noise with period p
    const i = Math.floor(x), j = Math.floor(y); let u = x - i, v = y - j; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
    const h = (a, b2) => spiritHash(((a % p) + p) % p, ((b2 % p) + p) % p, s);
    return h(i, j) + (h(i + 1, j) - h(i, j)) * u + (h(i, j + 1) - h(i, j) + (h(i + 1, j + 1) - h(i, j + 1) - h(i + 1, j) + h(i, j)) * u) * v;
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const v = 0.45 * per(x / N * 8, y / N * 8, 8, 1) + 0.35 * per(x / N * 16, y / N * 16, 16, 2) + 0.2 * per(x / N * 32, y / N * 32, 32, 3);
    const o = (y * N + x) * 4, k = Math.round(spClamp(0.5 + (v - 0.5) * 1.4) * 255);
    img.data[o] = img.data[o + 1] = img.data[o + 2] = k; img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  _spGrain = new THREE.CanvasTexture(c); _spGrain.colorSpace = THREE.NoColorSpace;
  _spGrain.wrapS = _spGrain.wrapT = THREE.RepeatWrapping;
  return _spGrain;
}

// ---- signed distance kit (negative inside) ----
function sdEll(x, y, z, rx, ry, rz) { // ellipsoid (good approximation)
  const ax = x / rx, ay = y / ry, az = z / rz, k0 = Math.sqrt(ax * ax + ay * ay + az * az);
  const bx = ax / rx, by = ay / ry, bz = az / rz, k1 = Math.sqrt(bx * bx + by * by + bz * bz);
  return k1 > 1e-9 ? (k0 * (k0 - 1)) / k1 : -Math.min(rx, ry, rz);
}
function sdCap(x, y, z, ax, ay, az, bx, by, bz, ra, rb) { // capsule a -> b, radius ra -> rb
  const px = x - ax, py = y - ay, pz = z - az, dx = bx - ax, dy = by - ay, dz = bz - az;
  const t = spClamp((px * dx + py * dy + pz * dz) / (dx * dx + dy * dy + dz * dz));
  const qx = px - dx * t, qy = py - dy * t, qz = pz - dz * t;
  return Math.sqrt(qx * qx + qy * qy + qz * qz) - (ra + (rb - ra) * t);
}
const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
const smax = (a, b, k) => -smin(-a, -b, k);

// Mesh a distance function f(x, y, z) with surface nets on a grid of cell h inside box
// [x0, y0, z0, x1, y1, z1]. Vertices are projected onto the surface; normals come from the SDF
// gradient (smooth, no seams). o.paint(x, y, z, nx, ny, nz, ao) -> [r, g, b] vertex colour (sRGB).
// o.uv: scale of box-projected UVs (for the grain map). o.group(x, y, z) -> material group of a triangle.
function spiritSculpt(f, box, h, o = {}) {
  const [x0, y0, z0, x1, y1, z1] = box;
  const nx = Math.ceil((x1 - x0) / h) + 1, ny = Math.ceil((y1 - y0) / h) + 1, nz = Math.ceil((z1 - z0) / h) + 1;
  const F = new Float32Array(nx * ny * nz), id = (i, j, k) => i + nx * (j + ny * k);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) F[id(i, j, k)] = f(x0 + i * h, y0 + j * h, z0 + k * h);
  const cx = nx - 1, cy = ny - 1, cell = new Int32Array(cx * cy * (nz - 1)).fill(-1), V = [], cv = new Float32Array(8);
  const E = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let neg = 0;
    for (let c = 0; c < 8; c++) { const v = F[id(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1))]; cv[c] = v; if (v < 0) neg++; }
    if (neg === 0 || neg === 8) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (let e = 0; e < 24; e += 2) {
      const a = E[e], c = E[e + 1], va = cv[a], vb = cv[c];
      if ((va < 0) === (vb < 0)) continue;
      const t = va / (va - vb);
      sx += (a & 1) + ((c & 1) - (a & 1)) * t; sy += ((a >> 1) & 1) + (((c >> 1) & 1) - ((a >> 1) & 1)) * t; sz += ((a >> 2) & 1) + (((c >> 2) & 1) - ((a >> 2) & 1)) * t; n++;
    }
    cell[i + cx * (j + cy * k)] = V.length / 3;
    V.push(x0 + (i + sx / n) * h, y0 + (j + sy / n) * h, z0 + (k + sz / n) * h);
  }
  const C = (i, j, k) => cell[i + cx * (j + cy * k)], I = [];
  const quad = (a, b2, c, d, flip) => {
    if (a < 0 || b2 < 0 || c < 0 || d < 0) return;
    if (flip) I.push(a, d, c, a, c, b2); else I.push(a, b2, c, a, c, d);
  };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const v0 = F[id(i, j, k)] < 0;
    if (i < nx - 1 && j > 0 && k > 0 && j < ny - 1 && k < nz - 1 && v0 !== (F[id(i + 1, j, k)] < 0)) quad(C(i, j - 1, k - 1), C(i, j, k - 1), C(i, j, k), C(i, j - 1, k), !v0);
    if (j < ny - 1 && i > 0 && k > 0 && i < nx - 1 && k < nz - 1 && v0 !== (F[id(i, j + 1, k)] < 0)) quad(C(i - 1, j, k - 1), C(i - 1, j, k), C(i, j, k), C(i, j, k - 1), !v0);
    if (k < nz - 1 && i > 0 && j > 0 && i < nx - 1 && j < ny - 1 && v0 !== (F[id(i, j, k + 1)] < 0)) quad(C(i - 1, j - 1, k), C(i, j - 1, k), C(i, j, k), C(i - 1, j, k), !v0);
  }
  // project vertices onto the surface, gradient normals, colours
  const nv = V.length / 3, N = new Float32Array(nv * 3), P = new Float32Array(V), e = h * 0.5;
  const grad = (x, y, z, out) => {
    out[0] = f(x + e, y, z) - f(x - e, y, z); out[1] = f(x, y + e, z) - f(x, y - e, z); out[2] = f(x, y, z + e) - f(x, y, z - e);
    const l = Math.hypot(out[0], out[1], out[2]) || 1; out[0] /= l; out[1] /= l; out[2] /= l;
  };
  const g = [0, 0, 0], Cc = o.paint ? new Float32Array(nv * 3) : null;
  for (let v = 0; v < nv; v++) {
    let x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
    grad(x, y, z, g); const d = f(x, y, z);
    if (Math.abs(d) < h) { x -= g[0] * d; y -= g[1] * d; z -= g[2] * d; grad(x, y, z, g); }
    P[v * 3] = x; P[v * 3 + 1] = y; P[v * 3 + 2] = z; N[v * 3] = g[0]; N[v * 3 + 1] = g[1]; N[v * 3 + 2] = g[2];
    if (Cc) {
      let occ = 0; // cavity shading: how much the SDF closes in along the normal
      for (const [dd, w] of [[0.012, 0.5], [0.03, 0.35], [0.06, 0.15]]) occ += w * spClamp((dd - f(x + g[0] * dd, y + g[1] * dd, z + g[2] * dd)) / dd);
      const col = o.paint(x, y, z, g[0], g[1], g[2], spClamp(1 - occ * 1.15, 0.3, 1));
      Cc[v * 3] = col[0] ** 2.2; Cc[v * 3 + 1] = col[1] ** 2.2; Cc[v * 3 + 2] = col[2] ** 2.2; // paint is sRGB
    }
  }
  // triangles (shorter diagonal of each quad was not needed: surface nets quads are near planar)
  let tris = [];
  for (let t = 0; t < I.length; t += 3) tris.push(t);
  if (o.group) {
    const gi = new Map();
    for (const t of tris) {
      const a = I[t] * 3, b2 = I[t + 1] * 3, c = I[t + 2] * 3;
      gi.set(t, o.group((P[a] + P[b2] + P[c]) / 3, (P[a + 1] + P[b2 + 1] + P[c + 1]) / 3, (P[a + 2] + P[b2 + 2] + P[c + 2]) / 3));
    }
    tris = tris.sort((p, q) => gi.get(p) - gi.get(q));
    o._gi = gi;
  }
  const geo = new THREE.BufferGeometry();
  if (o.uv) { // non-indexed: each triangle takes the box projection of its main normal axis
    const n3 = tris.length * 3, pos = new Float32Array(n3 * 3), nor = new Float32Array(n3 * 3), uv = new Float32Array(n3 * 2), col = Cc ? new Float32Array(n3 * 3) : null;
    let w = 0;
    for (const t of tris) {
      const a = I[t], b2 = I[t + 1], c = I[t + 2];
      const ux = P[b2 * 3] - P[a * 3], uy = P[b2 * 3 + 1] - P[a * 3 + 1], uz = P[b2 * 3 + 2] - P[a * 3 + 2];
      const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
      const fx = Math.abs(uy * vz - uz * vy), fy = Math.abs(uz * vx - ux * vz), fz = Math.abs(ux * vy - uy * vx);
      const ax = fx >= fy && fx >= fz ? 0 : fy >= fz ? 1 : 2;
      for (const v of [a, b2, c]) {
        for (let q = 0; q < 3; q++) { pos[w * 3 + q] = P[v * 3 + q]; nor[w * 3 + q] = N[v * 3 + q]; if (col) col[w * 3 + q] = Cc[v * 3 + q]; }
        const X = P[v * 3], Y = P[v * 3 + 1], Z = P[v * 3 + 2];
        uv[w * 2] = (ax === 0 ? Z : X) * o.uv; uv[w * 2 + 1] = (ax === 1 ? Z : Y) * o.uv; w++;
      }
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); if (col) geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  } else {
    const idx = []; for (const t of tris) idx.push(I[t], I[t + 1], I[t + 2]);
    geo.setAttribute('position', new THREE.BufferAttribute(P, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(N, 3));
    if (Cc) geo.setAttribute('color', new THREE.BufferAttribute(Cc, 3));
    geo.setIndex(idx);
  }
  if (o.group) { // material groups (triangles are sorted by group)
    let start = 0, cur = null, n = 0;
    for (const t of tris) { const gq = o._gi.get(t); if (gq !== cur) { if (cur !== null) geo.addGroup(start * 3, n * 3, cur); cur = gq; start += n; n = 0; } n++; }
    if (cur !== null) geo.addGroup(start * 3, n * 3, cur);
  }
  geo.computeBoundingSphere();
  return geo;
}

// Average the normals of vertices at the same position (removes UV seams and flat faces).
function spiritSmooth(g) {
  g.computeVertexNormals();
  const p = g.attributes.position, n = g.attributes.normal, acc = new Map();
  const key = (i) => Math.round(p.getX(i) * 2e4) + ',' + Math.round(p.getY(i) * 2e4) + ',' + Math.round(p.getZ(i) * 2e4);
  for (let i = 0; i < p.count; i++) {
    const k = key(i); let v = acc.get(k); if (!v) acc.set(k, (v = [0, 0, 0]));
    v[0] += n.getX(i); v[1] += n.getY(i); v[2] += n.getZ(i);
  }
  for (let i = 0; i < p.count; i++) { const v = acc.get(key(i)), l = Math.hypot(v[0], v[1], v[2]) || 1; n.setXYZ(i, v[0] / l, v[1] / l, v[2] / l); }
  return g;
}
// Vertex color gradient: f(x, y, z) -> [r, g, b] (multiplies the material color).
function spiritShade(g, f) {
  const p = g.attributes.position, c = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { const v = f(p.getX(i), p.getY(i), p.getZ(i)); c[i * 3] = v[0]; c[i * 3 + 1] = v[1]; c[i * 3 + 2] = v[2]; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}
// Tube along a curve with radius r(t) (0 = start, 1 = end). flat / flatN squash the cross-section.
function spiritTube(curve, n, radial, rFn, flat = 1, flatN = 1) {
  const fr = curve.computeFrenetFrames(n, false), pos = [], idx = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, P = curve.getPointAt(t), N = fr.normals[i], Bn = fr.binormals[i], r = rFn(t);
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * TAU, c = Math.cos(a) * r * flatN, s = Math.sin(a) * r * flat;
      pos.push(P.x + N.x * c + Bn.x * s, P.y + N.y * c + Bn.y * s, P.z + N.z * c + Bn.z * s);
    }
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < radial; j++) {
    const a = i * (radial + 1) + j, c = a + radial + 1;
    idx.push(a, a + 1, c, c, a + 1, c + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  return spiritSmooth(g);
}
const spiritCurve = (pts, closed = false) => new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])), closed, 'centripetal');
// Leaf / fin: grows along +z from the origin, wide on x, thin on y, bends up (+y) to the tip.
// o.rib: raised centre rib (0..1), o.tip: taper, o.shade(u) -> colour along the length.
function spiritPetal(b, name, len, wid, thick, bend = 0, o = {}) {
  return b.g(name, () => {
    const g = new THREE.SphereGeometry(1, o.ws ?? 22, o.hs ?? 14).rotateX(PI / 2), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), u = (z + 1) / 2;
      const taper = (1 - (o.tip ?? 0.45) * u * u) * (o.base ? Math.min(1, 0.35 + u * 3) : 1);
      const rib = 1 + (o.rib ?? 0) * (1 - Math.abs(x)) * (y > 0 ? 1 : 0.3);
      const side = (o.curl ?? 0) * x * x * len;
      p.setXYZ(i, x * wid * taper, y * thick * (1 - 0.6 * u) * rib + bend * u * u * len + side, u * len);
    }
    spiritSmooth(g);
    return o.shade ? spiritShade(g, (x, y, z) => o.shade(z / len, x / wid)) : g;
  });
}
// Flat ribbon along a curve; the width is horizontal (good read from the top camera).
function spiritRibbon(curve, n, wFn, twist = 0) {
  const pos = [], idx = [], up = new THREE.Vector3(0, 1, 0), side = new THREE.Vector3(), T = new THREE.Vector3();
  for (let i = 0; i <= n; i++) {
    const t = i / n, P = curve.getPointAt(t); curve.getTangentAt(t, T);
    side.crossVectors(T, up).normalize().applyAxisAngle(T, twist * Math.sin(t * PI));
    const w = wFn(t);
    pos.push(P.x - side.x * w, P.y - side.y * w, P.z - side.z * w, P.x + side.x * w, P.y + side.y * w, P.z + side.z * w);
    if (i < n) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
// Attack envelope from the decaying attack value a (1 = strike moment, falls to 0 in ~0.2 s):
// strike pose near a = 1, follow-through overshoot in the middle, settle at 0.
const spiritStrike = (a) => ({ hit: ease(spClamp((a - 0.35) / 0.65)), follow: Math.sin(spClamp(a) * PI) * (1 - a) * 2 });

// Veil Mimic: a hooded veil with a sculpted split mask (ivory half, obsidian half), slender hands
// (the ivory hand raised to cast) and an eclipse halo behind the hood.
BUILD.veil_mimic = (b) => {
  const body = b.body;
  b.scale = 1.22;
  const cloth = spiritMat(b, { color: 0x2b2434, rough: 0.72, cc: 0.08, ccr: 0.6, sheen: 0.35, sheenColor: 0x8a7ca0, sheenRough: 0.5, env: 0.7, vc: true });
  const lining = spiritMat(b, { color: sideTint(b, 0xb89660, 0x8a6fbf), rough: 0.6, sheen: 0.3, sheenColor: 0xffffff, side: THREE.BackSide, vc: true });
  const ivory = spiritMat(b, { color: 0xf0e9dc, rough: 0.42, cc: 0.4, ccr: 0.3, env: 0.75 });
  const onyx = spiritMat(b, { color: 0x262030, rough: 0.28, cc: 0.7, ccr: 0.12, metal: 0.1, env: 1.2 });
  const voidM = spiritMat(b, { color: 0x0a0810, rough: 0.95, cc: 0, env: 0.1 });
  const brass = spiritMat(b, { color: 0xb98d4c, rough: 0.4, metal: 0.9, cc: 0, env: 1.0 });
  const eyeGlow = spiritMat(b, { color: sideTint(b, 0xffe2a0, 0xd9c2ff), em: sideTint(b, 0xffc861, 0xb48cff), ei: 0.9, rough: 0.4, cc: 0 });
  const ribbonM = spiritMat(b, { color: sideTint(b, 0xb89660, 0x8a6fbf), rough: 0.6, cc: 0.05, sheen: 0.4, sheenColor: 0xffffff, sheenRough: 0.5, side: THREE.DoubleSide });
  const center = new THREE.Group(); center.position.y = 0.28; body.add(center);
  // cloth shading: darker hem, lighter shoulders, deep fold valleys
  const clothShade = (y, fold) => { const k = 0.55 + 0.45 * spStep(-0.32, 0.12, y); const f = 0.8 + 0.26 * fold; return [k * f, k * f, k * f * 1.02]; };
  // cloak: elliptical bell with three broad asymmetric folds, longer at the back, upper part leans forward
  const fold3 = (phi) => 0.55 * Math.sin(phi * 3 + 0.5) + 0.3 * Math.sin(phi * 2 - 1.1) + 0.15 * Math.sin(phi * 5 + 2.0);
  const cloakGeo = b.g('cloak', () => {
    const prof = [[0.222, -0.31], [0.2, -0.22], [0.168, -0.11], [0.142, -0.02], [0.132, 0.04], [0.122, 0.085], [0.098, 0.115], [0.072, 0.14], [0.062, 0.16]];
    const g = new THREE.LatheGeometry(new THREE.SplineCurve(V2(prof)).getPoints(20), 48), p = g.attributes.position;
    const fv = new Float32Array(p.count);
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), phi = Math.atan2(x, z), r = Math.hypot(x, z);
      const k = ease(spClamp((0.06 - y) / 0.37)), fd = fold3(phi);
      const rr = r * (1 + 0.13 * k * fd);
      const back = (1 - Math.cos(phi)) / 2;
      const yy = y - k * (0.045 * back - 0.018 * fd);
      const lean = 0.035 * ease(spClamp((y + 0.31) / 0.45));
      p.setXYZ(i, Math.sin(phi) * rr * 1.1, yy, Math.cos(phi) * rr * 0.9 + lean);
      fv[i] = fd * k;
    }
    spiritSmooth(g);
    let i = 0; return spiritShade(g, (x, y) => clothShade(y, fv[i++]));
  });
  const cloakG = new THREE.Group(); center.add(cloakG);
  b.add(cloakG, cloakGeo, cloth); b.add(cloakG, cloakGeo, lining);
  // capelet over the shoulders: pointed front panel, shorter at the sides
  const capeGeo = b.g('cape', () => {
    const prof = [[0.148, -0.03], [0.143, 0.02], [0.134, 0.07], [0.11, 0.11], [0.08, 0.14], [0.067, 0.162]];
    const g = new THREE.LatheGeometry(new THREE.SplineCurve(V2(prof)).getPoints(14), 50), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), phi = Math.atan2(x, z), r0 = Math.hypot(x, z);
      const k = spClamp((0.07 - y) / 0.1), lobe = Math.pow(Math.abs(Math.cos(phi * 2.5)), 1.5);
      const yy = y + k * (0.045 - 0.075 * lobe), r = r0 * (1 - 0.04 * k * (1 - lobe));
      const lean = 0.035 * ease(spClamp((y + 0.31) / 0.45));
      p.setXYZ(i, Math.sin(phi) * r * 1.1, yy, Math.cos(phi) * r * 0.9 + lean);
    }
    spiritSmooth(g);
    return spiritShade(g, (x, y) => { const k = 0.72 + 0.38 * spStep(-0.06, 0.16, y); return [k * 1.04, k, k * 1.08]; });
  });
  b.add(cloakG, capeGeo, cloth);
  // brass eclipse clasp at the front of the capelet
  b.add(cloakG, b.g('clasp', () => new THREE.TorusGeometry(0.016, 0.0045, 8, 24)), brass, [0, 0.1, 0.147], 1, [-0.4, 0, 0]);
  b.add(cloakG, b.g('claspB', () => new THREE.SphereGeometry(0.011, 12, 8)), onyx, [0.004, 0.101, 0.15]);
  // hood: open at the front, peak swept back, a soft rolled rim (no metal trim)
  const hoodPts = [[0.084, 0.11], [0.124, 0.165], [0.146, 0.24], [0.138, 0.315], [0.108, 0.375], [0.06, 0.412], [0.004, 0.43]];
  const OPEN = 1.05;
  const head = new THREE.Group(); head.position.set(0, -0.045, 0.035); head.scale.setScalar(1.18); center.add(head);
  const peak = (x, y, z) => { const k = spClamp((y - 0.28) / 0.15); return [x * (1 - 0.25 * k * k), y + 0.03 * k * k, z - 0.11 * k * k]; };
  const hoodGeo = b.g('hood', () => {
    const g = new THREE.LatheGeometry(new THREE.SplineCurve(V2(hoodPts)).getPoints(18), 32, OPEN, TAU - 2 * OPEN), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const q = peak(p.getX(i), p.getY(i), p.getZ(i)); p.setXYZ(i, q[0], q[1], q[2]); }
    spiritSmooth(g);
    return spiritShade(g, (x, y, z) => { const k = 0.62 + 0.4 * spStep(0.1, 0.4, y) - 0.1 * spStep(0, -0.12, z); return [k, k, k * 1.03]; });
  });
  b.add(head, hoodGeo, cloth); b.add(head, hoodGeo, lining);
  b.add(head, b.g('hoodRim', () => {
    const prof = new THREE.SplineCurve(V2(hoodPts)).getPoints(18);
    const L = prof.map((v) => peak(v.x * Math.sin(OPEN), v.y, v.x * Math.cos(OPEN)));
    const R = prof.map((v) => peak(-v.x * Math.sin(OPEN), v.y, v.x * Math.cos(OPEN))).reverse();
    return spiritShade(spiritTube(spiritCurve([...L, ...R.slice(1)]), 48, 6, (t) => 0.0085 + 0.004 * Math.sin(t * PI)), () => [0.95, 0.92, 1]);
  }), cloth);
  b.add(head, b.g('void', () => new THREE.SphereGeometry(0.11, 16, 12)), voidM, [0, 0.255, -0.05], [1, 1.12, 0.85]);
  // sculpted split mask: brow band, nose ridge, cheekbones, shallow eye sockets, narrow chin
  const MZ = 0.07;
  const maskF = (x, y, z) => {
    const yc = y < 0 ? 1 + y * 1.6 : 1; // narrower towards the chin
    let d = sdEll(x / yc, y, z, 0.088, 0.114, MZ) * yc;
    d = smin(d, sdEll(x, y - 0.024, z - 0.032, 0.08, 0.022, 0.035), 0.04);
    d = smin(d, sdCap(x, y, z, 0, 0.015, 0.06, 0, -0.03, 0.068, 0.008, 0.012), 0.03);
    for (const s of [-1, 1]) d = smax(d, -sdEll(x - s * 0.036, y - 0.002, z - 0.078, 0.028, 0.014, 0.02), 0.02);
    d = smax(d, -sdEll(x, y + 0.072, z - 0.067, 0.022, 0.0035, 0.02), 0.006); // closed mouth line
    return smax(d, -z - 0.005, 0.01);
  };
  const maskGeo = b.g('mask', () => spiritSculpt(maskF, [-0.1, -0.125, -0.02, 0.1, 0.125, 0.095], 0.0094, { group: (x) => (x < 0 ? 0 : 1) }));
  const faceG = new THREE.Group(); faceG.position.set(0, 0.265, 0.088); center.add(faceG); // the mask stays still, the hood moves
  const mask = new THREE.Group(); mask.scale.setScalar(1.08); faceG.add(mask);
  b.add(mask, maskGeo, [ivory, onyx]);
  b.add(mask, b.g('seam', () => {
    const pts = []; for (let i = 0; i <= 14; i++) { const y = -0.98 + i * 0.14; const yy = y * 0.112; let z = 0; for (let k = 0; k < 30; k++) { z += 0.004; if (maskF(0, yy, z) > 0) break; } pts.push([0, yy, z + 0.0005]); }
    return spiritTube(spiritCurve(pts), 48, 6, (t) => 0.0034 * (1 - 0.45 * Math.abs(t - 0.5)));
  }), brass);
  const almond = b.g('almond', () => spiritSmooth(new THREE.SphereGeometry(1, 16, 10).scale(0.021, 0.0075, 0.008)));
  const eyes = [-1, 1].map((s) => b.add(mask, almond, s < 0 ? voidM : eyeGlow, [s * 0.036, -0.002, 0.06], 1, [0, s * 0.45, s * -0.16]));
  b.add(mask, b.g('tear', () => spiritSmooth(new THREE.SphereGeometry(1, 10, 8).scale(0.0042, 0.011, 0.004))), voidM, [-0.05, -0.03, 0.062], 1, [0, -0.5, 0.25]);
  // sleeves and slender hands
  const handF = (s) => (x, y, z) => {
    let d = sdEll(x, y + 0.018, z, 0.011, 0.022, 0.017);
    for (let k = 0; k < 4; k++) { const zz = -0.011 + k * 0.0075, l = 0.066 - Math.abs(k - 1.3) * 0.008; d = smin(d, sdCap(x, y, z, 0, -0.032, zz, s * 0.004, -l, zz + 0.008, 0.0042, 0.003), 0.007); }
    return smin(d, sdCap(x, y, z, s * 0.006, -0.012, 0.014, s * 0.012, -0.036, 0.026, 0.0046, 0.0034), 0.008);
  };
  const hands = [-1, 1].map((s, i) => {
    const sh = new THREE.Group(); sh.position.set(s * 0.13, 0.09, 0.025); cloakG.add(sh);
    const end = [s * 0.035, -0.15, 0.1];
    b.add(sh, b.g('sleeve' + i, () => spiritShade(spiritTube(spiritCurve([[0, 0.012, -0.01], [s * 0.03, -0.05, 0.03], [s * 0.03, -0.11, 0.07], end]), 26, 14, (t) => 0.03 + 0.026 * t * t), (x, y) => { const k = 0.55 + 0.45 * spStep(-0.15, 0.02, y); return [k, k, k * 1.03]; })), cloth);
    const hand = new THREE.Group(); hand.position.set(end[0], end[1] + 0.004, end[2] + 0.01); sh.add(hand);
    b.add(hand, b.g('hand' + i, () => spiritSculpt(handF(s), [-0.03, -0.085, -0.03, 0.03, 0.01, 0.045], 0.0049, {})), i ? onyx : ivory, [0, 0, 0], 1.2, [0.35, s * 0.5, 0]);
    return { sh, hand, s };
  });
  // eclipse halo well behind the hood (clear gap, no double outline)
  const haloT = new THREE.Group(); haloT.position.set(0, 0.39, -0.25); haloT.rotation.x = -0.3; center.add(haloT);
  const halo = new THREE.Group(); haloT.add(halo);
  b.add(halo, b.g('haloRing', () => new THREE.TorusGeometry(0.16, 0.0075, 6, 56, TAU * 0.86).rotateZ(PI / 2 + TAU * 0.07)), brass);
  const beadGeo = b.g('bead', () => new THREE.SphereGeometry(0.022, 14, 10));
  const beads = new THREE.Group(); halo.add(beads);
  b.add(beads, beadGeo, ivory, [Math.cos(PI / 2 - 0.36) * 0.16, Math.sin(PI / 2 - 0.36) * 0.16, 0]);
  b.add(beads, beadGeo, onyx, [Math.cos(PI / 2 + 0.36) * 0.16, Math.sin(PI / 2 + 0.36) * 0.16, 0]);
  // two veil ribbons flowing back from the shoulders
  const ribbons = [-1, 1].map((s) => {
    const g = new THREE.Group(); g.position.set(s * 0.1, 0.1, -0.02); center.add(g);
    const end = [s * 0.16, -0.3, -0.14];
    const geo = b.g('rib' + s, () => spiritRibbon(spiritCurve([[0, 0, 0], [s * 0.06, -0.08, -0.02], [s * 0.11, -0.17, -0.06], [s * 0.15, -0.25, -0.1], end]), 40, (t) => 0.024 * (1 - t * 0.5), s * 0.9));
    b.add(g, geo, ribbonM);
    return g;
  });

  return (t, a, mv) => {
    const { hit, follow } = spiritStrike(a);
    center.position.y = 0.28 + Math.sin(t * 1.1) * 0.01 - hit * 0.01;
    cloakG.rotation.z = Math.sin(t * 0.9) * 0.035; cloakG.rotation.x = Math.sin(t * 0.7 + 1) * 0.03 - mv * 0.12 + hit * 0.06;
    cloakG.scale.set(1 + hit * 0.14 + Math.sin(t * 1.6) * 0.015, 1 - hit * 0.04, 1 + hit * 0.14 + Math.sin(t * 1.6 + 1) * 0.015);
    head.rotation.z = Math.sin(t * 0.6) * 0.05; head.rotation.x = Math.sin(t * 0.5 + 2) * 0.04 - hit * 0.08;
    faceG.position.z = 0.088 + hit * 0.06 - follow * 0.015; faceG.position.y = 0.265 + Math.sin(t * 0.6 + 0.5) * 0.004;
    mask.rotation.y = Math.tanh(Math.sin(t * 0.3) * 2.5) * 0.2 * (1 - hit); mask.rotation.z = Math.sin(t * 0.45 + 2) * 0.06;
    mask.scale.setScalar(1 + hit * 0.12);
    halo.rotation.z = Math.sin(t * 0.25) * 0.5 + hit * 1.2; halo.scale.setScalar(1 + hit * 0.2);
    beads.rotation.z = Math.sin(t * 0.4) * 0.15;
    const bl = (t % 5.1) < 0.12 ? 0.15 : 1;
    eyes.forEach((e) => { e.scale.y = bl * (1 + hit * 0.7); });
    hands.forEach(({ sh, hand, s }, i) => {
      const cast = i === 0 ? hit : 0, up = i === 0 ? 0.75 : 0; // the ivory hand is raised and casts
      sh.rotation.x = -up + Math.sin(t * 0.8 + i * 2) * 0.05 - cast * 0.6 + follow * (i === 0 ? 0.25 : 0) - mv * 0.15;
      sh.rotation.z = s * (Math.sin(t * 0.7 + i) * 0.03 + cast * 0.2 - up * 0.25);
      hand.rotation.x = i === 0 ? -0.9 - cast * 0.6 + Math.sin(t * 0.6) * 0.1 : Math.sin(t * 0.9) * 0.08;
    });
    ribbons.forEach((g, i) => {
      const s = i ? 1 : -1;
      g.rotation.x = Math.sin(t * 1.3 + i) * 0.1 - mv * 0.45 + hit * 0.2 + follow * 0.15;
      g.rotation.y = s * (Math.sin(t * 1.0 + i * 2) * 0.08 - hit * 0.25);
      g.rotation.z = s * (Math.sin(t * 1.7 + i) * 0.07 + hit * 0.3);
    });
  };
};

// Stone Spirit: a hunched guardian carved from river stone: one sculpted torso, a heavy brow over
// amber eyes, long arms with flat knuckled fists, moss on the top faces, a buried quartz vein,
// a small sprout on the head and a side-tinted gem set in the chest.
BUILD.stone_spirit = (b) => {
  const body = b.body;
  b.scale = 1.1;
  const grain = spiritGrain();
  const rock = spiritMat(b, { color: 0xffffff, rough: 0.9, cc: 0.06, ccr: 0.6, env: 0.5, vc: true, bump: grain, bs: 0.8 });
  const leaf = spiritMat(b, { color: 0x7d9446, rough: 0.7, cc: 0.1, sheen: 0.5, sheenColor: 0xd8e8a0, side: THREE.DoubleSide, vc: true });
  const amber = spiritMat(b, { color: 0xffc070, em: 0xff9a2e, ei: 1.2, rough: 0.4, cc: 0 });
  const gem = spiritMat(b, { color: sideTint(b, 0xf0cf86, 0xb79be6), em: sideTint(b, 0xc98a2a, 0x7c52c8), ei: 0.3, rough: 0.2, cc: 0.6, ccr: 0.1 });
  const LIME = [0.69, 0.65, 0.585], BAS = [0.3, 0.29, 0.29], MOSS = [0.31, 0.38, 0.2], QTZ = [0.95, 0.94, 0.9];
  // stone paint: mottling, darker low and towards the fists/feet, moss on top faces, quartz vein
  const paint = (Y0, dark, vein) => (x, y, z, nx, ny, nz, ao) => {
    const m = spiritFbm(x * 7 + 3, y * 7, z * 7), sp = spiritNoise(x * 40, y * 40, z * 40);
    const tone = spStep(0.35, 0.65, spiritFbm(x * 2.5 + 11, y * 2.5, z * 2.5)); // warm sandstone .. cool grey
    let c = spMix(spMix(LIME, [0.58, 0.58, 0.57], tone * 0.8), BAS, spClamp(dark(x, y, z) + (m - 0.5) * 0.25));
    const strata = 0.035 * Math.sin((y * 0.95 + x * 0.3 + (m - 0.5) * 0.08) * 90);
    const k = (0.84 + 0.3 * (m - 0.5) + 0.05 * (sp - 0.5) + strata + 0.07 * ny) * (0.74 + 0.26 * spStep(0, 0.5, y + Y0));
    c = [c[0] * k, c[1] * k, c[2] * k * 0.99];
    if (vein) { const v = vein(x, y, z, m); if (v > 0) c = spMix(c, QTZ, v); }
    const mo = spStep(0.55, 0.85, ny) * spStep(0.6, 0.66, spiritFbm(x * 11, y * 11 + 4, z * 11) + ny * 0.1) * spStep(0.32, 0.45, y + Y0 - 0.25);
    if (mo > 0) c = spMix(c, spMix(MOSS, [0.42, 0.47, 0.27], sp), mo * 0.9);
    const a = 0.3 + 0.7 * ao;
    return [c[0] * a, c[1] * a, c[2] * a];
  };
  const SC = { uv: 3.2 };
  const root = new THREE.Group(); body.add(root);
  const torsoG = new THREE.Group(); torsoG.position.y = 0.26; root.add(torsoG);
  // torso: pelvis, belly, broad flat-fronted chest, back hump, uneven shoulder masses, chiselled planes
  const torsoF = (x, y, z) => {
    let d = sdEll(x, y - 0.02, z, 0.15, 0.09, 0.115);
    d = smin(d, sdEll(x, y - 0.13, z - 0.02, 0.165, 0.12, 0.13), 0.07);
    d = smin(d, sdEll(x, y - 0.255, z - 0.04, 0.235, 0.135, 0.165), 0.08);
    d = smin(d, sdEll(x, y - 0.285, z + 0.065, 0.19, 0.125, 0.13), 0.08);
    d = smin(d, sdEll(x - 0.215, y - 0.305, z, 0.125, 0.1, 0.125), 0.06);
    d = smin(d, sdEll(x + 0.215, y - 0.285, z + 0.01, 0.115, 0.09, 0.115), 0.06);
    d = smin(d, sdEll(x, y - 0.33, z - 0.06, 0.085, 0.06, 0.08), 0.05);
    d = smax(d, z - 0.195 + (y - 0.25) * 0.2, 0.03);            // flat chest front
    d = smax(d, x * 0.5 + y * 0.866 - 0.47, 0.018);             // chiselled shoulder planes
    d = smax(d, -x * 0.55 + y * 0.835 - 0.44, 0.018);
    d = smax(d, -z * 0.6 + y * 0.8 - 0.37, 0.02);               // flat back slab
    d = smax(d, x * 0.85 + z * 0.5 - 0.275, 0.018);             // chamfered chest corners
    d = smax(d, -x * 0.85 + z * 0.5 - 0.265, 0.018);
    d = smax(d, -y * 0.9 + z * 0.43 - 0.06, 0.02);              // belly plane under the chest
    d = smax(d, -sdEll(x + 0.075, y - 0.255, z - 0.2, 0.038, 0.045, 0.03), 0.012); // gem socket
    return d + 0.0035 * (spiritNoise(x * 14, y * 14, z * 14) - 0.5);
  };
  const veinF = (x, y, z, m) => {
    const d = Math.abs(x * 0.62 - y * 0.78 + 0.13 + (m - 0.5) * 0.06 + 0.012 * Math.sin(z * 30));
    const show = spStep(0.38, 0.5, spiritFbm(x * 5 + 9, y * 5, z * 5)); // partly buried
    return (1 - spStep(0.008, 0.02, d)) * show * 0.9;
  };
  b.add(torsoG, b.g('torso', () => spiritSculpt(torsoF, [-0.37, -0.09, -0.21, 0.37, 0.46, 0.24], 0.02, { ...SC, paint: paint(0.26, (x, y) => 0.12 - y * 0.25, veinF) })), rock);
  b.add(torsoG, b.g('gem', () => new THREE.OctahedronGeometry(1, 1).scale(0.019, 0.025, 0.013)), gem, [-0.075, 0.255, 0.182], 1, [-0.2, -0.35, 0]);
  // head: low and forward, heavy brow shelf, flat top, deep sockets, jaw
  const head = new THREE.Group(); head.position.set(0, 0.35, 0.1); torsoG.add(head);
  const headF = (x, y, z) => {
    let d = sdEll(x, y - 0.02, z + 0.01, 0.095, 0.08, 0.095);
    d = smin(d, sdEll(x, y + 0.035, z - 0.03, 0.082, 0.05, 0.078), 0.04);
    d = smin(d, sdEll(x, y - 0.034, z - 0.058, 0.104, 0.03, 0.05), 0.03);
    d = smax(d, y - 0.074 + x * 0.08, 0.03);
    for (const s of [-1, 1]) d = smax(d, -sdEll(x - s * 0.042, y - 0.006, z - 0.088, 0.03, 0.017, 0.032), 0.012);
    d = smax(d, -sdEll(x, y + 0.05, z - 0.1, 0.038, 0.0065, 0.03), 0.008);
    return d + 0.003 * (spiritNoise(x * 18 + 4, y * 18, z * 18) - 0.5);
  };
  b.add(head, b.g('head', () => spiritSculpt(headF, [-0.13, -0.11, -0.13, 0.13, 0.12, 0.15], 0.0115, { ...SC, paint: paint(0.61, () => 0.05) })), rock);
  const eyes = [-1, 1].map((s) => b.add(head, b.g('eye', () => spiritSmooth(new THREE.SphereGeometry(1, 12, 8).scale(0.017, 0.009, 0.01))), amber, [s * 0.042, 0.004, 0.096], 1, [0, s * 0.3, s * -0.12]));
  // sprout: thin stem and two leaves growing from the moss on the head
  const sprout = new THREE.Group(); sprout.position.set(-0.035, 0.07, -0.025); sprout.rotation.set(-0.25, 0, 0.3); head.add(sprout);
  b.add(sprout, b.g('stem', () => spiritShade(spiritTube(spiritCurve([[0, -0.01, 0], [0.005, 0.03, 0], [-0.004, 0.06, 0.006]]), 10, 6, (t) => 0.0045 - t * 0.002), () => [0.75, 0.8, 0.6])), leaf);
  const leaves = [-1, 1].map((s) => {
    const g = new THREE.Group(); g.position.set(-0.004, 0.06, 0.006); g.rotation.set(0, s * 1.3 + 0.4, 0); sprout.add(g);
    b.add(g, spiritPetal(b, 'sleaf', 0.06, 0.022, 0.004, 0.012, { ws: 12, hs: 6, rib: 0.6, tip: 0.85, base: true, shade: (u) => [0.8 + 0.25 * u, 0.85 + 0.2 * u, 0.7] }), leaf, [0, 0, 0], 1, [-0.5, 0, 0]);
    return g;
  });
  // arms: one sculpt each (upper arm, forearm, flat knuckled fist with thumb), darker towards the fist
  const armF = (s) => (x, y, z) => {
    let d = sdCap(x, y, z, 0, 0, 0, s * 0.04, -0.14, 0.02, 0.072, 0.058);
    d = smin(d, sdCap(x, y, z, s * 0.04, -0.14, 0.02, s * 0.03, -0.27, 0.065, 0.062, 0.075), 0.04);
    d = smin(d, sdEll(x - s * 0.05, y + 0.135, z - 0.0, 0.05, 0.05, 0.055), 0.03); // elbow plate
    let fist = sdEll(x - s * 0.03, y + 0.335, z - 0.08, 0.088, 0.078, 0.098);
    fist = smax(fist, z - 0.16 - (y + 0.33) * 0.15, 0.025);         // knuckle plane
    fist = smax(fist, -(y + 0.405), 0.02);                          // flat underside
    for (let k = 0; k < 4; k++) fist = smin(fist, sdEll(x - s * 0.03 - (k - 1.5) * 0.036, y + 0.3, z - 0.152, 0.02, 0.018, 0.018), 0.018);
    fist = smin(fist, sdCap(x, y, z, -s * 0.03, -0.31, 0.11, -s * 0.045, -0.345, 0.15, 0.024, 0.02), 0.02); // thumb
    d = smin(d, fist, 0.04);
    return d + 0.0035 * (spiritNoise(x * 14 + s * 7, y * 14, z * 14) - 0.5);
  };
  const arms = [-1, 1].map((s, i) => {
    const g = new THREE.Group(); g.position.set(s * 0.255, 0.27 + (i ? 0.012 : -0.01), 0.0); torsoG.add(g);
    b.add(g, b.g('arm' + i, () => spiritSculpt(armF(s), [-0.13, -0.43, -0.1, 0.15, 0.08, 0.2].map((v, q) => (q === 0 ? (s > 0 ? -0.11 : -0.17) : q === 3 ? (s > 0 ? 0.17 : 0.11) : v)), 0.0175, { ...SC, paint: paint(0.53, (x, y) => spStep(-0.12, -0.32, y) * 0.9 + 0.08) })), rock);
    return { g, s };
  });
  // legs: short and heavy, flat soles on the ground
  const legF = (s) => (x, y, z) => {
    let d = sdCap(x, y, z, 0, 0, 0, s * 0.015, -0.14, 0.01, 0.078, 0.068);
    d = smin(d, sdEll(x - s * 0.015, y + 0.205, z - 0.04, 0.084, 0.058, 0.115), 0.05);
    d = smax(d, -(y + 0.258), 0.018);
    return d + 0.0035 * (spiritNoise(x * 14 + s * 3, y * 14, z * 14) - 0.5);
  };
  const legs = [-1, 1].map((s, i) => {
    const g = new THREE.Group(); g.position.set(s * 0.095, 0.0, 0.0); torsoG.add(g);
    b.add(g, b.g('leg' + i, () => spiritSculpt(legF(s), [-0.11, -0.27, -0.1, 0.11, 0.09, 0.17], 0.018, { ...SC, paint: paint(0.26, (x, y) => spStep(-0.12, -0.24, y) * 0.85 + 0.1) })), rock);
    return { g, s };
  });

  return (t, a, mv) => {
    const { hit, follow } = spiritStrike(a);
    const step = t * 5.0, sw = Math.sin(step);
    legs.forEach(({ g }, i) => {
      const ph = i ? sw : -sw;
      g.rotation.x = ph * 0.42 * mv - hit * 0.25;
      g.position.y = Math.max(0, -ph) * 0.025 * mv;
    });
    const breath = Math.sin(t * 1.2);
    torsoG.position.y = 0.26 + breath * 0.004 - Math.abs(Math.cos(step)) * 0.014 * mv - hit * 0.045 + follow * 0.01;
    torsoG.rotation.z = sw * 0.07 * mv;
    torsoG.rotation.y = Math.sin(t * 0.5) * 0.05 + sw * 0.08 * mv;
    torsoG.rotation.x = 0.06 * mv + hit * 0.38 - follow * 0.08;
    torsoG.scale.set(1 + breath * 0.008, 1 - breath * 0.004, 1 + breath * 0.008);
    // slow searching look with holds; the head ducks into the shoulders on the strike
    head.rotation.y = Math.tanh(Math.sin(t * 0.33) * 3) * 0.32 * (1 - hit);
    head.rotation.x = Math.sin(t * 0.47) * 0.05 + hit * 0.25; head.position.y = 0.35 - hit * 0.02;
    const bl = (t % 4.7) < 0.12 ? 0.15 : 1;
    eyes.forEach((e) => { e.scale.set(1 + hit * 0.5, bl * (1 + hit * 0.6), 1); });
    // ground slam: both fists come down in front, then rise back; arms swing heavy while walking
    arms.forEach(({ g, s }, i) => {
      const ph = i ? -sw : sw;
      g.rotation.x = ph * 0.35 * mv - hit * 1.05 + follow * 0.35 + Math.sin(t * 1.2 + i) * 0.03;
      g.rotation.z = s * (0.06 + hit * 0.18 + Math.sin(t * 0.9 + i * 2) * 0.015);
    });
    leaves.forEach((g, i) => { g.rotation.z = Math.sin(t * 1.4 + i * 1.3) * 0.12 + hit * 0.3; });
  };
};

// Frost Spirit: a slender ice-fox wisp: one sculpted body with tucked forepaws and a white chest,
// a fine fox head with almond eyes and swept cheek tufts, leaf ears, a petal ruff,
// two pairs of ice-leaf fins and a long curling tail.
BUILD.frost_spirit = (b) => {
  const body = b.body;
  b.scale = 1.35;
  const ice = spiritMat(b, { color: 0xffffff, rough: 0.3, cc: 0.5, ccr: 0.2, env: 0.8, em: 0x0a2238, ei: 0.12, vc: true });
  const fin = spiritMat(b, { color: 0xffffff, rough: 0.2, cc: 0.7, ccr: 0.1, env: 0.9, em: 0x0e2c44, ei: 0.12, vc: true, side: THREE.DoubleSide });
  const snow = spiritMat(b, { color: 0xf4f7fa, rough: 0.8, cc: 0, sheen: 0.8, sheenColor: 0xffffff, sheenRough: 0.4, env: 0.6, vc: true, side: THREE.DoubleSide });
  const eyeM = spiritMat(b, { color: 0x101a30, rough: 0.12, cc: 1, ccr: 0.02, env: 1.3 });
  const spark = spiritMat(b, { color: 0xffffff, em: 0xffffff, ei: 0.6, rough: 0.5, cc: 0 });
  const heart = spiritMat(b, { color: 0x8fe0ff, em: 0x3fb8e8, ei: 0.55, rough: 0.1, cc: 1 });
  const acc = spiritMat(b, { color: sideTint(b, 0xf2d38c, 0xc2a6ee), em: sideTint(b, 0xc9902e, 0x8058c8), ei: 0.3, rough: 0.25, metal: 0.3, cc: 0.8 });
  const DEEP = [0.1, 0.27, 0.55], ICE = [0.4, 0.66, 0.9], TOP = [0.66, 0.85, 0.98], WHITE = [0.96, 0.98, 1.0];
  const iceCol = (t) => (t < 0.5 ? spMix(DEEP, ICE, t * 2) : spMix(ICE, TOP, (t - 0.5) * 2));
  const lin = (c) => [c[0] ** 2.2, c[1] ** 2.2, c[2] ** 2.2]; // spiritShade colours are linear

  const root = new THREE.Group(); root.position.y = 0.2; body.add(root);
  // body: chest leaning forward, belly, tapering lower body, neck, tucked forepaws
  const bodyF = (x, y, z) => {
    let d = sdEll(x, y - 0.075, z - 0.025, 0.08, 0.1, 0.078);
    d = smin(d, sdEll(x, y + 0.03, z + 0.005, 0.072, 0.085, 0.07), 0.05);
    d = smin(d, sdCap(x, y, z, 0, -0.07, -0.01, 0, -0.17, -0.06, 0.058, 0.03), 0.05);
    d = smin(d, sdCap(x, y, z, 0, 0.12, 0.03, 0, 0.2, 0.05, 0.05, 0.042), 0.04);
    for (const s of [-1, 1]) d = smin(d, sdCap(x, y, z, s * 0.04, 0.03, 0.07, s * 0.03, -0.035, 0.1, 0.019, 0.014), 0.022);
    return d;
  };
  const bodyPaint = (x, y, z, nx, ny, nz, ao) => {
    let c = iceCol(spStep(-0.19, 0.2, y));
    const blaze = spStep(0.0, 0.04, z - 0.025 - Math.abs(x) * 0.7) * spStep(-0.06, 0.0, y) * (1 - spStep(0.18, 0.24, y));
    c = spMix(c, WHITE, blaze);
    const a = 0.45 + 0.55 * ao;
    return [c[0] * a, c[1] * a, c[2] * a];
  };
  b.add(root, b.g('fbody', () => spiritSculpt(bodyF, [-0.11, -0.25, -0.13, 0.11, 0.26, 0.15], 0.0105, { paint: bodyPaint })), ice);
  const core = b.add(root, b.g('fheart', () => new THREE.OctahedronGeometry(1, 1).scale(0.014, 0.022, 0.01)), heart, [0, 0.07, 0.102], 1, [-0.25, 0, 0]);
  // tail: long tapered sweep down, back and up, white tip
  const tailG = new THREE.Group(); tailG.position.set(0, -0.14, -0.04); root.add(tailG);
  b.add(tailG, b.g('ftail', () => spiritShade(spiritTube(spiritCurve([[0, 0.03, 0.01], [0, -0.06, -0.03], [0.02, -0.13, -0.12], [0.03, -0.11, -0.24], [0.0, -0.02, -0.3], [-0.03, 0.06, -0.27], [-0.03, 0.09, -0.21]]), 64, 12, (t) => 0.056 * Math.pow(1 - t, 0.8) * (1 + 0.25 * Math.sin(t * PI)) + 0.003, 1, 0.75), (x, y, z) => {
    const u = spStep(-0.2, -0.3, z) * spStep(-0.05, 0.08, y); return lin(spMix(iceCol(0.1 + 0.2 * spStep(-0.3, 0, z)), WHITE, u * 0.9));
  })), ice);
  // ruff: two rows of slender snow petals around the neck, pointing down and back
  const ruff = new THREE.Group(); ruff.position.set(0, 0.17, 0.035); root.add(ruff);
  for (let row = 0; row < 2; row++) for (let i = 0; i < 9; i++) {
    const an = (i / 9) * TAU + row * 0.35, g = new THREE.Group(); g.rotation.y = an; ruff.add(g);
    const front = Math.cos(an);
    b.add(g, spiritPetal(b, 'fruff' + row, 0.085 - row * 0.02, 0.03 - row * 0.006, 0.01, -0.015, { ws: 10, hs: 6, tip: 0.9, shade: (u) => [0.72 + 0.28 * u, 0.8 + 0.2 * u, 0.9 + 0.1 * u] }), snow, [0, -row * 0.03, 0.045], 1, [0.75 + row * 0.35 + front * 0.15, 0, 0]);
  }
  // head: fine skull, short muzzle, swept cheek tufts, shallow eye sockets; painted white muzzle and cheeks
  const head = new THREE.Group(); head.position.set(0, 0.255, 0.06); root.add(head);
  const headF = (x, y, z) => {
    let d = sdEll(x, y - 0.014, z + 0.005, 0.076, 0.066, 0.07);
    d = smin(d, sdCap(x, y, z, 0, -0.014, 0.035, 0, -0.03, 0.092, 0.038, 0.016), 0.035);
    for (const s of [-1, 1]) {
      d = smin(d, sdCap(x, y, z, s * 0.048, -0.028, 0.015, s * 0.112, -0.05, -0.05, 0.026, 0.003), 0.022);
      d = smax(d, -sdEll(x - s * 0.04, y - 0.006, z - 0.068, 0.024, 0.013, 0.016), 0.012);
    }
    return d;
  };
  const headPaint = (x, y, z, nx, ny, nz, ao) => {
    let c = iceCol(0.55 + 0.35 * spStep(-0.02, 0.07, y));
    const muzzle = spStep(-0.005, -0.03, y - (z - 0.05) * 0.25) + spStep(0.06, 0.09, Math.abs(x)) * spStep(0.0, -0.03, y);
    c = spMix(c, WHITE, spClamp(muzzle));
    const a = 0.45 + 0.55 * ao;
    return [c[0] * a, c[1] * a, c[2] * a];
  };
  b.add(head, b.g('fhead', () => spiritSculpt(headF, [-0.13, -0.09, -0.1, 0.13, 0.09, 0.13], 0.0078, { paint: headPaint })), ice);
  const eyes = [-1, 1].map((s) => {
    const g = new THREE.Group(); g.position.set(s * 0.04, 0.006, 0.066); g.rotation.set(0, s * 0.5, s * -0.28); head.add(g);
    b.add(g, b.g('feye', () => spiritSmooth(new THREE.SphereGeometry(1, 16, 10).scale(0.023, 0.0125, 0.011))), eyeM);
    b.add(g, b.g('fspark', () => new THREE.SphereGeometry(0.0045, 8, 6)), spark, [s * 0.006, 0.004, 0.009]);
    return g;
  });
  b.add(head, b.g('fnose', () => spiritSmooth(new THREE.SphereGeometry(1, 12, 8).scale(0.011, 0.0075, 0.008))), eyeM, [0, -0.024, 0.107]);
  b.add(head, b.g('fgem', () => new THREE.OctahedronGeometry(1, 0).scale(0.01, 0.017, 0.007)), acc, [0, 0.05, 0.062], 1, [-0.55, 0, 0]);
  // ears: long leaf ears swept back, pale inner face
  const ears = [-1, 1].map((s) => {
    const g = new THREE.Group(); g.position.set(s * 0.042, 0.05, -0.012); head.add(g);
    b.add(g, spiritPetal(b, 'fear', 0.14, 0.027, 0.008, 0.035, { ws: 16, hs: 10, rib: 0.6, tip: 0.97, base: true, shade: (u, w) => lin(spMix(iceCol(0.35 + 0.5 * u), WHITE, (1 - Math.abs(w)) * 0.45 * (1 - u))) }), fin, [0, 0, 0], 1, [-1.25, s * 0.28, s * -0.4]);
    return g;
  });
  // fins: two ice leaves per side from the shoulders, opaque, crisp centre rib
  const fins = [];
  for (const s of [-1, 1]) for (let k = 0; k < 2; k++) {
    const yaw = new THREE.Group(); yaw.position.set(s * 0.065, 0.13 - k * 0.07, -0.03); yaw.rotation.y = s * (2.25 + k * 0.3); root.add(yaw);
    const pitch = new THREE.Group(); yaw.add(pitch);
    b.add(pitch, spiritPetal(b, 'ffin' + k, 0.24 - k * 0.07, 0.06 - k * 0.014, 0.012, 0.05, { ws: 18, hs: 10, rib: 0.7, tip: 0.9, base: true, curl: 0.25, shade: (u, w) => lin(spMix(iceCol(0.15 + 0.7 * u), WHITE, spStep(0.7, 1, u) * 0.45 + (1 - Math.abs(w)) * 0.12)) }), fin, [0, 0, 0], 1, [0, 0, s * (0.45 + k * 0.2)]);
    fins.push({ pitch, s, k });
  }

  return (t, a, mv) => {
    const { hit, follow } = spiritStrike(a);
    // buoyant: a slow rise and fall; the tail and fins follow with a delay
    const bob = Math.sin(t * 1.9);
    root.position.y = 0.2 + bob * 0.018 - hit * 0.01; root.position.z = hit * 0.05 - follow * 0.02;
    root.rotation.x = -hit * 0.22 + follow * 0.08 + mv * 0.12;
    head.rotation.z = Math.sin(t * 0.8) * 0.08; head.rotation.y = Math.tanh(Math.sin(t * 0.45) * 2) * 0.22 * (1 - hit);
    head.rotation.x = Math.sin(t * 1.1) * 0.04 + hit * 0.2 - follow * 0.1;
    ears.forEach((g, i) => { g.rotation.x = -Math.sin(t * 1.9 - 0.6 + i * 0.5) * 0.08 + mv * 0.2 - hit * 0.3; g.rotation.z = (i ? 1 : -1) * (Math.sin(t * 1.3 + i) * 0.05 + hit * 0.15); });
    fins.forEach(({ pitch, s, k }) => {
      const fl = Math.sin(t * 1.9 - 0.9 - k * 0.5);
      pitch.rotation.x = -0.3 - k * 0.12 + fl * 0.18 - hit * 0.5 + follow * 0.2 + mv * 0.25;
      pitch.rotation.z = s * (fl * 0.06 + hit * 0.35);
    });
    tailG.rotation.y = Math.sin(t * 1.1 - 1.2) * 0.3; tailG.rotation.x = mv * 0.3 + Math.sin(t * 1.9 - 1.4) * 0.1 + follow * 0.15;
    core.scale.setScalar(1 + Math.sin(t * 2.4) * 0.08 + hit * 0.6);
    const bl = (t % 3.9) < 0.12 ? 0.12 : 1;
    eyes.forEach((e) => { e.scale.y = bl; });
  };
};

// =============================================================== CORE
const HOVER = { sun_regent: 0.28, starhawk: 0.45, aurora_seraph: 0.26, dawn_spirit: 0.12, void_sovereign: 0.28, night_wyrm: 0.42, dread_moth: 0.45, dusk_spirit: 0.1, veil_mimic: 0.3, stone_spirit: 0.18, frost_spirit: 0.4 };
// Fallback data in case src/data/units.js has no entry (yet) for a type.
const DEFAULT_DEF = {
  veil_mimic: { side: 'dusk', flies: true, glow: 0xb98bff },
  stone_spirit: { side: 'dawn', flies: true, glow: 0xffa23a },
  frost_spirit: { side: 'dawn', flies: true, glow: 0x8fd8ff },
};
const FALLBACK = { side: 'dusk', flies: false, glow: 0x9a93b5 };
const getDef = (type) => ({ ...FALLBACK, ...DEFAULT_DEF[type], ...(UNITS[type] || {}) });
// Simple placeholder for unknown types.
BUILD._placeholder = (b) => {
  const m = b.mat('body', 0x6a6486, { rough: 0.5, metal: 0.2, flat: true }), g = b.mat('glow', 0x9a93b5, { ei: 1.2 });
  const o = b.add(b.body, b.g('ph', () => new THREE.OctahedronGeometry(0.28, 0)), m, [0, 0.4, 0]);
  b.add(b.body, b.sh.sph, g, [0, 0.4, 0], 0.08);
  return (t) => { o.rotation.y = t; };
};
const HL = { hover: [0xeee2c8, 0.8], selected: [0xd9b36a, 0.9], target: [0xd0705f, 0.9] };

// Fewer draw calls: meshes that the pose rig never moves are merged per (parent group, material).
// The rig is sampled in a few poses; a mesh whose own transform and visibility never change is static.
// Merged geometry is cached per type, side and slot, so all pieces of one kind share it.
function mergeStatic(b, rig, key) {
  const nodes = [];
  b.body.traverse((o) => { if (o !== b.body && !o.isSprite) nodes.push(o); });
  const sig = (o) => { const p = o.position, q = o.quaternion, s = o.scale; return [p.x, p.y, p.z, q.x, q.y, q.z, q.w, s.x, s.y, s.z].map((v) => Math.round(v * 1e5)).join(',') + (o.visible ? 'v' : 'h'); };
  const first = nodes.map(sig), moving = new Set();
  for (const [t, a, mv] of [[0.4, 0, 0], [1.37, 1, 0], [2.71, 0.5, 1], [4.3, 0.2, 0.6], [6.9, 0.8, 1], [9.1, 0.05, 0]]) {
    try { rig(t, a, mv); } catch (e) { return; }
    nodes.forEach((m, i) => { if (sig(m) !== first[i]) moving.add(m); });
  }
  // Each static mesh goes into the space of its nearest moving ancestor (the anchor).
  const groups = new Map(), M = new THREE.Matrix4();
  for (const m of nodes) {
    if (!m.isMesh || moving.has(m) || m.userData.noShadow || Array.isArray(m.material) || !m.visible || m.morphTargetInfluences) continue;
    let p = m.parent, ok = true; m.updateMatrix(); M.copy(m.matrix);
    while (p && p !== b.body && !moving.has(p)) { if (!p.visible) { ok = false; break; } p.updateMatrix(); M.premultiply(p.matrix); p = p.parent; }
    if (!ok || !p) continue;
    const k = p.uuid + '|' + m.material.uuid; let l = groups.get(k); if (!l) groups.set(k, (l = { anchor: p, list: [] })); l.list.push([m, M.clone()]);
  }
  let slot = 0;
  for (const { anchor, list } of groups.values()) {
    slot++;
    if (list.length < 2) continue;
    const mat = list[0][0].material, vc = !!mat.vertexColors;
    const geo = cached('merge:' + key + ':' + slot + ':' + list.length, () => {
      const parts = list.map(([m, mx]) => {
        const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
        g.applyMatrix4(mx);
        if (!g.attributes.normal) g.computeVertexNormals();
        return g;
      });
      const n = parts.reduce((s2, g) => s2 + g.attributes.position.count, 0);
      const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2), col = vc ? new Float32Array(n * 3).fill(1) : null;
      let o = 0;
      for (const g of parts) {
        const c = g.attributes.position.count;
        pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3);
        if (g.attributes.uv) uv.set(g.attributes.uv.array, o * 2);
        if (col && g.attributes.color && g.attributes.color.itemSize === 3) col.set(g.attributes.color.array, o * 3);
        o += c; g.dispose();
      }
      const out = new THREE.BufferGeometry();
      out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      if (col) out.setAttribute('color', new THREE.BufferAttribute(col, 3));
      out.computeBoundingSphere();
      return out;
    });
    const merged = new THREE.Mesh(geo, mat); merged.receiveShadow = true; merged.name = 'merged';
    for (const [m] of list) m.parent.remove(m);
    anchor.add(merged);
  }
  // drop groups that became empty
  for (const o of nodes) if (!o.isMesh && o.parent && o.children.length === 0 && !moving.has(o)) o.parent.remove(o);
}

export function createUnitModel(type, sideArg) {
  const def = getDef(type);
  const side = PALETTE[sideArg] ? sideArg : def.side;
  const S = shared();
  const b = new B(type, side);
  const rig = (BUILD[type] || BUILD._placeholder)(b);
  mergeStatic(b, rig, type + ':' + side);

  const root = new THREE.Group();
  root.name = 'unit_' + type;
  const pivot = new THREE.Group(); // turns with facing
  root.add(pivot);
  const lift = new THREE.Group(); // hover + bob
  pivot.add(lift);
  lift.add(b.body);
  const flies = !!def.flies;
  const hover = flies ? (HOVER[type] ?? 0.3) : 0;
  const heavy = def.role === 'heavy';

  // Ground shadow and glow disc (not rotated).
  // Tight contact shadow (the views add a wide soft blob): strong under grounded feet, faint under flyers.
  const shBase = heavy ? 0.85 : flies ? 0.62 : 0.55;
  const shMesh = noShadow(new THREE.Mesh(S.plane, flies ? (S.shadowFly ||= new THREE.MeshBasicMaterial({ map: createGlowTexture(), color: 0x000000, transparent: true, opacity: 0.3, depthWrite: false })) : S.shadow));
  shMesh.position.y = 0.01; shMesh.scale.setScalar(shBase); shMesh.renderOrder = 1;
  root.add(shMesh);
  if (!S.glowDisc[type]) {
    S.glowDisc[type] = new THREE.MeshBasicMaterial({ map: createGlowTexture(), color: new THREE.Color(def.glow).multiplyScalar(1.1), transparent: true, opacity: 0, depthWrite: false });
  }
  const disc = noShadow(new THREE.Mesh(S.plane, S.glowDisc[type]));
  disc.position.y = 0.02; disc.scale.setScalar(flies ? 1.15 : 0.95); disc.renderOrder = 2;
  root.add(disc);

  // Highlight ring
  const hlMat = new THREE.MeshBasicMaterial({ map: S.ringTex, transparent: true, depthWrite: false, opacity: 0 });
  const hl = noShadow(new THREE.Mesh(S.plane, hlMat));
  hl.position.y = 0.03; hl.scale.setScalar(1.5); hl.visible = false; hl.renderOrder = 3;
  root.add(hl);
  let hlMode = 'none', hlK = 1;

  const phase = Math.random() * 20;
  let clock = 0, mv = 0, atk = 0, turn = Math.PI / 2 - 0, facingSet = false;

  // Visible albedo of each material (colour x average vertex colour), for the hurt flash rule in look.js.
  const vcSum = new Map();
  b.body.traverse((o) => {
    const ca = o.isMesh && o.material && o.material.vertexColors && o.geometry.attributes.color;
    if (!ca) return;
    let acc = vcSum.get(o.material); if (!acc) vcSum.set(o.material, (acc = [0, 0, 0, 0]));
    const step = Math.max(1, Math.floor(ca.count / 200));
    for (let i = 0; i < ca.count; i += step) { acc[0] += ca.getX(i); acc[1] += ca.getY(i); acc[2] += ca.getZ(i); acc[3]++; }
  });
  for (const m of b.mats) {
    const bs = m.userData.base, acc = vcSum.get(m);
    bs.alb = acc && acc[3] ? { r: bs.col.r * acc[0] / acc[3], g: bs.col.g * acc[1] / acc[3], b: bs.col.b * acc[2] / acc[3] } : { r: bs.col.r, g: bs.col.g, b: bs.col.b };
  }

  function applyHurtDead(hurt, dead) {
    for (const m of b.mats) {
      const bs = m.userData.base;
      const f = hurtFlash(bs.alb, bs.ghost ? 0 : hurt);
      m.color.setRGB(bs.col.r * f.k[0], bs.col.g * f.k[1], bs.col.b * f.k[2]);
      if (m.emissive) {
        // total emission = base glow + red hurt flash + dissolve glow (in the base emissive colour)
        const dg = dead > 0 ? Math.sin(Math.min(1, dead) * PI) * 1.8 : 0, e0 = bs.ei + dg;
        m.emissive.setRGB(bs.em.r * e0 + f.em[0] * f.ei, bs.em.g * e0 + f.em[1] * f.ei, bs.em.b * e0 + f.em[2] * f.ei);
        m.emissiveIntensity = 1;
      }
      if (dead > 0) {
        if (!m.transparent) { m.transparent = true; m.needsUpdate = true; }
        m.opacity = bs.op * Math.max(0, 1 - dead * 1.15);
      } else if (m.opacity !== bs.op) { m.opacity = bs.op; if (!bs.tr) { m.transparent = false; m.needsUpdate = true; } }
    }
    for (const s of b.sprites) s.material.opacity = s.userData.op * (1 - Math.min(1, dead * 1.5)) * (1 + hurt * 0.4);
  }

  const tickState = { t: 0 };
  function update(dt, a = {}) {
    clock += dt;
    const t = (a.time !== undefined ? a.time : clock) + phase;
    mv += ((a.moving ? 1 : 0) - mv) * Math.min(1, dt * 9);
    const target = a.attacking || 0;
    atk += (target - atk) * Math.min(1, dt * (target > atk ? 30 : 12));
    if (dt === 0) atk = target;
    // facing
    if (a.facing !== undefined && a.facing !== null) {
      const want = Math.PI / 2 - a.facing;
      if (!facingSet) { turn = want; facingSet = true; }
      let d = ((want - turn + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
      turn += d * Math.min(1, dt * 16);
      pivot.rotation.y = turn;
    }
    const dead = a.dead || 0, hurt = a.hurt || 0;
    // idle: bob, breathing, hover
    const bob = flies ? Math.sin(t * 2.1) * 0.045 : 0;
    lift.position.y = hover + bob;
    if (!flies) { const br = 1 + Math.sin(t * 2.3) * 0.012; const k = b.scale; b.body.scale.set(k, k * br, k); }
    // lean when moving
    pivot.rotation.x = 0; lift.rotation.x = (flies ? 0.14 : 0.05) * mv;
    lift.rotation.z = flies ? Math.sin(t * 1.4) * 0.03 : 0;
    rig(t, atk, mv);
    // dead: shrink and rise
    if (dead > 0) {
      const k = 1 - dead * 0.35; lift.scale.setScalar(k); lift.position.y += dead * 0.25;
      lift.rotation.y = dead * 2.0;
      shMesh.scale.setScalar(shBase * (1 - dead));
      disc.scale.setScalar((flies ? 1.15 : 0.95) * (1 + dead * 0.6)); disc.visible = dead < 0.95;
    } else { lift.scale.setScalar(1); lift.rotation.y = 0; shMesh.scale.setScalar(shBase); disc.visible = true; }
    shMesh.scale.setScalar(shMesh.scale.x * (flies ? 1 - Math.sin(t * 2.1) * 0.04 : 1));
    if (hurt !== 0 || dead !== 0 || b._dirty) {
      applyHurtDead(hurt, dead); b._dirty = hurt !== 0 || dead !== 0;
      if (!b._dirty) for (const m of b.mats) { const bs = m.userData.base; m.color.copy(bs.col); if (m.emissive) { m.emissive.copy(bs.em); m.emissiveIntensity = bs.ei; } }
    }
    // highlight ring pulse
    if (hlMode !== 'none') {
      const p = Math.sin(clock * (hlMode === 'selected' ? 4 : 6)) * 0.5 + 0.5;
      hl.scale.setScalar((hlMode === 'target' ? 1.35 : 1.5) * (1 + p * 0.06));
      hlMat.opacity = 0.65 + p * 0.35;
      hl.rotation.y = clock * (hlMode === 'target' ? 1.2 : 0);
    }
  }

  function setHighlight(mode) {
    hlMode = mode || 'none';
    if (hlMode === 'none') { hl.visible = false; return; }
    const [c, k] = HL[hlMode] || HL.hover;
    hlMat.color.set(c).multiplyScalar(k);
    hl.visible = true;
  }

  function dispose() {
    for (const m of b.mats) m.dispose();
    for (const s of b.sprites) s.material.dispose();
    hlMat.dispose();
    if (root.parent) root.parent.remove(root);
  }

  if (flies) b.body.scale.setScalar(b.scale);
  update(0, { time: 0.4 });
  return { root, update, setHighlight, dispose, type, side, def };
}

// =============================================================== PORTRAIT
let PR = null;
const PCACHE = new Map();
export function createPortrait(type, sideArg, size = 256) {
  const side = sideArg || getDef(type).side;
  const key = type + ':' + side + ':' + size;
  if (PCACHE.has(key)) return PCACHE.get(key);
  if (!PR) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1); renderer.setSize(size, size, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = LOOK.exposure + 0.1;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    const scene = new THREE.Scene();
    // Same reference rig as the game views (LOOK in env.js), so a portrait predicts gameplay.
    setupEnvironment(renderer, scene, LOOK.env + 0.1);
    scene.add(new THREE.HemisphereLight(LOOK.hemi[0], LOOK.hemi[1], LOOK.hemi[2]));
    const key1 = new THREE.DirectionalLight(LOOK.key[0], LOOK.key[1]); key1.position.set(2, 3, 2.5); scene.add(key1);
    const rim = new THREE.DirectionalLight(LOOK.rim[0], LOOK.rim[1] * 1.3); rim.position.set(-3, 2, -2); scene.add(rim);
    PR = { renderer, scene, camera: new THREE.PerspectiveCamera(26, 1, 0.1, 50), canvas };
  }
  const { renderer, scene, camera } = PR;
  if (renderer.domElement.width !== size) renderer.setSize(size, size, false);
  const m = createUnitModel(type, side);
  m.root.rotation.y = -0.5;
  scene.add(m.root);
  m.update(0, { time: 0.8, facing: Math.PI / 2 });
  m.root.traverse((o) => { if (o.isSprite) o.visible = true; });
  // hide ground shadow/glow discs for a clean cutout
  m.root.children.forEach((c, i) => { if (i > 0) c.visible = false; });
  const box = new THREE.Box3().setFromObject(m.root.children[0]); // the figure only (not the ground decals)
  const ctr = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3());
  const R = Math.max(sz.y, sz.x * 0.8, sz.z * 0.6) * 0.5 + 0.12;
  const dist = R / Math.tan(camera.fov * Math.PI / 360);
  // Flat, wide models (birds with spread wings) get a higher camera so the wings show their shape.
  const up = sz.y < Math.max(sz.x, sz.z) * 0.55 ? 0.75 : 0.32;
  camera.position.set(ctr.x + dist * 0.28, ctr.y + dist * up, ctr.z + dist * (up > 0.5 ? 0.7 : 0.9));
  camera.lookAt(ctr.x, ctr.y - 0.02, ctr.z);
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL('image/png');
  scene.remove(m.root); m.dispose();
  PCACHE.set(key, url);
  return url;
}

export const UNIT_TYPES = Object.keys(UNITS);
