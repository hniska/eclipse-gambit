import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/rules/game.js';
import { chooseAction, seedAI } from '../src/rules/ai.js';
import { resolveRandom } from './sim.js';
import { createAnnouncer, infoOf, KEY_COOLDOWN, GLOBAL_GAP } from '../src/ui/announcer.js';
import { hudModel } from '../src/ui/boardHud.js';

function clock(t0 = 100) {
  const c = { t: t0 };
  c.now = () => c.t;
  return c;
}
// Drain all callouts: step the clock until the queue is empty. Returns [{key,text,tier,t}].
function drain(a, c, step = 0.05, limit = 20) {
  const out = [];
  const end = c.t + limit;
  while (c.t < end) {
    const n = a.next(c.t);
    if (n) out.push({ ...n, t: c.t });
    if (!a.size && !n) break;
    c.t += step;
  }
  return out;
}
const pieceOf = (s, type) => Object.values(s.pieces).find((p) => p.type === type);
function killed(s, type) {
  const p = pieceOf(s, type);
  const e = { type: 'death', pieceId: p.id, col: p.col, row: p.row };
  p.alive = false;
  return e;
}

test('synthetic events give the exact order (priority, then time)', () => {
  const c = clock();
  const a = createAnnouncer({ now: c.now });
  const s = G.createGame({ seed: 1 });
  a.reset(s);
  const prev = infoOf(s);
  const events = [
    { type: 'spell', spell: 'bind', side: 'dusk' },
    { type: 'combatEnd', attackerWon: true, defenderWon: false },
    killed(s, 'void_sovereign'),
    { type: 'tide', phase: 4 },
  ];
  a.feed(events, s, prev);
  const out = drain(a, c);
  // The queue holds 3: the lowest priority (spell) is dropped.
  assert.deepEqual(out.map((o) => o.text), ['VOID SOVEREIGN HAS FALLEN', 'FIRST BLOOD', 'HIGH TIDE: DAWN RISES']);
  assert.deepEqual(out.map((o) => o.tier), [2, 2, 1]);
  for (let i = 1; i < out.length; i++) assert.ok(out[i].t - out[i - 1].t >= GLOBAL_GAP - 1e-9, 'global gap');
});

test('per-key cooldown dedupe', () => {
  const c = clock();
  const a = createAnnouncer({ now: c.now });
  assert.equal(a.push('tide', 'HIGH TIDE: DAWN RISES', 1, 2), true);
  assert.equal(a.push('tide', 'HIGH TIDE: DAWN RISES', 1, 2), true); // same key: merged
  assert.equal(a.size, 1);
  assert.equal(a.next(c.t).key, 'tide');
  c.t += 0.5;
  assert.equal(a.push('tide', 'LOW TIDE: DUSK RISES', 1, 2), false, 'key on cooldown');
  c.t += KEY_COOLDOWN;
  assert.equal(a.push('tide', 'LOW TIDE: DUSK RISES', 1, 2), true);
  assert.equal(a.next(c.t).text, 'LOW TIDE: DUSK RISES');
});

test('queue cap 3 with priority', () => {
  const c = clock();
  const a = createAnnouncer({ now: c.now });
  a.push('a', 'A', 1, 1);
  a.push('b', 'B', 1, 5);
  a.push('c', 'C', 1, 3);
  a.push('d', 'D', 1, 2);
  assert.equal(a.size, 3);
  assert.deepEqual(a.pending.sort(), ['b', 'c', 'd']);
  assert.equal(a.push('e', 'E', 1, 0), false, 'lower than all: dropped');
  assert.deepEqual(drain(a, c).map((o) => o.key), ['b', 'c', 'd']);
  // old items expire
  a.push('x', 'X', 1, 1);
  c.t += 10;
  assert.equal(a.next(c.t), null);
});

