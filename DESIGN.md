# ECLIPSE GAMBIT — Design and Module Contract

An original strategy-and-action game. It uses the *mechanics* of 1980s
"board + arena" games (example: Archon, C64, 1983) but has its own name,
units, board, art and music. Do NOT copy names, unit rosters, graphics or
music from Archon.

Deliverable: ONE self-contained HTML file (`dist/index.html`). Three.js comes
from a CDN through an import map. All other code, CSS, models (procedural),
and audio (WebAudio synthesis) are inline. It must work on desktop (mouse,
keyboard, gamepad) and mobile (touch, portrait and landscape).

## 1. Game rules (summary)

* Two sides: **Dawn** (`'dawn'`, gold / white / cyan) and **Dusk**
  (`'dusk'`, violet / magenta / deep teal).
* Board: 9 x 9 squares. Coordinates `col` 0..8 (left to right), `row` 0..8
  (top to bottom). Dawn starts on the left (cols 0-1), Dusk on the right
  (cols 7-8). 16 pieces per side. See `src/data/board.js`.
* Square kinds (see `squareKind(col,row)` in `src/data/board.js`):
  * `'tide'`: on the two diagonals (`col==row` or `col+row==8`). Luminance
    changes with the tide cycle.
  * `'sun'`: left wedge. Luminance always 1.
  * `'moon'`: right wedge. Luminance always 0.
  * top and bottom wedges: checkered sun / moon by `(col+row)%2`
    (even = sun, odd = moon).
* Tide cycle: `tidePhase` integer 0..7. Tide luminance
  `L = 0.5 - 0.5*cos(2*PI*tidePhase/8)` (phase 0 = dark, phase 4 = bright).
  Game starts at phase 2 (L = 0.5). Phase advances by 1 after each full
  round (both sides moved).
* **Nexus** squares (5): (4,4), (2,2), (6,2), (2,6), (6,6). A piece on a
  nexus: heals faster, and spells cannot target it.
* Turn: the active side does ONE action: move a piece, or cast a spell with
  its leader. Dawn moves first.
* Movement:
  * Ground pieces: path of up to `move` orthogonal steps. Path squares must
    be empty. The last square can hold an enemy (this is an attack).
  * Flying pieces (`flies: true`): any square with Chebyshev distance
    <= `move`. Pieces between do not block. The target can hold an enemy.
  * A piece cannot end on a friendly piece. A bound piece cannot move.
  * **Veil Mimic** (`veil_mimic`, Dusk): in the arena it copies the combat
    stats of its opponent (attack, speed, size, damage). The fighter gets
    `form = <opponent type>`. It keeps its own board HP. Mimic against Mimic:
    no change.
* Attack: moving onto an enemy starts a **combat** in the 3D arena. The
  winner takes (or keeps) the square. The loser is removed. If both die,
  both are removed.
* HP persists between combats. At the start of each round every piece
  regenerates 4% of base HP (12% on a nexus), up to base HP.
* Combat HP bonus (luminance affinity): `affinity = L` for Dawn,
  `1 - L` for Dusk, with L the luminance of the contested square.
  `bonus = round(0.3 * baseHp * (affinity - 0.5))` (range about -15% to
  +15% of base HP). Combat starts with `hp + bonus` and `hpMax = baseHp +
  bonus`. After combat the survivor keeps `clamp(hpLeft - bonus, 1, baseHp)`.
* Spells: only the leader casts. Casting uses the turn. Each spell can be
  used ONCE per side per game. If the leader is dead or bound, the side
  cannot cast.
  **Spell cost:** each cast lowers the max HP of the leader by 8 for good
  (not below 40). The loss is in `piece.hpLoss`. Use `maxHpOf(piece)` for
  the effective max HP. Current HP is cut to the new max.
  Spells cannot target a piece that is on a nexus.
  * `blink`: move any friendly piece (not bound) to any empty square.
  * `mend`: restore a friendly piece to full base HP.
  * `bind`: an enemy piece cannot move (`piece.bound = true`). It stays bound
    until the tide favours its side. A bound Dawn piece is free when
    `tidePhase` becomes 4. A bound Dusk piece is free when `tidePhase`
    becomes 0. The check runs after each tide change (end of round and
    `tideturn`). The engine then emits an `unbind` event.
  * `tideturn`: shift tidePhase by +4 (mod 8).
  * `transpose`: exchange the squares of any two pieces (not leaders).
  * `rekindle`: bring back one dead friendly piece (not leader) to an empty
    square next to (8-neighbour) the leader, with 60% base HP.
  * `spirit`: summon one random spirit (`SPIRITS` in `units.js`: `dawn_spirit`,
    `dusk_spirit`, `stone_spirit`, `frost_spirit`). The game RNG picks it at
    cast time. The spirit fights one enemy piece in the arena. The fighter
    side is the caster side. The spell event and the combat object carry
    the chosen type (`events[0].spirit`, `combat.attacker.type`). The spirit is not placed on the board.
    If the enemy loses, it is removed.
