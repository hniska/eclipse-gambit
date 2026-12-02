# ECLIPSE GAMBIT — TODO

This list shows the status of the work. Tick an item (`[x]`) when it is done
AND verified. Any agent can continue the work from this file.

Read first: `DESIGN.md` (rules and module contracts). Use `jj`, not `git`.

## How to continue the work

* Main repo: the default jj workspace.
* Parallel jj workspaces (one per module group) sat in a sibling folder `../archon-ws/<name>` during development.
  Names: `rules`, `combat`, `models`, `scenes`, `ui`. See `jj workspace list`.
* Merge workspaces into the default workspace with
  `jj new <change-a> <change-b> ...` (files do not overlap, so no conflicts are expected).
* Tests: `npm test`. Build: `npm run build` (writes `dist/index.html`).
* Dev: `npm run dev`, then open `http://localhost:8080/src/index.html`.
* Headless checks: `dev/shot.sh URL out.png W H WAIT_MS` (screenshot with WebGL),
  `dev/dump.sh URL WAIT_MS` (DOM after JS runs).
* End-to-end AI-vs-AI test: open `src/index.html?selftest` (or `dist/index.html?selftest`).
  When the game ends, the page writes `<pre id="selftest">{...}</pre>` into the DOM.

## Known integration fixes (done)
- [x] Views called `setupEnvironment(scene, renderer)`; env.js wants `(renderer, scene)`. Fixed.
- [x] Negative frame dt (RAF timestamp older than `performance.now()`) made board pieces ~20x too big. Fixed in main.js (dt >= 0) and boardView (ease clamps input).
- [x] Portrait arena camera is rotated: keyboard/touch/pad vectors now go through `arenaView.screenDirToArena` (`opts.screenDir` in `input.combatInput`).
- [x] `ui.showChoice(title, options)` added (Rekindle: choose a fallen piece).

## Test tools
* `dev/drive.mjs URL SECONDS OUT.png [WxH] [--mobile]`: real-time Chrome (puppeteer-core), prints fps, game state, errors.
* Debug URL params: `?autostart=demo|ai-dawn|ai-dusk|hotseat`, `?combat=typeA,typeB&human=dawn&lum=0.5`, `?debug` (errors into `<pre id="errors">`), `?selftest`, `?q=low|high`, `&level=easy|normal|hard`.
* `npm run e2e` (needs `npm run dev` running and `npm run build` first): full browser test, desktop + phone. All checks pass.
* Headless software rendering runs at ~7 fps, so animations are slow there. This is not a game bug.

## Step 1 — single-device game

### Foundation (lead)
- [x] Design contract `DESIGN.md` (rules, combat, module APIs, look)
- [x] Unit roster `src/data/units.js` (16 original units, 7 spells)
- [x] Board layout `src/data/board.js` (square kinds, tide, nexus, start positions)
- [x] Build script `build.mjs` (esbuild, inline JS + CSS, three.js from CDN import map)
- [x] Page template `src/index.html`
- [x] Headless screenshot tools `dev/shot.sh`, `dev/dump.sh` (WebGL works with SwiftShader)
- [x] jj repo and 5 workspaces
- [x] First version of game flow `src/main.js` (written against the contract; not tested yet)

### Modules (parallel agents)
- [x] Rules engine `src/rules/game.js` + tests (workspace `rules`; 45 tests pass incl. replay determinism)
- [x] Board AI `src/rules/ai.js` + tests (workspace `rules`; hard ~120 ms max)
- [ ] Board AI: hard vs easy margin is thin (hard 9-15 wins, easy 3-5 of 20); many draws. Improve later.
- [x] Arena simulation `src/combat/sim.js` + tests + balance matrix (workspace `combat`; 15 tests pass; Dawn avg win 55-58%)
- [x] Arena AI `src/combat/ai.js` (workspace `combat`)
- [x] Unit models, FX, backdrop `src/gfx/models.js`, `fx.js`, `env.js` (workspace `models`)
- [x] Renderer, board view, arena view `src/gfx/renderer.js`, `boardView.js`, `arenaView.js` (workspace `scenes`)
- [x] UI, input, audio `src/ui/*`, `src/audio/audio.js` (workspace `ui`)

