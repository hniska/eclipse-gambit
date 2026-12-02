// Effects for Eclipse Gambit: pooled particles, ground rings, beams,
// projectile visuals (additive) and hazard telegraph decals (normal blending).
//
// Exports:
//   createFx(scene) -> { burst, ring, beam, dust, embers, update(dt), clear(), dispose() }
//   createProjectileVisual(kind, side, unitType?, radius?) -> Object3D with userData.update(dt)
//        kind: 'bolt' | 'spread' | 'orb' | 'wave'. Local +z is the travel direction
//        (set rotation.y = PI/2 - angle, like unit models). Size follows radius
//        (default: UNITS[unitType].combat.projRadius or a kind default).
//   createHazardVisual(kind, side) -> { object, update(h), setSide(side), dispose() }
//        Ground telegraph decal (area that the attack will hit). See the hazards section.
import * as THREE from 'three';
import { createGlowTexture, createRingTexture, PALETTE } from './env.js';
import { UNITS } from '../data/units.js';

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const Y = new THREE.Vector3(0, 1, 0);
const ease = (t) => 1 - (1 - t) * (1 - t);

export function sideColors(side, unitType) {
  const u = unitType && UNITS[unitType];
  if (u) return { main: new THREE.Color(u.glow), edge: new THREE.Color(u.color) };
  const p = PALETTE[side] || PALETTE.dawn;
  return { main: new THREE.Color(p.glow), edge: new THREE.Color(p.accent) };
}

function glowSprite(color, size, opacity = 1) {
  const m = new THREE.SpriteMaterial({ map: createGlowTexture(), color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: opacity * 0.7 });
  const s = new THREE.Sprite(m);
  s.scale.setScalar(size * 0.55);
  return s;
}

// ---------------------------------------------------------------- particles
const PVERT = /* glsl */`
  attribute vec3 aColor; attribute float aSize; attribute float aAlpha; uniform float uScale;
  varying vec3 vC; varying float vA;
  void main(){
    vec4 mv = modelViewMatrix * vec4(position,1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = max(1.0, aSize * uScale / max(0.1, -mv.z));
    vC = aColor; vA = aAlpha;
  }`;
const PFRAG = /* glsl */`
  varying vec3 vC; varying float vA;
  void main(){
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = pow(max(0.0, 1.0 - d), 1.6);
    float core = pow(max(0.0, 1.0 - d), 5.0);
    gl_FragColor = vec4(vC * (1.0 + core * 2.0), a * vA);
  }`;