* Win conditions (checked after each action / combat):
  1. A side holds all 5 nexus squares at the same time -> that side wins.
  2. A side has no living pieces -> the other side wins.
  3. `rules.quiet` full rounds (20 classic, 8 skirmish) with no combat -> draw.
  4. At the start of a turn, all living pieces of that side are bound ->
     that side loses (`winner` = other side, reason `bound`). The state
     keeps the reason in `winReason`.

### 1.1 Presets, domination, captures, support

* Each game has a preset in `s.rules` (`PRESETS` in `src/rules/game.js`).
  Old states and net states have no `rules`: use `rulesOf(s)` (classic).

  | field            | classic | skirmish | meaning                                   |
  |------------------|---------|----------|-------------------------------------------|
  | `dominateMin`    | 3       | 3        | nexus squares needed for domination       |
  | `dominateRounds` | 6       | 4        | domination checks in a row to win         |
  | `quiet`          | 20      | 8        | rounds with no combat -> draw             |
  | `winCaptures`    | 0 (off) | 6        | combat kills that win the game            |
  | `leaderKill`     | false   | true     | the side whose leader dies loses          |
  | `maxRounds`      | 0 (off) | 24       | after this round the game is scored       |

* **Quick Skirmish** (`createGame({preset:'skirmish'})`, title button,
  `?autostart=skirmish`): 8 pieces per side (`START_SKIRMISH` in
  `src/data/board.js`, mirrored: Dusk col = 8 - Dawn col). The human plays
  Dawn against the AI.
* **Captures** (`s.captures = {dawn, dusk}`): each piece killed in combat
  gives one capture to the other side. A Spirit kill counts for the caster.
  When both fighters die, both sides get one.
* **Nexus domination** (`s.dominate = {dawn, dusk}`): a side dominates when it
  holds at least `dominateMin` nexus squares AND more than the other side.
  Each side is checked once per round, at the end of the OTHER side's turn
  (Dawn at the round end, Dusk after the Dawn action), so the other side
  always has one action to answer. A check with domination does
  `dominate[side]++` and emits `{type:'dominate', side, count, need}`. A check
  without it resets a running count and emits
  `{type:'dominateBreak', side, was}`. `count >= dominateRounds` -> that side
  wins (reason `domination`). The 5-nexus instant win stays.
  For the HUD: a Dusk `dominate` / `dominateBreak` event comes in the events
  of a Dawn move or combat result, not with the round event. When Dusk
  reaches `need`, Dusk wins after the next Dawn action.
* More win conditions (after the ones above):
  5. `winCaptures` and `captures[side] >= winCaptures` -> that side wins
     (reason `captures`).
  6. `leaderKill` and a leader is dead -> the other side wins (reason
     `leader`; both leaders dead: draw). With `leaderKill` the Spirit spell
     cannot target a leader (no coin-flip win from a spell). Player text for
     the spell help (owner of `SPELLS` in `src/data/units.js`): "In Quick
     Skirmish, a spirit cannot attack a leader."
  7. `maxRounds` and the round number passes it (checked at the round end)
     -> the side with more captures wins; equal: more nexus squares; equal:
     the higher sum of `hp / maxHpOf` over its living pieces. All equal:
     draw. Reason `timeout`.
* Pace (`node dev/pace.mjs <preset> <seeds>`, AI vs AI, normal, real arena):
  skirmish (120 seeds): median about 21 turns, 11 rounds, 8 combats; endings
  about one third each captures / leader / domination; Dawn 40-56%.
  Classic (60 seeds): median 30-41 turns, 14-16 combats, about 90%
  domination; Dawn about 44%. Skirmish values went from 4 captures / 2
  rounds (median 11 turns, 75% captures) to 6 / 4; classic from 4 to 6
  rounds (median 23 turns, as short as a skirmish).
