// Board layout for ECLIPSE GAMBIT. Pure data + tiny helpers, no imports.

export const SIZE = 9;

export const NEXUS = [
  [4, 4], [2, 2], [6, 2], [2, 6], [6, 6],
]; // [col,row]

export function isNexus(col, row) {
  return NEXUS.some(([c, r]) => c === col && r === row);
}

// 'tide' | 'sun' | 'moon'
export function squareKind(col, row) {
  if (col === row || col + row === SIZE - 1) return 'tide';
  const left = col < row && col + row < SIZE - 1;
  const right = col > row && col + row > SIZE - 1;
  if (left) return 'sun';
  if (right) return 'moon';
  return (col + row) % 2 === 0 ? 'sun' : 'moon';
}

export const TIDE_STEPS = 8;
export const START_TIDE = 2;
export function tideLuminance(phase) {
  return 0.5 - 0.5 * Math.cos((2 * Math.PI * phase) / TIDE_STEPS);
}

export function luminance(col, row, tidePhase) {
  const k = squareKind(col, row);
  if (k === 'sun') return 1;
  if (k === 'moon') return 0;
  return tideLuminance(tidePhase);
}

// Starting positions: [type, col, row]. Back column 0 / 8, front column 1 / 7 (rows 1..7).
const BACK_DAWN = ['lumen_sentry', 'crystal_colossus', 'aurora_seraph', 'starhawk', 'sun_regent',
  'starhawk', 'aurora_seraph', 'crystal_colossus', 'lumen_sentry'];
const FRONT_DAWN = ['dawn_lancer', 'dawn_lancer', 'prism_adept', 'dawn_lancer', 'prism_adept',
  'dawn_lancer', 'dawn_lancer'];
const BACK_DUSK = ['hex_slinger', 'obsidian_brute', 'dread_moth', 'night_wyrm', 'void_sovereign',
  'night_wyrm', 'dread_moth', 'obsidian_brute', 'hex_slinger'];
const FRONT_DUSK = ['shade_reaver', 'shade_reaver', 'bone_siren', 'veil_mimic', 'bone_siren',
  'shade_reaver', 'shade_reaver'];

export const START = [
  ...BACK_DAWN.map((t, r) => [t, 0, r]),
  ...FRONT_DAWN.map((t, i) => [t, 1, i + 1]),
  ...BACK_DUSK.map((t, r) => [t, 8, r]),
  ...FRONT_DUSK.map((t, i) => [t, 7, i + 1]),
];

// Quick Skirmish start: 8 pieces per side, mirrored (Dusk col = 8 - Dawn col, same row).
const SKIRMISH_DAWN = [
  ['crystal_colossus', 0, 2], ['aurora_seraph', 0, 3], ['sun_regent', 0, 4], ['starhawk', 0, 5], ['lumen_sentry', 0, 6],
  ['dawn_lancer', 1, 3], ['prism_adept', 1, 4], ['dawn_lancer', 1, 5],
];
const SKIRMISH_DUSK = [
  ['obsidian_brute', 8, 2], ['dread_moth', 8, 3], ['void_sovereign', 8, 4], ['night_wyrm', 8, 5], ['hex_slinger', 8, 6],
  ['shade_reaver', 7, 3], ['bone_siren', 7, 4], ['shade_reaver', 7, 5],
];
export const START_SKIRMISH = [...SKIRMISH_DAWN, ...SKIRMISH_DUSK];