### Integration (lead)
- [x] Merge all workspaces into one change
- [x] Fix API differences between modules and `src/main.js`
- [x] Node integration test `test/integration.test.js`: full AI-vs-AI games with the real arena sim end (rules + combat merged)
- [x] `npm test` passes (107/107 after all merges)
- [x] AI uses few spells (1-2 per game). Measured 2026-11-30 (node, AI vs AI with random combat results): normal 5.7, hard 6.8 spells per game (both sides). Mend is never used.
- [x] `npm run build` makes one HTML file (~231 KB); it loads with no console errors
- [x] Self test: AI-vs-AI game ends with a winner or draw (`dist/index.html?selftest`: dusk won, 136 turns, 29 combats, 7 spells)
- [x] Browser check, desktop (`npm run e2e`): title -> board -> click move -> AI reply -> spell (Tide Turn) -> arena duel with keyboard + mouse -> back to board. Win screen: only seen via selftest, not by e2e yet.
- [x] Browser check, phone 390x844 portrait (`npm run e2e`): menu fits, board fits, tap-to-move, touch sticks move the fighter (rotated camera)
- [ ] Phone landscape check; real phone check (iOS Safari + Android Chrome)
- [ ] Audio: runs with no errors (offline render test in `dev/ui.html?screen=audiotest`), wired to all events. NOT yet heard by a person: listen and tune volume/mix; check iOS unlock
- [ ] Spell flow for a human player: Tide Turn tested by e2e. Test the other 6 (Rekindle uses the new `ui.showChoice`)
- [ ] Two players on one device (hotseat): keyboard split + two gamepads
- [x] Performance desktop: 60 fps in real Chrome (GPU) during a duel
- [ ] Performance on a real phone (low quality is auto-selected for coarse pointer / small screens)
- [ ] Polish pass: visuals, timing, balance from real play
  - [x] Arena fighters were too small: MODEL_SCALE 1.8 -> 2.8 (arenaView.js)
  - [x] Board pieces overflowed tiles: BOARD_MODEL_SCALE 0.82 (boardView.js)
  - [x] Some duels are very short (Lancer vs Reaver ends in ~3 s in AI-vs-AI). Fixed by the combat pass below.
  - [x] Readability and art pass (user feedback 2026-11-30: "hard to see with all the glow"; "modern = not C64 style, not futuristic"). Direction: "sculpted eclipse garden". Matte figures, limestone and slate tiles, charcoal background, almost no bloom, side colour base under each piece, carved stone arena, brass/ivory/plum UI.
  - [x] Art: Dusk units were a uniform pale lavender. Fixed by the character rework below.
  - [x] Art: board spell effects and arena hazard/beam effects now use the new palette.
  - [ ] Art: user must check the new look on a real screen and give feedback.
  - [x] `createHazardVisual` in fx.js is now the ground telegraph decal used by arenaView.
  - [ ] Unit tests take ~75 s (AI tests); consider a fast default + slow opt-in
- [ ] Balance: some single matchups are 0-20% or 80-100%. After the combat pass: 38 of 90 cells (20 seeds), before 32. Most are intended counters (Colossus beats close-range units; Brute and Stone Spirit beat Aurora Seraph). Per-unit averages are now 35-65% (before 25-71%). Matrix: `PRINT_MATRIX=1 node --test test/combat.test.js` or `node dev/balance.mjs 20`

## Step 1b — character rework and arena game feel (user feedback 2026-11-30: "too blocky and ugly")

Workspaces: `art-dawn`, `art-dusk`, `art-spirits`, `fun-combat`, `fun-juice` (sibling folder `../archon-ws/`).

