// Arena twists: pickups, last stand, ally strikes, arena mutators (DESIGN.md 2.1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { UNITS } from '../src/data/units.js';
import { createCombat, stepCombat, serializeCombat, deserializeCombat, TWIST, normalizeTwists } from '../src/combat/sim.js';
import { combatInput } from '../src/combat/ai.js';
import { runMatrix, summarize } from '../dev/balance.mjs';
import { twistHudModel } from '../src/gfx/arenaTwists.js';

const NONE = { moveX: 0, moveY: 0, aimX: 0, aimY: 0, fire: false, dash: false };
const SUB = 1 / 120;
const ALL = { pickups: true, lastStand: true, mutator: 'none' };

function setup(a, b, opts = {}) {
  const ha = opts.hpA ?? UNITS[a].hp, hb = opts.hpB ?? UNITS[b].hp;
  return {
    attacker: { pieceId: 'a', type: a, side: UNITS[a].side, hp: ha, hpMax: ha, bonus: 0, support: opts.supA ?? 0 },
    defender: { pieceId: 'd', type: b, side: UNITS[b].side, hp: hb, hpMax: hb, bonus: 0, support: opts.supD ?? 0 },
    col: 4, row: 4, luminance: 0.5, isSpirit: false,
  };
}
const aiInputs = (c) => ({ dawn: combatInput(c, 'dawn', 'normal'), dusk: combatInput(c, 'dusk', 'normal') });
// Step in sim substeps and collect events.
function run(c, seconds, inputs = { dawn: NONE, dusk: NONE }) {
  const ev = [];
  const n = Math.round(seconds / SUB);
  for (let i = 0; i < n && !c.over; i++) ev.push(...stepCombat(c, SUB, typeof inputs === 'function' ? inputs(c) : inputs));
  return ev;
}
// A quiet arena for unit tests: no pillars, no automatic pickup spawns.
function quiet(c) { c.pillars = []; c.twistClock.pickNext = 1e9; return c; }
const put = (c, kind, f) => c.pickups.push({ id: 900 + c.pickups.length, kind, x: f.x, y: f.y, r: TWIST.pickR, t: 0, life: TWIST.pickLife });

test('twists: no opts keeps the old duel (no pickups, same pillars)', () => {
  const c = createCombat(setup('dawn_lancer', 'hex_slinger'), { seed: 7 });
  assert.deepEqual(c.twists, normalizeTwists(null));
  assert.equal(c.mutator, 'none');
  for (let i = 0; i < 20 * 30 && !c.over; i++) {
    stepCombat(c, 1 / 30, aiInputs(c));
    assert.equal(c.pickups.length, 0);
    assert.equal(c.zones.length, 0);
  }
  for (const seed of [1, 2, 3, 11, 99]) {
    const a = createCombat(setup('sun_regent', 'obsidian_brute'), { seed });
    const b = createCombat(setup('sun_regent', 'obsidian_brute'), { seed, twists: { pickups: true, lastStand: true, mutator: 'auto' } });
    assert.deepEqual(b.pillars, a.pillars, `seed ${seed}`);
    assert.equal(b.fighters.dawn.y, a.fighters.dawn.y);
    assert.equal(b.fighters.dusk.y, a.fighters.dusk.y);
  }
});

test('twists: normalize, auto mutator, support clamp', () => {
  assert.deepEqual(normalizeTwists({ pickups: 1, mutator: 'lava' }), { pickups: true, lastStand: false, mutator: 'none' });
  const seen = new Set();
  for (let seed = 1; seed <= 40; seed++) seen.add(createCombat(setup('dawn_lancer', 'shade_reaver'), { seed, twists: { mutator: 'auto' } }).mutator);
  assert.deepEqual([...seen].sort(), ['none', 'storm', 'vents']);
  const c = createCombat(setup('dawn_lancer', 'shade_reaver', { supA: 5, supD: -3 }), { seed: 1 });
  assert.deepEqual(c.support, { dawn: 2, dusk: 0 });
});