* **Support**: `supportAt(s, side, col, row, excludeId)` = the number of
  living, not bound pieces of `side` in the 8 squares around (col,row),
  without `excludeId`, capped at `SUPPORT_MAX` = 2. An attack puts
  `support` on both fighters of the CombatSetup (the attacker and the
  defender do not count themselves). A Spirit has support 0. The arena turns
  support into ally strikes. The board AI counts each support point as +7%
  effective HP (`estimateCombat(..., supA, supD)`).
* Pace check: `node dev/pace.mjs [preset] [seeds] [level]` (`FAST=1` uses
  the fast fight resolver).

## 2. Combat (arena)

* Arena: 2D simulation, rendered in 3D. Size `W=36` by `H=22` units,
  x in [-18, 18], y in [-11, 11]. The renderer maps sim `y` to world `z`.
  Dawn fighter starts at x = -13, Dusk at x = +13 (attacker side does not
  matter).
* Pillars: 6..8 round crystal pillars. Each pillar rises and sinks on its
  own timer. `height` 0..1; `solid` when height > 0.5. Solid pillars block
  fighters and most projectiles.
* Each unit has one attack archetype (see `src/data/units.js`):
  `melee`, `bolt`, `spread`, `beam`, `nova`, `orb`, `cone`, `wave`.
* Twin-stick control. Input per side per frame:
  `{ moveX, moveY, aimX, aimY, fire, dash }` with move in [-1,1], aim a unit
  vector or `0,0` (then aim = facing direction), `fire` boolean (hold),
  `dash` boolean (a press; the sim reacts to the press edge).
* **Dodge dash.** A press of `dash` starts a burst of 0.18 s in the move
  direction (or the facing direction when the stick is idle). The fighter
  cannot be hit during the burst. Then the dash has a cooldown: default
  1.6 s and 4.2 units; melee units 1.1 s / 5.0 units; nova and cone units
  1.3 s / 4.8 units; heavy units 2.2-2.4 s / 3.2-3.4 units (unit stats
  `dashCd`, `dashDist`). A press up to 0.15 s before the dash is ready is
  kept. No dash during the own wind-up, and no new attack during the burst.
* **Perfect dodge.** When an attack touches a fighter during its dash burst
  (projectile, wave, beam, nova, melee strike, cone), the attack has no
  effect and the fighter gets: attack cooldown ready at once, and for
  1.2 s its next hit is a **counter hit** (x1.4 damage, `crit: true`).
  Cone units get +35% fuel instead. A dodged projectile or wave flies on
  but cannot hit any more.
* **Shot recoil.** After a bolt, spread, orb or wave shot the shooter moves
  at 60% speed for up to 0.22 s. Kiting costs damage, and shooting costs
  speed.
* **Guard.** Close-range units block part of the ranged damage (bolt,
  spread, orb, wave, beam): Lancer and Reaver 40%, nova and cone units 20%
  (unit stat `guard`). Melee, nova and cone damage is not reduced.
* Melee wind-up: 0.18-0.2 s (unit stat `windup`), long enough to see and
  dodge.
* Sudden death: after 45 s both fighters lose 5% of max HP per second.
* Pacing target: the median AI-vs-AI duel (normal) is 8-16 s and fewer
  than 8% of duels end in under 5 s. `test/combat.test.js` checks this.
  Measure with `node dev/balance.mjs [seeds] [hpShift] [level] [levelDusk]`
  (`TIMES=1` prints the median duel time per matchup).
* Combat ends when a fighter has hp <= 0. Short end delay is the
  renderer's job.

### 2.1 Arena twists

Twists make each duel different, and they give a fighter that is behind a
way back. They are **opt-in**: `createCombat(setup, { seed, twists })`.
Without `opts.twists` the duel is exactly the old duel (the balance tests in
`test/combat.test.js` stay valid). `main.js` turns them on for every duel
(`combatTwists(setup)`; `app.twistOverride` can change them).

* `twists = { pickups: bool, lastStand: bool, mutator: 'none'|'auto'|'vents'|'storm' }`.
  `c.twists` keeps the normalized object. `c.mutator` is the result
  (`'auto'`: 40% none, 30% vents, 30% storm, from the combat seed). The first
  2 duels of a game have no mutator. Sudden death (45 s) does not change.