export function createFx(scene, opts = {}) {
  const N = opts.maxParticles || 1000;
  const group = new THREE.Group();
  group.name = 'fx';
  scene.add(group);

  // Particle state in typed arrays.
  const pos = new Float32Array(N * 3), vel = new Float32Array(N * 3), col = new Float32Array(N * 3);
  const size = new Float32Array(N), alpha = new Float32Array(N), age = new Float32Array(N), life = new Float32Array(N);
  const grav = new Float32Array(N), drag = new Float32Array(N), grow = new Float32Array(N), s0 = new Float32Array(N);
  life.fill(0); age.fill(1);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1).setUsage(THREE.DynamicDrawUsage));
  const pmat = new THREE.ShaderMaterial({
    vertexShader: PVERT, fragmentShader: PFRAG, uniforms: { uScale: { value: 600 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, pmat);
  points.frustumCulled = false;
  // Keep point size in world units: scale by viewport height and fov.
  points.onBeforeRender = (renderer, _s, camera) => {
    const h = renderer.getDrawingBufferSize(_v2).y;
    pmat.uniforms.uScale.value = h / (2 * Math.tan((camera.fov || 50) * Math.PI / 360));
  };
  const _v2 = new THREE.Vector2();
  group.add(points);
  let cursor = 0, alive = 0;

  function spawn(p, v, c, sz, lf, g = 0, dr = 0, gr = 0) {
    const i = cursor; cursor = (cursor + 1) % N;
    pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z;
    vel[i * 3] = v.x; vel[i * 3 + 1] = v.y; vel[i * 3 + 2] = v.z;
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    s0[i] = sz; size[i] = sz; life[i] = lf; age[i] = 0; alpha[i] = 1; grav[i] = g; drag[i] = dr; grow[i] = gr;
  }
  const tmpC = new THREE.Color();
  const asColor = (c) => tmpC.set(c).clone();

  // Hit sparks. opts: count, speed, size, life, gravity, up (bias)
  function burst(p, color, o = {}) {
    const c = asColor(color), n = o.count ?? 22, sp = o.speed ?? 4.5;
    for (let k = 0; k < n; k++) {
      const th = Math.random() * 6.283, ph = Math.acos(2 * Math.random() - 1), s = sp * (0.35 + Math.random() * 0.8);
      _v.set(Math.sin(ph) * Math.cos(th) * s, Math.abs(Math.cos(ph)) * s * 0.9 + (o.up ?? 1), Math.sin(ph) * Math.sin(th) * s);
      const cc = c.clone().lerp(new THREE.Color(1, 1, 1), Math.random() * 0.5);
      spawn(p, _v, cc, (o.size ?? 0.2) * (0.5 + Math.random()), (o.life ?? 0.55) * (0.6 + Math.random() * 0.7), o.gravity ?? 7, 2.2, -0.4);
    }
    // One bright flash particle.
    spawn(p, _v.set(0, 0, 0), c.clone().lerp(new THREE.Color(1, 1, 1), 0.6), (o.size ?? 0.2) * 5, 0.18, 0, 0, -0.5);
  }
  // Soft rising embers. opts: count, radius, rise
  function embers(p, color, o = {}) {
    const c = asColor(color);
    for (let k = 0; k < (o.count ?? 10); k++) {
      const a = Math.random() * 6.283, r = Math.random() * (o.radius ?? 0.5);
      _v.set(Math.cos(a) * r, 0, Math.sin(a) * r).add(p);
      spawn(_v, { x: (Math.random() - 0.5) * 0.6, y: (o.rise ?? 1.6) * (0.6 + Math.random() * 0.8), z: (Math.random() - 0.5) * 0.6 }, c, (o.size ?? 0.14) * (0.6 + Math.random()), (o.life ?? 1.1) * (0.6 + Math.random() * 0.8), -0.5, 0.8, -0.1);
    }
  }
  // Dust puffs along the ground (landing, footsteps, wave hits).
  function dust(p, color = 0xb9aed0, o = {}) {
    const c = asColor(color);
    for (let k = 0; k < (o.count ?? 8); k++) {
      const a = Math.random() * 6.283, s = (o.speed ?? 1.6) * (0.4 + Math.random());
      spawn(p, { x: Math.cos(a) * s, y: 0.3 + Math.random() * 0.5, z: Math.sin(a) * s }, c, (o.size ?? 0.45) * (0.6 + Math.random()), (o.life ?? 0.7), 0, 3, 0.7);
    }
  }

  // Rings (pooled meshes).
  const ringGeo = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
  const rings = [];
  for (let i = 0; i < 20; i++) {
    const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ map: createRingTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    m.visible = false; m.userData = { t: 0, d: 1, r: 1, r0: 0.1, on: false, k: 1 };
    group.add(m); rings.push(m);
  }
  // opts: duration, from (start radius fraction), intensity, y, shrink (ring contracts)
  function ring(p, color, radius = 2, o = {}) {
    const m = rings.find((r) => !r.userData.on) || rings[0];
    const u = m.userData;
    u.on = true; u.t = 0; u.d = o.duration ?? 0.6; u.r = radius; u.r0 = radius * (o.from ?? 0.1); u.k = o.intensity ?? 1.4; u.shrink = !!o.shrink;
    m.material.color.set(color).multiplyScalar(u.k);
    m.position.set(p.x, (o.y ?? 0.06) + (p.y || 0), p.z);
    m.visible = true; m.scale.setScalar(Math.max(0.01, u.r0));
  }

  // Beams (pooled): outer glow + white core + two end flares.
  const cylGeo = new THREE.CylinderGeometry(1, 1, 1, 14, 1, true);
  const beams = [];
  for (let i = 0; i < 12; i++) {
    const g = new THREE.Group();
    const o = new THREE.Mesh(cylGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.55, toneMapped: false, side: THREE.DoubleSide }));
    const c = new THREE.Mesh(cylGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 1, toneMapped: false, color: 0xffffff }));
    const f1 = glowSprite(0xffffff, 1), f2 = glowSprite(0xffffff, 1);
    g.add(o, c, f1, f2); g.visible = false;
    g.userData = { o, c, f1, f2, t: 0, d: 1, on: false, w: 0.2 };
    group.add(g); beams.push(g);
  }
  function beam(from, to, color, width = 0.3, duration = 0.25) {
    const b = beams.find((x) => !x.userData.on) || beams[0];
    const u = b.userData;
    u.on = true; u.t = 0; u.d = duration; u.w = width;
    _v.subVectors(to, from);
    const len = Math.max(0.01, _v.length());
    b.position.copy(from).addScaledVector(_v, 0.5);
    _q.setFromUnitVectors(Y, _v.normalize());
    u.o.quaternion.copy(_q); u.c.quaternion.copy(_q);
    u.o.scale.set(1, len, 1); u.c.scale.set(1, len, 1);
    u.o.material.color.set(color).multiplyScalar(1.6);
    u.f1.position.copy(from).sub(b.position); u.f2.position.copy(to).sub(b.position);
    u.f1.material.color.set(color); u.f2.material.color.set(color);
    b.visible = true;
  }

  function update(dt) {
    // Particles
    alive = 0;
    for (let i = 0; i < N; i++) {
      if (age[i] >= life[i]) { if (alpha[i] !== 0) { alpha[i] = 0; size[i] = 0; } continue; }
      age[i] += dt; alive++;
      const t = age[i] / life[i];
      const dr = Math.max(0, 1 - drag[i] * dt);
      vel[i * 3] *= dr; vel[i * 3 + 1] = vel[i * 3 + 1] * dr - grav[i] * dt; vel[i * 3 + 2] *= dr;
      pos[i * 3] += vel[i * 3] * dt; pos[i * 3 + 1] += vel[i * 3 + 1] * dt; pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
      if (pos[i * 3 + 1] < 0.02 && grav[i] > 0) { pos[i * 3 + 1] = 0.02; vel[i * 3 + 1] *= -0.3; }
      alpha[i] = t < 1 ? Math.pow(1 - t, 1.4) : 0;
      size[i] = Math.max(0, s0[i] * (1 + grow[i] * t * 2.5) * (t < 0.1 ? 0.5 + t * 5 : 1));
    }
    geo.attributes.position.needsUpdate = true; geo.attributes.aColor.needsUpdate = true;
    geo.attributes.aSize.needsUpdate = true; geo.attributes.aAlpha.needsUpdate = true;
    // Rings
    for (const m of rings) {
      const u = m.userData; if (!u.on) continue;
      u.t += dt; const t = u.t / u.d;
      if (t >= 1) { u.on = false; m.visible = false; continue; }
      const e = u.shrink ? 1 - ease(t) : ease(t);
      m.scale.setScalar(Math.max(0.01, u.r0 + (u.r - u.r0) * e));
      m.material.opacity = Math.pow(1 - t, 1.5);
    }
    // Beams
    for (const b of beams) {
      const u = b.userData; if (!u.on) continue;
      u.t += dt; const t = u.t / u.d;
      if (t >= 1) { u.on = false; b.visible = false; continue; }
      const w = u.w * (1 - t * 0.7);
      u.o.scale.x = u.o.scale.z = w; u.c.scale.x = u.c.scale.z = w * 0.4;
      u.o.material.opacity = 0.6 * (1 - t); u.c.material.opacity = 1 - t * t;
      const fs = u.w * 3.2 * (1 - t);
      u.f1.scale.setScalar(fs); u.f2.scale.setScalar(fs);
      u.f1.material.opacity = u.f2.material.opacity = 1 - t;
    }
  }
  function clear() {
    age.fill(1); life.fill(0); alpha.fill(0); size.fill(0);
    for (const m of rings) { m.userData.on = false; m.visible = false; }
    for (const b of beams) { b.userData.on = false; b.visible = false; }
  }
  function dispose() { scene.remove(group); geo.dispose(); pmat.dispose(); ringGeo.dispose(); cylGeo.dispose(); }
  return { group, burst, ring, beam, dust, embers, update, clear, dispose, get alive() { return alive; } };
}

