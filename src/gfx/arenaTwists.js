// Arena twists view: pickup orbs, buff auras, ally strike circles, fire vents and storm bolts.
// It reads the sim state (c.pickups, c.strikes, c.zones, fighter buffs) every frame and plays
// one-shot effects from the combat events. Matte look: normal blending, low emissive, few glows.
// Sim (x, y) -> world (x, 0, y), as in arenaView.js.
//
// createTwistView(ctx) -> { handleEvent(e, c), update(dt, rdt, c), clear() }
// ctx = { THREE, group, emitP, ringFlat, flash, spawnText, PAL, IVORY, lowQ, fx, fxAt }

import { TWIST } from '../combat/sim.js';

export const PICKUP_LOOK = {
  heal: { col: 0x9cc08a, css: '#b6d8a4', text: 'HEAL' },
  over: { col: 0xe08a4a, css: '#f2a66c', text: 'OVERCHARGE' },
  aegis: { col: 0xcfe3f0, css: '#dcecf6', text: 'AEGIS' },
  haste: { col: 0xe7c77a, css: '#f2d894', text: 'HASTE' },
};
const EMBER = 0xe08a4a, EMBER_HOT = 0xf0b478, SMOKE = 0x6e6862;
const STORM = 0xbfd0e8, STORM_HOT = 0xe8eef8;
const BLOOD = 0xc0503f;
const PICK_LIFE = 8, BLINK_AT = 2;
const LAST_CSS = '#ee9482';
// Buff times for the HUD timer bars.
const HUD_TIME = { over: TWIST.overTime, haste: TWIST.hasteTime, aegis: TWIST.aegisTime };
const DASH_HINTS = 4; // the first strike circles of a page show a 'DASH' hint when they lock
let dashHints = 0;

// HUD model of one fighter: chips (buffs with time left) and the shield size.
// Pure function, tested in test/twists.test.js.
export function twistHudModel(f) {
  const chips = [];
  if (!f) return { chips, shield: 0, shieldPct: 0, hpPct: 0 };
  const b = f.buffs || {};
  const timed = (key, left) => chips.push({ key, label: PICKUP_LOOK[key].text, css: PICKUP_LOOK[key].css, left, k: clamp01(left / HUD_TIME[key]), value: Math.ceil(left - 1e-6) + 's' });
  if (b.over > 0) timed('over', b.over);
  if (b.haste > 0) timed('haste', b.haste);
  if (f.shield > 0) chips.push({ key: 'aegis', label: PICKUP_LOOK.aegis.text, css: PICKUP_LOOK.aegis.css, left: f.shieldT || 0, k: clamp01((f.shieldT || 0) / HUD_TIME.aegis), value: String(Math.ceil(f.shield - 1e-6)) });
  if (f.lastStand) chips.push({ key: 'last', label: 'LAST STAND', css: LAST_CSS, left: Infinity, k: 1, value: '' });
  const hpMax = f.hpMax || 1;
  return { chips, shield: f.shield > 0 ? f.shield : 0, shieldPct: f.shield > 0 ? Math.min(100, (f.shield / hpMax) * 100) : 0, hpPct: Math.max(0, Math.min(100, (f.hp / hpMax) * 100)) };
}

// Buff chips under each fighter bar and a shield segment on the HP bar. It mounts into the
// combat HUD of ui.js with querySelector (no ui.js change) and does nothing without a DOM.
const HUD_CSS = `
.eg-fbar { position: relative; }
.eg-tw-chips { position: absolute; top: calc(100% + 5px); left: 8px; right: 8px; display: flex; flex-wrap: wrap; gap: 5px; pointer-events: none; }
.eg-fbar[data-side="dusk"] .eg-tw-chips { justify-content: flex-end; }
.eg-tw-chip { position: relative; display: inline-flex; gap: 5px; align-items: baseline; padding: 2px 8px 3px; border-radius: 8px; overflow: hidden;
  font-family: var(--font-ui, system-ui); font-size: 10.5px; font-weight: 600; letter-spacing: .12em; color: var(--tw); white-space: nowrap;
  background: rgba(14, 12, 18, .72); border: 1px solid color-mix(in srgb, var(--tw) 45%, transparent); box-shadow: 0 4px 14px rgba(0,0,0,.35);
  animation: egTwIn .32s cubic-bezier(.2,1.6,.4,1) both; }
.eg-tw-chip b { font-weight: 700; letter-spacing: .02em; font-variant-numeric: tabular-nums; color: #f6efdf; }
.eg-tw-chip i { position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: var(--tw); transform-origin: left; }
.eg-fbar[data-side="dusk"] .eg-tw-chip i { transform-origin: right; }
.eg-tw-chip.end { animation: egTwBlink .28s steps(2, start) infinite; }
.eg-tw-chip.out { animation: egTwOut .22s ease-in forwards; }
.eg-tw-chip.last { background: rgba(60, 14, 10, .78); }
.eg-tw-shield { position: absolute; top: 0; bottom: 0; width: 0; border-radius: 8px; pointer-events: none;
  background: repeating-linear-gradient(115deg, rgba(220,236,246,.95) 0 5px, rgba(170,205,230,.8) 5px 9px); box-shadow: 0 0 8px rgba(220,236,246,.7);
  transition: width .15s linear, left .12s linear, right .12s linear; }
@keyframes egTwIn { from { transform: scale(1.6); opacity: 0; } to { transform: scale(1); opacity: 1; } }
@keyframes egTwOut { to { transform: scale(.7); opacity: 0; } }
@keyframes egTwBlink { to { opacity: .35; } }
@media (max-width: 720px) { .eg-tw-chips { left: 4px; right: 4px; gap: 3px; top: calc(100% + 3px); } .eg-tw-chip { font-size: 9px; padding: 1px 6px 2px; letter-spacing: .08em; } }
`;

