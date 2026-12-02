// Unit roster for ECLIPSE GAMBIT. Original units (not from any other game).
// Shared by rules, combat, graphics and UI. Pure data, no imports.
//
// Fields:
//   name, side, role, leader, flies, move (board squares), hp (base HP)
//   combat: arena stats
//     speed        arena units / second
//     radius       body radius in arena units
//     attack       archetype: melee | bolt | spread | beam | nova | orb | cone | wave
//     damage       damage per hit (cone: per second)
//     cooldown     seconds between attacks
//     range        reach (melee / cone / beam length / nova radius) or max travel (projectiles)
//     projSpeed    projectile speed (bolt / spread / orb / wave)
//     projRadius   projectile radius
//     count, arc   spread: number of projectiles and total arc (radians)
//     pierce       projectile passes through pillars? (bool)
//     bounces      bolt bounces on arena walls / pillars
//     homing       orb turn rate (radians / second)
//     charge       beam / nova wind-up time in seconds
//     slow         seconds of slow applied on hit (status)
//     windup       melee wind-up before the strike (seconds, default 0.11)
//     dashCd       dash cooldown in seconds (default 1.6, see combat/sim.js)
//     dashDist     dash distance in arena units (default 4.2)
//     guard        fraction of ranged damage (bolt/spread/orb/wave/beam) blocked (default 0)
//     weak         extra fraction of close damage (melee/nova/cone) taken (default 0; heavies)
//   form (arena only): a Mimic copies the combat stats of its opponent (see combat/sim.js);
//     its hits scale with the base HP ratio (opponent / Mimic), so the mirror duel is even
//   color: main accent color (hex), glow: emissive color (hex)
//   blurb: one-line description for UI

export const SIDES = ['dawn', 'dusk'];

