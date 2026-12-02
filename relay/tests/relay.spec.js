// Relay tests. They start `wrangler dev` on a local port and use the
// built-in WebSocket client of Node 22.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { originAllowed, validCode } from '../src/policy.js';

const PORT = 8791;
const BASE = `127.0.0.1:${PORT}`;
let proc;

before(async () => {
  proc = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1',
    '--var', 'DEV:1', '--var', 'ALLOWED_ORIGINS:https://game.example.com,https://*.pages.dev'],
  { cwd: new URL('..', import.meta.url).pathname, stdio: 'ignore' });
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`http://${BASE}/health`); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('wrangler dev did not start');
});
after(() => { if (proc) proc.kill('SIGKILL'); });

function open(code, seat) {
  const ws = new WebSocket(`ws://${BASE}/room/${code}/${seat}`);
  const msgs = [];
  const waiters = [];
  ws.addEventListener('message', (e) => {
    msgs.push(e.data);
    waiters.splice(0).forEach((w) => w());
  });
  const closed = new Promise((res) => ws.addEventListener('close', (e) => res(e.code)));
  const ready = new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('ws error'))); });
  const next = async (pred = () => true, ms = 4000) => {
    const t0 = Date.now();
    for (;;) {
      const i = msgs.findIndex(pred);
      if (i >= 0) return msgs.splice(i, 1)[0];
      if (Date.now() - t0 > ms) throw new Error('timeout waiting for message');
      await new Promise((r) => { waiters.push(r); setTimeout(r, 100); });
    }
  };
  return { ws, msgs, closed, ready, next };
}
const code = () => 'T' + Math.random().toString(36).slice(2, 9).toUpperCase().replace(/[ILOU]/g, 'X');

test('unit: code validation and origin matching', () => {
  assert.ok(validCode('ABCDEFGH'));
  assert.ok(!validCode('ABC'));
  assert.ok(!validCode('ABCDEFIL'));
  const env = { ALLOWED_ORIGINS: 'https://a.com,https://*.b.com', DEV: '' };
  assert.ok(originAllowed('https://a.com', env));
  assert.ok(originAllowed('https://x.b.com', env));
  assert.ok(!originAllowed('https://b.com', env));
  assert.ok(!originAllowed('http://x.b.com', env));
  assert.ok(!originAllowed('https://evil.com', env));
  assert.ok(!originAllowed('http://localhost:3000', env));
  assert.ok(!originAllowed(null, env));
  assert.ok(originAllowed('http://localhost:3000', { ...env, DEV: '1' }));
  assert.ok(originAllowed('http://127.0.0.1:8080', { ...env, DEV: '1' }));
});

test('health', async () => {
  const r = await fetch(`http://${BASE}/health`);
  assert.equal(await r.text(), 'ok');
});

test('two seats exchange messages both ways, with peer notices', async () => {
  const c = code();
  const h = open(c, 'host'); await h.ready;
  const g = open(c, 'guest'); await g.ready;
  assert.equal(await h.next((m) => m.includes('_relay')), '{"_relay":"peer-joined"}');
  assert.equal(await g.next((m) => m.includes('_relay')), '{"_relay":"peer-joined"}');
  h.ws.send('{"a":1}');
  assert.equal(await g.next(), '{"a":1}');
  g.ws.send('{"b":2}');
  assert.equal(await h.next(), '{"b":2}');
  // reserved key from a client is dropped
  g.ws.send('{"_relay":"peer-left"}');
  g.ws.send('{"c":3}');
  assert.equal(await h.next(), '{"c":3}');
  g.ws.close();
  assert.equal(await h.next((m) => m.includes('_relay')), '{"_relay":"peer-left"}');
  h.ws.close();
});