const HUD_ORDER = ['over', 'haste', 'aegis', 'last'];
function createTwistHud() {
  if (typeof document === 'undefined') return { update() {}, clear() {} };
  if (!document.getElementById('eg-tw-css')) {
    const st = document.createElement('style'); st.id = 'eg-tw-css'; st.textContent = HUD_CSS; document.head.appendChild(st);
  }
  const sides = {}; // side -> { bar, row, shield, chips: Map(key -> view), shieldPct }
  function mount(side) {
    const s = sides[side];
    if (s && s.bar.isConnected) return s;
    const bar = document.querySelector(`.eg-combat .eg-fbar[data-side="${side}"]`);
    if (!bar) return null;
    let row = bar.querySelector('.eg-tw-chips');
    if (!row) { row = document.createElement('div'); row.className = 'eg-tw-chips'; bar.appendChild(row); }
    const hp = bar.querySelector('.eg-bar');
    let shield = hp && hp.querySelector('.eg-tw-shield');
    if (hp && !shield) { shield = document.createElement('div'); shield.className = 'eg-tw-shield'; hp.appendChild(shield); }
    sides[side] = { bar, row, shield, chips: new Map(), shieldPct: -1 };
    return sides[side];
  }
  function update(c) {
    for (const side of ['dawn', 'dusk']) {
      const f = c.fighters && c.fighters[side];
      if (!f) continue;
      const m = twistHudModel(f);
      if (!m.chips.length && !m.shieldPct && !sides[side]) continue; // nothing to show yet
      const s = mount(side);
      if (!s) continue;
      const seen = new Set();
      for (const ch of m.chips) {
        seen.add(ch.key);
        let v = s.chips.get(ch.key);
        if (!v || v.out) {
          if (v) v.e.remove();
          const e = document.createElement('span');
          e.className = 'eg-tw-chip' + (ch.key === 'last' ? ' last' : '');
          e.style.setProperty('--tw', ch.css);
          e.innerHTML = '<span></span><b></b><i></i>';
          e.firstChild.textContent = ch.label;
          let next = null; // keep a fixed order: OVERCHARGE, HASTE, AEGIS, LAST STAND
          for (const [k, x] of s.chips) if (!x.out && HUD_ORDER.indexOf(k) > HUD_ORDER.indexOf(ch.key) && (!next || HUD_ORDER.indexOf(k) < HUD_ORDER.indexOf(next.k))) next = { k, e: x.e };
          s.row.insertBefore(e, next ? next.e : null);
          v = { e, val: e.children[1], u: e.children[2], last: null, end: false, out: false };
          s.chips.set(ch.key, v);
        }
        if (v.last !== ch.value) { v.last = ch.value; v.val.textContent = ch.value; }
        v.u.style.transform = `scaleX(${ch.k.toFixed(3)})`;
        const end = ch.left < 1.5;
        if (end !== v.end) { v.end = end; v.e.classList.toggle('end', end); }
      }
      for (const [key, v] of s.chips) {
        if (seen.has(key) || v.out) continue;
        v.out = true; v.e.classList.remove('end'); v.e.classList.add('out');
        setTimeout(() => { v.e.remove(); if (s.chips.get(key) === v) s.chips.delete(key); }, 240);
      }
      if (s.shield) {
        const pct = Math.round(m.shieldPct * 10) / 10;
        if (pct !== s.shieldPct) {
          s.shieldPct = pct;
          s.shield.style.width = pct + '%';
          const at = Math.max(0, Math.min(m.hpPct, 100 - pct)) + '%'; // just after the HP fill
          if (side === 'dusk') { s.shield.style.left = 'auto'; s.shield.style.right = at; } else s.shield.style.left = at;
        }
      }
    }
  }
  function clear() {
    for (const s of Object.values(sides)) {
      for (const v of s.chips.values()) v.e.remove();
      s.chips.clear();
      if (s.shield) { s.shield.style.width = '0%'; s.shieldPct = 0; }
    }
  }
  return { update, clear };
}

const clamp01 = (t) => Math.max(0, Math.min(1, t));
const easeOut = (t) => 1 - (1 - t) * (1 - t) * (1 - t);
const backOut = (t) => { const s = 1.9; const u = t - 1; return 1 + (s + 1) * u * u * u + s * u * u; };

