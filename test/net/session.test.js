import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLoopbackPair } from '../../src/net/transport.js';
import {
  createNetSession, generateRoomCode, normalizeCode, inviteUrl, parseInvite,
} from '../../src/net/session.js';
import { PROTOCOL_VERSION, encode } from '../../src/net/protocol.js';
import { createFake, applyFake, fakeCombat, wait, until } from './helpers.js';

// Build two sessions with a fake rules state each.
function setup(loopOpts = {}) {
  const [ta, tb] = createLoopbackPair(loopOpts);
  const H = { state: null, ev: [] }; const G = { state: null, ev: [] };
  const host = createNetSession({ transport: ta, role: 'host', name: 'Host', getState: () => H.state, setState: (s) => { H.state = s; }, resyncCooldownMs: 0 });
  const guest = createNetSession({ transport: tb, role: 'guest', name: 'Guest', getState: () => G.state, setState: (s) => { G.state = s; }, resyncCooldownMs: 0 });
  guest.on('start', ({ seed }) => { G.state = createFake(seed); G.ev.push('start'); });
  guest.on('action', ({ action }) => applyFake(G.state, action));
  host.on('action', ({ action }) => applyFake(H.state, action));
  host.on('desync', () => H.ev.push('desync'));
  guest.on('desync', () => G.ev.push('desync'));
  guest.on('resync', () => G.ev.push('resync'));
  return { host, guest, H, G };
}

async function startPair(env) {
  await env.host.connect(); await env.guest.connect();
  await until(() => env.host.ready && env.guest.ready);
  env.H.state = createFake(777);
  env.host.startGame({ seed: 777, hostSide: 'dawn', level: 'normal' });
  await until(() => env.G.state);
}