// ------------------------------------------------------------- projectiles
let _streak = null;
function streakTexture() {
  if (_streak) return _streak;
  const c = document.createElement('canvas'); c.width = 32; c.height = 128;
  const g = c.getContext('2d');
  const v = g.createLinearGradient(0, 0, 0, 128); // top = tail (v=1), bottom = head
  v.addColorStop(0, 'rgba(255,255,255,0)'); v.addColorStop(0.7, 'rgba(255,255,255,0.45)'); v.addColorStop(1, 'rgba(255,255,255,1)');
  g.fillStyle = v; g.fillRect(0, 0, 32, 128);
  g.globalCompositeOperation = 'destination-in';
  const h = g.createLinearGradient(0, 0, 32, 0);
  h.addColorStop(0, 'rgba(0,0,0,0)'); h.addColorStop(0.5, 'rgba(0,0,0,1)'); h.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = h; g.fillRect(0, 0, 32, 128);
  _streak = new THREE.CanvasTexture(c); _streak.colorSpace = THREE.SRGBColorSpace;
  return _streak;
}
const addMat = (color, o = {}) => new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, ...o });
function streak(color, w, len, op = 0.9) {
  const g = new THREE.PlaneGeometry(w, len).rotateX(-Math.PI / 2).translate(0, 0, -len / 2);
  return new THREE.Mesh(g, addMat(color, { map: streakTexture(), opacity: op, side: THREE.DoubleSide }));
}
const WHITE = new THREE.Color(1, 1, 1);

