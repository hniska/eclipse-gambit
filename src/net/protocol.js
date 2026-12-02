// Eclipse Gambit network protocol (version 2).
// v2: combatSnapshot.q.ev carries the combat events since the last snapshot (hit, dodge, dash, ...),
//     and each fighter array has counterT at index 17. A v1 snapshot still decodes (no events).
// Pure functions. No DOM, no dependencies.
//
// Wire format: one JSON text per message. Every message has a `type` key.
// The key `_relay` is reserved for the relay server and is never used here.
// The key `_hb` is reserved for the transport heartbeat.
//
// Message types (object form used in code):
//   hello          { version, name? }
//   start          { seed, hostSide, level?, resume? }
//   action         { seq, action }              action = {kind:'move'|'spell'|'resolve', ...}
//   stateHash      { seq, hash, resync? }
//   fullState      { seq, state }
//   combatStart    { seq, setup, seed }
//   combatInput    { t, input }                 input = {moveX,moveY,aimX,aimY,fire,dash}
//   combatSnapshot { t, q }                     q = quantized snapshot, see quantizeSnapshot (q.ev = events)
//   combatEnd      { seq, result }              result = {attackerHp, defenderHp}
//   rematch        {}
//   ping / pong    { t }
//   bye            {}

export const PROTOCOL_VERSION = 2;
export const MAX_MESSAGE_BYTES = 16 * 1024; // relay limit
export const TYPES = [
  'hello', 'start', 'action', 'stateHash', 'fullState', 'combatStart',
  'combatInput', 'combatSnapshot', 'combatEnd', 'rematch', 'ping', 'pong', 'bye',
];

export class ProtocolError extends Error {}

const isInt = (v) => Number.isInteger(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const SIDES = ['dawn', 'dusk'];

// ---------- hash ----------

// Canonical JSON: object keys sorted, undefined dropped, non-finite numbers -> null.
export function canonicalJson(v) {
  if (v === null || v === undefined) return 'null';
  const t = typeof v;
  if (t === 'number') return Number.isFinite(v) ? JSON.stringify(v) : 'null';
  if (t === 'string' || t === 'boolean') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  if (t === 'object') {
    const keys = Object.keys(v).filter((k) => v[k] !== undefined && typeof v[k] !== 'function').sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(v[k])).join(',') + '}';
  }
  return 'null';
}

// FNV-1a, 32 bit, over UTF-16 code units. Returns 8 hex characters.
export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

// Hash of any JSON value. Key order does not matter.
export function hashJson(v) {
  return fnv1a(canonicalJson(v));
}

// ---------- validation ----------

const checks = {
  hello: (m) => isInt(m.version) && (m.name === undefined || (typeof m.name === 'string' && m.name.length <= 40)),
  start: (m) => isInt(m.seed) && SIDES.includes(m.hostSide)
    && (m.level === undefined || typeof m.level === 'string')
    && (m.resume === undefined || typeof m.resume === 'boolean'),
  action: (m) => isInt(m.seq) && m.seq >= 0 && isObj(m.action) && ['move', 'spell', 'resolve'].includes(m.action.kind),
  stateHash: (m) => isInt(m.seq) && typeof m.hash === 'string' && m.hash.length <= 16
    && (m.resync === undefined || typeof m.resync === 'boolean'),
  fullState: (m) => isInt(m.seq) && isObj(m.state),
  combatStart: (m) => isInt(m.seq) && isObj(m.setup) && isInt(m.seed),
  combatInput: (m) => isNum(m.t) && isObj(m.input) && ['moveX', 'moveY', 'aimX', 'aimY'].every((k) => isNum(m.input[k]))
    && (m.input.dash === undefined || typeof m.input.dash === 'boolean'),
  combatSnapshot: (m) => isNum(m.t) && isObj(m.q) && Array.isArray(m.q.f) && m.q.f.length === 2,
  combatEnd: (m) => isInt(m.seq) && isObj(m.result) && isNum(m.result.attackerHp) && isNum(m.result.defenderHp),
  rematch: () => true,
  ping: (m) => isNum(m.t),
  pong: (m) => isNum(m.t),
  bye: () => true,
};

// Returns null when the message is valid, else an error string.
export function validate(msg) {
  if (!isObj(msg)) return 'message is not an object';
  if (!TYPES.includes(msg.type)) return 'unknown type';
  return checks[msg.type](msg) ? null : `invalid ${msg.type} message`;
}

// ---------- input compaction ----------
// Axes are sent as integers -100..100. fire and dash are 0/1.
// Wire array: [moveX, moveY, aimX, aimY, fire, dash]. A 5-element array (no dash) is also accepted.
const q100 = (v) => Math.max(-100, Math.min(100, Math.round(v * 100)));

export function packInput(input) {
  return [q100(input.moveX), q100(input.moveY), q100(input.aimX), q100(input.aimY), input.fire ? 1 : 0, input.dash ? 1 : 0];
}
export function unpackInput(a) {
  return { moveX: a[0] / 100, moveY: a[1] / 100, aimX: a[2] / 100, aimY: a[3] / 100, fire: !!a[4], dash: !!a[5] };
}