test('twists: deterministic, and a snapshot with pickups, zones and strikes continues the same', () => {
  const tw = { pickups: true, lastStand: true, mutator: 'storm' };
  const go = () => {
    const c = createCombat(setup('lumen_sentry', 'night_wyrm', { supA: 2, supD: 1 }), { seed: 31, twists: tw });
    const ev = [];
    while (!c.over && c.time < 60) ev.push(...stepCombat(c, 1 / 30, aiInputs(c)));
    return JSON.stringify([c, ev]);
  };
  assert.equal(go(), go());

  const c = createCombat(setup('crystal_colossus', 'obsidian_brute', { supA: 2, supD: 2 }), { seed: 4, twists: tw });
  let found = false;
  for (let i = 0; i < 30 * 40 && !c.over; i++) {
    stepCombat(c, 1 / 30, aiInputs(c));
    if (c.pickups.length && c.zones.length && c.strikes.length) { found = true; break; }
  }
  assert.ok(found, 'no moment with a pickup, a zone and a strike');
  const snap = deserializeCombat(serializeCombat(c));
  assert.deepEqual(snap, JSON.parse(JSON.stringify(c)));
  const inp = { dawn: { ...NONE, moveX: 0.6, moveY: -0.4, fire: true, aimX: 1 }, dusk: { ...NONE, moveX: -0.5, fire: true, aimX: -1 } };
  for (let i = 0; i < 90; i++) { stepCombat(c, 1 / 30, inp); stepCombat(snap, 1 / 30, inp); }
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), JSON.parse(JSON.stringify(c)));
});

test('pickups: first spawn at 2.5 s, then every 5.5 s, clear of fighters and pillars', () => {
  const c = createCombat(setup('dawn_lancer', 'shade_reaver'), { seed: 3, twists: ALL });
  let t = null;
  while (t == null && c.time < 4) { const e = stepCombat(c, SUB, { dawn: NONE, dusk: NONE }); if (e.some((q) => q.type === 'pickupSpawn')) t = c.time; }
  assert.ok(t != null && Math.abs(t - TWIST.pickFirst) <= SUB + 1e-9, `first spawn at ${t}`);
  // the next one 5.5 s later
  let t2 = null;
  while (t2 == null && c.time < 10) { const e = stepCombat(c, SUB, { dawn: NONE, dusk: NONE }); if (e.some((q) => q.type === 'pickupSpawn')) t2 = c.time; }
  assert.ok(t2 != null && Math.abs(t2 - t - TWIST.pickEvery) <= SUB + 1e-9, `second spawn at ${t2}`);

  // Many AI duels: every spawn is valid and never more than 2 alive.
  let spawns = 0;
  for (let seed = 1; seed <= 25; seed++) {
    const d = createCombat(setup(seed % 2 ? 'starhawk' : 'crystal_colossus', seed % 3 ? 'night_wyrm' : 'hex_slinger'), { seed, twists: ALL });
    while (!d.over && d.time < 40) {
      for (const e of stepCombat(d, 1 / 30, aiInputs(d))) {
        if (e.type !== 'pickupSpawn') continue;
        spawns++;
        for (const f of [d.fighters.dawn, d.fighters.dusk]) assert.ok(Math.hypot(f.x - e.x, f.y - e.y) >= 4.5 - 0.3, 'pickup next to a fighter');
        for (const p of d.pillars) assert.ok(Math.hypot(p.x - e.x, p.y - e.y) >= p.r + 1.2, 'pickup in a pillar');
        assert.ok(Math.abs(e.x) <= 4 && Math.abs(e.y) <= 7.5);
        assert.ok(['heal', 'over', 'aegis', 'haste'].includes(e.kind));
      }
      assert.ok(d.pickups.length <= TWIST.pickMax);
    }
  }
  assert.ok(spawns > 25);
});