export function createProjectileVisual(kind, side = 'dawn', unitType, radius) {
  const { main, edge } = sideColors(side, unitType);
  const def = unitType && UNITS[unitType] && UNITS[unitType].combat;
  const r = radius ?? (def && def.projRadius) ?? ({ bolt: 0.28, spread: 0.3, orb: 0.5, wave: 1.2 }[kind] || 0.3);
  const g = new THREE.Group();
  g.name = 'proj_' + kind;
  const hot = main.clone().lerp(WHITE, 0.65).multiplyScalar(2.2);
  const disposables = [];
  const ups = [];
  const own = (m) => { disposables.push(m); return m; };
  const dark = side === 'dusk';

  if (kind === 'bolt' || kind === 'spread') {
    const len = kind === 'bolt' ? 3.2 : 2.0;
    const core = new THREE.Mesh(new THREE.CapsuleGeometry(r * 0.28, r * 1.4, 4, 10).rotateX(Math.PI / 2), own(addMat(hot)));
    const halo = new THREE.Mesh(new THREE.CapsuleGeometry(r * 0.55, r * 1.6, 4, 10).rotateX(Math.PI / 2), own(addMat(main.clone().multiplyScalar(1.5), { opacity: 0.4 })));
    const tr = streak(main.clone().multiplyScalar(1.3), r * 1.2, len * r * 2.2, 0.6);
    const tr2 = streak(hot, r * 0.45, len * r * 1.6, 0.9);
    const sp = glowSprite(main, r * 3.4, 0.55);
    g.add(tr, tr2, halo, core, sp);
    if (kind === 'spread') { // faceted shard look
      core.geometry = new THREE.OctahedronGeometry(r * 0.7).scale(0.7, 0.7, 1.9); halo.visible = false;
    }
    ups.push((dt, t) => { const k = 1 + Math.sin(t * 30) * 0.12; halo.scale.setScalar(k); sp.material.opacity = 0.5 + Math.sin(t * 22) * 0.12; if (kind === 'spread') core.rotation.z = t * 6; });
  } else if (kind === 'orb') {
    const core = new THREE.Mesh(new THREE.SphereGeometry(r * 0.55, 20, 14), dark
      ? own(new THREE.MeshStandardMaterial({ color: 0x07030c, roughness: 0.2, metalness: 0.8, emissive: main, emissiveIntensity: 0.35 }))
      : own(addMat(hot)));
    const shell = new THREE.Mesh(new THREE.IcosahedronGeometry(r * 0.85, 1), own(addMat(main.clone().multiplyScalar(1.8), { opacity: 0.28, wireframe: true })));
    const ringA = new THREE.Mesh(new THREE.TorusGeometry(r * 0.95, r * 0.045, 8, 36), own(addMat(hot, { opacity: 0.9 })));
    const ringB = ringA.clone();
    const sp = glowSprite(main, r * 3.6, 0.7);
    const tr = streak(main.clone().multiplyScalar(1.2), r * 1.1, r * 3.6, 0.5);
    g.add(tr, sp, core, shell, ringA, ringB);
    ups.push((dt, t) => { ringA.rotation.set(t * 4, t * 2.5, 0); ringB.rotation.set(t * 3 + 1.5, -t * 3.5, t); shell.rotation.set(t * 1.2, t * 1.7, 0); const k = 1 + Math.sin(t * 14) * 0.1; sp.scale.setScalar(r * 3.6 * k); });
  } else { // wave: crescent shock front lying on the ground
    const R = r, A = 1.0, thick = 0.38;
    const pts = [];
    for (let i = 0; i <= 28; i++) { const a = -A + (2 * A) * i / 28; pts.push(new THREE.Vector2(Math.sin(a) * R * 1.25, Math.cos(a) * R * 1.25 - R)); }
    for (let i = 28; i >= 0; i--) {
      const a = -A + (2 * A) * i / 28, rr = R * 1.25 * (1 - thick * Math.pow(Math.cos(a / A * Math.PI / 2), 1.3));
      pts.push(new THREE.Vector2(Math.sin(a) * rr, Math.cos(a) * rr - R));
    }
    const geo = new THREE.ShapeGeometry(new THREE.Shape(pts)).rotateX(-Math.PI / 2);
    const front = new THREE.Mesh(geo, own(addMat(main.clone().multiplyScalar(1.5), { opacity: 0.8, side: THREE.DoubleSide })));
    const wide = new THREE.Mesh(geo, own(addMat(edge.clone().multiplyScalar(0.9), { opacity: 0.22, side: THREE.DoubleSide })));
    wide.scale.set(1.12, 1, 1.9); wide.position.z = -R * 0.25;
    front.position.y = 0.12; wide.position.y = 0.1;
    const sp = glowSprite(main, R * 2.0, 0.35); sp.position.set(0, 0.3, -R * 0.2);
    g.add(wide, front, sp);
    ups.push((dt, t) => { const k = 1 + Math.sin(t * 16) * 0.04; front.scale.set(k, 1, 1); wide.material.opacity = 0.2 + Math.sin(t * 10) * 0.05; });
  }
  let t = Math.random() * 10;
  g.userData.update = (dt) => { t += dt; for (const u of ups) u(dt, t); };
  g.userData.dispose = () => { for (const d of disposables) d.dispose(); g.traverse((o) => { if (o.isSprite) o.material.dispose(); else if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } }); };
  return g;
}