test('FIRST BLOOD only once', () => {
  const c = clock();
  const a = createAnnouncer({ now: c.now });
  const s = G.createGame({ seed: 1 });
  a.reset(s);
  a.feed([{ type: 'combatEnd' }, killed(s, 'hex_slinger')], s, infoOf(s));
  const out = drain(a, c);
  c.t += 5;
  a.feed([{ type: 'combatEnd' }, killed(s, 'shade_reaver')], s, infoOf(s));
  out.push(...drain(a, c));
  assert.equal(out.length, 1);
  assert.equal(out.filter((o) => o.key === 'firstBlood').length, 1);
  // reset for a new game gives it again
  const s2 = G.createGame({ seed: 2 });
  a.reset(s2);
  c.t += 5;
  a.feed([killed(s2, 'dawn_lancer')], s2, infoOf(s2));
  assert.equal(drain(a, c).map((o) => o.text).join(), 'FIRST BLOOD');
});

test('domination, captures and comeback texts', () => {
  const c = clock();
  const a = createAnnouncer({ now: c.now });
  const s = G.createGame({ seed: 1 });
  s.rules = { dominateRounds: 3, dominateMin: 3, winCaptures: 4, maxRounds: 24 };
  s.dominate = { dawn: 0, dusk: 0 };
  s.captures = { dawn: 0, dusk: 0 };
  a.reset(s);
  const texts = (events, prev = infoOf(s)) => { a.feed(events, s, prev); const o = drain(a, c); c.t += 2; return o.map((x) => x.text); };
  assert.deepEqual(texts([{ type: 'dominate', side: 'dawn', count: 1, need: 3 }]), ['DAWN TAKES CONTROL']);
  assert.deepEqual(texts([{ type: 'dominate', side: 'dawn', count: 2, need: 3 }]), ['DAWN HOLDS THE NEXUS: 1 ROUND LEFT']);
  assert.deepEqual(texts([{ type: 'dominate', side: 'dusk', count: 1, need: 2 }]), ['DUSK HOLDS THE NEXUS: 1 ROUND LEFT']);
  assert.deepEqual(texts([{ type: 'dominateBreak', side: 'dawn', was: 2 }]), ['DOMINATION BROKEN']);
  assert.deepEqual(texts([{ type: 'tide', phase: 0 }, { type: 'tide', phase: 3 }]), ['LOW TIDE: DUSK RISES']);
  assert.deepEqual(texts([{ type: 'spell', spell: 'tideturn', side: 'dawn' }]), ['TIDE TURN']);
  // captures: only on the change to winCaptures-1
  let prev = infoOf(s);
  s.captures.dusk = 3;
  assert.deepEqual(texts([], prev), ['DUSK: ONE MORE CAPTURE TO WIN']);
  assert.deepEqual(texts([], infoOf(s)), []);
  // comeback: Dawn has 3 fewer pieces and wins a duel
  for (const t of ['dawn_lancer', 'lumen_sentry', 'starhawk']) pieceOf(s, t).alive = false;
  prev = infoOf(s);
  assert.equal(prev.alive.dawn, prev.alive.dusk - 3);
  const out = texts([{ type: 'combatEnd', attackerWon: true }, killed(s, 'hex_slinger')], prev);
  assert.ok(out.includes('COMEBACK'), out.join());
  // the announcer is quiet when the game ends (the win modal would hide the callout)
  const out2 = texts([{ type: 'spell', spell: 'mend', side: 'dawn' }, killed(s, 'sun_regent'), { type: 'win', side: 'dusk' }]);
  assert.deepEqual(out2, []);
  a.push('old', 'OLD CALLOUT', 1, 0, null);
  a.feed([{ type: 'win', side: 'dusk' }], s, null);
  assert.equal(a.size, 0, 'game end clears the queue');
});