export const UNITS = {
  // ───────────────────────────── DAWN ─────────────────────────────
  sun_regent: {
    name: 'Sun Regent', side: 'dawn', role: 'leader', leader: true, flies: true, move: 3, hp: 100,
    combat: { speed: 5.6, radius: 0.9, attack: 'beam', damage: 20, cooldown: 1.3, range: 26, charge: 0.3 },
    color: 0xffd36b, glow: 0xfff1b8,
    blurb: 'Leader and spellcaster. Charges a piercing sunbeam.',
  },
  dawn_lancer: {
    name: 'Dawn Lancer', side: 'dawn', role: 'melee', flies: false, move: 3, hp: 62,
    combat: { speed: 8.0, radius: 0.8, attack: 'melee', damage: 18, cooldown: 0.7, range: 2.6, arc: 1.0, guard: 0.4, windup: 0.2, dashCd: 1.1, dashDist: 5.0 },
    color: 0xf4e2b0, glow: 0x7fe7ff,
    blurb: 'Fast spear knight. Short, strong thrusts.',
  },
  lumen_sentry: {
    name: 'Lumen Sentry', side: 'dawn', role: 'ranged', flies: false, move: 3, hp: 54,
    combat: { speed: 6.2, radius: 0.75, attack: 'bolt', damage: 10, cooldown: 0.42, range: 30, projSpeed: 29, projRadius: 0.3 },
    color: 0xbff6ff, glow: 0x5fe0ff,
    blurb: 'Light-bow marksman. Rapid accurate bolts.',
  },
  crystal_colossus: {
    name: 'Crystal Colossus', side: 'dawn', role: 'heavy', flies: false, move: 2, hp: 150,
    combat: { speed: 3.6, radius: 1.35, attack: 'spread', damage: 6, cooldown: 1.15, range: 20, projSpeed: 19, projRadius: 0.35, count: 3, arc: 0.3, dashCd: 2.2, dashDist: 3.4, guard: 0.2, weak: 0.75 },
    color: 0xd8f3ff, glow: 0x9be8ff,
    blurb: 'Living quartz giant. Fires a fan of shards.',
  },
  starhawk: {
    name: 'Starhawk', side: 'dawn', role: 'flyer', flies: true, move: 5, hp: 62,
    combat: { speed: 8.8, radius: 0.85, attack: 'bolt', damage: 4, cooldown: 0.2, range: 18, projSpeed: 30, projRadius: 0.22 },
    color: 0xffe6a0, glow: 0xffb347,
    blurb: 'Swift sky raptor. Streams of feather-darts.',
  },
  aurora_seraph: {
    name: 'Aurora Seraph', side: 'dawn', role: 'support', flies: true, move: 4, hp: 82,
    combat: { speed: 7.0, radius: 0.9, attack: 'nova', damage: 29, cooldown: 1.3, range: 5.4, charge: 0.35, guard: 0.35, dashCd: 1.3, dashDist: 4.8 },
    color: 0xffffff, glow: 0x9dffd8,
    blurb: 'Winged guardian. Bursts of radiant light around itself.',
  },
  prism_adept: {
    name: 'Prism Adept', side: 'dawn', role: 'mage', flies: false, move: 3, hp: 58,
    combat: { speed: 6.0, radius: 0.75, attack: 'bolt', damage: 18, cooldown: 0.8, range: 40, projSpeed: 19, projRadius: 0.38, bounces: 2 },
    color: 0xc7b8ff, glow: 0x8affff,
    blurb: 'Light-bender. Its prisms ricochet off walls and pillars.',
  },
  dawn_spirit: {
    name: 'Storm Spirit', side: 'dawn', role: 'spirit', flies: true, move: 0, hp: 75,
    combat: { speed: 7.5, radius: 0.9, attack: 'orb', damage: 10, cooldown: 0.9, range: 30, projSpeed: 12, projRadius: 0.5, homing: 2.2 },
    color: 0x9fe7ff, glow: 0xe0ffff,
    blurb: 'Summoned storm. Hurls seeking lightning orbs.',
  },
  frost_spirit: {
    name: 'Frost Spirit', side: 'dawn', role: 'spirit', flies: true, move: 0, hp: 65,
    combat: { speed: 8.6, radius: 0.8, attack: 'bolt', damage: 4.5, cooldown: 0.3, range: 24, projSpeed: 28, projRadius: 0.3, slow: 0.8 },
    color: 0xbfe8ff, glow: 0xffffff,
    blurb: 'Summoned winter sprite. Fast ice bolts that slow its prey.',
  },

  // ───────────────────────────── DUSK ─────────────────────────────
  void_sovereign: {
    name: 'Void Sovereign', side: 'dusk', role: 'leader', leader: true, flies: true, move: 3, hp: 100,
    combat: { speed: 5.6, radius: 0.9, attack: 'orb', damage: 12.7, cooldown: 1.2, range: 32, projSpeed: 12, projRadius: 0.6, homing: 1.2},
    color: 0xb06bff, glow: 0xe2a8ff,
    blurb: 'Leader and spellcaster. Launches seeking void orbs.',
  },
  shade_reaver: {
    name: 'Shade Reaver', side: 'dusk', role: 'melee', flies: false, move: 3, hp: 58,
    combat: { speed: 8.0, radius: 0.8, attack: 'melee', damage: 14, cooldown: 0.62, range: 3.0, arc: 1.6, guard: 0.4, windup: 0.18, dashCd: 1.1, dashDist: 5.0 },
    color: 0x3a2a55, glow: 0xff4fd8,
    blurb: 'Shadow blade. Wide, quick scythe sweeps.',
  },
  hex_slinger: {
    name: 'Hex Slinger', side: 'dusk', role: 'ranged', flies: false, move: 3, hp: 52,
    combat: { speed: 6.2, radius: 0.75, attack: 'spread', damage: 7, cooldown: 0.6, range: 24, projSpeed: 21, projRadius: 0.3, count: 3, arc: 0.35 },
    color: 0x5a2d7a, glow: 0xc36bff,
    blurb: 'Curse thrower. Fires hexes in threes.',
  },
  obsidian_brute: {
    name: 'Obsidian Brute', side: 'dusk', role: 'heavy', flies: false, move: 2, hp: 140,
    combat: { speed: 3.4, radius: 1.4, attack: 'wave', damage: 18, cooldown: 1.4, range: 16, projSpeed: 11, projRadius: 1.1, pierce: true, dashCd: 2.2, dashDist: 3.4, guard: 0.25, weak: 0.15 },
    color: 0x1d1626, glow: 0xff5a3c,
    blurb: 'Volcanic glass titan. Sends shockwaves through stone.',
  },
  night_wyrm: {
    name: 'Night Wyrm', side: 'dusk', role: 'flyer', flies: true, move: 5, hp: 92,
    combat: { speed: 7.8, radius: 1.0, attack: 'cone', damage: 21, cooldown: 0.0, range: 5.5, arc: 0.7, guard: 0.25, dashCd: 1.3, dashDist: 4.8 },
    color: 0x2b1f4a, glow: 0x6bffcf,
    blurb: 'Serpent of the deep sky. Breathes a searing mist.',
  },
  dread_moth: {
    name: 'Dread Moth', side: 'dusk', role: 'support', flies: true, move: 4, hp: 90,
    combat: { speed: 7.4, radius: 0.9, attack: 'nova', damage: 29, cooldown: 1.4, range: 5.1, charge: 0.3, slow: 1.0, guard: 0.15, dashCd: 1.3, dashDist: 4.8 },
    color: 0x4b2a6b, glow: 0xff8ae2,
    blurb: 'Silent giant moth. Pulses of dust that slow its prey.',
  },
  bone_siren: {
    name: 'Bone Siren', side: 'dusk', role: 'mage', flies: false, move: 3, hp: 52,
    combat: { speed: 6.0, radius: 0.75, attack: 'bolt', damage: 19.5, cooldown: 0.9, range: 30, projSpeed: 19, projRadius: 0.6, pierce: true },
    color: 0xd9cbe8, glow: 0xff6bb5,
    blurb: 'Haunting singer. Its sonic bolts pass through pillars.',
  },
  dusk_spirit: {
    name: 'Ash Spirit', side: 'dusk', role: 'spirit', flies: true, move: 0, hp: 75,
    combat: { speed: 7.5, radius: 0.9, attack: 'cone', damage: 23, cooldown: 0.0, range: 5.0, arc: 0.8, guard: 0.35, dashCd: 1.3, dashDist: 4.8 },
    color: 0xff7a4a, glow: 0xffc08a,
    blurb: 'Summoned ember wraith. Breathes cinders.',
  },
  stone_spirit: {
    name: 'Stone Spirit', side: 'dusk', role: 'spirit', flies: false, move: 0, hp: 107,
    combat: { speed: 3.8, radius: 1.3, attack: 'wave', damage: 23, cooldown: 1.3, range: 16, projSpeed: 11, projRadius: 1.1, pierce: true, dashCd: 2.4, dashDist: 3.2, guard: 0.2, weak: 0.35 },
    color: 0x8a8070, glow: 0xffc86b,
    blurb: 'Summoned mountain heart. Slow, tough, and hits very hard.',
  },
  veil_mimic: {
    name: 'Veil Mimic', side: 'dusk', role: 'mimic', flies: true, move: 4, hp: 74,
    combat: { speed: 7.0, radius: 0.85, attack: 'bolt', damage: 9, cooldown: 0.5, range: 24, projSpeed: 22, projRadius: 0.3 },
    color: 0x6a4a8a, glow: 0xb8a0ff,
    blurb: 'Shape-shifter. In the arena it copies its enemy.',
  },
};

