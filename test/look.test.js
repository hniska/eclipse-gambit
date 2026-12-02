// Tests for the unit look rules (src/gfx/look.js): hurt flash for dark and pale materials, glaze shading.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hurtFlash, glazeShade, luminance } from '../src/gfx/look.js';

// Visible colour of a lit surface: albedo x light + emission (a plain model of the shader).
function shown(alb, h, light = 1) {
  const f = hurtFlash(alb, h);
  return [alb.r * f.k[0] * light + f.em[0] * f.ei, alb.g * f.k[1] * light + f.em[1] * f.ei, alb.b * f.k[2] * light + f.em[2] * f.ei];
}

const DARK_PLUM = { r: 0.025, g: 0.012, b: 0.03 }; // Dusk lacquer
const MID_MAUVE = { r: 0.15, g: 0.08, b: 0.17 };
const PORCELAIN = { r: 0.88, g: 0.82, b: 0.72 }; // Dawn glaze
const BONE = { r: 0.83, g: 0.78, b: 0.75 };

test('hurt flash does nothing at hurt 0', () => {
  for (const a of [DARK_PLUM, PORCELAIN]) {
    const f = hurtFlash(a, 0);
    assert.deepEqual(f.k, [1, 1, 1]);
    assert.equal(f.ei, 0);
  }
});

test('hurt flash reads as saturated red on dark and pale materials (not pale pink, not white)', () => {
  for (const a of [DARK_PLUM, MID_MAUVE, PORCELAIN, BONE]) {
    for (const light of [0.6, 1, 1.4]) {
      const [r, g, b] = shown(a, 1, light);
      assert.ok(g / r < 0.5, `green/red ${(g / r).toFixed(2)} for ${JSON.stringify(a)} light ${light}`);
      assert.ok(b / r < 0.5, `blue/red ${(b / r).toFixed(2)} for ${JSON.stringify(a)} light ${light}`);
    }
  }
});

test('dark bodies get a strong flash; pale bodies get a small emission', () => {
  const dark = shown(DARK_PLUM, 1), pale = hurtFlash(PORCELAIN, 1);
  assert.ok(dark[0] > 0.7, 'dark body red channel ' + dark[0]);
  assert.ok(pale.ei < 0.3, 'pale emission ' + pale.ei);
  // the pale flash keeps the red channel and does not lift green over the base
  assert.ok(shown(PORCELAIN, 1)[1] < PORCELAIN.g);
});

test('hurt flash grows with the hurt value', () => {
  let last = -1;
  for (const h of [0, 0.25, 0.5, 0.75, 1]) {
    const [r, g] = shown(DARK_PLUM, h);
    assert.ok(r - g > last); last = r - g;
  }
});

test('glaze shading is gentle: never darker than 0.8, top is white', () => {
  let lo = 1;
  for (let t = 0; t <= 1; t += 0.1) for (const ny of [-1, 0, 1]) lo = Math.min(lo, luminance(...glazeShade(0, 0, 0, 0, ny, 0, t)));
  assert.ok(lo > 0.8, 'darkest ' + lo);
  const top = glazeShade(0, 0, 0, 0, 1, 0, 1);
  assert.ok(top[0] > 0.99);
});