export function createTwistView(ctx) {
  const { THREE, group, emitP, ringFlat, flash, spawnText, PAL, IVORY, lowQ, fx, fxAt } = ctx;
  const P = (side) => PAL[side] || PAL.dawn;
  const n = (k) => Math.max(1, Math.round(lowQ() ? k / 2 : k)); // half the particles on low quality
  const flat = (geo) => { geo.rotateX(-Math.PI / 2); return geo; };
  const basic = (color, opacity, extra = {}) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, ...extra });

  // ---------- shared geometry ----------
  const G = {
    ring: flat(new THREE.RingGeometry(0.9, 1, 56)),
    thin: flat(new THREE.RingGeometry(0.955, 1, 64)),
    disc: flat(new THREE.CircleGeometry(1, 48)),
    gem: {
      heal: new THREE.IcosahedronGeometry(0.44, 1),
      over: (() => { const g = new THREE.OctahedronGeometry(0.42, 0); g.scale(1, 1.55, 1); return g; })(),
      aegis: (() => { const g = new THREE.CylinderGeometry(0.5, 0.5, 0.18, 6); g.rotateX(Math.PI / 2); return g; })(),
      haste: (() => { const g = new THREE.ConeGeometry(0.4, 0.95, 3); return g; })(),
    },
    bubble: new THREE.SphereGeometry(1, 28, 18),
    lance: (() => { const g = new THREE.CylinderGeometry(0.16, 0.42, 1, 10, 1, true); g.translate(0, 0.5, 0); return g; })(),
    seg: (() => { const g = new THREE.BoxGeometry(0.14, 1, 0.14); g.translate(0, 0.5, 0); return g; })(),
  };
  const grateTex = makeGrateTexture(THREE);

  const pickups = new Map(); // id -> view
  const strikes = new Map(); // id -> view
  const zones = new Map();   // id -> view
  const auras = {};          // side -> aura view
  const anims = [];          // one-shot animations: { t, dur, fn(u, dt), done() }
  let rtime = 0;
  const _seen = new Set();
  const hud = createTwistHud();

  const drop = (obj) => { group.remove(obj); obj.traverse((o) => { if (o.material) o.material.dispose(); }); };
  function anim(dur, fn, done) { anims.push({ t: 0, dur, fn, done: done || (() => {}) }); }
  const dust = (x, z, col, count, speed = 3, size = 0.5, life = 0.6) => {
    if (fx && fx.dust) { try { fx.dust(fxAt(x, 0.15, z), col, { count: n(count), speed, size, life }); } catch (e) { /* ignore */ } }
  };
  const burst = (x, y, z, cols, count, speed, size, life, gravity = -6, bright = 1.15) => {
    for (let i = 0, k = n(count); i < k; i++) {
      const a = Math.random() * 6.283, s = speed * (0.5 + Math.random() * 0.7);
      emitP(x, y, z, Math.cos(a) * s, 1 + Math.random() * speed * 0.6, Math.sin(a) * s, cols[i % cols.length], size * (0.7 + Math.random() * 0.6), life * (0.7 + Math.random() * 0.6), gravity, 0, bright);
    }
  };

  // ---------- pickups ----------
  function makePickup(p) {
    const L = PICKUP_LOOK[p.kind] || PICKUP_LOOK.heal;
    const g = new THREE.Group(); g.position.set(p.x, 0, p.y);
    const gem = new THREE.Mesh(G.gem[p.kind] || G.gem.heal, new THREE.MeshStandardMaterial({
      color: L.col, emissive: L.col, emissiveIntensity: 0.32, roughness: 0.38, metalness: 0.15, flatShading: true, transparent: true, opacity: 1,
    }));
    gem.castShadow = true;
    const core = new THREE.Mesh(G.gem.heal, basic(0xffffff, 0.0));
    core.scale.setScalar(0.45);
    const ring = new THREE.Mesh(G.ring, basic(L.col, 0.6)); ring.position.y = 0.06; ring.scale.setScalar(0.9);
    const pad = new THREE.Mesh(G.disc, basic(0x15130f, 0.32)); pad.position.y = 0.04; pad.scale.setScalar(0.75);
    const halo = new THREE.Mesh(G.thin, basic(L.col, 0)); halo.position.y = 0.07;
    const hold = new THREE.Group(); hold.add(gem, core);
    gem.scale.setScalar(1.45);
    g.add(pad, ring, halo, hold);
    group.add(g);
    // spawn pulse: a pale column from above and a ring on the floor
    const col = new THREE.Mesh(G.lance, basic(L.col, 0.55)); col.scale.set(0.9, 9, 0.9); g.add(col);
    anim(0.45, (u) => { col.material.opacity = 0.55 * (1 - u) * (1 - u); col.scale.set(0.9 * (1 - u * 0.6), 9 * (1 - u * 0.5), 0.9 * (1 - u * 0.6)); }, () => { g.remove(col); col.material.dispose(); });
    ringFlat(p.x, p.y, L.col, 0.3, 2.6, 0.5, 0.08, 0.7);
    for (let i = 0, k = n(10); i < k; i++) { const a = (i / k) * 6.283; emitP(p.x + Math.cos(a) * 0.9, 0.2, p.y + Math.sin(a) * 0.9, Math.cos(a) * 0.6, 2.2 + Math.random(), Math.sin(a) * 0.6, i & 1 ? L.col : IVORY, 0.18, 0.6, 0, 0, 1.1); }
    return { g, gem, core, ring, halo, hold, kind: p.kind, age: 0, x: p.x, y: p.y, ph: Math.random() * 6.283 };
  }
  function updatePickup(v, p, dt) {
    v.age += dt;
    const grow = backOut(clamp01(v.age / 0.42));
    const left = (p.life ?? PICK_LIFE) - (p.t ?? v.age);
    // last 2 s: blink faster and faster
    let vis = 1;
    if (left < BLINK_AT) { const f = 5 + (1 - left / BLINK_AT) * 9; vis = Math.sin(rtime * f * 6.283) > -0.35 ? 1 : 0.18; }
    v.hold.position.y = 1.0 + Math.sin(rtime * 2.4 + v.ph) * 0.15;
    v.hold.rotation.y += dt * 1.4;
    v.gem.rotation.x = Math.sin(rtime * 1.1 + v.ph) * 0.25;
    v.hold.scale.setScalar(Math.max(0.001, grow));
    v.gem.material.opacity = vis;
    v.gem.material.emissiveIntensity = 0.25 + 0.15 * Math.sin(rtime * 4 + v.ph);
    v.ring.material.opacity = (0.42 + 0.18 * Math.sin(rtime * 3 + v.ph)) * vis * clamp01(v.age / 0.3);
    // slow breathing halo on the floor so the orb reads from far away
    const hu = (rtime * 0.7 + v.ph) % 1;
    v.halo.scale.setScalar(0.9 + hu * 1.3);
    v.halo.material.opacity = 0.35 * (1 - hu) * vis;
    if (Math.random() < (lowQ() ? 0.06 : 0.12)) {
      const a = Math.random() * 6.283;
      emitP(p.x + Math.cos(a) * 0.5, 0.6 + Math.random() * 0.8, p.y + Math.sin(a) * 0.5, 0, 0.9, 0, PICKUP_LOOK[v.kind].col, 0.12, 0.7, 0, 0, 1.05);
    }
  }
  function collectFx(v, side, c) {
    const L = PICKUP_LOOK[v.kind] || PICKUP_LOOK.heal;
    const f = c && c.fighters && c.fighters[side];
    const fx0 = v.g.position.x, fz0 = v.g.position.z, y0 = v.hold.position.y;
    ringFlat(fx0, fz0, L.col, 0.4, 3.2, 0.45, 0.09, 0.75);
    flash(fx0, y0, fz0, L.col, 2.2, 0.16);
    burst(fx0, y0, fz0, [L.col, IVORY], 14, 4.5, 0.2, 0.55, -5);
    // the gem zips into the fighter, then a ring blooms at its feet
    v.ring.visible = false; v.halo.visible = false;
    anim(0.2, (u) => {
      const ff = c && c.fighters && c.fighters[side];
      const tx = ff ? ff.x : fx0, tz = ff ? ff.y : fz0;
      const e = easeOut(u);
      v.g.position.set(fx0 + (tx - fx0) * e, 0, fz0 + (tz - fz0) * e);
      v.hold.position.y = y0 + (1.6 - y0) * e;
      v.hold.scale.setScalar(1 - 0.8 * u);
    }, () => {
      const ff = c && c.fighters && c.fighters[side];
      const tx = ff ? ff.x : fx0, tz = ff ? ff.y : fz0;
      ringFlat(tx, tz, L.col, 0.5, 2.2, 0.35, 0.1, 0.8);
      for (let i = 0, k = n(12); i < k; i++) { const a = (i / k) * 6.283; emitP(tx + Math.cos(a) * 0.9, 0.3, tz + Math.sin(a) * 0.9, 0, 2.5 + Math.random() * 1.5, 0, i & 1 ? L.col : IVORY, 0.17, 0.55, 0, 0, 1.15); }
      drop(v.g);
    });
    const tx = f ? f.x : fx0, tz = f ? f.y : fz0;
    spawnText(L.text, tx, tz, 4.0, L.css, v.kind === 'over' ? 0.82 : 0.9, { pop: 2.0, life: 1.15, spacing: '0.18em', rise: 34, dx: 0 });
  }
  function fadeFx(v) {
    const L = PICKUP_LOOK[v.kind] || PICKUP_LOOK.heal;
    burst(v.g.position.x, v.hold.position.y, v.g.position.z, [L.col, SMOKE], 6, 1.5, 0.18, 0.5, 1);
    anim(0.3, (u) => { v.hold.scale.setScalar(1 - u); v.ring.material.opacity *= 0.8; v.halo.material.opacity *= 0.8; }, () => drop(v.g));
  }

  // ---------- auras (buffs, shield, last stand) ----------
  function makeAura(side) {
    const a = {
      over: new THREE.Mesh(G.ring, basic(PICKUP_LOOK.over.col, 0)),
      over2: new THREE.Mesh(G.thin, basic(EMBER_HOT, 0)),
      haste: new THREE.Mesh(G.thin, basic(PICKUP_LOOK.haste.col, 0)),
      bubble: new THREE.Mesh(G.bubble, new THREE.MeshStandardMaterial({
        color: PICKUP_LOOK.aegis.col, emissive: 0x6c8aa0, emissiveIntensity: 0.25, roughness: 0.12, metalness: 0.0,
        transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, envMapIntensity: 1.2,
      })),
      band: new THREE.Mesh(G.thin, basic(PICKUP_LOOK.aegis.col, 0)),
      last: new THREE.Mesh(G.ring, basic(BLOOD, 0)),
      last2: new THREE.Mesh(G.thin, basic(BLOOD, 0)),
      shieldK: 0, hitK: 0, overK: 0, hasteK: 0, lastK: 0, lastPulse: 0, prevShield: 0,
    };
    for (const k of ['over', 'over2', 'haste', 'band', 'last', 'last2']) { a[k].position.y = 0.12; a[k].visible = false; group.add(a[k]); }
    a.bubble.visible = false; a.bubble.renderOrder = 6; group.add(a.bubble);
    auras[side] = a;
    return a;
  }
  function updateAura(side, f, dt, rdt) {
    const a = auras[side] || makeAura(side);
    const alive = f.hp > 0;
    const k = (cur, want, rate) => cur + (want - cur) * (1 - Math.exp(-rate * rdt));
    const over = alive && f.buffs ? f.buffs.over || 0 : 0;
    const haste = alive && f.buffs ? f.buffs.haste || 0 : 0;
    const shield = alive ? f.shield || 0 : 0;
    a.overK = k(a.overK, over > 0 ? Math.min(1, over / 0.6) : 0, 10);
    a.hasteK = k(a.hasteK, haste > 0 ? Math.min(1, haste / 0.6) : 0, 10);
    a.lastK = k(a.lastK, alive && f.lastStand ? 1 : 0, 6);
    const r = f.r || 0.8;
    // Overcharge: an ember ring that pulses with the beat of the attack, embers rise
    if (a.overK > 0.02) {
      const pu = (rtime * 1.6) % 1, warn = over < 1 && over > 0 ? (Math.sin(rtime * 30) > 0 ? 1 : 0.35) : 1;
      a.over.visible = a.over2.visible = true;
      a.over.position.set(f.x, 0.13, f.y); a.over.scale.setScalar(r * (1.55 + 0.1 * Math.sin(rtime * 9)));
      a.over.material.opacity = 0.7 * a.overK * warn;
      a.over2.position.set(f.x, 0.11, f.y); a.over2.scale.setScalar(r * (1.5 + pu * 1.4));
      a.over2.material.opacity = 0.5 * (1 - pu) * a.overK;
      if (alive && Math.random() < (lowQ() ? 0.3 : 0.6) * a.overK) {
        const ang = Math.random() * 6.283, rr = r * (0.6 + Math.random() * 0.8);
        emitP(f.x + Math.cos(ang) * rr, 0.3 + Math.random() * 1.2, f.y + Math.sin(ang) * rr, 0, 2.2 + Math.random() * 1.5, 0, Math.random() < 0.6 ? EMBER : EMBER_HOT, 0.14 + Math.random() * 0.1, 0.55, 0, -0.5, 1.15);
      }
    } else a.over.visible = a.over2.visible = false;
    // Haste: gold motes trail behind the fighter and a thin quick ring
    if (a.hasteK > 0.02) {
      a.haste.visible = true;
      a.haste.position.set(f.x, 0.1, f.y); a.haste.scale.setScalar(r * 1.35);
      a.haste.material.opacity = 0.55 * a.hasteK * (haste < 1 ? (Math.sin(rtime * 30) > 0 ? 1 : 0.35) : 1);
      const sp = Math.hypot(f.vx || 0, f.vy || 0);
      if (alive && Math.random() < (lowQ() ? 0.35 : 0.75) * a.hasteK) {
        const bx = sp > 0.5 ? -(f.vx / sp) : 0, bz = sp > 0.5 ? -(f.vy / sp) : 0;
        emitP(f.x + bx * r + (Math.random() - 0.5) * r, 0.25 + Math.random() * 1.4, f.y + bz * r + (Math.random() - 0.5) * r, bx * 1.5, 0.6, bz * 1.5, Math.random() < 0.7 ? PICKUP_LOOK.haste.col : IVORY, 0.12 + Math.random() * 0.08, 0.45, 0, 0, 1.15);
      }
    } else a.haste.visible = false;
    // Aegis: a glass bubble, its opacity follows the shield share; a hit makes it flare
    if (shield > a.prevShield + 0.5) a.hitK = 1; // new shield: bloom in
    a.prevShield = shield;
    const share = f.hpMax ? clamp01(shield / (0.15 * f.hpMax)) : 0;
    a.shieldK = k(a.shieldK, shield > 0 ? 1 : 0, 9);
    a.hitK = Math.max(0, a.hitK - rdt * 3.5);
    if (a.shieldK > 0.02) {
      const R = r * 1.6;
      const ending = f.shieldT > 0 && f.shieldT < 1.2 ? (Math.sin(rtime * 26) > 0 ? 1 : 0.4) : 1;
      a.bubble.visible = a.band.visible = true;
      a.bubble.position.set(f.x, R * 0.55, f.y);
      a.bubble.scale.set(R * (1 + 0.08 * a.hitK), R * 1.05 * (1 + 0.08 * a.hitK), R * (1 + 0.08 * a.hitK));
      a.bubble.material.opacity = a.shieldK * ending * (0.1 + 0.2 * share + 0.35 * a.hitK);
      a.bubble.material.emissiveIntensity = 0.2 + 0.6 * a.hitK;
      a.band.position.set(f.x, 0.1, f.y); a.band.scale.setScalar(R);
      a.band.material.opacity = a.shieldK * ending * (0.35 + 0.4 * share);
    } else a.bubble.visible = a.band.visible = false;
    // Last stand: a red ring that beats like a heart, and red motes
    if (a.lastK > 0.02) {
      const ph = (rtime % 0.75) / 0.75;
      const beat = Math.exp(-((ph - 0.06) ** 2) / 0.003) + 0.6 * Math.exp(-((ph - 0.28) ** 2) / 0.003);
      a.last.visible = a.last2.visible = true;
      a.last.position.set(f.x, 0.14, f.y); a.last.scale.setScalar(r * (1.95 + 0.25 * beat));
      a.last.material.opacity = a.lastK * (0.35 + 0.5 * beat);
      a.lastPulse = (a.lastPulse + rdt / 0.75) % 1;
      a.last2.position.set(f.x, 0.12, f.y); a.last2.scale.setScalar(r * (1.9 + a.lastPulse * 2.2));
      a.last2.material.opacity = a.lastK * 0.45 * (1 - a.lastPulse);
      if (alive && Math.random() < (lowQ() ? 0.15 : 0.3) * a.lastK) {
        const ang = Math.random() * 6.283;
        emitP(f.x + Math.cos(ang) * r, 0.3, f.y + Math.sin(ang) * r, 0, 1.6 + Math.random(), 0, BLOOD, 0.16, 0.6, 0, 0, 1.05);
      }
    } else a.last.visible = a.last2.visible = false;
  }

  // ---------- ally strikes ----------
  function makeStrike(s) {
    const col = P(s.side).ring;
    const g = new THREE.Group(); g.position.set(s.x, 0, s.y);
    const fill = new THREE.Mesh(G.disc, basic(col, 0.22)); fill.position.y = 0.07; fill.scale.setScalar(0.01);
    const edge = new THREE.Mesh(G.ring, basic(col, 0.75)); edge.position.y = 0.09;
    const ticks = new THREE.Group();
    for (let i = 0; i < 4; i++) {
      const t = new THREE.Mesh(G.seg, basic(IVORY, 0.7)); t.rotation.z = Math.PI / 2; t.scale.set(1, 0.6, 1);
      const a = (i / 4) * 6.283; t.position.set(Math.cos(a) * 1.25, 0.1, Math.sin(a) * 1.25); t.rotation.y = -a; ticks.add(t);
    }
    g.add(fill, edge, ticks);
    group.add(g);
    return { g, fill, edge, ticks, side: s.side, locked: false };
  }
  function updateStrike(v, s) {
    const r = s.r || 1.8, u = clamp01(s.t / (s.tele || 0.9));
    v.g.position.set(s.x, 0, s.y);
    v.fill.scale.setScalar(Math.max(0.01, r * u));
    v.fill.material.opacity = 0.16 + 0.22 * u;
    v.edge.scale.setScalar(r);
    const locked = s.lock != null && s.t >= s.lock;
    if (locked && !v.locked) {
      v.locked = true; v.edge.material.color.set(IVORY); ringFlat(s.x, s.y, IVORY, r * 1.6, r, 0.18, 0.1, 0.6);
      // Teach the answer: walking does not get out of a locked circle in time, a dash does.
      if (dashHints < DASH_HINTS) { dashHints++; spawnText('DASH', s.x, s.y, 2.6, '#f6efdf', 0.72, { pop: 1.8, life: 0.55, spacing: '0.3em', rise: 14, dx: 0 }); }
    }
    v.edge.material.opacity = locked ? (Math.sin(rtime * 40) > 0 ? 0.95 : 0.55) : 0.5 + 0.3 * Math.sin(rtime * 12);
    v.ticks.rotation.y = rtime * (locked ? 0 : 2.2);
    v.ticks.scale.setScalar(r * (1.25 - 0.35 * u) / 1.25 + 0.2);
  }
  function lanceFx(e) {
    const P1 = P(e.side), r = 1.8;
    const lance = new THREE.Mesh(G.lance, basic(P1.ghost, 0.95)); lance.position.set(e.x, 0, e.y);
    const core = new THREE.Mesh(G.lance, basic(IVORY, 0.9)); core.position.set(e.x, 0, e.y);
    group.add(lance, core);
    anim(0.34, (u) => {
      const drop = clamp01(u / 0.3);
      lance.scale.set(1.6 * (1 - u * 0.5), 18 * (1 - drop) + 0.6, 1.6 * (1 - u * 0.5));
      lance.position.y = 0;
      lance.material.opacity = 0.9 * (1 - u);
      core.scale.set(0.7 * (1 - u), 18 * (1 - drop) + 0.6, 0.7 * (1 - u));
      core.material.opacity = 0.95 * (1 - u) * (1 - u);
    }, () => { group.remove(lance, core); lance.material.dispose(); core.material.dispose(); });
    flash(e.x, 1.0, e.y, IVORY, e.hit ? 3.4 : 2.4, 0.16);
    ringFlat(e.x, e.y, P1.ring, 0.4, r * 1.9, 0.45, 0.1, 0.8);
    ringFlat(e.x, e.y, IVORY, 0.3, r * 1.1, 0.25, 0.12, 0.7);
    burst(e.x, 0.4, e.y, [P1.spark[0], P1.spark[1], 0xb8b2a8], e.hit ? 18 : 12, 6, 0.2, 0.5, -14);
    dust(e.x, e.y, P1.dust, 10, 4, 0.6, 0.6);
  }

  // ---------- vents and storm ----------
  function makeVent(z) {
    const g = new THREE.Group(); g.position.set(z.x, 0, z.y);
    const plate = new THREE.Mesh(G.disc, new THREE.MeshStandardMaterial({
      map: grateTex, color: 0x9a948a, roughness: 0.85, metalness: 0.35,
      emissive: EMBER, emissiveMap: grateTex ? grateTex.userData.glow : null, emissiveIntensity: 0.08,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
    }));
    plate.position.y = 0.035; plate.scale.setScalar(z.r * 0.92); plate.receiveShadow = true;
    const rim = new THREE.Mesh(G.ring, basic(0x2a2420, 0.85)); rim.position.y = 0.05; rim.scale.setScalar(z.r);
    const warn = new THREE.Mesh(G.ring, basic(EMBER, 0)); warn.position.y = 0.08;
    const glow = new THREE.Mesh(G.disc, basic(EMBER, 0)); glow.position.y = 0.06; glow.scale.setScalar(z.r);
    g.add(plate, glow, rim, warn);
    group.add(g);
    return { g, plate, warn, glow, kind: 'vent', phase: 'idle' };
  }
  function updateVent(v, z, dt) {
    const tele = z.tele || 1;
    if (z.phase === 'warn') {
      const u = clamp01(z.t / tele);
      v.warn.scale.setScalar(z.r * (0.35 + 0.65 * easeOut(u)));
      v.warn.material.opacity = 0.35 + 0.45 * u * (Math.sin(rtime * (10 + 20 * u)) > 0 ? 1 : 0.55);
      v.glow.material.opacity = 0.12 * u;
      v.plate.material.emissiveIntensity = 0.08 + 0.75 * u;
      if (Math.random() < (lowQ() ? 0.2 : 0.45) * u) { const a = Math.random() * 6.283, d = Math.random() * z.r * 0.8; emitP(z.x + Math.cos(a) * d, 0.15, z.y + Math.sin(a) * d, 0, 1.2 + Math.random() * 1.5, 0, EMBER, 0.14, 0.4, 0, 0, 1.1); }
    } else if (z.phase === 'active') {
      v.warn.scale.setScalar(z.r);
      v.warn.material.opacity = 0.55;
      v.glow.material.opacity = 0.2 + 0.06 * Math.sin(rtime * 22);
      v.plate.material.emissiveIntensity = 1.0 + 0.2 * Math.sin(rtime * 18);
      // the plume: embers and smoke rise from the grate
      const k = n(6);
      for (let i = 0; i < k; i++) {
        if (Math.random() > 0.8) continue;
        const a = Math.random() * 6.283, d = Math.sqrt(Math.random()) * z.r * 0.85;
        const smoke = Math.random() < 0.25;
        emitP(z.x + Math.cos(a) * d, 0.2, z.y + Math.sin(a) * d, Math.cos(a) * 0.8, smoke ? 3 + Math.random() * 2 : 6 + Math.random() * 5, Math.sin(a) * 0.8,
          smoke ? SMOKE : Math.random() < 0.5 ? EMBER : EMBER_HOT, smoke ? 0.55 : 0.2 + Math.random() * 0.2, smoke ? 0.9 : 0.45 + Math.random() * 0.3, smoke ? 0 : -3, smoke ? 1.4 : 0, smoke ? 0.7 : 1.15);
      }
    } else {
      v.warn.material.opacity *= Math.exp(-8 * dt);
      v.glow.material.opacity *= Math.exp(-6 * dt);
      v.plate.material.emissiveIntensity += (0.08 - v.plate.material.emissiveIntensity) * (1 - Math.exp(-3 * dt));
    }
    v.phase = z.phase;
  }
  function makeStormZone(z) {
    const g = new THREE.Group(); g.position.set(z.x, 0, z.y);
    const fill = new THREE.Mesh(G.disc, basic(STORM, 0.12)); fill.position.y = 0.07; fill.scale.setScalar(0.01);
    const edge = new THREE.Mesh(G.ring, basic(STORM, 0.7)); edge.position.y = 0.09; edge.scale.setScalar(z.r);
    const shade = new THREE.Mesh(G.disc, basic(0x10141c, 0.0)); shade.position.y = 0.05; shade.scale.setScalar(z.r * 1.25);
    g.add(shade, fill, edge);
    group.add(g);
    return { g, fill, edge, shade, kind: 'storm' };
  }
  function updateStormZone(v, z) {
    v.g.position.set(z.x, 0, z.y);
    if (z.phase === 'warn') {
      const u = clamp01(z.t / (z.tele || 0.9));
      v.fill.scale.setScalar(Math.max(0.01, z.r * u));
      v.fill.material.opacity = 0.12 + 0.2 * u;
      v.shade.material.opacity = 0.3 * u; // a cloud shadow grows on the floor
      v.edge.material.opacity = 0.45 + 0.4 * (Math.sin(rtime * (14 + 26 * u)) > 0 ? 1 : 0.4);
      if (Math.random() < (lowQ() ? 0.15 : 0.35)) { const a = Math.random() * 6.283; emitP(z.x + Math.cos(a) * z.r, 0.2, z.y + Math.sin(a) * z.r, 0, 1.4, 0, STORM_HOT, 0.12, 0.3, 0, 0, 1.1); }
    } else {
      v.fill.material.opacity *= 0.85; v.edge.material.opacity *= 0.85; v.shade.material.opacity *= 0.85;
    }
  }
  function boltFx(e) {
    // a jagged bolt falls from the sky
    const g = new THREE.Group(); g.position.set(e.x, 0, e.y);
    const mat = basic(STORM_HOT, 0.95), mat2 = basic(STORM, 0.6);
    let x = 0, z = 0, y = 16;
    const SEG = 6;
    for (let i = 0; i < SEG; i++) {
      const ny = y - 16 / SEG, nx = i === SEG - 1 ? 0 : (Math.random() - 0.5) * 2.2, nz = i === SEG - 1 ? 0 : (Math.random() - 0.5) * 2.2;
      const dx = nx - x, dy = ny - y, dz = nz - z, len = Math.hypot(dx, dy, dz);
      for (const [m, w] of [[mat, 1], [mat2, 2.6]]) {
        const s = new THREE.Mesh(G.seg, m);
        s.position.set(x, y, z); s.scale.set(w, len, w);
        s.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
        g.add(s);
      }
      x = nx; y = ny; z = nz;
    }
    group.add(g);
    anim(0.22, (u) => { const on = u < 0.35 || (u > 0.5 && u < 0.65); mat.opacity = on ? 0.95 * (1 - u * 0.5) : 0.08; mat2.opacity = on ? 0.5 * (1 - u) : 0.04; },
      () => { group.remove(g); mat.dispose(); mat2.dispose(); });
    flash(e.x, 1.2, e.y, STORM_HOT, 3.6, 0.2);
    ringFlat(e.x, e.y, STORM, 0.3, 3.4, 0.45, 0.1, 0.8);
    burst(e.x, 0.3, e.y, [STORM_HOT, STORM, IVORY], 16, 7, 0.16, 0.35, -10, 1.2);
    dust(e.x, e.y, 0x9a9aa8, 10, 4, 0.6, 0.7);
  }

  function ventBurstFx(e) {
    ringFlat(e.x, e.y, EMBER, 0.6, 3.4, 0.4, 0.1, 0.7);
    burst(e.x, 0.3, e.y, [EMBER, EMBER_HOT], 12, 5, 0.22, 0.5, -6);
    dust(e.x, e.y, SMOKE, 8, 3, 0.8, 0.9);
  }

  // ---------- events ----------
  function handleEvent(e, c) {
    if (!e || typeof e.type !== 'string') return;
    switch (e.type) {
      case 'pickupSpawn': if (!pickups.has(e.id)) pickups.set(e.id, makePickup(e)); break;
      case 'pickup': {
        const v = pickups.get(e.id);
        if (v) { pickups.delete(e.id); collectFx(v, e.side, c); } else {
          const L = PICKUP_LOOK[e.kind] || PICKUP_LOOK.heal;
          ringFlat(e.x, e.y, L.col, 0.4, 3, 0.45, 0.09, 0.75);
          const f = c && c.fighters && c.fighters[e.side];
          spawnText(L.text, f ? f.x : e.x, f ? f.y : e.y, 4.0, L.css, 0.9, { pop: 2.0, life: 1.15, spacing: '0.18em', rise: 34, dx: 0 });
        }
        break;
      }
      case 'pickupFade': { const v = pickups.get(e.id); if (v) { pickups.delete(e.id); fadeFx(v); } break; }
      case 'shieldHit': {
        const a = auras[e.side]; if (a) a.hitK = 1;
        if (e.absorbed > 0.5) spawnText(String(Math.round(e.absorbed)), e.x, e.y, 3.2, PICKUP_LOOK.aegis.css, 0.75, { pop: 1.5, life: 0.7, rise: 30 });
        for (let i = 0, k = n(5); i < k; i++) { const a2 = Math.random() * 6.283; emitP(e.x + Math.cos(a2) * 1.2, 0.6 + Math.random() * 1.4, e.y + Math.sin(a2) * 1.2, Math.cos(a2) * 2, 0.5, Math.sin(a2) * 2, PICKUP_LOOK.aegis.col, 0.14, 0.3, 0, 0, 1.15); }
        break;
      }
      case 'shieldBreak': {
        const a = auras[e.side]; if (a) a.hitK = 1;
        burst(e.x, 1.2, e.y, [PICKUP_LOOK.aegis.col, IVORY, 0x8aa6bc], 22, 6, 0.2, 0.6, -12);
        ringFlat(e.x, e.y, PICKUP_LOOK.aegis.col, 0.6, 3.6, 0.4, 0.12, 0.8);
        flash(e.x, 1.2, e.y, PICKUP_LOOK.aegis.col, 2.6, 0.14);
        break;
      }
      case 'lastStand': {
        const f = c && c.fighters && c.fighters[e.side];
        const x = f ? f.x : e.x, z = f ? f.y : e.y;
        spawnText('LAST STAND', x, z, 4.4, '#ee9482', 1.05, { pop: 2.3, life: 1.6, spacing: '0.22em', rise: 26, dx: 0 });
        ringFlat(x, z, BLOOD, 0.5, 5.5, 0.7, 0.1, 0.8);
        ringFlat(x, z, IVORY, 0.4, 3.0, 0.4, 0.12, 0.5);
        flash(x, 1.2, z, BLOOD, 3.0, 0.2);
        burst(x, 0.6, z, [BLOOD, 0xe8a090, IVORY], 18, 5, 0.2, 0.7, -4);
        break;
      }
      case 'allyCall': {
        if (c && c.strikes && !strikes.has(e.id)) { const s = c.strikes.find((q) => q.id === e.id); if (s) strikes.set(e.id, makeStrike(s)); }
        const first = !c || !c.time || c.time < 4.5;
        spawnText('ALLY STRIKE', e.x, e.y, 3.4, P(e.side).textHot, first ? 0.9 : 0.72, { pop: 1.9, life: 1.1, spacing: '0.2em', rise: 22, dx: 0 });
        ringFlat(e.x, e.y, P(e.side).ring, 3.2, e.r || 1.8, 0.3, 0.1, 0.7);
        break;
      }
      case 'allyStrike': {
        const v = strikes.get(e.id); if (v) { strikes.delete(e.id); drop(v.g); }
        lanceFx(e);
        break;
      }
      case 'zoneWarn': {
        if (e.kind === 'storm') {
          if (c && c.zones && !zones.has(e.id)) { const z = c.zones.find((q) => q.id === e.id); if (z) zones.set(e.id, makeStormZone(z)); }
          ringFlat(e.x, e.y, STORM, 3.4, e.r || 2, 0.3, 0.1, 0.6);
        } else ringFlat(e.x, e.y, EMBER, (e.r || 2.2) * 1.5, (e.r || 2.2) * 0.5, 0.35, 0.1, 0.55);
        break;
      }
      case 'zoneHit': {
        if (e.kind === 'storm') boltFx(e);
        else if (!e.sides || !e.sides.length) ventBurstFx(e); // the vent opens
        else burst(e.x, 0.5, e.y, [EMBER, EMBER_HOT], 8, 4, 0.2, 0.4, -6);
        break;
      }
      default: break;
    }
  }

  // ---------- per frame ----------
  function update(dt, rdt, c) {
    if (!c) return;
    try {
      rtime += rdt || 0;
      dt = dt || 0; rdt = rdt || 0;
      // pickups
      _seen.clear();
      for (const p of c.pickups || []) {
        _seen.add(p.id);
        let v = pickups.get(p.id); if (!v) { v = makePickup(p); pickups.set(p.id, v); }
        updatePickup(v, p, dt);
      }
      for (const [id, v] of pickups) if (!_seen.has(id)) { pickups.delete(id); fadeFx(v); }
      // ally strikes
      _seen.clear();
      for (const s of c.strikes || []) {
        _seen.add(s.id);
        let v = strikes.get(s.id); if (!v) { v = makeStrike(s); strikes.set(s.id, v); }
        updateStrike(v, s);
      }
      for (const [id, v] of strikes) if (!_seen.has(id)) { strikes.delete(id); drop(v.g); }
      // zones
      _seen.clear();
      for (const z of c.zones || []) {
        _seen.add(z.id);
        let v = zones.get(z.id);
        if (!v) { v = z.kind === 'vent' ? makeVent(z) : makeStormZone(z); zones.set(z.id, v); }
        if (v.kind === 'vent') updateVent(v, z, dt); else updateStormZone(v, z);
      }
      for (const [id, v] of zones) if (!_seen.has(id)) { zones.delete(id); drop(v.g); }
      // auras
      for (const side of ['dawn', 'dusk']) { const f = c.fighters && c.fighters[side]; if (f) updateAura(side, f, dt, rdt); }
      hud.update(c);
      // one-shot animations (sim time, so they slow down with the knockout slow motion)
      for (let i = anims.length - 1; i >= 0; i--) {
        const a = anims[i]; a.t += dt; const u = clamp01(a.t / a.dur); a.fn(u, dt);
        if (a.t >= a.dur) { a.done(); anims.splice(i, 1); }
      }
    } catch (err) { console.warn('twist view', err); }
  }

  function clear() {
    hud.clear();
    for (const v of pickups.values()) drop(v.g);
    for (const v of strikes.values()) drop(v.g);
    for (const v of zones.values()) drop(v.g);
    pickups.clear(); strikes.clear(); zones.clear();
    for (const a of anims) { try { a.done(); } catch (e) { /* ignore */ } }
    anims.length = 0;
    for (const side of Object.keys(auras)) {
      const a = auras[side];
      for (const k of ['over', 'over2', 'haste', 'bubble', 'band', 'last', 'last2']) { group.remove(a[k]); a[k].material.dispose(); }
      delete auras[side];
    }
  }

  return { handleEvent, update, clear };
}