export const LEADER = { dawn: 'sun_regent', dusk: 'void_sovereign' };
export const SPIRITS = ['dawn_spirit', 'dusk_spirit', 'stone_spirit', 'frost_spirit'];

export const SPELLS = {
  blink:     { name: 'Blink',     desc: 'Move one of your pieces to any empty square.' },
  mend:      { name: 'Mend',      desc: 'Restore one of your pieces to full health.' },
  bind:      { name: 'Bind',      desc: 'An enemy piece cannot move until the tide favours its side.' },
  tideturn:  { name: 'Tide Turn', desc: 'Shift the tide by half a cycle. Light becomes dark.' },
  transpose: { name: 'Transpose', desc: 'Two pieces (not leaders) exchange squares.' },
  rekindle:  { name: 'Rekindle',  desc: 'Bring back a fallen piece next to your leader.' },
  spirit:    { name: 'Spirit',    desc: 'Summon a random spirit to fight one enemy piece.' },
};
export const SPELL_IDS = Object.keys(SPELLS);

/** Spell text for one game: a rule of the game preset is added (Quick Skirmish: no spirit on a leader). */
export function spellDesc(id, game) {
  const d = SPELLS[id] ? SPELLS[id].desc : '';
  if (id === 'spirit' && game && game.rules && game.rules.leaderKill) return d + ' In Quick Skirmish, a spirit cannot attack a leader.';
  return d;
}