- [x] Dawn units: smooth porcelain + brass figures, one enamel accent each. New kit helpers in `models.js` (`porcelain`, `brass`, `enamel`, `ink`, `lamp`, `gem`, `b.ball`, `b.latheS`, `b.tube`, `b.slab`, `b.capsule`).
- [x] Dusk units: dark lacquer + bone + bronze, one accent each (`duskMat` and `dusk*` helpers in the DUSK section).
- [x] Stone Spirit, Frost Spirit, Veil Mimic: smooth rework (`spirit*` helpers in the SPIRITS section).
- [x] Arena game feel (`arenaView.js`, `fx.js`, `feel.js`, audio): hit-stop, camera shake, sparks, damage numbers, ground telegraphs, dash afterimages, dodge pop, counter cue, kill camera, low-HP cue.
- [x] Real-GPU duel check tool: `node dev/gpu-duel.mjs URL OUT_PREFIX [WxH] [--mobile]` (60 fps, dash key moves the fighter, no errors).
- [ ] Move the `dusk*` and `spirit*` helpers into the shared kit (three helper sets do almost the same work).
- [x] Art: Starhawk body is bigger; Lumen Sentry face sits deep in the hood (round two).
- [x] Hurt flash: rule in `src/gfx/look.js` (dark bodies flash red, pale bodies flash coral), with tests.
- [x] Low-HP screen vignette for the human fighter (`arenaView.setHumanSides()`).
- [x] Net protocol v2: host sends combat events in snapshots (`q.ev`), guest reads them with `snapshots.takeEvents`. Note: `main.js` has no online play yet; only `dev/net.html` uses the net code.
- [x] Balance pass: one-sided matchups 32 -> 9-12 of 90 (100 seeds, normal level); unit mean win 42-58%; Dawn 49.4%. `node dev/balance.mjs 100`.
- [ ] Balance at HARD level is still uneven (41 one-sided cells; unit range 15-81%).
- [x] Audio levels measured and fixed: `node dev/audio-levels.mjs` (limiter, per-sound trims, no clipping).
- [ ] A person must still listen to the sounds (character, not level) and play-test the dash on easy / normal / hard.
- [ ] Check the new materials (clearcoat, sheen) and fps on a real phone.

## Step 1e — fun round (6 streams, merged 2026-12-01)

Six streams were built in parallel, each from its own spec, and then merged in one change.

### Arena twists (arena-twists)
- [x] Pickups (heal, overcharge, aegis shield, haste), last stand, ally strikes from board support, fire vents and storm. Off when `twists` is missing (old balance tests stay valid).
- [x] HUD chips for buffs and the shield segment on the HP bar.
- [x] Real duels use twists: first 2 duels of a game have no mutator, then `auto`. Duel Rush uses `app.twistOverride` (mutator from duel 3).
- [x] Balance test with twists and the support test (full matrix) pass.
- [ ] Ally strike circles track the target, then lock (not the fixed circle of the spec). A dash at the lock always gets out. The "DASH" hint also shows over AI fighters.
- [ ] Online: net protocol v2 does not send twist state. Online duels must use `twists: null` and support 0 until protocol v3.

### Board pace (board-pace)
- [x] Quick Skirmish preset (8 pieces each, 6 captures or the leader wins, round 24 limit) on the title.
- [x] Nexus Domination (classic 6 rounds, skirmish 4). Quiet draw is 20 rounds. AI knows the new rules.
- [x] Support count (0..2 neighbour allies) goes into CombatSetup and from there into the arena (ally strikes). Integration test: `test/fun-integration.test.js`.
- [x] Spirit spell text tells that in Quick Skirmish a spirit cannot attack a leader.
- [ ] Skirmish median is about 21 turns. The target was 30-60. Only "no leader kill" reaches 30. Owner must decide.
- [ ] Classic ends by domination in 90-95% of games. Other endings are rare.
- [ ] The fast resolver (board AI fight model) favours Dusk strongly in classic. The real arena is balanced.

### Duel drama (duel-drama)
- [x] Versus card with support allies, arena name, stakes, controls line and "Your chance". The chance now counts support (same value as the board badge).
- [x] Knockout slow motion, finisher callout, DEFEAT banner with stat line and one tip, in-duel callouts, music duck, low HP music filter, shorter countdown after duel 3.
- [x] The arena now starts behind the versus card. The arena shaders compile while the card shows, so the first duel frames do not stop (found with the e2e under software rendering).
- [ ] A person must play and judge the timing of the knockout and the result screen.

