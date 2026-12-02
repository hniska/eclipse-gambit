// Eclipse Gambit relay: Cloudflare Worker + Durable Object.
//
// URL:  wss://<worker>/room/<CODE>/<seat>     seat = "host" | "guest"
//       GET /health  ->  "ok"
//
// The relay never reads game messages. It forwards each message from one
// seat to the other seat in the same room.
//
// RESERVED KEY: `_relay`. Messages that the relay creates itself are JSON
// objects with a `_relay` key:
//   {"_relay":"peer-joined"}   the other seat is connected (also sent to a
//                              new socket when the other seat is already there)
//   {"_relay":"peer-left"}     the other seat disconnected
// Clients must not send messages that start with {"_relay". The relay drops them.
//
// Close codes:
//   4001 replaced by a newer socket on the same seat
//   4003 origin not allowed (HTTP 403 before the upgrade is used normally)
//   4008 rate limit exceeded
//   4009 message too big
//   4010 room reached maximum age

import { MAX_MESSAGE_BYTES, RATE_BURST, RATE_PER_SEC, MAX_AGE_MS, SEATS, validCode, originAllowed } from './policy.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return new Response('ok');
    const m = url.pathname.match(/^\/room\/([^/]+)\/([^/]+)$/);
    if (!m) return new Response('not found', { status: 404 });
    const code = m[1].toUpperCase();
    const seat = m[2];
    if (!validCode(code)) return new Response('bad room code', { status: 400 });
    if (!SEATS.includes(seat)) return new Response('bad seat', { status: 400 });
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('expected websocket', { status: 426 });
    }
    if (!originAllowed(request.headers.get('Origin'), env)) {
      return new Response('origin not allowed', { status: 403 });
    }
    const id = env.ROOM.idFromName(code);
    return env.ROOM.get(id).fetch(new Request(`https://room/${seat}`, request));
  },
};

export class Room {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  socketFor(seat) {
    return this.state.getWebSockets(seat)[0] || null;
  }

  async fetch(request) {
    const seat = new URL(request.url).pathname.slice(1);
    if (!SEATS.includes(seat)) return new Response('bad seat', { status: 400 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    // A new socket replaces the old one on the same seat.
    for (const old of this.state.getWebSockets(seat)) {
      try { old.close(4001, 'replaced'); } catch {}
    }
    this.state.acceptWebSocket(server, [seat]);
    server.serializeAttachment({ seat, tokens: RATE_BURST, ts: Date.now() });
    if ((await this.state.storage.getAlarm()) === null) {
      await this.state.storage.setAlarm(Date.now() + MAX_AGE_MS);
    }
    const other = this.socketFor(seat === 'host' ? 'guest' : 'host');
    if (other) {
      try { other.send('{"_relay":"peer-joined"}'); } catch {}
      server.send('{"_relay":"peer-joined"}');
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, message) {
    const att = ws.deserializeAttachment() || {};
    // Token bucket per socket.
    const now = Date.now();
    const tokens = Math.min(RATE_BURST, (att.tokens ?? RATE_BURST) + ((now - (att.ts || now)) / 1000) * RATE_PER_SEC);
    if (tokens < 1) { ws.close(4008, 'rate limit'); return; }
    att.tokens = tokens - 1;
    att.ts = now;
    ws.serializeAttachment(att);

    const size = typeof message === 'string' ? new TextEncoder().encode(message).length : message.byteLength;
    if (size > MAX_MESSAGE_BYTES) { ws.close(4009, 'message too big'); return; }
    if (typeof message === 'string' && message.startsWith('{"_relay"')) return; // reserved
    const peer = this.socketFor(att.seat === 'host' ? 'guest' : 'host');
    if (peer) { try { peer.send(message); } catch {} }
  }

  webSocketClose(ws, code, reason) {
    if (code !== 4001) this.afterLeave(ws); // 4001: replaced, seat is not empty
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code, reason); } catch {}
  }

  webSocketError(ws) {
    this.afterLeave(ws);
  }

  afterLeave(ws) {
    const att = ws.deserializeAttachment() || {};
    // A replaced socket must not tell the peer that the seat is empty.
    const current = this.socketFor(att.seat);
    if (current && current !== ws) return;
    const peer = this.socketFor(att.seat === 'host' ? 'guest' : 'host');
    if (peer) { try { peer.send('{"_relay":"peer-left"}'); } catch {} }
  }

  async alarm() {
    for (const ws of this.state.getWebSockets()) {
      try { ws.close(4010, 'max age'); } catch {}
    }
  }
}
