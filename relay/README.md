# Eclipse Gambit relay

A small WebSocket relay for online play. It runs on Cloudflare Workers.
One Durable Object holds one room. The relay does not read game messages.
It only forwards each message from one seat to the other seat.

## How it works

- URL: `wss://<worker>/room/<CODE>/<seat>`. The seat is `host` or `guest`.
- `GET /health` returns `ok`.
- The room code uses Crockford base32 (no I, L, O, U). Length: 6 to 16 characters.
- A new socket on a seat replaces the old one. The old socket closes with code 4001.
- The relay sends small messages of its own. They have the reserved key `_relay`:
  - `{"_relay":"peer-joined"}` the other seat is connected.
  - `{"_relay":"peer-left"}` the other seat has left.
  Clients must not send messages that start with `{"_relay"`. The relay drops them.
- Limits: 16 KB per message, burst of 120 messages, then 60 messages per second per socket.
- A room closes all sockets after 2 hours.

Close codes: 4001 replaced, 4003 origin, 4008 rate limit, 4009 message too big, 4010 room too old.
Bad room code or bad seat gives HTTP 400. A wrong origin gives HTTP 403.

## Local test

    cd relay
    npm install
    npm test            # starts "wrangler dev" on port 8791 and runs the tests
    npm run dev         # relay on http://127.0.0.1:8787 (DEV mode, all origins)

Then open `dev/net.html?relay=ws://127.0.0.1:8787` from the game folder
(`npm run dev` in the repository root serves it on port 8080).

## Deploy

1. `cd relay && npm install`
2. `npx wrangler login`
3. Set the allowed origins. Open `wrangler.toml` and edit the line
   `ALLOWED_ORIGINS`. Use a comma list. A wildcard host is allowed.
   Example: `ALLOWED_ORIGINS = "https://eclipse.example.com,https://*.pages.dev"`
   Keep `DEV = ""` in production.
4. `npx wrangler deploy`
5. Wrangler prints the worker URL, for example `https://eclipse-gambit-relay.<you>.workers.dev`.
   Use `wss://` plus this host in the game. Check it: `curl https://<worker>/health`.

To change origins later without a new file edit:
`npx wrangler deploy --var ALLOWED_ORIGINS:"https://eclipse.example.com"`.

Note: browsers always send an `Origin` header. The relay rejects requests with no
`Origin` header, unless `DEV=1`. This stops casual use from other sites. It is not
real authentication. A person with a script can fake the header.

## Cost notes (free plan)

- The free plan allows Durable Objects with SQLite storage. The migration in
  `wrangler.toml` uses `new_sqlite_classes`.
- Durable Objects use WebSocket Hibernation. The object sleeps when no messages
  flow, so idle rooms cost almost no duration.
- Requests: the Workers free plan has a daily limit of 100,000 requests. A
  WebSocket connection counts as one request. Incoming WebSocket messages count
  at a ratio of 20 messages to 1 request. Durable Object free limits also apply
  (100,000 requests per day).
- Rough size of a game: about 50 messages per second in combat (30 input + 20
  snapshot). One 3-minute fight is about 9,000 messages, around 450 requests.
  The free plan then covers a few hundred fights per day.
- Check the current limits in the Cloudflare dashboard before you go public.
  They can change.