test('full headless AI-vs-AI classic game: >= 5 callouts, no key twice within 1.2 s', () => {
  let r = 12345;
  const rng = () => { r = (r * 1664525 + 1013904223) >>> 0; return r / 4294967296; };
  seedAI(99);
  const s = G.createGame({ seed: 42 });
  const c = clock(0);
  const a = createAnnouncer({ now: c.now });
  a.reset(s);
  let prev = infoOf(s);
  const shown = [];
  let turns = 0;
  const pump = (secs) => { const end = c.t + secs; while (c.t < end) { const n = a.next(c.t); if (n) shown.push({ ...n, t: c.t }); c.t += 0.05; } };
  while (!s.winner && turns < 400) {
    const act = chooseAction(s, s.turn, 'easy');
    assert.ok(act);
    const res = G.applyAction(s, act);
    assert.ok(res.ok);
    a.feed(res.events, s, prev); prev = infoOf(s);
    pump(0.6);
    if (s.pendingCombat) { const r2 = resolveRandom(s, rng); a.feed(r2.events, s, prev); prev = infoOf(s); }
    pump(0.9);
    turns++;
  }
  pump(5);
  assert.ok(shown.length >= 5, `callouts: ${shown.length}`);
  assert.equal(shown.filter((x) => x.key === 'firstBlood').length, 1);
  const last = {};
  for (const x of shown) {
    if (last[x.key] != null) assert.ok(x.t - last[x.key] >= KEY_COOLDOWN - 1e-9, `${x.key} twice within ${KEY_COOLDOWN} s`);
    last[x.key] = x.t;
  }
  for (let i = 1; i < shown.length; i++) assert.ok(shown[i].t - shown[i - 1].t >= GLOBAL_GAP - 1e-9);
});

test('board HUD model: hidden without the board-pace fields, values with them', () => {
  const s = G.createGame({ seed: 1 });
  delete s.rules; // an old or net state without the board-pace fields
  assert.equal(hudModel(s), null);
  s.rules = { dominateRounds: 3, winCaptures: 4, maxRounds: 24 };
  s.dominate = { dawn: 2, dusk: 0 };
  s.captures = { dawn: 1, dusk: 3 };
  s.round = 23;
  const m = hudModel(s);
  assert.equal(m.need, 3);
  assert.equal(m.sides.dawn.dom, 2);
  assert.equal(m.sides.dawn.warn, true);
  assert.equal(m.sides.dawn.title, 'Dawn wins at the end of this round');
  assert.equal(m.sides.dusk.warn, false);
  assert.equal(m.sides.dusk.capWarn, true);
  assert.equal(m.roundWarn, true);
  assert.equal(m.round, 23);
  s.rules = { dominateRounds: 0, winCaptures: 0, maxRounds: 0 };
  assert.equal(hudModel(s), null);
});

test('board HUD model: thresholds and clamps', () => {
  const s = G.createGame({ seed: 1 });
  s.rules = { dominateRounds: 3, winCaptures: 4, maxRounds: 24 };
  // absent dominate/captures objects: zeros, no warnings
  let m = hudModel(s);
  assert.equal(m.sides.dawn.dom, 0);
  assert.equal(m.sides.dusk.cap, 0);
  assert.equal(m.sides.dawn.warn, false);
  assert.equal(m.sides.dawn.capWarn, false);
  assert.equal(m.sides.dawn.title, 'Dawn holds the nexus: 0 of 3 rounds');
  // warn only at need-1
  s.dominate = { dawn: 1, dusk: 5 };
  m = hudModel(s);
  assert.equal(m.sides.dawn.warn, false);
  assert.equal(m.sides.dusk.dom, 3, 'dom clamps to need');
  assert.equal(m.sides.dusk.warn, false);
  // roundWarn starts at max-2
  s.round = 21;
  assert.equal(hudModel(s).roundWarn, false);
  s.round = 22;
  assert.equal(hudModel(s).roundWarn, true);
  // round clamps to max
  s.round = 30;
  assert.equal(hudModel(s).round, 24);
  // only one rule present: the model still shows
  s.rules = { dominateRounds: 0, winCaptures: 4, maxRounds: 0 };
  s.captures = { dawn: 3, dusk: 0 };
  m = hudModel(s);
  assert.equal(m.need, 0);
  assert.equal(m.sides.dawn.title, '');
  assert.equal(m.sides.dawn.capWarn, true);
  assert.equal(m.roundWarn, false);
  // no rules object at all
  delete s.rules;
  assert.equal(hudModel(s), null);
});