// ---------- encode / decode ----------

export function makeHello(name) {
  const m = { type: 'hello', version: PROTOCOL_VERSION };
  if (name) m.name = String(name).slice(0, 40);
  return m;
}

// Message object -> JSON string. Throws ProtocolError for bad or too big messages.
export function encode(msg) {
  const err = validate(msg);
  if (err) throw new ProtocolError(err);
  let wire = msg;
  if (msg.type === 'combatInput') wire = { type: 'combatInput', t: Math.round(msg.t), i: packInput(msg.input) };
  const s = JSON.stringify(wire);
  if (s.length > MAX_MESSAGE_BYTES) throw new ProtocolError('message too big (' + s.length + ' bytes)');
  return s;
}

// JSON string -> message object. Throws ProtocolError on bad input.
export function decode(text) {
  if (typeof text !== 'string') throw new ProtocolError('message is not text');
  let obj;
  try { obj = JSON.parse(text); } catch { throw new ProtocolError('bad json'); }
  if (isObj(obj) && obj.type === 'combatInput' && Array.isArray(obj.i) && (obj.i.length === 5 || obj.i.length === 6) && obj.i.every(isNum)) {
    obj = { type: 'combatInput', t: obj.t, input: unpackInput(obj.i) };
  }
  const err = validate(obj);
  if (err) throw new ProtocolError(err);
  return obj;
}

// Same as decode but returns null instead of throwing.
export function tryDecode(text) {
  try { return decode(text); } catch { return null; }
}

// ---------- snapshot quantization ----------
// Positions, sizes and times: 1/100 unit (max error 0.005).
// Angles: 1/1000 rad (max error 0.0005). Luminance: 1/1000.
// Arrays are used instead of objects to keep messages small (~1 KB).

const SIDE_CODE = { dawn: 1, dusk: 2, draw: 3 };
const SIDE_NAME = [null, 'dawn', 'dusk', 'draw'];
const PHASE_CODE = { charge: 0, active: 1 };
const PHASE_NAME = ['charge', 'active'];
const r2 = (v) => Math.round(v * 100);
const r3 = (v) => Math.round(v * 1000);
const code = (s) => SIDE_CODE[s] || 0;

export const QUANT = { pos: 0.005, angle: 0.0005, lum: 0.0005 };

// events (optional): [{ e: CombatEvent, time: host combat time of the event }]
export function quantizeSnapshot(c, events) {
  const fq = (f) => {
    const st = {};
    if (f.status) for (const k of Object.keys(f.status)) if (f.status[k]) st[k] = r2(f.status[k]);
    return [
      f.type, r2(f.x), r2(f.y), r3(f.facing), r2(f.hp), r2(f.hpMax), r2(f.cooldown), r2(f.cooldownMax),
      r2(f.attacking), r2(f.hurt), f.moving ? 1 : 0, r2(f.speed), r2(f.r), st,
      r2(f.dashT || 0), r2(f.dashCd || 0), r2(f.dashCdMax || 0), r2(f.counterT || 0),
    ];
  };
  const q = {
    tm: r2(c.time), o: c.over ? 1 : 0, w: code(c.winner), l: r3(c.luminance || 0), as: code(c.attackerSide),
    a: [c.arena ? c.arena.w : 36, c.arena ? c.arena.h : 22],
    f: [fq(c.fighters.dawn), fq(c.fighters.dusk)],
    p: (c.projectiles || []).map((p) => [p.id, p.kind, code(p.side), r2(p.x), r2(p.y), r2(p.vx), r2(p.vy), r2(p.r), r2(p.life)]),
    h: (c.hazards || []).map((h) => [h.id, h.kind, code(h.side), r2(h.x), r2(h.y), r3(h.angle || 0), r2(h.length || 0),
      r2(h.width || 0), r2(h.radius || 0), r2(h.t || 0), r2(h.duration || 0), PHASE_CODE[h.phase] || 0]),
    pl: (c.pillars || []).map((p) => [p.id, r2(p.x), r2(p.y), r2(p.r), r2(p.height), p.solid ? 1 : 0]),
  };
  if (events && events.length) q.ev = packEvents(events, c.time);
  return q;
}