// ------------------------------------------------------- hazard telegraphs
// Ground decal that shows the area an attack will hit (beam strip, nova disc,
// melee / cone sector). Normal blending (not additive) so it reads on the
// stone floor. While the attack charges, an inner fill grows from the caster
// to the outline: when the fill reaches the outline, the attack fires.
const TVERT = /* glsl */`varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const TFRAG = /* glsl */`
  uniform int uMode; uniform vec3 uFill; uniform vec3 uEdge; uniform vec2 uScale;
  uniform float uProg, uHalf, uInner, uAlpha, uLock, uTime, uFire, uLineW;
  varying vec2 vP;
  void main(){
    vec2 w = vP * uScale;
    float edge; float pc;
    if (uMode == 0) {            // beam: x along [0,1], z across [-0.5,0.5]
      edge = min(uScale.y * 0.5 - abs(w.y), uScale.x - w.x);
      pc = vP.x;
    } else {                     // disc / sector: radius 1
      float r = length(vP);
      if (r > 1.0 || r < uInner) discard;
      edge = (1.0 - r) * uScale.x;
      if (uMode == 2) {
        float a = abs(atan(vP.y, vP.x));
        if (a > uHalf) discard;
        edge = min(edge, sin(min(1.5707, uHalf - a)) * r * uScale.x);
        if (uInner > 0.0) edge = min(edge, (r - uInner) * uScale.x);
      }
      pc = (r - uInner) / max(0.001, 1.0 - uInner);
    }
    if (edge < 0.0) discard;
    float line = 1.0 - smoothstep(uLineW * 0.36, uLineW, edge);
    float fill = 1.0 - smoothstep(uProg - 0.02, uProg, pc);
    float front = (1.0 - smoothstep(0.0, 0.03, abs(pc - uProg))) * step(0.03, uProg) * (1.0 - uFire);
    float stripe = smoothstep(0.36, 0.48, abs(fract((w.x + w.y) * 0.55 - uTime * 0.9) - 0.5));
    float a = 0.12 + 0.06 * stripe + 0.24 * fill + line * (0.72 + 0.28 * uLock) + front * 0.55;
    a = mix(a, 0.5 + 0.5 * line, uFire);
    vec3 c = mix(uFill, uEdge, clamp(line + front + 0.35 * fill * uLock + uFire * 0.6, 0.0, 1.0));
    gl_FragColor = vec4(c, clamp(a, 0.0, 1.0) * uAlpha);
  }`;

// Telegraph colours: matte brass / ivory for Dawn, plum / lavender for Dusk.
export const TELEGRAPH_COLORS = {
  dawn: { fill: 0xc99a4a, edge: 0xf3e8cc },
  dusk: { fill: 0x7e6794, edge: 0xd6c8e6 },
};
let _tBeam = null, _tDisc = null;
const TMODE = { beam: 0, nova: 1, melee: 2, cone: 2 };

// createHazardVisual(kind, side) -> { object, update(h), setSide(side), dispose() }
//   kind: 'beam' | 'nova' | 'melee' | 'cone'. Put object at the attacker position.
//   Local +x is the attack direction: update sets object.rotation.y = -facing (arena convention).
//   h = { charge: 0..1 wind-up progress, fire: 0..1 (1 = just fired, falls to 0),
//         facing, range (length or radius), width (beam), arc (full angle, sector),
//         inner (0..1 inner radius fraction, sector), lock (0..1 aim is locked), alpha (0..1) }
//   The object is hidden when charge == 0 and fire == 0.
export function createHazardVisual(kind, side = 'dawn') {
  if (!_tBeam) {
    _tBeam = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0.5, 0, 0);
    _tDisc = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
  }
  const mode = TMODE[kind] ?? 2;
  const mat = new THREE.ShaderMaterial({
    vertexShader: TVERT, fragmentShader: TFRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: {
      uMode: { value: mode }, uFill: { value: new THREE.Color() }, uEdge: { value: new THREE.Color() },
      uScale: { value: new THREE.Vector2(1, 1) }, uProg: { value: 0 }, uHalf: { value: 0.5 }, uInner: { value: 0 },
      uAlpha: { value: 1 }, uLock: { value: 0 }, uTime: { value: 0 }, uFire: { value: 0 },
      uLineW: { value: kind === 'melee' ? 0.26 : 0.14 }, // outline width in world units
    },
  });
  const mesh = new THREE.Mesh(mode === 0 ? _tBeam : _tDisc, mat);
  mesh.position.y = 0.055; mesh.renderOrder = 2; mesh.frustumCulled = false;
  // A melee sector is short and lies under the big attacker model: draw it over the model (no depth
  // test, a bit less opaque), so the wind-up can always be read.
  if (kind === 'melee') { mat.depthTest = false; mesh.renderOrder = 12; }
  const object = new THREE.Group();
  object.name = 'telegraph_' + kind;
  object.add(mesh);
  object.visible = false;
  function setSide(sd) {
    const c = TELEGRAPH_COLORS[sd] || TELEGRAPH_COLORS.dawn;
    mat.uniforms.uFill.value.set(c.fill); mat.uniforms.uEdge.value.set(c.edge);
  }
  setSide(side);
  function update(h = {}) {
    const ch = h.charge || 0, fi = h.fire || 0;
    object.visible = ch > 0 || fi > 0;
    if (!object.visible) return;
    const u = mat.uniforms;
    u.uTime.value = performance.now() / 1000;
    u.uProg.value = Math.min(1, ch); u.uFire.value = Math.min(1, fi);
    u.uLock.value = h.lock || 0; u.uAlpha.value = h.alpha ?? 1;
    if (h.facing !== undefined) object.rotation.y = -h.facing;
    const range = Math.max(0.1, h.range || 5);
    if (mode === 0) {
      const w = Math.max(0.2, h.width || 1);
      mesh.scale.set(range, 1, w); u.uScale.value.set(range, w);
    } else {
      mesh.scale.set(range, 1, range); u.uScale.value.set(range, range);
      if (h.arc) u.uHalf.value = Math.min(Math.PI, h.arc / 2);
      u.uInner.value = h.inner || 0;
    }
  }
  return { object, update, setSide, kind, dispose() { mat.dispose(); } };
}
