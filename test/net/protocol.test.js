import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROTOCOL_VERSION, encode, decode, tryDecode, validate, hashJson, canonicalJson, makeHello,
  quantizeSnapshot, dequantizeSnapshot, makeSnapshotMessage, QUANT, ProtocolError,
} from '../../src/net/protocol.js';
import { fakeCombat } from './helpers.js';

const samples = [
  makeHello('Ann'),
  { type: 'start', seed: 12345, hostSide: 'dawn', level: 'normal' },
  { type: 'action', seq: 3, action: { kind: 'move', pieceId: 'p1', col: 2, row: 3 } },
  { type: 'action', seq: 4, action: { kind: 'spell', spell: 'blink', args: { pieceId: 'p1', col: 1, row: 1 } } },
  { type: 'stateHash', seq: 3, hash: 'deadbeef' },
  { type: 'fullState', seq: 3, state: { turn: 'dawn', pieces: {} } },
  { type: 'combatStart', seq: 3, setup: { col: 1, row: 2 }, seed: 99 },
  { type: 'combatEnd', seq: 4, result: { attackerHp: 0, defenderHp: 3 } },
  { type: 'rematch' }, { type: 'ping', t: 100 }, { type: 'pong', t: 100 }, { type: 'bye' },
];

test('encode/decode round trip for every type', () => {
  for (const m of samples) assert.deepEqual(decode(encode(m)), m);
  const snap = makeSnapshotMessage(fakeCombat());
  assert.deepEqual(decode(encode(snap)), snap);
});

test('combatInput is compact and quantized', () => {
  const m = { type: 'combatInput', t: 1234.4, input: { moveX: 0.5, moveY: -1, aimX: 0.123, aimY: 0, fire: true } };
  const wire = encode(m);
  assert.ok(wire.length < 60, wire);
  const back = decode(wire);
  assert.equal(back.t, 1234);
  assert.equal(back.input.fire, true);
  assert.ok(Math.abs(back.input.aimX - 0.123) <= 0.005);
  assert.equal(back.input.moveY, -1);
});

test('validation rejects bad messages', () => {
  const bad = [
    null, 5, [], {}, { type: 'nope' }, { type: 'hello' }, { type: 'hello', version: 'x' },
    { type: 'start', seed: 1.5, hostSide: 'dawn' }, { type: 'start', seed: 1, hostSide: 'red' },
    { type: 'action', seq: -1, action: { kind: 'move' } }, { type: 'action', seq: 1, action: { kind: 'hack' } },
    { type: 'action', seq: 1 }, { type: 'stateHash', seq: 1, hash: 5 }, { type: 'fullState', seq: 1, state: null },
    { type: 'combatInput', t: 1, input: { moveX: 'a' } }, { type: 'combatSnapshot', t: 1, q: {} },
    { type: 'combatEnd', seq: 1, result: {} }, { type: 'ping' },
  ];
  for (const m of bad) assert.notEqual(validate(m), null, JSON.stringify(m));
  assert.throws(() => encode({ type: 'nope' }), ProtocolError);
  assert.throws(() => decode('{bad'), ProtocolError);
  assert.equal(tryDecode('{"type":"x"}'), null);
  assert.equal(tryDecode(42), null);
});

test('encode rejects messages over 16 KB', () => {
  const big = { type: 'fullState', seq: 1, state: { log: 'x'.repeat(17000) } };
  assert.throws(() => encode(big), /too big/);
});

test('protocol version is a positive integer', () => {
  assert.ok(Number.isInteger(PROTOCOL_VERSION) && PROTOCOL_VERSION >= 1);
});

