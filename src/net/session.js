// Session layer: room codes, invite links, handshake, board lockstep with
// hash check + resync, and combat message helpers. No DOM access at import time.
import {
  PROTOCOL_VERSION, encode, tryDecode, makeHello, makeSnapshotMessage, dequantizeSnapshot, hashJson,
} from './protocol.js';

// ---------- room codes and invite links ----------

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32

export function generateRoomCode(length = 8) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let s = '';
  for (let i = 0; i < length; i++) s += ALPHABET[bytes[i] & 31];
  return s;
}

// Crockford rules: ignore case and hyphens; I,L -> 1; O -> 0. Returns '' if invalid.
export function normalizeCode(text) {
  const s = String(text || '').toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  return /^[0-9A-HJKMNP-TV-Z]{6,16}$/.test(s) ? s : '';
}

// Page URL (without hash) + '#join=CODE'. `base` defaults to location.href.
export function inviteUrl(code, base) {
  const href = base ?? (globalThis.location ? globalThis.location.href : '');
  return href.split('#')[0] + '#join=' + code;
}

// '#join=CODE' -> 'CODE', else null. Pass location.hash.
export function parseInvite(hash) {
  const m = String(hash || '').match(/^#?(?:join|vs)=([^&]+)/i);
  if (!m) return null;
  return normalizeCode(decodeURIComponent(m[1])) || null;
}

// ---------- snapshot buffer (guest side) ----------

const lerp = (a, b, t) => a + (b - a) * t;
function lerpAngle(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  else if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function lerpFighter(a, b, t) {
  const o = { ...(t < 0.5 ? a : b) };
  for (const k of ['x', 'y', 'hp', 'cooldown', 'attacking', 'hurt', 'dashT', 'dashCd']) if (k in a && k in b) o[k] = lerp(a[k], b[k], t);
  o.facing = lerpAngle(a.facing, b.facing, t);
  return o;
}

// Keeps recent host snapshots and returns interpolated states.
// Times: snapshot.time is host combat time in seconds. arrivalMs and sample(nowMs)
// use the local clock (ms). The buffer learns the clock offset itself.
export function createSnapshotBuffer({ delayMs = 100, max = 60 } = {}) {
  let list = [];
  let offset = null; // local arrival time minus host time (ms), low-latency estimate
  let events = [];   // combat events (v2) waiting until the shown time reaches them

  return {
    push(snap, arrivalMs) {
      const hostMs = snap.time * 1000;
      const d = arrivalMs - hostMs;
      if (offset === null || d < offset) offset = d;
      else offset += (d - offset) * 0.02; // slow drift up
      if (list.length && snap.time <= list[list.length - 1].time) {
        if (snap.time < list[0].time) list = []; // host restarted a new combat
        else return; // old or duplicate
      }
      list.push(snap);
      if (list.length > max) list.shift();
      if (snap.events && snap.events.length) {
        for (const e of snap.events) events.push(e);
        if (events.length > 256) events = events.slice(-256);
      }
    },
    clear() { list = []; offset = null; events = []; },
    // Events whose host time is now shown (same delay as sample), each one once, oldest first.
    takeEvents(nowMs) {
      if (!events.length || offset === null) return [];
      const rt = (nowMs - offset - delayMs) / 1000;
      const out = [], keep = [];
      for (const e of events) (e.time <= rt ? out : keep).push(e);
      events = keep;
      return out.sort((a, b) => a.time - b.time);
    },
    get size() { return list.length; },
    latest() { return list.length ? list[list.length - 1] : null; },
    // Interpolated CombatState-like object for local time nowMs, or null.
    sample(nowMs) {
      if (!list.length) return null;
      const rt = (nowMs - offset - delayMs) / 1000; // host time to show
      if (rt <= list[0].time) return list[0];
      const last = list[list.length - 1];
      if (rt >= last.time) return last;
      let i = list.length - 2;
      while (i > 0 && list[i].time > rt) i--;
      const a = list[i]; const b = list[i + 1];
      const t = (rt - a.time) / (b.time - a.time || 1);
      const near = t < 0.5 ? a : b;
      const bProj = new Map(b.projectiles.map((p) => [p.id, p]));
      const aProj = new Map(a.projectiles.map((p) => [p.id, p]));
      const projectiles = [];
      for (const pb of b.projectiles) {
        const pa = aProj.get(pb.id);
        if (pa) projectiles.push({ ...pb, x: lerp(pa.x, pb.x, t), y: lerp(pa.y, pb.y, t), life: lerp(pa.life, pb.life, t) });
        else projectiles.push({ ...pb, x: pb.x - pb.vx * (b.time - rt), y: pb.y - pb.vy * (b.time - rt) }); // appeared
      }
      if (t < 0.5) { // disappeared: keep a short time, flying on
        for (const pa of a.projectiles) {
          if (!bProj.has(pa.id)) projectiles.push({ ...pa, x: pa.x + pa.vx * (rt - a.time), y: pa.y + pa.vy * (rt - a.time) });
        }
      }
      const aHaz = new Map(a.hazards.map((h) => [h.id, h]));
      const hazards = near.hazards.map((h) => {
        const o = aHaz.get(h.id);
        const p = b.hazards.find((x) => x.id === h.id);
        return o && p ? { ...h, t: lerp(o.t, p.t, t), x: lerp(o.x, p.x, t), y: lerp(o.y, p.y, t), angle: lerpAngle(o.angle, p.angle, t) } : h;
      });
      return {
        ...near,
        time: rt,
        fighters: {
          dawn: lerpFighter(a.fighters.dawn, b.fighters.dawn, t),
          dusk: lerpFighter(a.fighters.dusk, b.fighters.dusk, t),
        },
        projectiles, hazards,
        luminance: lerp(a.luminance, b.luminance, t),
      };
    },
  };
}

// ---------- session ----------

const nowMs = () => (globalThis.performance ? globalThis.performance.now() : Date.now());

// Options:
//   transport            from createRelayTransport / createLoopbackPair
//   role                 'host' | 'guest'
//   name                 shown to the other player
//   getState()           returns the board GameState (JSON). Needed for hash + resync.
//   setState(state)      guest: replace the local state with a full state from the host
//   hashState(state)     default: hashJson of the state without its `log` key
//   snapshotHz (20), inputHz (30), resyncCooldownMs (400)
//
// Events (use session.on(name, cb)):
//   status  (s)           transport status
//   ready   ({peerName})  handshake done
//   error   ({code,message})  code 'version' when versions differ
//   start   ({seed,hostSide,level,resume})          guest receives
//   action  ({seq, action})       remote board action. Apply it to your state
//                                  synchronously inside the handler.
//   resync  ({seq})        full state was received and set via setState
//   desync  ({seq})        a hash mismatch or gap was found
//   combatStart ({seq,setup,seed})   guest receives
//   snapshot (snap)        guest receives (dequantized CombatState-like; snap.events = combat events, v2).
//                          To render: arenaView.update(dt, snapshots.sample(now), snapshots.takeEvents(now)),
//                          so hits, DODGE pops and sounds play when the delayed view reaches them.
//   input   ({t,input})    host receives
//   combatEnd ({seq,result})   guest receives. Apply resolveCombat synchronously.
//   rematch, bye, rtt (ms)
export function createNetSession(opts) {
  const {
    transport, role, name, getState = null, setState = null,
    hashState = (s) => { const { log, ...rest } = s; return hashJson(rest); },
    snapshotHz = 20, inputHz = 30, resyncCooldownMs = 400, now = nowMs,
  } = opts;
  const isHost = role === 'host';
  const handlers = {};
  const on = (ev, cb) => { (handlers[ev] ||= new Set()).add(cb); return () => handlers[ev].delete(cb); };
  const emit = (ev, data) => { for (const cb of [...(handlers[ev] || [])]) { try { cb(data); } catch (e) { console.error(e); } } };

  let seq = 0; // number of board steps applied (actions + combat results)
  const hashes = new Map(); // seq -> hash recorded locally
  let helloSent = false;
  let ready = false;
  let peerName = '';
  let startInfo = null; // host: what was sent
  let lastResync = -1e9;
  let lastSnapshotAt = -1e9;
  let lastInputAt = -1e9;
  let dashLatch = false;
  let pendingEvents = []; // host: combat events since the last snapshot ({e, time})
  const snapshots = createSnapshotBuffer();
  let pendingPing = 0;

  const send = (msg) => transport.send(encode(msg));
  const stateHash = () => (getState ? hashState(getState()) : null);
  const record = () => {
    const h = stateHash();
    if (h !== null) { hashes.set(seq, h); if (hashes.size > 64) hashes.delete(hashes.keys().next().value); }
    return h;
  };

  function sendHello() { helloSent = true; send(makeHello(name)); }

  function sendFullState() {
    if (!getState) return;
    let state = getState();
    let msg = { type: 'fullState', seq, state };
    try { encode(msg); } catch {
      state = { ...state, log: (state.log || []).slice(-6) }; // keep the message small
      msg = { type: 'fullState', seq, state };
    }
    send(msg);
  }

  function requestResync(why) {
    const t = now();
    if (t - lastResync < resyncCooldownMs) return;
    lastResync = t;
    emit('desync', { seq, why });
    if (isHost) sendFullState();
    else send({ type: 'stateHash', seq, hash: stateHash() ?? '', resync: true });
  }

  function afterStep() {
    const h = record();
    if (h !== null) send({ type: 'stateHash', seq, hash: h });
  }

  transport.onStatus((s) => {
    if (s === 'peer-joined') { helloSent = false; ready = false; sendHello(); }
    else if (s === 'peer-left') { ready = false; helloSent = false; }
    emit('status', s);
  });

  transport.onMessage((text) => {
    const m = tryDecode(text);
    if (!m) return;
    switch (m.type) {
      case 'hello':
        if (m.version !== PROTOCOL_VERSION) {
          emit('error', { code: 'version', message: `peer uses protocol ${m.version}, we use ${PROTOCOL_VERSION}` });
          try { send({ type: 'bye' }); } catch {}
          return;
        }
        peerName = m.name || '';
        if (!helloSent) sendHello();
        if (!ready) {
          ready = true;
          emit('ready', { peerName });
          if (isHost && startInfo) { // peer came back: restart with the current state
            send({ type: 'start', ...startInfo, resume: true });
            sendFullState();
          }
        }
        break;
      case 'start':
        if (!isHost) emit('start', { seed: m.seed, hostSide: m.hostSide, level: m.level, resume: !!m.resume });
        break;
      case 'action': {
        if (m.seq <= seq) break; // duplicate
        if (m.seq !== seq + 1) { requestResync('gap'); break; }
        seq = m.seq;
        emit('action', { seq: m.seq, action: m.action });
        afterStep();
        break;
      }
      case 'combatEnd': {
        if (m.seq <= seq) break;
        if (m.seq !== seq + 1) { requestResync('gap'); break; }
        seq = m.seq;
        emit('combatEnd', { seq: m.seq, result: m.result });
        afterStep();
        break;
      }
      case 'stateHash': {
        if (m.resync) { if (isHost) { lastResync = now(); sendFullState(); } break; }
        const mine = hashes.get(m.seq);
        if (mine === undefined || m.hash === '') break;
        if (mine !== m.hash) requestResync('hash');
        break;
      }
      case 'fullState':
        if (isHost) break;
        seq = m.seq;
        hashes.clear();
        if (setState) setState(m.state);
        record();
        emit('resync', { seq });
        break;
      case 'combatStart':
        if (isHost) break;
        if (m.seq !== seq) requestResync('combat-seq');
        snapshots.clear();
        emit('combatStart', { seq: m.seq, setup: m.setup, seed: m.seed });
        break;
      case 'combatInput':
        if (isHost) emit('input', { t: m.t, input: m.input });
        break;
      case 'combatSnapshot':
        if (!isHost) {
          let snap;
          try { snap = dequantizeSnapshot(m.q); } catch { break; }
          snapshots.push(snap, now());
          emit('snapshot', snap);
        }
        break;
      case 'rematch': emit('rematch', {}); break;
      case 'ping': send({ type: 'pong', t: m.t }); break;
      case 'pong': pendingPing = 0; emit('rtt', Math.round(now() - m.t)); break;
      case 'bye': emit('bye', {}); break;
    }
  });

  return {
    on, get role() { return role; }, get seq() { return seq; }, get ready() { return ready; },
    get peerName() { return peerName; }, get rtt() { return transport.rtt; },
    get snapshots() { return snapshots; }, transport,
    connect() { return transport.connect(); },
    // Host: start the game for both. Call once; it is repeated automatically if the guest reconnects.
    startGame({ seed, hostSide, level }) {
      startInfo = { seed, hostSide, ...(level ? { level } : {}) };
      seq = 0; hashes.clear(); record();
      send({ type: 'start', ...startInfo });
    },
    // Call AFTER you applied the action to your own state.
    sendAction(action) {
      seq += 1;
      record();
      send({ type: 'action', seq, action });
    },
    onRemoteAction(cb) { return on('action', cb); },
    // Host: combat begins. Both sides have pendingCombat set.
    sendCombatStart(setup, seed) { snapshots.clear(); pendingEvents = []; send({ type: 'combatStart', seq, setup, seed }); },
    // Host: call every frame with the events of this frame; returns true when a snapshot was sent.
    // force=true for the last one. Events wait for the next sent snapshot (the guest shows them in time).
    sendSnapshot(c, force = false, events = null) {
      if (events) for (const e of events) pendingEvents.push({ e, time: c.time });
      if (pendingEvents.length > 512) pendingEvents = pendingEvents.slice(-512);
      const t = now();
      if (!force && !c.over && t - lastSnapshotAt < 1000 / snapshotHz) return false;
      lastSnapshotAt = t;
      const evs = pendingEvents; pendingEvents = [];
      send(makeSnapshotMessage(c, evs));
      return true;
    },
    onRemoteInput(cb) { return on('input', cb); },
    // Guest: call every frame; returns true when sent.
    // A dash press between two sends is kept and sent with the next message,
    // so a short tap is not lost by the throttle.
    sendInput(input) {
      const t = now();
      if (input.dash) dashLatch = true;
      if (t - lastInputAt < 1000 / inputHz) return false;
      lastInputAt = t;
      const dash = !!input.dash || dashLatch;
      dashLatch = false;
      send({ type: 'combatInput', t: Math.round(t), input: { ...input, dash } });
      return true;
    },
    onSnapshot(cb) { return on('snapshot', cb); },
    // Host: combat is over. Call after you applied resolveCombat to your own state.
    sendCombatEnd(result) {
      seq += 1;
      record();
      send({ type: 'combatEnd', seq, result });
    },
    sendRematch() { send({ type: 'rematch' }); },
    ping() { pendingPing = now(); send({ type: 'ping', t: pendingPing }); },
    close() { try { send({ type: 'bye' }); } catch {} transport.close(); },
  };
}
