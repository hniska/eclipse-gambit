// Shared test helpers: a fake CombatState and a tiny deterministic board reducer.
export function fakeFighter(side, over = {}) {
  return {
    side, type: 'knight', x: 10.123456, y: 5.987654, r: 0.9, facing: 1.234567, hp: 7.5, hpMax: 10,
    speed: 6, cooldown: 0.25, cooldownMax: 0.8, attacking: 0, hurt: 0, moving: true, status: { slow: 0.5 }, ...over,
  };
}
export function fakeCombat(time = 1.5, over = {}) {
  return {
    time, over: false, winner: null, luminance: 0.62, arena: { w: 36, h: 22 }, attackerSide: 'dawn',
    fighters: { dawn: fakeFighter('dawn'), dusk: fakeFighter('dusk', { x: 25.5, y: 11, facing: -2.5 }) },
    projectiles: [{ id: 5, kind: 'bolt', side: 'dawn', x: 12, y: 6, vx: 10, vy: 0, r: 0.3, life: 1.2 }],
    hazards: [{ id: 2, kind: 'beam', side: 'dusk', x: 25, y: 11, angle: 3.1, length: 8, width: 1, radius: 0, t: 0.2, duration: 0.6, phase: 'charge' }],
    pillars: [{ id: 1, x: 18, y: 11, r: 1.2, height: 2, solid: true }],
    ...over,
  };
}

// Fake rules: state = { n, turn, acc, log }. Deterministic from the seed.
export function createFake(seed) {
  return { n: 0, turn: 'dawn', acc: seed, log: [], seed };
}
export function applyFake(s, action) {
  s.acc = (Math.imul(s.acc, 1103515245) + 12345 + (action.value | 0)) >>> 0;
  s.n++;
  s.turn = s.turn === 'dawn' ? 'dusk' : 'dawn';
  s.log.push('a' + action.value);
}
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, ms = 2000) {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('until: timeout'); await wait(2); }
}