export function dequantizeSnapshot(q) {
  const fd = (a, side) => {
    const status = {};
    for (const k of Object.keys(a[13] || {})) status[k] = a[13][k] / 100;
    return {
      side, type: a[0], x: a[1] / 100, y: a[2] / 100, facing: a[3] / 1000, hp: a[4] / 100, hpMax: a[5] / 100,
      cooldown: a[6] / 100, cooldownMax: a[7] / 100, attacking: a[8] / 100, hurt: a[9] / 100, moving: !!a[10],
      speed: a[11] / 100, r: a[12] / 100, status,
      dashT: (a[14] || 0) / 100, dashCd: (a[15] || 0) / 100, dashCdMax: (a[16] || 0) / 100,
      counterT: (a[17] || 0) / 100,
    };
  };
  return {
    time: q.tm / 100, over: !!q.o, winner: SIDE_NAME[q.w] || null, luminance: q.l / 1000,
    attackerSide: SIDE_NAME[q.as] || null, arena: { w: q.a[0], h: q.a[1] },
    fighters: { dawn: fd(q.f[0], 'dawn'), dusk: fd(q.f[1], 'dusk') },
    projectiles: q.p.map((a) => ({ id: a[0], kind: a[1], side: SIDE_NAME[a[2]], x: a[3] / 100, y: a[4] / 100,
      vx: a[5] / 100, vy: a[6] / 100, r: a[7] / 100, life: a[8] / 100 })),
    hazards: q.h.map((a) => ({ id: a[0], kind: a[1], side: SIDE_NAME[a[2]], x: a[3] / 100, y: a[4] / 100,
      angle: a[5] / 1000, length: a[6] / 100, width: a[7] / 100, radius: a[8] / 100, t: a[9] / 100,
      duration: a[10] / 100, phase: PHASE_NAME[a[11]] || 'charge' })),
    pillars: q.pl.map((a) => ({ id: a[0], x: a[1] / 100, y: a[2] / 100, r: a[3] / 100, height: a[4] / 100, solid: !!a[5] })),
    events: Array.isArray(q.ev) ? unpackEvents(q.ev, q.tm / 100) : [],
  };
}

// ---------- combat events (v2) ----------
// Only the events that the arena view and the audio use. One array per event:
//   [type, ago, side, x, y, angle, damage, kind, flags, target, id, duration]
//   ago = snapshot time - event time (1/100 s). flags: 1 crit, 2 kill, 4 bounce. Trailing zeros are cut.
// At most EVENT_CAP events per snapshot; fire / charge (frequent, cosmetic) are dropped first.
export const EVENT_TYPES = ['hit', 'block', 'death', 'fire', 'charge', 'dash', 'dodge', 'pillarUp', 'pillarDown'];
export const EVENT_KINDS = ['melee', 'bolt', 'spread', 'beam', 'nova', 'orb', 'cone', 'wave'];
export const EVENT_CAP = 32;
const EVENT_RANK = { death: 0, hit: 1, dodge: 1, dash: 1, pillarUp: 2, pillarDown: 2, block: 3, charge: 4, fire: 5 };

export function packEvents(list, nowTime) {
  let items = list.filter((it) => it && it.e && EVENT_TYPES.includes(it.e.type));
  if (items.length > EVENT_CAP) {
    const keep = items.map((it, i) => ({ it, i })).sort((a, b) => (EVENT_RANK[a.it.e.type] - EVENT_RANK[b.it.e.type]) || (b.i - a.i)).slice(0, EVENT_CAP);
    items = keep.sort((a, b) => a.i - b.i).map((k) => k.it);
  }
  return items.map(({ e, time }) => {
    const a = [
      EVENT_TYPES.indexOf(e.type), Math.max(0, r2((nowTime || 0) - (time ?? nowTime ?? 0))), code(e.side),
      isNum(e.x) ? r2(e.x) : 0, isNum(e.y) ? r2(e.y) : 0, isNum(e.angle) ? r3(e.angle) : 0, isNum(e.damage) ? r2(e.damage) : 0,
      EVENT_KINDS.indexOf(e.kind) + 1, (e.crit ? 1 : 0) | (e.kill ? 2 : 0) | (e.bounce ? 4 : 0), code(e.target),
      isInt(e.id) ? e.id : 0, isNum(e.duration) ? r2(e.duration) : 0,
    ];
    while (a.length > 5 && a[a.length - 1] === 0) a.pop();
    return a;
  });
}

export function unpackEvents(arr, snapTime) {
  const out = [];
  for (const a of arr || []) {
    if (!Array.isArray(a) || !EVENT_TYPES[a[0]]) continue;
    const g = (i) => (isNum(a[i]) ? a[i] : 0);
    const e = { type: EVENT_TYPES[a[0]], time: snapTime - g(1) / 100, x: g(3) / 100, y: g(4) / 100 };
    const side = SIDE_NAME[g(2)]; if (side) e.side = side;
    if (a.length > 5) e.angle = g(5) / 1000;
    if (g(6)) e.damage = g(6) / 100;
    if (g(7)) e.kind = EVENT_KINDS[g(7) - 1];
    const fl = g(8); if (fl & 1) e.crit = true; if (fl & 2) e.kill = true; if (fl & 4) e.bounce = true;
    const tg = SIDE_NAME[g(9)]; if (tg) e.target = tg;
    if (g(10) || e.type === 'pillarUp' || e.type === 'pillarDown') e.id = g(10);
    if (g(11)) e.duration = g(11) / 100;
    out.push(e);
  }
  return out;
}

// Build a combatSnapshot message from a CombatState.
export function makeSnapshotMessage(c, events) {
  return { type: 'combatSnapshot', t: c.time, q: quantizeSnapshot(c, events) };
}