* All new state is plain JSON: `c.pickups`, `c.zones`, `c.strikes`,
  `c.support`, `c.twistClock`; fighter fields `buffs: {over, haste}`,
  `shield`, `shieldT`, `heals`, `lastStand`. All twist `rand()` calls come
  after the pillar and start offset calls, so a seed gives the same pillars
  with and without twists.
* **Pickups (orbs).** First at 2.5 s, then every 5.5 s, at most 2 alive, life
  8 s. They spawn in the middle (x in [-4,4], y in [-7.5,7.5]), clear of
  pillars (r + 1.2), fighters (4.5) and other orbs (3). Touch (distance <
  f.r + 0.9) to take one (flyers and dashing fighters too). Weights and effects:
  heal 30% (+20% hpMax; later heals +8%), overcharge 25% (6 s: x1.3 damage,
  cooldown x0.75; counter x overcharge is capped at 1.9), aegis 25% (shield of
  round(15% hpMax) for 8 s; the shield takes damage first), haste 20% (5 s:
  top speed x1.3, dash recharges 2x faster).
* **Last stand.** The first time a fighter drops below 25% HP: damage x1.2,
  speed x1.12, dash cooldown x0.75 for the rest of the duel.
* **Ally strikes (board support).** `setup.attacker.support` and
  `setup.defender.support` are ints 0..2 (allies next to the fight square;
  default 0, more is clamped to 2). They work with or without twists. A side
  with support calls its first strike at 3.5 s (the defender 0.7 s later),
  then again every 4.5 s (1 ally) or 3.0 s (2 allies). The circle (r 1.8)
  follows the enemy lead point (0.35 s) at 7 units/s for 0.5 s, then locks;
  it lands at 0.9 s. A hit does clamp(9% hpMax, 6, 14) flat damage (kind
  `'ally'`: no guard, weak spot, counter, overcharge or power) and knocks the
  enemy back. A dash dodges it, without the perfect-dodge reward.
  AI vs AI (normal, twists on): 1 ally gives the attacker about +6 points of
  win rate, 2 allies about +9.
  This is different from the first plan (a fixed circle, a fixed number of
  strikes). With a fixed circle the AI hit only about 20% of the strikes, and
  support did not change the win rate. Because the circle tracks, walking does
  not get out of it in time: the answer is a dash. A dash at the lock (with a
  0.25 s reaction) gets out for every unit, and the dash cooldown (1.1-2.4 s)
  is shorter than the time between strikes (3.0-4.5 s). The first 4 locked
  circles of a page show a `DASH` hint.
* **Mutators.** `vents`: 4 fire vents at (+-6, +-5.5) (moved toward y = 0 when
  a pillar is near). Cycle 7 s from t = 4: warning 1.0 s, then 1.2 s active.
  A ground fighter in a vent (r 2.2) takes 10% hpMax (min 5), once per
  activation, and is pushed out. Flyers are immune. `storm`: from 3.0 s, every
  2.8 s a bolt is called near Dawn, then Dusk, and so on (offset <= 2.5).
  Warning 0.9 s, r 2.0, then 8% hpMax (min 4) to every fighter inside, flyers
  too. Both are kind `'zone'`, and a dash dodges them.
* **Events.** `pickupSpawn {id,kind,x,y}`, `pickup {id,side,kind,x,y}`,
  `pickupFade {id,x,y}`, `shieldHit {side,absorbed,x,y}`,
  `shieldBreak {side,x,y}`, `lastStand {side,x,y}`,
  `allyCall {id,side,x,y,r,tele}`, `allyStrike {id,side,x,y,hit}`,
  `zoneWarn {id,kind,x,y,r,tele}`, `zoneHit {id,kind,x,y,sides}`, and `hit`
  with kind `'ally'` or `'zone'` (a zone hit has `side: null`). A hit that the
  shield takes fully is only a `shieldHit`.
* Zone entries: `{id, kind:'vent'|'storm', x, y, r, phase:'idle'|'warn'|'active', t, tele, ...}`.
  Strike entries: `{id, side, x, y, r, t, tele, lock}`.
* The arena AI takes orbs it can reach first (more on normal and hard), and
  steps out of warned zones and ally strike circles. Measure with
  `TWISTS=1 node dev/balance.mjs` (`MUTATOR=vents|storm|auto`, `SUPPORT=a,d`).
  `test/twists.test.js` checks the rules and the balance with twists.
