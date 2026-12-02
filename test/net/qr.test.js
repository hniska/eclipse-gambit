import { test } from 'node:test';
import assert from 'node:assert/strict';
import jsQR from 'jsqr';
import { qrMatrix, qrSvg } from '../../src/net/qr.js';

function decodeMatrix(text, scale = 4) {
  const { size, modules } = qrMatrix(text);
  const margin = 4;
  const dim = (size + margin * 2) * scale;
  const data = new Uint8ClampedArray(dim * dim * 4).fill(255);
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    if (!modules[r][c]) continue;
    for (let y = 0; y < scale; y++) for (let x = 0; x < scale; x++) {
      const i = (((r + margin) * scale + y) * dim + (c + margin) * scale + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = 0;
    }
  }
  return jsQR(data, dim, dim);
}

const urls = [
  'a',
  'https://example.com/#join=ABCD2345',
  'https://hniska.github.io/eclipse-gambit/index.html#join=7K3M9Q2X',
  'http://192.168.1.23:8080/dist/index.html?relay=ws://192.168.1.23:8787#join=ZZZZ0000',
  'https://eclipse-gambit.example.workers.dev/some/long/path/that/goes/on/and/on/index.html?x=1&y=2&z=3#join=ABCDEFGH',
  'x'.repeat(100), 'y'.repeat(150), 'Ωmega ünïcode ✓ ' + 'q'.repeat(60), 'z'.repeat(213),
];

for (const u of urls) {
  test(`qr round trip (${u.length} chars): ${u.slice(0, 30)}`, () => {
    const res = decodeMatrix(u);
    assert.ok(res, 'decoder found a code');
    assert.equal(res.data, u);
  });
}

test('qr versions cover 1..10', () => {
  const seen = new Set();
  for (let n = 1; n <= 213; n += 4) seen.add(qrMatrix('k'.repeat(n)).version);
  for (let v = 1; v <= 10; v++) assert.ok(seen.has(v), 'version ' + v);
  assert.throws(() => qrMatrix('x'.repeat(214)));
});

test('qr every length decodes', () => {
  for (let n = 1; n <= 213; n += 7) {
    const u = 'https://e.co/#' + 'a1B2'.repeat(60).slice(0, Math.max(0, n - 14));
    const res = decodeMatrix(u.slice(0, n));
    assert.equal(res && res.data, u.slice(0, n), 'len ' + n);
  }
});

test('qr svg output', () => {
  const svg = qrSvg('https://example.com/#join=ABCD2345');
  assert.match(svg, /^<svg /);
  assert.match(svg, /<path d="M/);
});
