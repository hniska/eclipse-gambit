// Combat events over the net (protocol v2): the host packs the events that the view and audio need
// into its snapshots, so the online guest sees hits, DODGE pops, dashes, deaths and hears them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLoopbackPair } from '../../src/net/transport.js';
import { createNetSession, createSnapshotBuffer } from '../../src/net/session.js';
import {
  PROTOCOL_VERSION, encode, decode, packEvents, unpackEvents, quantizeSnapshot, dequantizeSnapshot, makeSnapshotMessage,
} from '../../src/net/protocol.js';
import { fakeCombat, wait, until } from './helpers.js';
import { createCombat, stepCombat } from '../../src/combat/sim.js';

const close = (a, b, eps = 0.006) => Math.abs(a - b) <= eps;

test('protocol version is 2 (events in snapshots)', () => {
  assert.equal(PROTOCOL_VERSION, 2);
});

test('events pack and unpack: all fields the view and audio use', () => {
  const evs = [
    { type: 'hit', side: 'dawn', target: 'dusk', kind: 'melee', x: 1.234, y: -2.5, damage: 19.4, crit: true, kill: true },
    { type: 'dodge', side: 'dusk', x: 3, y: 4 },
    { type: 'dash', side: 'dawn', x: -1, y: 2, angle: -1.2345 },
    { type: 'fire', side: 'dusk', kind: 'beam', x: 0, y: 0, angle: 3.1 },
    { type: 'charge', side: 'dawn', kind: 'nova', x: 1, y: 1, angle: 0.5, duration: 0.35 },
    { type: 'block', side: 'dawn', kind: 'bolt', x: 5, y: 6, bounce: true },
    { type: 'death', side: 'dusk', x: 7, y: -8 },
    { type: 'pillarUp', id: 12, x: 2, y: 3 },
    { type: 'pillarDown', id: 13, x: -2, y: -3 },
  ];
  const times = evs.map((_, i) => 10 - i * 0.01);
  const packed = packEvents(evs.map((e, i) => ({ e, time: times[i] })), 10);
  const out = unpackEvents(JSON.parse(JSON.stringify(packed)), 10);
  assert.equal(out.length, evs.length);
  for (let i = 0; i < evs.length; i++) {
    const a = evs[i], b = out[i];
    assert.equal(b.type, a.type);
    assert.ok(close(b.time, times[i]), `time ${i}`);
    for (const k of ['side', 'target', 'kind', 'id']) if (a[k] !== undefined) assert.equal(b[k], a[k], `${a.type}.${k}`);
    for (const k of ['x', 'y', 'damage', 'duration']) if (a[k] !== undefined) assert.ok(close(b[k], a[k]), `${a.type}.${k}`);
    if (a.angle !== undefined) assert.ok(close(b.angle, a.angle, 0.001), `${a.type}.angle`);
    for (const k of ['crit', 'kill', 'bounce']) assert.equal(!!b[k], !!a[k], `${a.type}.${k}`);
  }
  // unknown event types are not sent
  assert.equal(packEvents([{ e: { type: 'secret', side: 'dawn' }, time: 0 }], 0).length, 0);
});

test('snapshot carries events and counterT; a v1 snapshot without them still decodes', () => {
  const c = fakeCombat(2);
  c.fighters.dawn.counterT = 0.33;
  const q = quantizeSnapshot(c, [{ e: { type: 'dodge', side: 'dawn', x: 1, y: 2 }, time: 1.98 }]);
  const s = dequantizeSnapshot(JSON.parse(JSON.stringify(q)));
  assert.ok(close(s.fighters.dawn.counterT, 0.33));
  assert.equal(s.events.length, 1);
  assert.equal(s.events[0].type, 'dodge');
  assert.ok(close(s.events[0].time, 1.98));
  const old = quantizeSnapshot(c); delete old.ev; old.f = old.f.map((f) => f.slice(0, 17));
  const s1 = dequantizeSnapshot(old);
  assert.deepEqual(s1.events, []);
  assert.equal(s1.fighters.dawn.counterT, 0);
  // the message stays small even with many events
  const many = Array.from({ length: 200 }, (_, i) => ({ e: { type: 'hit', side: 'dawn', target: 'dusk', kind: 'cone', x: i * 0.1, y: 1, damage: 3 }, time: 2 }));
  const msg = makeSnapshotMessage(c, many);
  const text = encode(msg);
  assert.ok(text.length < 8000, 'size ' + text.length);
  assert.equal(decode(text).type, 'combatSnapshot');
});