test('pickups: collect on overlap; heal clamps; the 2nd heal gives +8%', () => {
  const c = quiet(createCombat(setup('dawn_lancer', 'shade_reaver'), { seed: 1, twists: ALL }));
  const f = c.fighters.dawn;
  f.hp = f.hpMax - 3;
  put(c, 'heal', f);
  const ev = run(c, SUB);
  assert.ok(ev.some((e) => e.type === 'pickup' && e.side === 'dawn' && e.kind === 'heal'));
  assert.equal(f.hp, f.hpMax);
  assert.equal(c.pickups.length, 0);
  f.hp = 20;
  put(c, 'heal', f);
  run(c, SUB);
  assert.ok(Math.abs(f.hp - (20 + 0.08 * f.hpMax)) < 1e-9);
  // Not touched: it stays, then fades after 8 s.
  c.pickups.push({ id: 950, kind: 'haste', x: 0, y: 0, r: TWIST.pickR, t: 0, life: TWIST.pickLife });
  const ev2 = run(c, 8.1);
  assert.ok(ev2.some((e) => e.type === 'pickupFade' && e.id === 950));
  assert.equal(c.pickups.length, 0);
});

test('pickups: aegis absorbs exactly round(15% hpMax), then breaks', () => {
  const c = quiet(createCombat(setup('lumen_sentry', 'obsidian_brute'), { seed: 1, twists: ALL }));
  const f = c.fighters.dawn, e = c.fighters.dusk;
  e.x = 0; e.y = 0; f.x = -6; f.y = 0;
  put(c, 'aegis', e);
  run(c, SUB);
  const cap = Math.round(0.15 * e.hpMax);
  assert.equal(e.shield, cap);
  const hp0 = e.hp;
  let absorbed = 0, broke = 0;
  const ev = run(c, 6, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE });
  for (const q of ev) {
    if (q.type === 'shieldHit') absorbed += q.absorbed;
    if (q.type === 'shieldBreak') broke++;
  }
  assert.equal(broke, 1);
  assert.ok(Math.abs(absorbed - cap) < 1e-9, `absorbed ${absorbed}`);
  const dealt = ev.filter((q) => q.type === 'hit' && q.target === 'dusk').reduce((s, q) => s + q.damage, 0);
  assert.ok(Math.abs(hp0 - e.hp - dealt) < 1e-6, 'hp loss = hit damage after the shield');
  assert.equal(e.shield, 0);
});

test('pickups: overcharge gives x1.3 bolt damage and ends at 6 s', () => {
  const hitDmg = (over) => {
    const c = quiet(createCombat(setup('lumen_sentry', 'shade_reaver'), { seed: 1, twists: ALL }));
    const f = c.fighters.dawn, e = c.fighters.dusk;
    f.x = -5; f.y = 0; e.x = 2; e.y = 0;
    if (over) { put(c, 'over', f); run(c, SUB); assert.equal(f.buffs.over > 5.9, true); }
    const ev = run(c, 1.5, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE });
    return ev.find((q) => q.type === 'hit' && q.kind === 'bolt').damage;
  };
  const base = hitDmg(false), boosted = hitDmg(true);
  assert.ok(Math.abs(boosted / base - 1.3) < 1e-9, `${boosted} / ${base}`);

  const c = quiet(createCombat(setup('lumen_sentry', 'shade_reaver'), { seed: 1, twists: ALL }));
  const f = c.fighters.dawn;
  put(c, 'over', f);
  run(c, SUB);
  run(c, 5.9);
  assert.ok(f.buffs.over > 0);
  run(c, 0.2);
  assert.equal(f.buffs.over, 0);
});

