// Renderer wrapper: WebGL renderer, post-processing (bloom), quality levels.
// Also exports small shared helpers for the views (spark particles, glow texture, env map).
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { studioEnvironment, LOOK } from './env.js';

// Pick a default quality: low on phones / coarse pointers / small screens.
export function detectQuality() {
  try {
    const q = new URLSearchParams(location.search).get('q');
    if (q === 'low' || q === 'high') return q;
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    const small = Math.min(window.innerWidth, window.innerHeight) < 560;
    return coarse || small ? 'low' : 'high';
  } catch (e) { return 'high'; }
}

export function createRenderer(canvas) {
  let quality = detectQuality();
  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: true, powerPreference: 'high-performance', alpha: false,
  });
  renderer.setClearColor(0x20262b, 1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = LOOK.exposure;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: quality === 'high' ? 4 : 0 });
  const composer = new EffectComposer(renderer, rt);
  const renderPass = new RenderPass(new THREE.Scene(), new THREE.PerspectiveCamera());
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.18, 0.4, 1.15);
  const output = new OutputPass();
  composer.addPass(renderPass);
  composer.addPass(bloom);
  composer.addPass(output);

  const gfx = { renderer, composer, bloom, canvas, _env: null };
  Object.defineProperty(gfx, 'quality', { get: () => quality });
  Object.defineProperty(gfx, 'shadows', { get: () => quality === 'high' });

  function size() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    return [Math.max(2, w), Math.max(2, h)];
  }

  gfx.resize = function resize() {
    const [w, h] = size();
    const dpr = Math.min(window.devicePixelRatio || 1, 2); // low quality used 1.25 and no antialias: pixelated on 3x phone screens
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    composer.setPixelRatio(dpr);
    composer.setSize(w, h);
    // bloom runs at half resolution on low quality
    const k = quality === 'low' ? 0.5 : 1;
    bloom.resolution.set(Math.max(2, w * k), Math.max(2, h * k));
    bloom.setSize(Math.max(2, w * k), Math.max(2, h * k));
  };

  gfx.setQuality = function setQuality(q) {
    if (q !== 'low' && q !== 'high') return;
    quality = q;
    renderer.shadowMap.enabled = q === 'high';
    renderer.shadowMap.needsUpdate = true;
    for (const t of [composer.renderTarget1, composer.renderTarget2]) {
      t.samples = q === 'high' ? 4 : 0;
      t.dispose();
    }
    bloom.strength = q === 'high' ? 0.16 : 0.12;
    gfx.resize();
  };

  // Low quality (phones) renders straight to the screen: no bloom and no intermediate targets.
  // The renderer applies the same ACES tone mapping there, so the colours match the composer path.
  gfx.render = function render(scene, camera) {
    if (quality === 'low') { renderer.setRenderTarget(null); renderer.render(scene, camera); return; }
    renderPass.scene = scene;
    renderPass.camera = camera;
    composer.render();
  };

  renderer.shadowMap.enabled = quality === 'high';
  gfx.resize();
  bloom.strength = quality === 'high' ? 0.16 : 0.12;
  return gfx;
}

// Shared image-based light for glossy materials. One owner: env.js builds it once per renderer.
export function getEnvironment(gfx) {
  if (!gfx._env) gfx._env = studioEnvironment(gfx.renderer);
  return gfx._env;
}

let _glow = null;
// Soft round glow texture (white center, transparent edge).
export function glowTexture() {
  if (_glow) return _glow;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  _glow = new THREE.CanvasTexture(c);
  _glow.colorSpace = THREE.SRGBColorSpace;
  return _glow;
}