* View: `src/gfx/arenaTwists.js` (orbs, auras, strike circles, vents, storm).
  It also puts buff chips under each fighter bar (OVERCHARGE and HASTE with
  the seconds left, AEGIS with the shield points, LAST STAND) and a shield
  segment on the HP bar (`twistHudModel(f)`; mounted with querySelector, no
  `ui.js` change).
* **Online.** Net protocol v2 does not send pickups, zones, strikes, buffs or
  shields. Online play is not in `main.js` yet. When it is, an online duel
  must use `twists: null` and support 0 until the protocol sends this state.

## 3. Module map and API contracts

All source is ES modules in `src/`. Pure logic modules (`src/data`,
`src/rules`, `src/combat`) must NOT import three.js or touch the DOM, so
`node --test` can test them. Graphics modules import from `'three'` and
`'three/addons/...'` (import map).

```
src/data/units.js      UNIT TYPES (shared, stats)          [owner: lead]
src/data/board.js      board layout, start positions        [owner: lead]
src/rules/game.js      board rules engine                   [owner: rules agent]
src/rules/ai.js        board AI                             [owner: rules agent]
src/combat/sim.js      arena simulation                     [owner: combat agent]
src/combat/ai.js       arena AI                             [owner: combat agent]
src/gfx/models.js      procedural unit models               [owner: models agent]
src/gfx/fx.js          particles, projectile visuals        [owner: models agent]
src/gfx/env.js         sky, materials, shared look          [owner: models agent]
src/gfx/renderer.js    WebGL renderer + post-processing     [owner: scenes agent]
src/gfx/boardView.js   3D board scene                       [owner: scenes agent]
src/gfx/arenaView.js   3D arena scene                       [owner: scenes agent]
src/ui/ui.js           menus, HUD, overlays                 [owner: ui agent]
src/ui/styles.css      all CSS                              [owner: ui agent]
src/ui/input.js        keyboard/mouse/touch/gamepad         [owner: ui agent]
src/audio/audio.js     procedural music + sfx               [owner: ui agent]
src/main.js            game flow / glue                     [owner: lead]
src/index.html         page template                        [owner: lead]
```

### 3.1 `src/rules/game.js`

State is a plain JSON-serializable object. Functions MUTATE the state given
to them. Use `cloneGame` for AI search.

```js
export function createGame(opts?: { seed?: number, preset?: 'classic'|'skirmish' }): GameState
export function cloneGame(s: GameState): GameState
export function luminanceAt(s, col, row): number          // 0..1
export function pieceAt(s, col, row): Piece | null
export function legalMoves(s, pieceId): Array<{col,row,attack:boolean,path:Array<[c,r]>}>
export function applyMove(s, pieceId, col, row): ActionResult
export function legalSpells(s): Array<SpellId>             // castable now by s.turn
export function spellTargets(s, spellId, partial?: object): Array<object>
     // returns the legal next choices; see "spell args" below
export function castSpell(s, spellId, args): ActionResult
export function resolveCombat(s, result: CombatResult): ActionResult
export function combatHpFor(s, pieceId, col, row): { hp, hpMax, bonus }

GameState = {
  turn: 'dawn'|'dusk', round: number, tidePhase: 0..7,
  pieces: { [id]: Piece }, board: (string|null)[9][9]  // board[row][col] = pieceId
  spellsUsed: { dawn: SpellId[], dusk: SpellId[] },
  pendingCombat: CombatSetup | null,
  winner: 'dawn'|'dusk'|'draw'|null,
  quietRounds: number, log: string[], seed: number,
  rules: Preset, dominate: {dawn,dusk}, captures: {dawn,dusk}   // see 1.1
}
Piece = { id, type, side, col, row, hp, alive, boundTurns }
ActionResult = { ok: boolean, error?: string, combat: CombatSetup|null,
                 events: Array<{type:string, ...}> }
   // events for presentation, e.g. {type:'move',pieceId,path},
   // {type:'spell',spell,...}, {type:'death',pieceId}, {type:'tide',phase},
   // {type:'win',side}
CombatSetup = {
  attacker: { pieceId|null, type, side, hp, hpMax, bonus, support },
  defender: { pieceId, type, side, hp, hpMax, bonus, support },
  col, row, luminance, isSpirit: boolean
}   // support: 0..2 neighbouring free allies (see 1.1); a Spirit attacker has 0
CombatResult = { attackerHp: number, defenderHp: number }  // <= 0 = dead
```