test('pickups: haste gives x1.3 top speed', () => {
  const speed = (haste) => {
    const c = quiet(createCombat(setup('dawn_lancer', 'shade_reaver'), { seed: 1, twists: ALL }));
    const f = c.fighters.dawn;
    f.x = -12; f.y = 0;
    if (haste) { put(c, 'haste', f); run(c, SUB); }
    run(c, 0.6, { dawn: { ...NONE, moveX: 1 }, dusk: NONE });
    return Math.hypot(f.vx, f.vy);
  };
  const s0 = speed(false), s1 = speed(true);
  assert.ok(Math.abs(s0 - UNITS.dawn_lancer.combat.speed) < 1e-6);
  assert.ok(Math.abs(s1 / s0 - 1.3) < 1e-6, `${s1} / ${s0}`);
});

test('last stand: once, below 25% HP, x1.2 damage', () => {
  const c = quiet(createCombat(setup('lumen_sentry', 'shade_reaver'), { seed: 1, twists: ALL }));
  const f = c.fighters.dawn, e = c.fighters.dusk;
  f.x = -5; f.y = 0; e.x = 2; e.y = 0;
  const base = run(c, 1.5, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE }).find((q) => q.type === 'hit').damage;
  e.hp = e.hpMax; e.x = 2; e.y = 0; f.x = -5; f.y = 0; e.vx = e.vy = 0;
  f.hp = f.hpMax * 0.26;
  let ev = run(c, 0.2);
  assert.ok(!ev.some((q) => q.type === 'lastStand'));
  const cdMax = f.dashCdMax;
  f.hp = f.hpMax * 0.24;
  ev = run(c, 0.1);
  assert.equal(ev.filter((q) => q.type === 'lastStand' && q.side === 'dawn').length, 1);
  assert.equal(f.lastStand, true);
  assert.ok(Math.abs(f.dashCdMax - cdMax * 0.75) < 1e-9);
  ev = run(c, 1.5, { dawn: { ...NONE, aimX: 1, fire: true }, dusk: NONE });
  const boosted = ev.find((q) => q.type === 'hit' && q.kind === 'bolt').damage;
  assert.ok(Math.abs(boosted / base - 1.2) < 1e-9, `${boosted} / ${base}`);
  f.hp = f.hpMax; run(c, 0.1); f.hp = f.hpMax * 0.1;
  assert.ok(!run(c, 0.2).some((q) => q.type === 'lastStand'), 'last stand fired twice');
  // Off without the twist.
  const d = quiet(createCombat(setup('lumen_sentry', 'shade_reaver'), { seed: 1, twists: { pickups: true } }));
  d.fighters.dawn.hp = 5;
  assert.ok(!run(d, 0.2).some((q) => q.type === 'lastStand'));
});

test('ally strikes: calls at 3.5 s (attacker) and 4.2 s (defender); a still target takes the flat damage', () => {
  const c = createCombat(setup('dawn_lancer', 'obsidian_brute', { supA: 1, supD: 1 }), { seed: 2 });
  c.pillars = [];
  const calls = [];
  const hits = [];
  for (let i = 0; i < Math.round(5.5 / SUB); i++) {
    for (const e of stepCombat(c, SUB, { dawn: NONE, dusk: NONE })) {
      if (e.type === 'allyCall') calls.push({ side: e.side, t: c.time });
      if (e.type === 'hit' && e.kind === 'ally') hits.push(e);
    }
  }
  assert.equal(calls.length, 2);
  assert.equal(calls[0].side, 'dawn'); assert.ok(Math.abs(calls[0].t - 3.5) <= SUB + 1e-9);
  assert.equal(calls[1].side, 'dusk'); assert.ok(Math.abs(calls[1].t - 4.2) <= SUB + 1e-9);
  assert.equal(hits.length, 2);
  const want = (hpMax) => Math.min(14, Math.max(6, 0.09 * hpMax));
  const onDusk = hits.find((h) => h.target === 'dusk'), onDawn = hits.find((h) => h.target === 'dawn');
  assert.ok(Math.abs(onDusk.damage - want(c.fighters.dusk.hpMax)) < 1e-9);
  assert.ok(Math.abs(onDawn.damage - want(c.fighters.dawn.hpMax)) < 1e-9);
  assert.ok(!onDusk.crit);
});