// Vent grate: dark iron disc with radial slots. userData.glow = the same slots as an emissive map.
function makeGrateTexture(THREE) {
  const S = 128;
  const mk = (glow) => {
    const cv = document.createElement('canvas'); cv.width = cv.height = S;
    const g = cv.getContext('2d');
    const cx = S / 2;
    g.fillStyle = glow ? '#000' : '#4a4540'; g.beginPath(); g.arc(cx, cx, cx, 0, 7); g.fill();
    if (!glow) {
      const gr = g.createRadialGradient(cx, cx, 4, cx, cx, cx);
      gr.addColorStop(0, 'rgba(0,0,0,0.0)'); gr.addColorStop(1, 'rgba(0,0,0,0.45)');
      g.fillStyle = gr; g.beginPath(); g.arc(cx, cx, cx, 0, 7); g.fill();
    }
    g.strokeStyle = glow ? '#fff' : '#141110'; g.lineCap = 'round';
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      g.lineWidth = 7;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * 16, cx + Math.sin(a) * 16); g.lineTo(cx + Math.cos(a) * 54, cx + Math.sin(a) * 54); g.stroke();
    }
    g.lineWidth = 6; g.beginPath(); g.arc(cx, cx, 9, 0, 7); g.stroke();
    if (!glow) { g.strokeStyle = '#6e665c'; g.lineWidth = 4; g.beginPath(); g.arc(cx, cx, cx - 3, 0, 7); g.stroke(); }
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  try {
    const tex = mk(false);
    tex.userData.glow = mk(true);
    return tex;
  } catch (e) { return null; }
}