Spell args:
* `blink`: `{ pieceId, col, row }`
* `mend`: `{ pieceId }`
* `bind`: `{ pieceId }`
* `tideturn`: `{}`
* `transpose`: `{ pieceA, pieceB }`
* `rekindle`: `{ pieceId, col, row }`  (pieceId of a dead piece)
* `spirit`: `{ pieceId }` (enemy target)

While `pendingCombat` is set, only `resolveCombat` is valid. The turn
passes to the other side after the action (and after the combat, if any).

### 3.2 `src/rules/ai.js`

```js
export function chooseAction(s: GameState, side, level: 'easy'|'normal'|'hard'):
  { kind:'move', pieceId, col, row } | { kind:'spell', spell, args }
export function estimateCombat(attType, attHp, defType, defHp, luminance): number // P(attacker wins) 0..1
```

### 3.3 `src/combat/sim.js`

```js
export function createCombat(setup: CombatSetup, opts?: { seed?: number }): CombatState
export function stepCombat(c: CombatState, dt: number, inputs: { dawn: Input, dusk: Input }): CombatEvent[]
  // fixed-step internally (e.g. 1/120 s substeps); mutates c
export function combatResult(c): CombatResult   // valid when c.over
Input = { moveX, moveY, aimX, aimY, fire, dash? }

CombatState = {
  time, over: boolean, winner: 'dawn'|'dusk'|'draw'|null, luminance,
  arena: { w: 36, h: 22 },
  fighters: { dawn: Fighter, dusk: Fighter },
  projectiles: Array<{ id, kind, side, x, y, vx, vy, r, life }>,
  hazards: Array<{ id, kind:'beam'|'nova'|'cone'|'wave'|'melee', side, x, y,
                   angle, length, width, radius, t, duration, phase:'charge'|'active' }>,
  pillars: Array<{ id, x, y, r, height, solid }>,
  attackerSide: 'dawn'|'dusk'
}
Fighter = { side, type, x, y, r, facing (radians), hp, hpMax, speed,
            cooldown, cooldownMax, attacking: 0..1, hurt: 0..1, moving: bool,
            status: { slow: seconds, ... },
            dashT,        // seconds left of the dash burst (0 = not dashing; invulnerable while > 0)
            dashCd,       // seconds until the dash is ready
            dashCdMax,    // dash cooldown of this fighter
            counterT }    // > 0: the next hit is a counter hit
CombatEvent = { type: 'fire'|'hit'|'block'|'death'|'pillarUp'|'pillarDown'|'charge'|'dash'|'dodge',
                side?, kind?, x?, y?, damage?, ... }
  // hit:   { side (attacker), target, kind, x, y, damage, kill?: true, crit?: true }
  //        kill = this hit took the target to 0 HP; crit = counter hit after a perfect dodge
  // dash:  { side, x, y, angle }   at the start of a dash (angle = dash direction)
  // dodge: { side, x, y }          an attack touched the dashing fighter (one per attack;
  //                                 a spread volley is one attack). side = the dodger
```

### 3.4 `src/combat/ai.js`

```js
export function combatInput(c: CombatState, side, level: 'easy'|'normal'|'hard'): Input
```

### 3.5 `src/gfx/models.js`, `fx.js`, `env.js`

Scale: one board square = 1 world unit. Models stand on y=0, about 0.7..1.0
units high (heavy units bigger, flyers hover). The arena scales them up.

```js
// models.js
export function createUnitModel(type: string, side): UnitModel
UnitModel = {
  root: THREE.Object3D,
  update(dt, anim: { time, moving: boolean, attacking: 0..1, hurt: 0..1,
                     facing?: number, dead?: number /*0..1 dissolve*/ }): void,
  setHighlight(mode: 'none'|'hover'|'selected'|'target'): void,
  dispose(): void
}
export function createPortrait(type, side): HTMLCanvasElement | string(dataURL)  // optional, for UI cards

// fx.js
export function createFx(scene): {
  burst(pos: THREE.Vector3, color, opts?): void,     // hit sparks
  ring(pos, color, radius, opts?): void,             // shockwaves, spell rings
  beam(from, to, color, width, duration): void,
  update(dt): void, clear(): void
}
export function createProjectileVisual(kind, side): THREE.Object3D   // with .userData.update(dt)

// env.js
export const PALETTE = { dawn: {...}, dusk: {...}, ... }
export function createBackdrop(scene, opts): { update(dt, t), setLuminance(L) }
   // starfield / nebula / floating motes
```