### Board feel (board-feel)
- [x] Win-chance badges on attack targets (with support), AI attack warning, capture cinematic, board announcer.
- [x] Board HUD: domination hold, captures and round limit (skirmish and classic).
- [ ] Spirit casts by the AI have no warning (the spirit type is known only at cast time).
- [x] Existing hint bug: the "Select one of your pieces" hint is empty at turn start. Fixed in the playtest round (below).
- [ ] Base AI on normal does not always attack a 1 HP non-leader next to it.

### Duel Rush and profile (duel-rush)
- [x] Duel Rush mode: pick a champion, duels in a chain, boons (vigor, fury, swift, ally, mend), best score.
- [x] Ally boon gives ally strikes (integration test).
- [x] Profile: record against the AI (classic and skirmish), win streak, rush best, on the title and the win screen.
- [ ] No pause or quit inside the arena. A run stops only between duels or on the pick screen.
- [ ] The "2 min" run time is an estimate. Not timed with a person.

### Rival and adaptive duel AI (rival-adaptive)
- [x] Named rival with an arena style and rate-limited barks (intro, duels, domination). Barks do not block taps.
- [x] Adaptive duel skill (Fixed / Adaptive on the title). Knob levels work with all twists (integration test). Rush uses fixed levels.
- [ ] A bark that comes during a duel is queued for the board. Not seen in the browser.

### Integration (lead)
- [x] All 6 streams merged with no text conflicts. Two board-feel tests changed to the merged contract (`rules` and `supportAt` are now always present).
- [x] `dev/audio-levels.mjs`: categories for the 6 new sounds (versus, finisher, callout, capture_crash, capture_land, herald). Result: all sounds in range.
- [x] `?selftest&preset=skirmish` runs an AI-vs-AI skirmish. Classic and skirmish selftests end with a winner.
- [x] Board tap on a slow device: the tap length now uses the event time (`pointerTapMs` in `src/ui/input.js`), not the handler time.
- [x] e2e phone check waits for the selection and for fast frames before the second tap (old timing problem under software rendering, also on base).
- [ ] Check all of this on a real phone: fps with twists, the versus card over the arena, the capture cinematic.

### Playtest fixes (3 testers: classic, skirmish + rush, phone; 2026-12-01)
Checks: `dev/playtest.mjs` (browser, 33 checks, src and dist), `test/playtest.test.js`, `test/arenaWords.test.js`, new cases in `drama`, `camera`, `feel`, `profile` tests. KO probe: `dev/ko-hitch.mjs`.
- [x] Arena: the board HUD (turn banner, hint, Cancel, spell star, Hold / Captures panel, menu) is hidden from the versus card to the end of the duel (`ui.setArenaMode`). The star cannot open the spell menu over a duel.
- [x] The odds hint and Cancel do not stay on screen after the attack click (`human.done` refreshes the HUD).
- [x] Turn start: the hint says "Select one of your pieces" in the same frame as the turn banner. A tap on an own piece up to 0.7 s before the turn opens selects it.
- [x] Title: the top is not cut off (1280x720 .. 1440x900, phone 390x844). Smaller brand on short screens. The profile line is the first line of the menu.
- [x] Versus card chance = board badge number (`pctOf`, 1..99) and the same colour buckets (`toneOf`).
- [x] Duel Rush versus card: no NEXUS badge, roles "Champion" / "Challenger" (`setup.arcade`).
- [x] Spirit spell text: the Quick Skirmish leader rule shows only in Quick Skirmish (`spellDesc`).
- [x] Unit text: Night Wyrm "searing mist", Bone Siren "sonic bolts", breath tip "Breath: short range".
- [x] A dead fighter casts no shadow (fade at KO).
- [x] KO frame stall (50-120 ms, every KO): the "dead" (transparent) material variant now compiles behind the versus card. Probe: 0 shader links and no frame > 24 ms at KO.
- [x] Arena words (LAST STAND, ALLY STRIKE, pickups, DODGE, DASH): one at a time by priority, 0.4 s apart, under the fighter's feet, inside the screen, none on a callout (`src/gfx/arenaWords.js`).
- [x] Follow camera: a fighter at the near (bottom) edge is not cut off (`NEAR_PAD`).
- [x] Win screen: "9 Dawn 16 Dusk" values in a 2 x 2 grid, no "Dawn / Dusk" legend line, the rival bubble above the card, no "win streak is now 0" after a first loss, balanced line wrap.
- [x] Phone: long fighter names wrap to two lines in the duel bar; more space at "VS"; rival bubble and toasts below the status panel; the first-time odds toast is removed (the hint says the same).
- [x] No WebGL: a message, not a blank page.
- [x] Ally boon icon: two figures (not a shield like Aegis).
- [x] Fun: a toast warns the human when the AI is 1 round from a domination win; "Hold" label also in classic; a tap or a key ends the KO hold after 0.7 s; the result shows 1.8 s (not 2.6 s) after duel 3 when there is no tip; Quick Skirmish text "A short game" (not "About 5 minutes").
- [ ] Not done (owner must decide): AI duelist strength (a bot won 3 of 19 duels), Rush difficulty jump after the boss and Mend vs Vigor, a way to back out at a low chance, phone odds badges that overlap in a cluster, the first pickup spawn frame (52 ms, shader compile).