// Pooled glowing particles in one draw call. Positions in world units.
export function createSparks(scene, max = 700) {
  const pos = new Float32Array(max * 3);
  const col = new Float32Array(max * 3);
  const siz = new Float32Array(max);
  const alp = new Float32Array(max);
  const vel = new Float32Array(max * 3);
  const life = new Float32Array(max);   // remaining
  const total = new Float32Array(max);
  const grav = new Float32Array(max);
  const grow = new Float32Array(max);
  const size0 = new Float32Array(max);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('size', new THREE.BufferAttribute(siz, 1));
  geo.setAttribute('alpha', new THREE.BufferAttribute(alp, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 400 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `
      attribute float size; attribute float alpha; attribute vec3 color;
      varying vec3 vC; varying float vA; uniform float uScale;
      void main(){ vC=color; vA=alpha;
        vec4 mv = modelViewMatrix*vec4(position,1.0);
        gl_PointSize = size*uScale/max(0.1,-mv.z);
        gl_Position = projectionMatrix*mv; }`,
    fragmentShader: `
      varying vec3 vC; varying float vA;
      void main(){ vec2 d=gl_PointCoord-0.5; float r=length(d)*2.0;
        float a=smoothstep(1.0,0.0,r); a*=a; gl_FragColor=vec4(vC*a*vA,a*vA); }`,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.renderOrder = 10;
  scene.add(pts);
  let head = 0;
  const tmp = new THREE.Color();
  const _size = new THREE.Vector2();

  const api = {
    points: pts,
    emit(o) {
      const i = head; head = (head + 1) % max;
      const p = o.pos, v = o.vel || { x: 0, y: 0, z: 0 };
      pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z;
      vel[i * 3] = v.x; vel[i * 3 + 1] = v.y; vel[i * 3 + 2] = v.z;
      tmp.set(o.color === undefined ? 0xffffff : o.color);
      const k = o.bright || 1.6;
      col[i * 3] = tmp.r * k; col[i * 3 + 1] = tmp.g * k; col[i * 3 + 2] = tmp.b * k;
      size0[i] = siz[i] = o.size || 0.3;
      life[i] = total[i] = o.life || 0.8;
      grav[i] = o.gravity || 0;
      grow[i] = o.grow || 0;
      alp[i] = 1;
    },
    // Radial burst helper.
    burst(p, color, n = 16, speed = 3, size = 0.25, life = 0.7, gravity = -2, up = 0.5) {
      for (let k = 0; k < n; k++) {
        const a = Math.random() * Math.PI * 2, e = (Math.random() - 0.3) * 1.2;
        const s = speed * (0.4 + Math.random() * 0.8);
        api.emit({
          pos: p, color, size: size * (0.6 + Math.random() * 0.8), life: life * (0.6 + Math.random() * 0.7), gravity,
          vel: { x: Math.cos(a) * s * Math.cos(e), y: Math.sin(e) * s + up * speed * 0.5, z: Math.sin(a) * s * Math.cos(e) },
        });
      }
    },
    update(dt, renderer) {
      if (renderer) {
        const h = renderer.getDrawingBufferSize(_size).y;
        mat.uniforms.uScale.value = h * 0.9;
      }
      for (let i = 0; i < max; i++) {
        if (life[i] <= 0) { alp[i] = 0; continue; }
        life[i] -= dt;
        const t = Math.max(0, life[i] / total[i]);
        vel[i * 3 + 1] += grav[i] * dt;
        pos[i * 3] += vel[i * 3] * dt;
        pos[i * 3 + 1] += vel[i * 3 + 1] * dt;
        pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
        alp[i] = t < 0.5 ? t * 2 : 1;
        siz[i] = size0[i] * (1 + grow[i] * (1 - t));
        if (life[i] <= 0) alp[i] = 0;
      }
      geo.attributes.position.needsUpdate = true;
      geo.attributes.color.needsUpdate = true;
      geo.attributes.size.needsUpdate = true;
      geo.attributes.alpha.needsUpdate = true;
    },
    clear() { life.fill(0); alp.fill(0); geo.attributes.alpha.needsUpdate = true; },
    dispose() { scene.remove(pts); geo.dispose(); mat.dispose(); },
  };
  return api;
}
