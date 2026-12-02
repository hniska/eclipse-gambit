// Pure colour rules for the unit look (no three.js, so node tests can check them).
// Colours are linear RGB in 0..1.

export const luminance = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

// Emissive colour of the hurt flash (deep red, linear).
export const HURT_EMISSIVE = [1, 0.16, 0.1];

// Hurt flash for one material. alb = { r, g, b } is the visible albedo (material colour x average vertex colour).
// Returns { k: [r, g, b] albedo multipliers, em: emissive colour, ei: emissive intensity to add }.
// Dark bodies get a strong red emission (no pale pink veil); pale bodies get their green and blue pulled down
// and only a small emission (no white wash). Both read as a clear red flash.
export function hurtFlash(alb, h) {
  h = Math.min(1, Math.max(0, h || 0));
  const L = luminance(alb.r, alb.g, alb.b);
  const dark = 1 - smooth((L - 0.05) / 0.35);
  const t = h * (1 - dark) * 0.8;
  return { k: [1, 1 - 0.62 * t, 1 - 0.68 * t], em: HURT_EMISSIVE, ei: h * (0.16 + 0.6 * dark) };
}

// Default glaze shading for porcelain / satin vertex colours.
// t = height inside the part (0 bottom .. 1 top), ny = normal y. Gentle warm gradient, slightly darker undersides.
export function glazeShade(x, y, z, nx, ny, nz, t) {
  const k = (0.9 + 0.1 * smooth(t)) * (1 - 0.07 * Math.max(0, -ny));
  return [k, k * (0.99 - 0.015 * (1 - t)), k * (0.975 - 0.035 * (1 - t))];
}