### Deferred ideas
- signature-special (per-unit special on a second button): largest fun ceiling, but L effort, a 3rd touch button, and a full balance retune. Next round, after the twists balance settles.
- eclipse-surge DUEL meter + ultimates: overlaps with signature-special and pickups. Only the cheap 'last stand' part ships now (arena-twists).
- parry-clash: a second defensive verb, awkward on touch, reflect balance risk.
- finisher-and-stakes sim-side parts (delay c.over, sim hit-stop, +25 HP winner reward): the view-only killcam (duel-drama) covers the feel without touching sim, net or tests.
- attack-stakes momentum / winner heal / Fight-confirm panel: snowball risk and an extra tap. The odds badges (board-feel) cover the forecast.
- spell-rework (mana and re-cast): high fun, but it rewrites the spell economy in rules/game.js and ai.js, which board-pace owns this round. Strong candidate for the next round (slim version: recast cooldown, no max-HP loss).
- leader-stakes (classic regicide with grace turns): only the skirmish leaderKill rule ships now. Classic waits for the domination results.
- hazards-and-fast-start (board storm ring + relics): domination and skirmish solve stalemates more simply. Relics are a later candidate.
- eclipse-surge-board (tide peak power window): a later candidate, together with tide-forecast.
- tide-forecast overlay and destination +% on move highlights
- unit-cards-matchups (strong/weak chips, unit gallery)
- first-game-coach (guided Learn mode). Partly covered by the versus-card controls line and the odds toast.
- arena-first-seconds aim assist on Easy and the threat-based dash hint
- readable-arena-intent (AI tells and punish windows): needs its own balance rerun on combat/ai.js
- mistakes-and-bait (deliberate AI greed)
- ai-personalities BOARD weights (rivals change only the arena style this round)
- post-game-story / recap-and-voice (MVP, timeline, unit voice lines)
- achievements-unlocks (needs profile.js from duel-rush first)
- daily-challenge-seeded (needs a createGame mods layer, best on skirmish)
- gauntlet-ladder (needs rivals + skirmish + profile; next round capstone)
- drafted-army
- adaptive-music full intensity layers / BPM changes (only duck, danger filter and stingers ship now)
- defender-choice beat (Hold / Retreat when attacked), a judge's 'missing' idea
- online play and net protocol v3 for the new combat fields (out of scope)

## Step 1d — round two (user feedback 2026-12-01: camera control, less arena zoom, better characters)