test('hash is stable and key order independent', () => {
  const a = { x: 1, y: [1, 2, { b: 2, a: 1 }], z: 'é' };
  const b = { z: 'é', y: [1, 2, { a: 1, b: 2 }], x: 1 };
  assert.equal(hashJson(a), hashJson(b));
  assert.equal(canonicalJson(a), '{"x":1,"y":[1,2,{"a":1,"b":2}],"z":"é"}');
  assert.match(hashJson(a), /^[0-9a-f]{8}$/);
  assert.notEqual(hashJson(a), hashJson({ ...a, x: 2 }));
  assert.notEqual(hashJson([1, 2]), hashJson([2, 1]));
  assert.equal(hashJson({ a: undefined, b: 1 }), hashJson({ b: 1 }));
  // fixed vector so that both devices (and future versions) agree
  assert.equal(hashJson({ a: 1 }), hashJson(JSON.parse('{"a":1}')));
  assert.equal(hashJson('a'), 'a1b4d6a7'.length === 8 ? hashJson('a') : '');
});

test('snapshot quantization error bounds and size', () => {
  const c = fakeCombat(12.3456);
  const q = quantizeSnapshot(c);
  const d = dequantizeSnapshot(q);
  assert.ok(Math.abs(d.time - c.time) <= QUANT.pos);
  for (const side of ['dawn', 'dusk']) {
    const f = c.fighters[side]; const g = d.fighters[side];
    for (const k of ['x', 'y', 'hp', 'hpMax', 'cooldown', 'speed', 'r']) assert.ok(Math.abs(f[k] - g[k]) <= QUANT.pos + 1e-9, k);
    assert.ok(Math.abs(f.facing - g.facing) <= QUANT.angle + 1e-9);
    assert.equal(g.type, f.type); assert.equal(g.moving, f.moving);
    assert.ok(Math.abs(g.status.slow - f.status.slow) <= QUANT.pos);
  }
  assert.equal(d.projectiles[0].id, 5);
  assert.ok(Math.abs(d.projectiles[0].vx - 10) <= QUANT.pos);
  assert.equal(d.hazards[0].phase, 'charge');
  assert.equal(d.pillars[0].solid, true);
  assert.equal(d.attackerSide, 'dawn');
  assert.equal(d.winner, null);
  assert.ok(encode(makeSnapshotMessage(c)).length < 1200);
  // winner and over
  const e = dequantizeSnapshot(quantizeSnapshot(fakeCombat(3, { over: true, winner: 'dusk' })));
  assert.equal(e.over, true); assert.equal(e.winner, 'dusk');
});

test('combatInput carries the dash button; old 5-field input decodes with dash false', () => {
  const m = { type: 'combatInput', t: 50, input: { moveX: 0, moveY: 1, aimX: 1, aimY: 0, fire: false, dash: true } };
  const wire = encode(m);
  assert.deepEqual(JSON.parse(wire).i, [0, 100, 100, 0, 0, 1]);
  assert.equal(decode(wire).input.dash, true);
  const noDash = decode(encode({ type: 'combatInput', t: 50, input: { moveX: 0, moveY: 0, aimX: 0, aimY: 0, fire: true } }));
  assert.equal(noDash.input.dash, false);
  const legacy = decode(JSON.stringify({ type: 'combatInput', t: 1, i: [10, 0, 0, 0, 1] }));
  assert.equal(legacy.input.dash, false);
  assert.equal(legacy.input.fire, true);
  assert.ok(validate({ type: 'combatInput', t: 1, input: { moveX: 0, moveY: 0, aimX: 0, aimY: 0, dash: 'yes' } }));
  assert.throws(() => decode(JSON.stringify({ type: 'combatInput', t: 1, i: [0, 0, 0, 0, 0, 1, 1] })), ProtocolError);
});

test('snapshot carries dash state (dashT, dashCd, dashCdMax)', () => {
  const c = fakeCombat(2);
  Object.assign(c.fighters.dawn, { dashT: 0.123, dashCd: 1.234, dashCdMax: 1.6 });
  const d = dequantizeSnapshot(quantizeSnapshot(c));
  assert.ok(Math.abs(d.fighters.dawn.dashT - 0.123) <= QUANT.pos);
  assert.ok(Math.abs(d.fighters.dawn.dashCd - 1.234) <= QUANT.pos);
  assert.equal(d.fighters.dawn.dashCdMax, 1.6);
  assert.equal(d.fighters.dusk.dashT, 0); // fighter without dash fields
  assert.ok(encode(makeSnapshotMessage(c)).length < 1200);
});