test('the event cap keeps hits, deaths and dodges before fire / charge spam', () => {
  const list = [];
  for (let i = 0; i < 60; i++) list.push({ e: { type: 'fire', side: 'dusk', kind: 'cone', x: 0, y: 0, angle: 0 }, time: 1 });
  list.push({ e: { type: 'death', side: 'dawn', x: 1, y: 1 }, time: 1 });
  list.push({ e: { type: 'dodge', side: 'dusk', x: 1, y: 1 }, time: 1 });
  const out = unpackEvents(packEvents(list, 1), 1);
  assert.ok(out.length <= 32);
  assert.ok(out.some((e) => e.type === 'death'));
  assert.ok(out.some((e) => e.type === 'dodge'));
});

test('snapshot buffer gives each event once, when the shown (delayed) time reaches it', () => {
  const b = createSnapshotBuffer({ delayMs: 100 });
  const mk = (time, events = []) => ({ ...dequantizeSnapshot(quantizeSnapshot(fakeCombat(time))), events });
  b.push(mk(1.0), 1000);
  b.push(mk(1.05, [{ type: 'dodge', side: 'dawn', x: 0, y: 0, time: 1.04 }]), 1050);
  b.push(mk(1.1, [{ type: 'hit', side: 'dusk', target: 'dawn', x: 0, y: 0, damage: 5, time: 1.09 }]), 1100);
  // offset = 0 (arrival = host time). Shown time = now - 100 ms.
  assert.deepEqual(b.takeEvents(1130).map((e) => e.type), []); // shows 1.03
  assert.deepEqual(b.takeEvents(1145).map((e) => e.type), ['dodge']); // shows 1.045
  assert.deepEqual(b.takeEvents(1150).map((e) => e.type), []); // not twice
  assert.deepEqual(b.takeEvents(1300).map((e) => e.type), ['hit']);
  b.clear();
  assert.deepEqual(b.takeEvents(5000), []);
});

test('host to guest: real sim events reach the guest through throttled snapshots', async () => {
  const [ta, tb] = createLoopbackPair({ latency: 1 });
  const host = createNetSession({ transport: ta, role: 'host', name: 'H' });
  const guest = createNetSession({ transport: tb, role: 'guest', name: 'G' });
  await host.connect(); await guest.connect();
  await until(() => host.ready && guest.ready);
  const c = createCombat({
    attacker: { pieceId: null, type: 'dawn_lancer', side: 'dawn', hp: 120, hpMax: 120, bonus: 0 },
    defender: { pieceId: null, type: 'shade_reaver', side: 'dusk', hp: 120, hpMax: 120, bonus: 0 },
    col: 4, row: 4, luminance: 0.5, isSpirit: false,
  }, { seed: 5 });
  const got = [];
  guest.on('snapshot', (s) => { for (const e of s.events) got.push(e); });
  const sent = [];
  // both fighters run at each other and attack; the host sends at most ~20 snapshots per second
  for (let f = 0; f < 240 && !c.over; f++) {
    const toward = (s) => { const a = c.fighters[s], o = c.fighters[s === 'dawn' ? 'dusk' : 'dawn']; const dx = o.x - a.x, dy = o.y - a.y, l = Math.hypot(dx, dy) || 1; return { moveX: dx / l, moveY: dy / l, aimX: dx / l, aimY: dy / l, fire: true, dash: f % 50 === 0 }; };
    const ev = stepCombat(c, 1 / 60, { dawn: toward('dawn'), dusk: toward('dusk') });
    for (const e of ev) sent.push(e);
    host.sendSnapshot(c, false, ev);
    if (f % 4 === 0) await wait(2);
  }
  host.sendSnapshot(c, true, []);
  await wait(30);
  const kinds = (l) => l.filter((e) => ['hit', 'dash', 'death', 'dodge'].includes(e.type)).map((e) => e.type + ':' + e.side);
  assert.ok(sent.some((e) => e.type === 'hit'), 'the duel has hits');
  assert.deepEqual(kinds(got), kinds(sent));
});