- [x] Board camera: orbit, tilt, zoom, pan, reset button, saved view (`src/gfx/camMath.js`, `boardView.js`, `input.js`). Mouse drag / wheel, touch pinch / twist, keys Q/E, R/F, +/-, arrows, 0 or Home.
- [x] Arena camera: whole arena fitted below the HUD, gentle follow zoom (max 17% desktop, 24% phone portrait); wheel or +/- changes the zoom level.
- [x] Art round two with tips from Codex: sculpt kits (`b.loft`, `b.sculpt`, `duskBlob`, `spiritSculpt`), new faces, material hierarchy, studio environment map, static mesh merge.
- [ ] Art: Dawn figures are better but not yet premium; close up, some parts still look simple or like flat paper (agent's own judgement).
- [ ] Three helper sets (`b.*`, `dusk*`, `spirit*`) do similar work; move them into one shared kit.
- [ ] Phone budget: units have 15-20k triangles. Codex recommends a lighter board variant (2-5k) of each unit. Measure on a real phone first.

### Phone check in the iOS Simulator (iPhone 17, Safari, 2026-12-01)
- [x] Title, board, tap-select, drag orbit, reset view, move, duel with sticks + Dash: all work. `?autostart=demo` played about 8 duels in 2 min with no problem.
- [x] Low quality was pixelated on 3x screens (pixel ratio 1.25, no antialias). Now pixel ratio 2 and antialias on.
- [ ] Phone: title footer line is cut by the Safari bottom bar.
- [ ] Phone portrait: the board uses only about 35% of the screen height. Use a steeper default view or a larger fit in portrait.
- [ ] Phone: selected piece and target squares are hard to see.
- [ ] Phone arena: Dash button and sticks cover the bottom part of the arena.
- [ ] Reset-view icon (an eye) is not clear.
- [ ] Not tested: pinch zoom, a real phone (fps, heat), cold load time.
- [ ] `npm run e2e` fails 3 audio checks when the Mac has no working audio output device (headless Chrome AudioContext error). Not a code problem.

## Step 1c — combat pass "more fun duels" (fun-combat workspace)
- [x] Dodge dash: `dash` input, 0.18 s burst, invulnerable, cooldown per unit (`dashCd`, `dashDist`). Events `dash`, `dodge`. Fields `dashT`, `dashCd`, `dashCdMax`.
- [x] Perfect dodge: attack ready at once + counter hit (x1.4, `hit.crit`). `hit.kill` on the lethal hit.
- [x] Shot recoil (shooter moves at 60% for 0.22 s), guard for close-range units, visible melee wind-up (0.18-0.2 s).
- [x] Pacing: median AI duel 9.4 s -> 11.3 s; duels under 5 s 11% -> 4%; 8-20 s 40% -> 53%; sudden death at 45 s.
- [x] Arena AI uses the dash: dodges projectiles, waves, beams, novas and melee wind-ups with a reaction delay and timing error by level; gap-close (melee) and escape (ranged) dashes; melee spacing while its strike recovers.
- [x] Input: keys (P1 Left Shift/E, P2 Period/Numpad 0/Right Ctrl), mouse right button, gamepad LT/LB/B, touch Dash button with cooldown ring, HUD dash ring per fighter. Short taps are latched.
- [x] Net: `combatInput` wire array has a 6th field (dash); 5 fields still decode. Snapshots carry `dashT`, `dashCd`, `dashCdMax`. The guest latches a dash tap between throttled sends.
- [x] Tests: `test/dash.test.js` (14), net and input tests, pacing asserts in the balance test.
- [ ] The guest gets no combat events over the net (snapshots only), so guest-side dash/dodge effects must come from `dashT` in snapshots. Decide when online combat is wired into main.js.
- [ ] Long duels remain in ranged-vs-Void Sovereign and ranged mirror cells (Starhawk/Frost vs Void or Mimic: 30-39 s median). Consider faster Void orbs or less Void HP in the arena.
- [ ] Human play test of the dash timing and the AI on easy/normal/hard (feel, not numbers).
- [x] Publish: code on GitHub (hniska/eclipse-gambit, MIT), game at https://tonka.se/eclipse-gambit/, README written

## Step 1b — new rules (rules agent)
- [x] Veil Mimic (`veil_mimic`): replaces the Dusk Shade Reaver at row 4. In the arena it copies the stats of its opponent (`fighter.form`).
- [x] Spirit spell summons a random spirit (`SPIRITS`: Storm, Ash, Stone, Frost). The game RNG picks it at cast time.
- [x] Bind lasts until the tide favours the piece (Dawn: tide phase 4, Dusk: tide phase 0). A bound leader cannot cast.
- [x] Spell cost: each cast takes 8 max HP from the leader (floor 40). Field `hpLoss`, helper `maxHpOf`.
- [x] A side loses when all its pieces are bound at the start of its turn (reason `bound`).
- [x] Board AI knows the new bind and the spell cost.
- [x] Tests in `test/mechanics.test.js`.
- [ ] 3D models for `veil_mimic`, `stone_spirit`, `frost_spirit` (models agent). Without a model the game shows an empty fighter. It does not crash.

## Step 2 — online multiplayer (two devices)

Reference: Simon Willison, "Battle Drones" multiplayer
(https://simonwillison.net/2026/Oct/20/battledrones/ and
https://github.com/simonw/battledrones). His approach: deterministic
lockstep simulation on both devices, only player orders are sent, through a
small stateless WebSocket relay (Python, Fly.io). WebRTC did not connect
reliably for him. Room code in an invite link (`#vs=CODE`) and a QR code.
Lesson: `Math.sin`/`Math.cos` give different results in different browsers,
which breaks lockstep.

### Plan for this game
* **Board phase (turn based):** send only actions (`{kind:'move'|'spell',...}`).
  Both devices run `src/rules/game.js` with the same seed. Deterministic and
  simple. After each action, send a state hash to detect desync.
* **Combat phase (real time):** use **host-authoritative** simulation, not
  lockstep. The host runs `src/combat/sim.js` and sends snapshots (~20 Hz).
  The guest sends its input (~30 Hz) and renders with interpolation. Optional
  client-side prediction for the guest's own fighter. Reason: no need for
  bit-exact math across browsers, and a short 1v1 duel can accept ~50-100 ms
  delay for the guest.
* **Transport:** small stateless WebSocket relay (like Battle Drones) on
  Cloudflare Worker + Durable Object (one object per room). Code in `relay/`.
  The relay only forwards messages between the two seats of a room code.
  Keep the client transport behind an interface so a WebRTC (PeerJS)
  transport can be added later.
* **Connect:** host creates a room code (8 chars, Crockford base32,
  `crypto.getRandomValues`), shows invite link `#join=CODE` + QR code + share
  button. Guest opens the link. Host plays Dawn; rematch swaps sides.
* **Robustness:** reconnect on drop (seat replaced, state resent from host),
  heartbeat, timeout message, origin allow-list on the relay.

### Tasks
- [x] Decide relay host: **Cloudflare Worker + Durable Object** (user has a Cloudflare account; decided 2026-11-30)
- [ ] Relay server + tests (rooms by code, two seats, forward only, size and rate limits, origin allow-list)
- [ ] `src/net/transport.js`: connect, send, onMessage, reconnect, heartbeat
- [ ] `src/net/session.js`: room code, invite link, lobby state, seat/side assignment
- [ ] Message protocol (versioned): hello, start(seed, sides), action, stateHash, combatInput, combatSnapshot, combatEnd, rematch, bye
- [ ] Board sync: remote controller type in `src/main.js` (`controllers[side] = 'remote'`)
- [ ] Combat sync: host snapshots, guest input, interpolation, guest prediction
- [ ] Desync detection and recovery (host resends full state)
- [ ] UI: "Play online" button, host/join screens, QR code (inline QR generator), share sheet, connection status, opponent left
- [ ] Tests: protocol encode/decode, two simulated clients through a fake transport play a full game in node
- [ ] Browser test: two tabs (and phone + desktop) play a full game
- [ ] Deploy relay; document cost and limits in README