### 3.6 `src/gfx/renderer.js`, `boardView.js`, `arenaView.js`

```js
// renderer.js
export function createRenderer(canvas): {
  renderer: THREE.WebGLRenderer,
  render(scene, camera): void,   // with bloom post-processing when quality allows
  resize(): void, setQuality('low'|'high'): void
}
// boardView.js
export function createBoardView(gfx): {
  scene, camera,
  sync(game: GameState): void,              // create / remove / place models
  setHighlights(list: Array<{col,row,kind:'move'|'attack'|'spell'|'select'}>): void,
  setHover(col,row|null): void,
  animateMove(pieceId, path): Promise<void>,
  animateSpell(spell, args, game): Promise<void>,
  pick(clientX, clientY): { col, row } | null,
  update(dt): void, resize(w,h): void
}
// arenaView.js
export function createArenaView(gfx): {
  scene, camera,
  start(c: CombatState): void,
  update(dt, c: CombatState, events: CombatEvent[]): void,
  end(): void, resize(w,h): void,
  screenToArena(clientX, clientY): {x,y} | null   // for mouse aim
}
```

### 3.7 `src/ui/*` and `src/audio/audio.js`

```js
// ui.js — owns all DOM overlays inside #ui
export function createUI(root: HTMLElement, handlers): UI
handlers = { onStart(opts:{mode:'ai-dawn'|'ai-dusk'|'hotseat'|'demo', level}),
             onSpell(spellId), onCancel(), onRestart(), onMute(bool),
             onQuality(q), onEndTurnCombatSkip? }
UI = { showTitle(), hideTitle(), showHUD(game), updateHUD(game, info),
       showPieceCard(piece|null, game), showSpellMenu(spells|null),
       showMessage(text, ms?), showCombatHUD(c), updateCombatHUD(c), hideCombatHUD(),
       showCountdown(): Promise<void>, showWin(side|'draw', stats), showHelp() }

// input.js
export function createInput(canvas): {
  combatInput(side, opts:{ device:'auto'|'p1'|'p2', aimFrom?:{x,y}, screenToArena? }): Input,
  setDashState(ready: 0..1): void,   // cooldown ring on the touch Dash button
  // Dash keys: P1 Left Shift / E, P2 Period / Numpad 0 / Right Ctrl, mouse right button,
  // gamepad LT / LB / B, touch "Dash" button. Taps shorter than a frame are latched.
  setTouchControls(visible: boolean): void,
  onBoardTap(cb(clientX, clientY)), onBoardHover(cb), update(): void
}

// audio.js
export function createAudio(): {
  unlock(): void,                 // call on first user gesture
  setMusic(mode: 'title'|'board'|'combat'|'victory'|'none'): void,
  sfx(name: string, opts?: { side?, pan?, pitch? }): void,
  setMuted(b), muted: boolean
}
```

## 4. Look and feel

* Modern, clean, beautiful. Dark space backdrop with soft nebula, floating
  motes. Board = glossy dark glass tiles with thin emissive edges. Sun
  squares warm gold glow, moon squares cold violet glow, tide squares
  animate between them. Nexus squares have a slowly rotating rune ring.
* Units: smooth sculpted procedural models (designer miniature style, not
  low-poly) with small emissive accents and idle animation (bob, breathe,
  wing flap). Dawn = ivory porcelain + brass + one enamel accent for each unit.
  Dusk = obsidian + violet + magenta.
* Bloom post-processing, ACES tone mapping, soft shadows on high quality.
* UI: glassmorphism panels, a clean sans-serif (system font stack or one
  Google font), smooth CSS transitions. No pixel-art.
* Performance: 60 fps on a mid phone. Cap devicePixelRatio at 2 (1.5 on
  low quality). Share geometries and materials.

## 5. Development

* `npm run dev` -> serves the repo on http://localhost:8080. Open
  `/src/dev.html` (unbundled, real ES modules).
* `npm test` -> `node --test test/`.
* `npm run build` -> `dist/index.html` (single file).
* Use `jj` (not git) for version control.
