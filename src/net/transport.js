// Transports carry text messages between two devices.
// Interface (same for relay and loopback):
//   connect(): Promise<void>      resolves at first 'open'
//   send(text | object)           objects are JSON.stringified; queued while offline
//   onMessage(cb(text))           returns an unsubscribe function
//   onStatus(cb(status))          'connecting'|'open'|'peer-joined'|'peer-left'|'reconnecting'|'closed'
//   close()
//   rtt                           round trip to the other device in ms (0 = unknown)
//   peerPresent                   true when the other seat is connected
//
// The key `_hb` is reserved for transport heartbeats. They never reach onMessage.

const FINAL_CLOSE_CODES = new Set([4001, 4003, 4008, 4009, 4010]);

function emitter() {
  const subs = new Set();
  return {
    add(cb) { subs.add(cb); return () => subs.delete(cb); },
    emit(...a) { for (const cb of [...subs]) { try { cb(...a); } catch (e) { console.error(e); } } },
  };
}

export function createRelayTransport({
  url, code, seat, WebSocketImpl, heartbeatMs = 4000, deadMs = 15000, maxRetries = 12, maxOutbox = 300,
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout,
}) {
  const WS = WebSocketImpl || globalThis.WebSocket;
  const msgs = emitter();
  const stats = emitter();
  const base = url.replace(/\/+$/, '');
  const target = `${base}/room/${encodeURIComponent(code)}/${seat}`;
  let ws = null;
  let opened = false;
  let everOpened = false;
  let finalClose = false;
  let retries = 0;
  let retryTimer = null;
  let hbTimer = null;
  let lastRx = 0;
  let rtt = 0;
  let peerPresent = false;
  let outbox = [];
  let connectResolve = null;
  let connectReject = null;

  const status = (s) => stats.emit(s);

  function stopHeartbeat() { if (hbTimer) clearTimeoutImpl(hbTimer); hbTimer = null; }
  function heartbeat() {
    hbTimer = setTimeoutImpl(() => {
      if (!opened) return;
      if (peerPresent && Date.now() - lastRx > deadMs) { try { ws.close(); } catch {} return; } // dead link
      try { ws.send(JSON.stringify({ _hb: 1, t: Date.now() })); } catch {}
      heartbeat();
    }, heartbeatMs);
  }

  function scheduleReconnect() {
    if (finalClose) return;
    if (retries >= maxRetries) { giveUp(); return; }
    const delay = Math.min(8000, 400 * 2 ** retries) * (0.7 + Math.random() * 0.6);
    retries++;
    status('reconnecting');
    retryTimer = setTimeoutImpl(open, delay);
  }

  function giveUp() {
    finalClose = true;
    stopHeartbeat();
    status('closed');
    if (connectReject) { connectReject(new Error('relay connection failed')); connectResolve = connectReject = null; }
  }

  function open() {
    retryTimer = null;
    if (finalClose) return;
    status('connecting');
    let sock;
    try { sock = new WS(target); } catch (e) { scheduleReconnect(); return; }
    ws = sock;
    sock.onopen = () => {
      if (ws !== sock) return;
      opened = everOpened = true;
      retries = 0;
      lastRx = Date.now();
      status('open');
      const q = outbox; outbox = [];
      for (const m of q) { try { sock.send(m); } catch {} }
      stopHeartbeat(); heartbeat();
      if (connectResolve) { connectResolve(); connectResolve = connectReject = null; }
    };
    sock.onmessage = (ev) => {
      if (ws !== sock || typeof ev.data !== 'string') return;
      lastRx = Date.now();
      const d = ev.data;
      if (d.startsWith('{"_relay"')) {
        let c; try { c = JSON.parse(d)._relay; } catch { return; }
        if (c === 'peer-joined') { peerPresent = true; status('peer-joined'); }
        else if (c === 'peer-left') { peerPresent = false; rtt = 0; status('peer-left'); }
        return;
      }
      if (d.startsWith('{"_hb"')) {
        let h; try { h = JSON.parse(d); } catch { return; }
        if (h._hb === 1) { try { sock.send(JSON.stringify({ _hb: 2, t: h.t })); } catch {} }
        else if (h._hb === 2) { const r = Date.now() - h.t; rtt = rtt ? rtt * 0.7 + r * 0.3 : r; }
        return;
      }
      msgs.emit(d);
    };
    sock.onclose = (ev) => {
      if (ws !== sock) return;
      const wasOpen = opened;
      opened = false; peerPresent = false;
      stopHeartbeat();
      if (FINAL_CLOSE_CODES.has(ev.code)) { giveUp(); return; }
      if (wasOpen) status('peer-left');
      scheduleReconnect();
    };
    sock.onerror = () => {}; // onclose follows
  }

  return {
    connect() {
      return new Promise((resolve, reject) => {
        connectResolve = resolve; connectReject = reject;
        open();
      });
    },
    send(msg) {
      const text = typeof msg === 'string' ? msg : JSON.stringify(msg);
      if (opened) { try { ws.send(text); return; } catch {} }
      if (outbox.length < maxOutbox) outbox.push(text);
    },
    onMessage: msgs.add,
    onStatus: stats.add,
    close() {
      finalClose = true;
      stopHeartbeat();
      if (retryTimer) clearTimeoutImpl(retryTimer);
      const s = ws; ws = null; opened = false;
      if (s) { try { s.close(1000, 'bye'); } catch {} }
      status('closed');
    },
    get rtt() { return Math.round(rtt); },
    get peerPresent() { return peerPresent; },
    get everOpened() { return everOpened; },
  };
}