test('ally strikes: a dash dodges; support 0 gives none; support 5 clamps to 2', () => {
  const c = createCombat(setup('dawn_lancer', 'shade_reaver', { supA: 1 }), { seed: 2 });
  c.pillars = [];
  run(c, 3.5 + TWIST.allyTele - 0.05);
  assert.equal(c.strikes.length, 1);
  const hp = c.fighters.dusk.hp;
  const ev = run(c, 0.2, { dawn: NONE, dusk: { ...NONE, moveY: 1, dash: true } });
  assert.ok(ev.some((e) => e.type === 'dodge' && e.side === 'dusk'));
  assert.ok(ev.some((e) => e.type === 'allyStrike' && e.hit === false));
  assert.ok(!ev.some((e) => e.type === 'hit'));
  assert.equal(c.fighters.dusk.hp, hp);
  assert.equal(c.fighters.dusk.counterT, 0, 'no perfect dodge reward for an ally strike');

  const none = createCombat(setup('dawn_lancer', 'shade_reaver'), { seed: 2, twists: ALL });
  assert.ok(!run(none, 12).some((e) => e.type === 'allyCall'));

  const five = createCombat(setup('dawn_lancer', 'shade_reaver', { supA: 5 }), { seed: 2 });
  five.pillars = [];
  const times = [];
  for (let i = 0; i < Math.round(10 / SUB); i++) for (const e of stepCombat(five, SUB, { dawn: NONE, dusk: NONE })) if (e.type === 'allyCall') times.push(five.time);
  assert.equal(five.support.dawn, 2);
  assert.deepEqual(times.map((t) => Math.round(t * 10) / 10), [3.5, 6.5, 9.5]);
  // One ally: every 4.5 s.
  const one = createCombat(setup('dawn_lancer', 'shade_reaver', { supA: 1 }), { seed: 2 });
  one.pillars = [];
  const t1 = [];
  for (let i = 0; i < Math.round(13 / SUB); i++) for (const e of stepCombat(one, SUB, { dawn: NONE, dusk: NONE })) if (e.type === 'allyCall') t1.push(one.time);
  assert.deepEqual(t1.map((t) => Math.round(t * 10) / 10), [3.5, 8, 12.5]);
});

test('vents: a ground fighter is hit once per activation; a flyer is immune', () => {
  const c = createCombat(setup('dawn_lancer', 'night_wyrm'), { seed: 5, twists: { mutator: 'vents' } });
  assert.equal(c.mutator, 'vents');
  assert.ok(c.zones.length >= 2 && c.zones.every((z) => z.kind === 'vent'));
  for (const z of c.zones) for (const p of c.pillars) assert.ok(Math.hypot(p.x - z.x, p.y - z.y) >= p.r + 2.4 - 1e-9);
  for (let seed = 1; seed <= 80; seed++) { // every layout gets mirrored vents clear of the pillars
    const d = createCombat(setup('dawn_lancer', 'night_wyrm'), { seed, twists: { mutator: 'vents' } });
    assert.equal(d.mutator, 'vents');
    assert.ok(d.zones.length >= 2, `seed ${seed}: ${d.zones.length} vents`);
    for (const v of d.zones) {
      assert.ok(d.zones.some((q) => Math.abs(q.x + v.x) < 1e-9 && Math.abs(q.y - v.y) < 1e-9), `seed ${seed}: not mirrored`);
      for (const p of d.pillars) assert.ok(Math.hypot(p.x - v.x, p.y - v.y) >= p.r + 2.4 - 1e-9);
    }
  }
  c.pillars = [];
  const z = c.zones[0];
  const g = c.fighters.dawn, fl = c.fighters.dusk;
  g.x = z.x; g.y = z.y; fl.x = z.x + 0.5; fl.y = z.y;
  // Walk back into the vent all the time: still only one hit per activation.
  const hold = (cc) => {
    const dx = z.x - g.x, dy = z.y - g.y, l = Math.hypot(dx, dy) || 1;
    return { dawn: { ...NONE, moveX: dx / l, moveY: dy / l }, dusk: NONE };
  };
  const ev = run(c, TWIST.ventFirst + TWIST.ventPeriod + TWIST.ventWarn + TWIST.ventActive + 0.1, hold);
  const zh = ev.filter((e) => e.type === 'hit' && e.kind === 'zone');
  assert.equal(zh.filter((e) => e.target === 'dawn').length, 2, 'two activations, two hits');
  assert.equal(zh.filter((e) => e.target === 'dusk').length, 0, 'flyer hit by a vent');
  assert.ok(Math.abs(zh[0].damage - Math.max(5, 0.1 * g.hpMax)) < 1e-9);
  assert.equal(fl.hp, fl.hpMax);
  assert.ok(ev.filter((e) => e.type === 'zoneWarn').length >= 2);
});