test('seat replacement closes old socket with 4001', async () => {
  const c = code();
  const h1 = open(c, 'host'); await h1.ready;
  const h2 = open(c, 'host'); await h2.ready;
  assert.equal(await h1.closed, 4001);
  const g = open(c, 'guest'); await g.ready;
  await h2.next((m) => m.includes('peer-joined'));
  g.ws.send('hi');
  assert.equal(await h2.next(), 'hi');
  h2.ws.close(); g.ws.close();
});

test('bad room code and bad seat are rejected', async () => {
  const bad = open('abc', 'host');
  await assert.rejects(bad.ready);
  const bad2 = open('ABCDEFGH', 'spectator');
  await assert.rejects(bad2.ready);
});

function rawUpgrade(path, origin) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path, headers: {
      Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...(origin ? { Origin: origin } : {}),
    } });
    req.on('response', (res) => { resolve(res.statusCode); res.resume(); });
    req.on('upgrade', (res, socket) => { resolve(res.statusCode); socket.destroy(); });
    req.on('error', reject);
    req.end();
  });
}

test('origin allow-list', async () => {
  assert.equal(await rawUpgrade('/room/ABCD2345/host', 'https://evil.com'), 403);
  assert.equal(await rawUpgrade('/room/ABCD2345/host', 'https://game.example.com'), 101);
  assert.equal(await rawUpgrade('/room/ABCD2345/host', 'https://x.pages.dev'), 101);
  assert.equal(await rawUpgrade('/room/ABCD2345/host', 'http://localhost:5173'), 101);
});

test('oversize message closes socket with 4009', async () => {
  const c = code();
  const h = open(c, 'host'); await h.ready;
  h.ws.send('x'.repeat(16 * 1024 + 1));
  assert.equal(await h.closed, 4009);
  const h2 = open(c, 'host'); await h2.ready;
  h2.ws.send('x'.repeat(16 * 1024)); // exactly at limit is fine
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(h2.ws.readyState, 1);
  h2.ws.close();
});

test('rate limit closes socket with 4008', async () => {
  const c = code();
  const h = open(c, 'host'); await h.ready;
  for (let i = 0; i < 400; i++) h.ws.send('{"i":' + i + '}');
  assert.equal(await h.closed, 4008);
});

test('end to end: client transports and sessions over the relay', async () => {
  const { createRelayTransport } = await import('../../src/net/transport.js');
  const { createNetSession } = await import('../../src/net/session.js');
  const c = code();
  const url = `ws://${BASE}`;
  const ht = createRelayTransport({ url, code: c, seat: 'host' });
  const gt = createRelayTransport({ url, code: c, seat: 'guest' });
  let hs = { n: 0 }; let gs = { n: 0 };
  const host = createNetSession({ transport: ht, role: 'host', getState: () => hs, setState: (s) => { hs = s; } });
  const guest = createNetSession({ transport: gt, role: 'guest', getState: () => gs, setState: (s) => { gs = s; } });
  const got = [];
  guest.on('start', (m) => got.push(['start', m.seed]));
  guest.on('action', (m) => { gs.n++; got.push(['action', m.seq]); });
  host.on('action', (m) => { hs.n++; got.push(['hostaction', m.seq]); });
  await host.connect(); await guest.connect();
  for (let i = 0; i < 100 && !(host.ready && guest.ready); i++) await new Promise((r) => setTimeout(r, 30));
  assert.ok(host.ready && guest.ready);
  host.startGame({ seed: 5, hostSide: 'dusk' });
  hs.n++; host.sendAction({ kind: 'move', pieceId: 'a', col: 1, row: 1 });
  for (let i = 0; i < 100 && got.length < 2; i++) await new Promise((r) => setTimeout(r, 30));
  gs.n++; guest.sendAction({ kind: 'move', pieceId: 'b', col: 2, row: 2 });
  for (let i = 0; i < 100 && got.length < 3; i++) await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(got, [['start', 5], ['action', 1], ['hostaction', 2]]);
  await new Promise((r) => setTimeout(r, 200));
  host.close(); guest.close();
});