// Two in-memory transports wired together. Order is kept. Options:
//   latency (ms), jitter (ms, added randomly 0..jitter), loss (0..1), rng
// Use for tests and local dev. Loss drops messages in both directions.
export function createLoopbackPair({ latency = 0, jitter = 0, loss = 0, rng = Math.random } = {}) {
  const make = () => {
    const t = { msgs: emitter(), stats: emitter(), peer: null, closed: false, lastDue: 0, queue: [], present: false };
    return t;
  };
  const A = make(); const B = make();
  A.peer = B; B.peer = A;

  function wrap(me) {
    return {
      connect() {
        queueMicrotask(() => {
          me.stats.emit('open');
          if (!me.present && !me.peer.closed && me.peer.opened) {
            me.present = me.peer.present = true;
            me.stats.emit('peer-joined');
            me.peer.stats.emit('peer-joined');
          }
        });
        me.opened = true;
        return Promise.resolve();
      },
      send(msg) {
        if (me.closed) return;
        const text = typeof msg === 'string' ? msg : JSON.stringify(msg);
        if (loss > 0 && rng() < loss) return;
        const peer = me.peer;
        const delay = latency + (jitter ? rng() * jitter : 0);
        const due = Math.max(Date.now() + delay, me.lastDue); // keep order
        me.lastDue = due;
        const deliver = () => { if (!peer.closed) peer.msgs.emit(text); };
        if (due - Date.now() <= 0) queueMicrotask(deliver);
        else setTimeout(deliver, due - Date.now());
      },
      onMessage: me.msgs.add,
      onStatus: me.stats.add,
      // Test helper: both sides see 'peer-left' then 'peer-joined' (like a page reload).
      simulatePeerRestart() {
        for (const x of [me, me.peer]) x.stats.emit('peer-left');
        for (const x of [me, me.peer]) x.stats.emit('peer-joined');
      },
      close() {
        if (me.closed) return;
        me.closed = true;
        me.stats.emit('closed');
        if (me.peer.present) { me.peer.present = false; me.peer.stats.emit('peer-left'); }
      },
      get rtt() { return Math.round(latency * 2 + jitter); },
      get peerPresent() { return me.present && !me.closed; },
    };
  }
  return [wrap(A), wrap(B)];
}
