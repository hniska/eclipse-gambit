// Environment helpers for Eclipse Gambit: palette, space backdrop, glow textures,
// reflection environment map.
import * as THREE from 'three';

// Shared colors (hex numbers) and CSS strings for UI.
// Art direction: sculpted eclipse garden. Carved mineral, satin ceramic, brass and plum accents.
export const PALETTE = {
  dawn: { body: 0xeee2c8, shade: 0xd8c9a8, trim: 0xa77932, glow: 0xe7c77a, accent: 0xc99a4a, css: '#d9b36a' },
  dusk: { body: 0x725d83, shade: 0x3a3048, trim: 0x8a6f4e, glow: 0xb9a6c8, accent: 0xb9a6c8, css: '#b9a6c8' },
  sun:   { tile: 0xc9ba99, glow: 0xc99a4a, css: '#d9b36a' },
  moon:  { tile: 0x454958, glow: 0x725d83, css: '#b9a6c8' },
  tide:  { tile: 0x888579, glow: 0x9a9585, css: '#a8a392' },
  nexus: { tile: 0xb08d4e, glow: 0xc99a4a, css: '#c99a4a' },
  space: { deep: 0x1a1f24, mid: 0x20262b, nebulaCold: 0x242a32, nebulaCold2: 0x20262b, nebulaWarm: 0x2c2a28, nebulaWarm2: 0x2a2623 },
  ui: { gold: '#d9b36a', violet: '#b9a6c8', cyan: '#d9b36a', magenta: '#b9a6c8', text: '#efe6d2', muted: '#a49e92', danger: '#d0705f', good: '#9cc08a' },
};

let _glow = null, _ring = null;

// Soft radial glow (white, alpha falls to 0). Shared texture.
export function createGlowTexture() {
  if (_glow) return _glow;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.18, 'rgba(255,255,255,0.65)');
  gr.addColorStop(0.45, 'rgba(255,255,255,0.18)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  _glow = new THREE.CanvasTexture(c);
  _glow.colorSpace = THREE.SRGBColorSpace;
  return _glow;
}

// Soft ring (alpha peak at 85% of radius). Plane size 2 = radius 1.
export function createRingTexture() {
  if (_ring) return _ring;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  gr.addColorStop(0, 'rgba(255,255,255,0)');
  gr.addColorStop(0.55, 'rgba(255,255,255,0.03)');
  gr.addColorStop(0.8, 'rgba(255,255,255,0.35)');
  gr.addColorStop(0.9, 'rgba(255,255,255,1)');
  gr.addColorStop(0.95, 'rgba(255,255,255,0.4)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
  _ring = new THREE.CanvasTexture(c);
  _ring.colorSpace = THREE.SRGBColorSpace;
  return _ring;
}

// Light preset shared by the game views (reference), the portraits and the dev sheets, so a
// portrait predicts gameplay. Lights: [colour, intensity, position].
export const LOOK = {
  exposure: 0.95, env: 0.45,
  hemi: [0xe6e2da, 0x4a4540, 0.6],
  key: [0xfff1dc, 2.6, [-5, 11, 7]],
  rim: [0xe4e0f0, 1.1, [7, 6, -9]],
};

// Procedural studio environment for reflections, built once per renderer (one PMREM owner):
// a neutral enclosure (warm grey top, dark floor), one large soft panel above / front-left (the broad
// highlight on porcelain and lacquer), a weaker cool panel opposite and a thin rim strip behind.
const ENVS = new WeakMap();
export function studioEnvironment(renderer) {
  const have = ENVS.get(renderer);
  if (have) return have.texture;
  const scene = new THREE.Scene(), trash = [];
  const mk = (geo, mat) => { trash.push(geo, mat); const m = new THREE.Mesh(geo, mat); scene.add(m); return m; };
  const sg = new THREE.SphereGeometry(10, 32, 16), p = sg.attributes.position, col = new Float32Array(p.count * 3);
  const top = new THREE.Color(0xb8b0a5), mid = new THREE.Color(0x787a80), low = new THREE.Color(0x1c1d20), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i) / 10;
    if (y > 0) c.copy(mid).lerp(top, Math.min(1, y * 1.4)); else c.copy(mid).lerp(low, Math.min(1, -y * 2.5));
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  sg.setAttribute('color', new THREE.BufferAttribute(col, 3));
  mk(sg, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }));
  const panel = (w, h, k, pos, tint) => {
    const m = mk(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(k), side: THREE.DoubleSide }));
    m.position.set(pos[0], pos[1], pos[2]); m.lookAt(0, 0, 0);
  };
  panel(8, 5.5, 10.0, [-4.5, 7, 4.5], 0xfff3e4); // key
  panel(5, 3.5, 2.2, [7, 2.5, -2.5], 0xe6eaff); // fill
  panel(11, 1.2, 3.5, [0, 4.5, -8.5], 0xf2ecff); // rim strip
  const pm = new THREE.PMREMGenerator(renderer);
  const rt = pm.fromScene(scene, 0.03);
  pm.dispose();
  for (const t of trash) t.dispose();
  ENVS.set(renderer, rt);
  return rt.texture;
}
export function disposeEnvironment(renderer) {
  const rt = ENVS.get(renderer);
  if (rt) { rt.dispose(); ENVS.delete(renderer); }
}

// Image based lighting for PBR materials. Uses the shared studio environment (no second PMREM).
// Without `intensity`, an intensity the caller already set for this environment is kept.
export function setupEnvironment(renderer, scene, intensity) {
  const tex = studioEnvironment(renderer);
  const had = scene.environment === tex;
  scene.environment = tex;
  if (intensity !== undefined) scene.environmentIntensity = intensity;
  else if (!had) scene.environmentIntensity = LOOK.env;
  return tex;
}

// Quiet charcoal backdrop. A very faint warm or cold tint follows the tide luminance.
// Returns { group, update(dt, t), setLuminance(L), dispose() }. L: 1 warm (dawn) ... 0 cold (dusk).
export function createBackdrop(scene, opts = {}) {
  const group = new THREE.Group();
  group.name = 'backdrop';
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    uniforms: { uTop: { value: new THREE.Color(0x181d22) }, uBot: { value: new THREE.Color(0x2a3036) } },
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main(){ vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }`,
    fragmentShader: /* glsl */`
      uniform vec3 uTop, uBot; varying vec3 vDir;
      void main(){
        float g = smoothstep(-0.5, 0.6, normalize(vDir).y);
        gl_FragColor = vec4(mix(uBot, uTop, g), 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(opts.radius || 500, 24, 12), skyMat);
  sky.frustumCulled = false; sky.renderOrder = -1000;
  group.add(sky);
  scene.add(group);
  const u = skyMat.uniforms;
  const coldTop = new THREE.Color(0x171c23), coldBot = new THREE.Color(0x272d36);
  const warmTop = new THREE.Color(0x1c1d1f), warmBot = new THREE.Color(0x302d2a);
  function setLuminance(L) {
    L = Math.min(1, Math.max(0, L));
    u.uTop.value.copy(coldTop).lerp(warmTop, L);
    u.uBot.value.copy(coldBot).lerp(warmBot, L);
  }
  setLuminance(opts.luminance ?? 0.5);
  return {
    group,
    update() {},
    setLuminance,
    setPixelRatio() {},
    dispose() { scene.remove(group); sky.geometry.dispose(); skyMat.dispose(); },
  };
}
