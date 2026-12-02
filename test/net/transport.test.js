import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLoopbackPair, createRelayTransport } from '../../src/net/transport.js';
import { wait, until } from './helpers.js';

test('loopback: both ways, order kept, statuses', async () => {
  const [a, b] = createLoopbackPair();
  const sa = []; const sb = []; const ra = []; const rb = [];
  a.onStatus((s) => sa.push(s)); b.onStatus((s) => sb.push(s));
  a.onMessage((m) => ra.push(m)); b.onMessage((m) => rb.push(m));
  await a.connect(); await b.connect();
  await wait(5);
  assert.deepEqual(sa, ['open', 'peer-joined']);
  assert.deepEqual(sb, ['open', 'peer-joined']);
  for (let i = 0; i < 5; i++) { a.send('a' + i); b.send({ n: i }); }
  await wait(5);
  assert.deepEqual(rb, ['a0', 'a1', 'a2', 'a3', 'a4']);
  assert.deepEqual(ra.map((x) => JSON.parse(x).n), [0, 1, 2, 3, 4]);
  b.close();
  assert.equal(sa.at(-1), 'peer-left');
});

test('loopback: latency, jitter keeps order, rtt', async () => {
  const [a, b] = createLoopbackPair({ latency: 20, jitter: 15 });
  const got = []; const t0 = Date.now();
  b.onMessage((m) => got.push([Number(m), Date.now() - t0]));
  await a.connect(); await b.connect();
  for (let i = 0; i < 20; i++) a.send(String(i));
  await until(() => got.length === 20);
  assert.deepEqual(got.map((g) => g[0]), [...Array(20).keys()]);
  assert.ok(got[0][1] >= 18);
  assert.ok(a.rtt >= 40);
});

test('loopback: loss drops some messages', async () => {
  let k = 0;
  const [a, b] = createLoopbackPair({ loss: 0.5, rng: () => ((k++ * 0.37) % 1) });
  let n = 0; b.onMessage(() => n++);
  await a.connect(); await b.connect();
  for (let i = 0; i < 100; i++) a.send('x');
  await wait(10);
  assert.ok(n > 20 && n < 80, String(n));
});

// A fake WebSocket class that lets the test control the server side.
function fakeWs() {
  const instances = [];
  class FakeWS {
    constructor(url) { this.url = url; this.sent = []; instances.push(this); queueMicrotask(() => this.onopen && this.onopen()); }
    send(m) { this.sent.push(m); }
    close(code = 1000) { queueMicrotask(() => this.onclose && this.onclose({ code })); }
    push(m) { this.onmessage({ data: m }); }
    drop(code = 1006) { this.onclose({ code }); }
  }
  return { FakeWS, instances };
}

test('relay transport: url, queue while offline, reconnect, peer notices, final close', async () => {
  const { FakeWS, instances } = fakeWs();
  const t = createRelayTransport({ url: 'wss://r.example/', code: 'ABCD2345', seat: 'guest', WebSocketImpl: FakeWS, heartbeatMs: 1e6 });
  const st = []; const rx = [];
  t.onStatus((s) => st.push(s)); t.onMessage((m) => rx.push(m));
  await t.connect();
  assert.equal(instances[0].url, 'wss://r.example/room/ABCD2345/guest');
  t.send('one');
  assert.deepEqual(instances[0].sent, ['one']);
  instances[0].push('{"_relay":"peer-joined"}');
  instances[0].push('hello');
  instances[0].push('{"_hb":1,"t":5}'); // heartbeat is answered, not delivered
  assert.deepEqual(rx, ['hello']);
  assert.equal(instances[0].sent.at(-1), '{"_hb":2,"t":5}');
  assert.equal(t.peerPresent, true);
  // connection drops: messages are queued, then flushed after reconnect
  instances[0].drop(1006);
  t.send('two'); t.send({ k: 3 });
  assert.ok(st.includes('reconnecting'));
  await until(() => instances.length === 2, 3000);
  await wait(5);
  assert.deepEqual(instances[1].sent, ['two', '{"k":3}']);
  assert.equal(st.filter((s) => s === 'open').length, 2);
  // final close code: no reconnect
  instances[1].drop(4001);
  await wait(30);
  assert.equal(st.at(-1), 'closed');
  assert.equal(instances.length, 2);
});

test('relay transport: heartbeat rtt', async () => {
  const { FakeWS, instances } = fakeWs();
  const t = createRelayTransport({ url: 'ws://x', code: 'ABCD2345', seat: 'host', WebSocketImpl: FakeWS, heartbeatMs: 10 });
  await t.connect();
  await until(() => instances[0].sent.some((s) => s.startsWith('{"_hb":1')));
  const hb = JSON.parse(instances[0].sent.find((s) => s.startsWith('{"_hb":1')));
  await wait(20);
  instances[0].push(JSON.stringify({ _hb: 2, t: hb.t }));
  assert.ok(t.rtt >= 20 && t.rtt < 500, String(t.rtt));
  t.close();
});

test('relay transport: gives up after maxRetries and rejects connect', async () => {
  class Dead { constructor() { queueMicrotask(() => this.onclose && this.onclose({ code: 1006 })); } close() {} send() {} }
  const t = createRelayTransport({ url: 'ws://x', code: 'ABCD2345', seat: 'host', WebSocketImpl: Dead, maxRetries: 2,
    setTimeoutImpl: (fn) => setTimeout(fn, 1) });
  await assert.rejects(t.connect());
});
