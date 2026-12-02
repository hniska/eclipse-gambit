# Eclipse Gambit

A strategy and action game for the browser. Two sides, **Dawn** and **Dusk**,
fight on a 9 x 9 board. When a piece attacks, the fight is a real-time duel
in a 3D arena.

**Play it:** https://tonka.se/eclipse-gambit/

The game uses the mechanics of the 1980s "board + arena" games. The name,
units, board, art, sound and music are original.

## Features

- Board game against the AI (easy, normal, hard) or two players on one device.
- **Quick Skirmish**: 8 pieces each, a short game.
- **Duel Rush**: an arcade mode. Fight one duel after the other, choose a boon
  after each win, and try to beat your best score.
- Duels with twin-stick control, dodge dash, pickups, fire vents, storms, and
  ally strikes from the pieces next to the attacked square.
- A light and dark tide changes which side is stronger on each square.
- Desktop (keyboard, mouse, gamepad) and phone (touch).
- One HTML file. Models are made with code, and the sound and music are made
  live with WebAudio. Only three.js comes from a CDN.

Press `?` or F1 in the game to see the help.

## Run it on your computer

```sh
npm install
npm run build     # writes dist/index.html
npm run dev       # http://localhost:8080/dist/index.html
```

You can also open `http://localhost:8080/src/index.html` to run the source
files with no build.

## Tests

```sh
npm test          # unit and integration tests (node --test)
npm run e2e       # browser test; needs "npm run dev" and "npm run build" first
```

The browser tools in `dev/` use `puppeteer-core` and a local Google Chrome.

## Documents

- `DESIGN.md`: game rules, combat and the module contracts.
- `TODO.md`: what is done and what is not done yet.
- `relay/`: a small WebSocket relay for online play (Cloudflare Workers).
  The game does not use it yet.

## License

MIT. See `LICENSE`.