test('storm: targets alternate dawn, dusk; flyers are hit too', () => {
  const c = createCombat(setup('dawn_lancer', 'night_wyrm'), { seed: 8, twists: { mutator: 'storm' } });
  c.pillars = [];
  const ev = run(c, 12.5);
  const warns = ev.filter((e) => e.type === 'zoneWarn');
  assert.deepEqual(warns.map((e) => e.target), ['dawn', 'dusk', 'dawn', 'dusk']);
  for (const w of warns) {
    const f = c.fighters[w.target];
    assert.ok(Math.hypot(w.x - f.x, w.y - f.y) <= TWIST.stormSpread + 1e-6);
  }
  const hits = ev.filter((e) => e.type === 'hit' && e.kind === 'zone');
  assert.ok(hits.some((h) => h.target === 'dusk'), 'flyer not hit by the storm');
});

test('balance with twists (pickups + last stand): fair, paced, orbs are taken by both sides', () => {
  const r = runMatrix({ seeds: 10, levelA: 'normal', twists: ALL });
  const S = summarize(r);
  assert.ok(S.dawnWin >= 0.42 && S.dawnWin <= 0.58, `dawn win ${S.dawnWin}`);
  assert.ok(S.unitMin >= 0.33 && S.unitMax <= 0.67, `unit range ${S.unitMin}-${S.unitMax}`);
  assert.ok(S.median >= 8.5 && S.median <= 15, `median ${S.median}`);
  assert.ok(S.under5 < 0.07, `under5 ${S.under5}`);
  assert.ok(S.over30 < 0.07, `over30 ${S.over30}`);
  assert.ok(r.twist.pickups >= 0.8, `pickups/duel ${r.twist.pickups}`);
  assert.ok(r.twist.pickShareDawn >= 0.35 && r.twist.pickShareDawn <= 0.65, `dawn share ${r.twist.pickShareDawn}`);
});

test('balance with mutators: zone damage and pace stay small', () => {
  for (const mutator of ['vents', 'storm']) {
    const r = runMatrix({ seeds: 4, twists: { ...ALL, mutator } });
    const S = summarize(r);
    assert.ok(r.twist.zoneShare <= 0.15, `${mutator} zone damage ${r.twist.zoneShare}`);
    assert.ok(S.median <= 16, `${mutator} median ${S.median}`);
  }
});

test('balance: one supporting ally raises the attacker win rate by 4-20 points', () => {
  // The full matrix (90 cells x 10 seeds): a 12-cell sample is too noisy for this check.
  const win = (r) => summarize(r).dawnWin;
  const base = win(runMatrix({ seeds: 10, twists: ALL }));
  const sup = win(runMatrix({ seeds: 10, twists: ALL, support: { att: 1, def: 0 } }));
  const d = sup - base;
  assert.ok(d >= 0.04 && d <= 0.2, `support 1 changes the attacker win rate by ${d}`);
});