test('room code, invite url, parse', () => {
  const c = generateRoomCode();
  assert.match(c, /^[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.notEqual(generateRoomCode(), generateRoomCode());
  assert.equal(inviteUrl('ABCD2345', 'https://x.io/game/index.html?a=1#old'), 'https://x.io/game/index.html?a=1#join=ABCD2345');
  assert.equal(parseInvite('#join=abcd-2345'), 'ABCD2345');
  assert.equal(parseInvite('#join=ABCD2O4I'), 'ABCD2041');
  assert.equal(parseInvite('#other'), null);
  assert.equal(parseInvite('#join=!!'), null);
  assert.equal(normalizeCode('abc'), '');
});

test('handshake and start', async () => {
  const env = setup();
  const names = [];
  env.host.on('ready', (r) => names.push(r.peerName)); env.guest.on('ready', (r) => names.push(r.peerName));
  await startPair(env);
  assert.deepEqual(names.sort(), ['Guest', 'Host']);
  assert.equal(env.G.state.seed, 777);
});

test('version mismatch raises error on both sides', async () => {
  const [ta, tb] = createLoopbackPair();
  const host = createNetSession({ transport: ta, role: 'host' });
  const errs = [];
  host.on('error', (e) => errs.push(e.code));
  await host.connect(); await tb.connect();
  tb.send(encode({ type: 'hello', version: PROTOCOL_VERSION + 1 }));
  await wait(10);
  assert.deepEqual(errs, ['version']);
  assert.equal(host.ready, false);
});

test('20 alternating actions stay in sync (with latency)', async () => {
  const env = setup({ latency: 3, jitter: 3 });
  await startPair(env);
  for (let i = 0; i < 20; i++) {
    const from = i % 2 === 0 ? env.host : env.guest;
    const st = i % 2 === 0 ? env.H.state : env.G.state;
    const action = { kind: 'move', pieceId: 'p', col: i, row: 0, value: i * 7 + 1 };
    applyFake(st, action);
    from.sendAction(action);
    await until(() => env.H.state.n === i + 1 && env.G.state.n === i + 1);
  }
  await wait(30);
  assert.equal(env.H.state.acc, env.G.state.acc);
  assert.equal(env.host.seq, 20); assert.equal(env.guest.seq, 20);
  assert.deepEqual(env.H.ev, []); assert.deepEqual(env.G.ev, ['start']);
});

test('desync is detected (host sender) and resynced', async () => {
  const env = setup();
  await startPair(env);
  const a1 = { kind: 'move', pieceId: 'p', col: 1, row: 1, value: 5 };
  applyFake(env.H.state, a1); env.host.sendAction(a1);
  await until(() => env.G.state.n === 1);
  await wait(10);
  // inject a bug on the guest: state differs while the next action is applied
  env.G.state.acc ^= 0xff;
  const a2 = { kind: 'move', pieceId: 'p', col: 2, row: 1, value: 9 };
  applyFake(env.H.state, a2); env.host.sendAction(a2);
  await until(() => env.G.ev.includes('resync'));
  assert.ok(env.H.ev.includes('desync'));
  assert.equal(env.G.state.acc, env.H.state.acc);
  assert.equal(env.G.state.n, env.H.state.n);
  assert.equal(env.guest.seq, env.host.seq);
});

test('desync is detected when the guest is the sender', async () => {
  const env = setup();
  await startPair(env);
  env.H.state.acc ^= 0x1234; // host state is corrupt, host is authoritative anyway
  const a = { kind: 'move', pieceId: 'p', col: 1, row: 1, value: 3 };
  applyFake(env.G.state, a); env.guest.sendAction(a);
  await until(() => env.G.ev.includes('resync'));
  assert.ok(env.G.ev.includes('desync'));
  assert.equal(env.G.state.acc, env.H.state.acc); // guest now equals the host
});

test('a lost action causes a gap which is resynced', async () => {
  const env = setup();
  await startPair(env);
  const a1 = { kind: 'move', pieceId: 'p', col: 1, row: 1, value: 1 };
  applyFake(env.H.state, a1); env.host.sendAction(a1);
  await until(() => env.G.state.n === 1);
  // lose action 2 on the wire
  const orig = env.host.transport.send;
  env.host.transport.send = () => {};
  const a2 = { kind: 'move', pieceId: 'p', col: 1, row: 2, value: 2 };
  applyFake(env.H.state, a2); env.host.sendAction(a2);
  env.host.transport.send = orig;
  const a3 = { kind: 'move', pieceId: 'p', col: 1, row: 3, value: 3 };
  applyFake(env.H.state, a3); env.host.sendAction(a3);
  await until(() => env.G.ev.includes('resync'));
  assert.equal(env.G.state.n, 3);
  assert.equal(env.G.state.acc, env.H.state.acc);
});

test('big log does not break fullState', async () => {
  const env = setup();
  await startPair(env);
  env.H.state.log = Array.from({ length: 800 }, (_, i) => 'line number ' + i);
  env.G.state.acc ^= 1;
  const a = { kind: 'move', pieceId: 'p', col: 1, row: 1, value: 1 };
  applyFake(env.H.state, a); env.host.sendAction(a);
  await until(() => env.G.ev.includes('resync'));
  assert.equal(env.G.state.acc, env.H.state.acc);
});

test('combat: input and snapshot exchange, throttling, end', async () => {
  const env = setup({ latency: 2 });
  await startPair(env);
  const log = { start: null, inputs: [], snaps: [], end: null };
  env.guest.on('combatStart', (m) => { log.start = m; });
  env.guest.on('snapshot', (s) => log.snaps.push(s));
  env.host.onRemoteInput((m) => log.inputs.push(m));
  env.guest.on('combatEnd', (m) => { log.end = m; applyFake(env.G.state, { value: 0 }); });
  env.host.sendCombatStart({ col: 3, row: 4 }, 42);
  await until(() => log.start);
  assert.equal(log.start.seed, 42);

  // 60 frames at 120 Hz of the host loop and guest loop: ~0.5 s
  const c = fakeCombat(0);
  let sentSnaps = 0; let sentInputs = 0;
  for (let f = 0; f < 60; f++) {
    c.time += 1 / 120; c.fighters.dawn.x += 0.05;
    if (env.host.sendSnapshot(c)) sentSnaps++;
    if (env.guest.sendInput({ moveX: 1, moveY: 0, aimX: 0, aimY: 1, fire: f % 2 === 0 })) sentInputs++;
    await wait(8);
  }
  await wait(20);
  assert.ok(sentSnaps >= 8 && sentSnaps <= 14, 'snapshots ' + sentSnaps); // about 20 Hz
  assert.ok(sentInputs >= 12 && sentInputs <= 20, 'inputs ' + sentInputs); // about 30 Hz
  assert.equal(log.snaps.length, sentSnaps);
  assert.equal(log.inputs.length, sentInputs);
  assert.equal(log.inputs[0].input.moveX, 1);
  assert.ok(env.guest.snapshots.size > 0);
  const s = env.guest.snapshots.sample(performance.now());
  assert.ok(s && Math.abs(s.fighters.dawn.x - c.fighters.dawn.x) < 3);
  // over: the last snapshot is always sent
  c.over = true; c.winner = 'dawn';
  assert.equal(env.host.sendSnapshot(c), true);
  // end: host resolves, guest applies, hashes agree, no desync
  applyFake(env.H.state, { value: 0 });
  env.host.sendCombatEnd({ attackerHp: 3, defenderHp: 0 });
  await until(() => log.end);
  await wait(20);
  assert.deepEqual(log.end.result, { attackerHp: 3, defenderHp: 0 });
  assert.equal(env.G.state.acc, env.H.state.acc);
  assert.deepEqual(env.H.ev, []);
  assert.equal(env.guest.seq, env.host.seq);
});

test('combat: a short dash press between throttled input sends is not lost', async () => {
  const env = setup({ latency: 1 });
  await startPair(env);
  const got = [];
  env.host.onRemoteInput((m) => got.push(m.input));
  const base = { moveX: 0, moveY: 0, aimX: 1, aimY: 0, fire: false };
  assert.equal(env.guest.sendInput({ ...base, dash: false }), true); // sent now; the next send is throttled
  assert.equal(env.guest.sendInput({ ...base, dash: true }), false); // the tap: throttled, kept
  assert.equal(env.guest.sendInput({ ...base, dash: false }), false); // released before the next send
  await wait(40);
  assert.equal(env.guest.sendInput({ ...base, dash: false }), true);
  assert.equal(env.guest.sendInput({ ...base, dash: false }), false);
  await wait(40);
  assert.equal(env.guest.sendInput({ ...base, dash: false }), true);
  await until(() => got.length === 3);
  assert.deepEqual(got.map((i) => i.dash), [false, true, false]);
});

test('guest reconnect: host sends start(resume) and the full state', async () => {
  const env = setup();
  await startPair(env);
  const a = { kind: 'move', pieceId: 'p', col: 1, row: 1, value: 4 };
  applyFake(env.H.state, a); env.host.sendAction(a);
  await until(() => env.G.state.n === 1);
  let resumed = null;
  env.guest.on('start', (m) => { resumed = m; });
  env.G.state = createFake(0); // the guest lost its state
  env.host.transport.simulatePeerRestart();
  await until(() => resumed && env.G.ev.includes('resync'));
  assert.equal(resumed.resume, true);
  assert.equal(env.G.state.acc, env.H.state.acc);
  assert.equal(env.guest.seq, 1);
});