test('ally strikes are fair: a dash at the lock (0.25 s reaction) gets out for every unit; dash is ready again before the next strike', () => {
  const REACT = 0.25, lockAt = Math.min(TWIST.allyTele, TWIST.allyTrack);
  const att = 'dawn_lancer';
  const targets = Object.keys(UNITS).filter((k) => UNITS[k].combat && UNITS[k].side === 'dusk');
  assert.ok(targets.length >= 5);
  for (const u of targets) {
    const c = createCombat(setup(att, u, { supA: 2 }), { seed: 3 });
    c.pillars = [];
    let callT = null, dashed = false, calls = 0, hits = 0;
    for (let i = 0; i < Math.round(20 / SUB) && !c.over; i++) {
      const s = c.strikes.find((x) => x.side === 'dawn'), f = c.fighters.dusk;
      let inp = NONE;
      if (s && callT != null && c.time - callT >= lockAt + REACT && !dashed) {
        const dx = f.x - s.x, dy = f.y - s.y, d = Math.hypot(dx, dy) || 1;
        inp = { ...NONE, moveX: dx / d || 1, moveY: dy / d, dash: true }; dashed = true;
      }
      for (const e of stepCombat(c, SUB, { dawn: NONE, dusk: inp })) {
        if (e.type === 'allyCall' && e.side === 'dawn') { callT = c.time; dashed = false; calls++; }
        if (e.type === 'allyStrike' && e.side === 'dawn' && e.hit) hits++;
      }
      c.fighters.dusk.hp = c.fighters.dusk.hpMax; c.fighters.dawn.hp = c.fighters.dawn.hpMax;
    }
    assert.ok(calls >= 4, `${u}: ${calls} calls`);
    assert.equal(hits, 0, `${u}: ${hits} of ${calls} strikes hit after a dash at the lock`);
    const every = TWIST.allyRepeat ? TWIST.allyEvery2 : TWIST.allyEvery; // shortest gap (2 allies)
    assert.ok((UNITS[u].combat.dashCd ?? 1.6) < every, `${u}: dash cooldown is longer than the strike gap`);
  }
});

test('HUD model: buff chips with time left, shield points and segment, last stand', () => {
  assert.deepEqual(twistHudModel(null).chips, []);
  const c = createCombat(setup('dawn_lancer', 'shade_reaver'), { seed: 1, twists: ALL });
  const f = c.fighters.dawn;
  assert.deepEqual(twistHudModel(f).chips, [], 'no chips without buffs');
  assert.equal(twistHudModel(f).shieldPct, 0);
  f.buffs.over = TWIST.overTime - 0.2; f.buffs.haste = 0.4; f.shield = 12; f.shieldT = TWIST.aegisTime / 2; f.lastStand = true;
  const m = twistHudModel(f);
  assert.deepEqual(m.chips.map((x) => x.key), ['over', 'haste', 'aegis', 'last']);
  const [over, haste, aegis, last] = m.chips;
  assert.equal(over.label, 'OVERCHARGE'); assert.equal(over.value, Math.ceil(TWIST.overTime - 0.2) + 's'); assert.ok(over.k > 0.9 && over.k < 1);
  assert.equal(haste.value, '1s'); assert.ok(haste.left < 1.5, 'haste is about to end');
  assert.equal(aegis.value, '12'); assert.ok(Math.abs(aegis.k - 0.5) < 1e-9);
  assert.equal(last.label, 'LAST STAND');
  assert.ok(Math.abs(m.shieldPct - (12 / f.hpMax) * 100) < 1e-9);
  // The HUD follows the sim: a real overcharge pickup gives the chip, and it goes when the buff ends.
  const c2 = quiet(createCombat(setup('dawn_lancer', 'shade_reaver'), { seed: 1, twists: ALL }));
  put(c2, 'over', c2.fighters.dawn);
  run(c2, 0.1);
  assert.equal(twistHudModel(c2.fighters.dawn).chips[0].key, 'over');
  run(c2, TWIST.overTime);
  assert.ok(!twistHudModel(c2.fighters.dawn).chips.some((x) => x.key === 'over'));
});
