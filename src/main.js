// ECLIPSE GAMBIT — game flow. Connects rules, combat, graphics, UI, input and audio.
//
// Phases:  title -> board turns <-> arena combat -> win screen
// One requestAnimationFrame loop renders the active view (board or arena)
// and steps the combat simulation when a combat is running.

import { createRenderer } from './gfx/renderer.js';
import { createBoardView } from './gfx/boardView.js';
import { createArenaView } from './gfx/arenaView.js';
import { createPortrait } from './gfx/models.js';
import * as G from './rules/game.js';
import { chooseAction } from './rules/ai.js';
import { createCombat, stepCombat, combatResult } from './combat/sim.js';
import { combatInput } from './combat/ai.js';
import { createUI } from './ui/ui.js';
import { createInput, boardCamKey } from './ui/input.js';
import { createAudio } from './audio/audio.js';
import { UNITS, SPELLS, LEADER } from './data/units.js';

const params = new URLSearchParams(location.search);
const SELFTEST = params.has('selftest');          // headless AI-vs-AI end-to-end run
// ?debug: collect runtime errors into <pre id="errors"> (read by headless tests).
let log = () => {};
if (params.has('debug')) {
  log = (msg) => {
    let el = document.getElementById('errors');
    if (!el) { el = document.createElement('pre'); el.id = 'errors'; el.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:9999;margin:0;padding:6px;max-height:40%;overflow:auto;background:#200c;color:#fbb;font:11px/1.3 monospace;white-space:pre-wrap;pointer-events:none'; document.body.appendChild(el); }
    el.textContent += msg + '\n';
  };
  addEventListener('error', (e) => log('error: ' + e.message + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno));
  addEventListener('unhandledrejection', (e) => log('rejection: ' + (e.reason && (e.reason.stack || e.reason))));
  const ce = console.error.bind(console), cw = console.warn.bind(console);
  console.error = (...a) => { log('console.error: ' + a.join(' ')); ce(...a); };
  console.warn = (...a) => { log('console.warn: ' + a.join(' ')); cw(...a); };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, SELFTEST ? 0 : ms));
const other = (side) => (side === 'dawn' ? 'dusk' : 'dawn');

// ───────────────────────────── setup ─────────────────────────────
const canvas = document.getElementById('scene');
let gfx;
try { gfx = createRenderer(canvas); } catch (e) { showNoWebGL(); throw e; }
// No WebGL (old device, hardware acceleration off): tell the player, do not show a blank page.
function showNoWebGL() {
  const ui = document.getElementById('ui');
  if (!ui) return;
  ui.innerHTML = '<div class="eg-screen eg-center eg-nowebgl" role="alert" style="pointer-events:auto">'
    + '<div class="eg-modal eg-glass" style="text-align:center;gap:10px"><h3>3D graphics are off</h3>'
    + '<p style="margin:0;line-height:1.5">Eclipse Gambit needs WebGL (3D graphics). This browser cannot start WebGL.</p>'
    + '<p style="margin:0;line-height:1.5;color:var(--ink-dim)">Turn on hardware acceleration in the browser settings, or use a different browser. Then reload the page.</p></div></div>';
}
const boardView = createBoardView(gfx);
const arenaView = createArenaView(gfx);
const audio = createAudio();
const input = createInput(canvas);

const app = {
  view: 'board',          // 'board' | 'arena'
  game: G.createGame({ seed: 1 }),
  mode: null,             // 'ai-dawn' | 'ai-dusk' | 'hotseat' | 'demo'
  level: 'normal',
  controllers: { dawn: 'ai', dusk: 'ai' },
  token: 0,               // increases on every new game; old async loops stop
  combat: null,           // running CombatState
  combatDevices: null,
  paused: false,
  stats: null,
};

const ui = createUI(document.getElementById('ui'), {
  onStart: (opts) => { audio.unlock(); startGame(opts); },
  onSpellButton: () => ui.showSpellMenu(G.legalSpells(app.game)),
  onUiClick: () => { audio.unlock(); audio.sfx('ui'); },
  onCountdownTick: (n) => audio.sfx(n > 0 ? 'countdown' : 'fight'),
  onSpell: (spellId) => human.beginSpell(spellId),
  onCancel: () => human.cancel(),
  onRestart: () => app.mode && startGame({ mode: app.mode, level: app.level }),
  onQuit: () => toTitle(),
  onMute: (m) => audio.setMuted(m),
  onQuality: (q) => gfx.setQuality(q === 'auto' ? autoQuality() : q),
  onPause: (p) => { app.paused = !!p; },
  // Help screen: a duel waits while it is open (see frame()). Let go of held keys, so that
  // nothing fires when it closes.
  onHelp: () => input.releaseAll?.(),
  isHotseatArena: () => !!(app.combat && app.combatDevices && app.combatDevices.dawn && app.combatDevices.dusk),
  onChoice: (value) => human.choose(value),
  onResetView: () => boardView.resetView(),
});

function autoQuality() {
  const coarse = matchMedia('(pointer: coarse)').matches;
  return coarse || Math.min(innerWidth, innerHeight) < 600 ? 'low' : 'high';
}

// Unlock audio on the first gesture (required on iOS / Chrome).
const unlock = () => { audio.unlock(); };
addEventListener('pointerdown', unlock, { once: false, passive: true });
addEventListener('keydown', unlock, { once: false });

// Portraits for UI cards (cached by models.js).
const portraitCache = {};
function portrait(type, side) {
  const key = type + side;
  if (!(key in portraitCache)) {
    try { portraitCache[key] = createPortrait ? createPortrait(type, side) : null; } catch { portraitCache[key] = null; }
  }
  return portraitCache[key];
}

// ───────────────────────────── render loop ─────────────────────────────
let last = performance.now();
function frame(now) {
  // RAF timestamps can be older than the last performance.now() value: never use a negative dt.
  const dt = Math.max(0, Math.min(0.1, (now - last) / 1000));
  last = now;
  input.update?.();
  if (app.view === 'arena' && app.combat) {
    if (ui.helpOpen?.()) arenaView.update(0, app.combat, []); // help is open: the duel waits
    else tickCombat(app.paused ? 0 : dt);
    gfx.render(arenaView.scene, arenaView.camera);
  } else {
    boardView.update(dt);
    gfx.render(boardView.scene, boardView.camera);
  }
  requestAnimationFrame(frame);
}

function onResize() {
  gfx.resize();
  boardView.resize(innerWidth, innerHeight);
  arenaView.resize(innerWidth, innerHeight);
  if (app.view === 'arena') arenaView.setInsets(arenaInsets());
}
addEventListener('resize', onResize);
addEventListener('orientationchange', () => setTimeout(onResize, 200));

// ───────────────────────────── game flow ─────────────────────────────
function controllersFor(mode) {
  switch (mode) {
    case 'ai-dawn': return { dawn: 'human', dusk: 'ai' };   // human plays Dawn
    case 'skirmish': return { dawn: 'human', dusk: 'ai' };
    case 'ai-dusk': return { dawn: 'ai', dusk: 'human' };   // human plays Dusk
    case 'hotseat': return { dawn: 'human', dusk: 'human' };
    default: return { dawn: 'ai', dusk: 'ai' };
  }
}

function toTitle() {
  app.token++;
  app.mode = null;
  app.combat = null;
  app.view = 'board';
  human.reset();
  input.setTouchControls(false);
  ui.setArenaMode?.(false);
  ui.hideCombatHUD?.();
  ui.showTitle();
  rushTitleRecord();
  audio.setMusic('title');
  app.game = G.createGame({ seed: (Math.random() * 1e9) | 0 });
  boardView.sync(app.game);
  boardView.setHighlights([]);
}

async function startGame({ mode, level }) {
  const token = ++app.token;
  app.combatPrep = null; app.twistOverride = null; if (mode === 'rush') return startRush(token, level || 'normal');
  app.mode = mode;
  app.level = level || 'normal';
  app.controllers = controllersFor(mode);
  app.game = G.createGame({ seed: (Math.random() * 1e9) | 0, preset: mode === 'skirmish' || (mode === 'demo' && params.get('preset') === 'skirmish') ? 'skirmish' : 'classic' }); // ?selftest&preset=skirmish
  app.stats = { combats: 0, spells: 0, turns: 0, start: performance.now() };
  app.view = 'board';
  app.combat = null;
  app.paused = false;
  human.reset();
  ui.hideTitle();
  ui.showHUD(app.game);
  boardFeel.reset(app.game);
  refreshHUD();
  boardView.sync(app.game);
  audio.setMusic('board');
  rivalOnGameStart();
  await turnLoop(token);
}

const alive = (token) => token === app.token;

async function turnLoop(token) {
  const g = () => app.game;
  while (alive(token) && !g().winner) {
    const side = g().turn;
    refreshHUD();
    audio.sfx('turn', { side });
    let action;
    if (app.controllers[side] === 'ai') {
      await sleep(app.mode === 'demo' ? 700 : 450);
      if (!alive(token)) return;
      action = chooseAction(G.cloneGame(g()), side, app.level);
      if (!action) { await sleep(300); continue; } // no legal action: rules pass the turn
      await previewAI(action, token);
    } else {
      ui.showMessage?.(`${side === 'dawn' ? 'Dawn' : 'Dusk'} to move`, 1200);
      action = await human.waitForAction(side);
    }
    if (!alive(token)) return;
    await performAction(action, token);
    app.stats.turns++;
  }
  if (alive(token)) finishGame();
}

// Show briefly what the AI is about to do, so a human can follow it.
async function previewAI(action, token) {
  if (SELFTEST) return;
  const g = app.game;
  if (action.kind === 'move') {
    const p = g.pieces[action.pieceId];
    boardView.setHighlights([
      { col: p.col, row: p.row, kind: 'select' },
      { col: action.col, row: action.row, kind: G.pieceAt(g, action.col, action.row) ? 'attack' : 'move', label: boardFeel.warnAI(action) },
    ]);
    ui.showPieceCard(p, g, { portrait: portrait(p.type, p.side) });
  } else {
    ui.showMessage?.(`${sideName(g.turn)} casts ${SPELLS[action.spell].name}`, 1600);
  }
  await sleep(boardFeel.previewMs(action));
  if (alive(token)) boardView.setHighlights([]);
}

const sideName = (s) => (s === 'dawn' ? 'Dawn' : 'Dusk');

async function performAction(action, token) {
  const g = app.game;
  let res;
  if (action.kind === 'move') {
    const path = G.legalMoves(g, action.pieceId).find((m) => m.col === action.col && m.row === action.row)?.path;
    const piece = g.pieces[action.pieceId];
    res = G.applyMove(g, action.pieceId, action.col, action.row);
    if (!res.ok) { console.warn('illegal move', action, res.error); return; }
    audio.sfx('move', { side: piece.side });
    if (!SELFTEST) await boardView.animateMove(action.pieceId, path || [[piece.col, piece.row], [action.col, action.row]]);
  } else {
    res = G.castSpell(g, action.spell, action.args);
    if (!res.ok) { console.warn('illegal spell', action, res.error); return; }
    app.stats.spells++;
    audio.sfx('spell_' + action.spell, { side: other(g.turn) });
    if (!SELFTEST) await boardView.animateSpell(action.spell, action.args, g);
  }
  if (!alive(token)) return;
  handleEvents(res.events);
  if (res.combat) {
    const result = await runCombat(res.combat, token);
    if (!alive(token)) return;
    const r2 = G.resolveCombat(g, result);
    handleEvents(r2.events);
    if (!SELFTEST) await boardFeel.capture(r2.events, g, res.combat);
  }
  boardView.sync(g);
  refreshHUD();
}

function handleEvents(events = []) {
  rivalOnEvents(events);
  for (const e of events) {
    if (e.type === 'tide') audio.sfx('tide');
    if (e.type === 'death') audio.sfx('death');
  }
  boardFeel.onEvents(events, app.game);
}

function finishGame() {
  const g = app.game;
  audio.setMusic('victory');
  rivalOnGameEnd();
  audio.sfx(g.winner === 'draw' ? 'defeat' : 'victory');
  const humanSides = Object.keys(app.controllers).filter((s) => app.controllers[s] === 'human');
  const nexus = G.nexusControl ? G.nexusControl(g) : null;
  const alivePieces = (side) => Object.values(g.pieces).filter((p) => p.alive && p.side === side).length;
  const REASONS = { elimination: 'annihilation', nexus: 'nexus', bound: 'bound', quiet: 'stalemate', stuck: 'stalemate', domination: 'domination', captures: 'captures', leader: 'leader', timeout: 'timeout' };
  let reason = REASONS[g.winReason] || 'stalemate';
  if (!g.winReason && g.winner !== 'draw') reason = alivePieces(other(g.winner)) === 0 ? 'annihilation' : 'nexus';
  ui.showWin(g.winner, {
    reason,
    rounds: g.round,
    combats: app.stats.combats,
    piecesLeft: { dawn: alivePieces('dawn'), dusk: alivePieces('dusk') },
    captures: g.captures ? { ...g.captures } : { dawn: 16 - alivePieces('dusk'), dusk: 16 - alivePieces('dawn') },
  });
  if (SELFTEST) selftestReport();
  rushProfileAfterGame();
}

function refreshHUD() {
  const g = app.game;
  const side = g.turn;
  const isHuman = app.controllers[side] === 'human';
  const leaderAlive = Object.values(g.pieces).some((p) => p.alive && p.side === side && UNITS[p.type].leader);
  ui.updateHUD(g, {
    hint: isHuman ? human.hint() : `${rivalNameFor(side)} is thinking…`,
    cancel: isHuman && human.busy(),
    spellsEnabled: isHuman && human.active && leaderAlive && G.legalSpells(g).length > 0,
    thinking: !isHuman,
  });
  boardFeel.hud(g);
}

// ───────────────────────────── rival ─────────────────────────────
// A named rival with an arena fighting style and short barks, plus adaptive
// duel skill (single player against the AI only).
import { pickRival, skillStart, updateSkill, createBarker, duelOutcome, duelBarkKey } from './meta/rival.js';
import { createRivalUI, readAdaptivePref } from './ui/rivalUI.js';
import { lerpLevel, styleKnobs } from './combat/ai.js';

const RIVAL_MODES = ['ai-dawn', 'ai-dusk', 'skirmish'];
const rivalUI = createRivalUI({ root: document.getElementById('ui'), getView: () => app.view, sfx: (n, o) => audio.sfx(n, o) });
rivalUI.installToggle();
const rivalState = { token: -1, say: null, aiSide: null, combat: null, hpBefore: 0, nexusHeld: false, knobs: null, knobsFor: null, adaptive: true };

function rivalOnGameStart() {
  rivalUI.clear();
  const humans = ['dawn', 'dusk'].filter((s) => app.controllers[s] === 'human');
  if (SELFTEST || humans.length !== 1 || !RIVAL_MODES.includes(app.mode)) { app.rival = null; return; }
  const seed = (Math.random() * 1e9) | 0;
  app.rival = pickRival(seed);
  app.skillBase = skillStart(app.level);
  app.skill = app.skillBase;
  Object.assign(rivalState, {
    token: app.token, say: createBarker({ rival: app.rival, seed: seed ^ 0x5bd1e995 }), aiSide: other(humans[0]),
    combat: null, hpBefore: 0, nexusHeld: false, knobs: null, knobsFor: null, adaptive: readAdaptivePref() === 'adaptive',
  });
  const token = app.token;
  setTimeout(() => { if (token === app.token && app.rival) rivalBark('intro', { tip: app.rival.tip, ms: 3600 }); }, 600);
}

function rivalBark(key, opts = {}) {
  if (!app.rival || rivalState.token !== app.token || !rivalState.say) return null;
  const text = rivalState.say(key, { turn: app.stats ? app.stats.turns : 0 });
  const token = app.token;
  if (text) rivalUI.bark(app.rival, text, { side: rivalState.aiSide, valid: () => token === app.token, ...opts });
  return text;
}

// The thinking text names the rival on the rival's turn.
function rivalNameFor(side) {
  return app.rival && rivalState.token === app.token && side === rivalState.aiSide ? app.rival.name : sideName(side);
}

// Arena knobs for an AI fighter: the rival style on top of the (adaptive) skill.
// Computed once per duel. Duel Rush and games without a rival use app.level.
function arenaLevelFor(side) {
  if (!app.rival || app.mode === 'rush' || rivalState.token !== app.token) return app.level;
  const c = app.combat;
  if (!rivalState.knobs || rivalState.knobsFor !== c) {
    rivalState.knobs = styleKnobs(lerpLevel(rivalState.adaptive ? app.skill : app.skillBase), app.rival.style);
    rivalState.knobsFor = c;
  }
  return rivalState.knobs;
}

function rivalOnEvents(events) {
  if (!app.rival || rivalState.token !== app.token || !events.length) return;
  const g = app.game, ai = rivalState.aiSide;
  const sideOf = (id) => (id && g.pieces[id] ? g.pieces[id].side : null);
  for (const e of events) {
    if (e.type === 'combat' && e.combat) {
      const c = e.combat, humanF = c.attacker.side === ai ? c.defender : c.attacker;
      rivalState.combat = c;
      rivalState.hpBefore = humanF.pieceId && g.pieces[humanF.pieceId] ? g.pieces[humanF.pieceId].hp : null;
    }
  }
  // Duel result: from the resolveCombat events.
  if (events.some((e) => e.type === 'combatEnd' || e.type === 'death') && rivalState.combat) {
    const c = rivalState.combat;
    rivalState.combat = null;
    const out = duelOutcome(events, c, ai, sideOf);
    if (out === 'human' || out === 'ai') {
      app.skill = updateSkill(app.skill, app.skillBase, out === 'human');
      const humanF = c.attacker.side === ai ? c.defender : c.attacker;
      const aiF = c.attacker.side === ai ? c.attacker : c.defender;
      const hero = (humanF.pieceId && g.pieces[humanF.pieceId]) || null;
      const lp = aiF.pieceId && g.pieces[aiF.pieceId];
      const leader = lp ? { isLeader: !!UNITS[lp.type].leader, alive: lp.alive, hp: lp.hp, maxHp: G.maxHpOf(lp) } : null;
      const regen = hero ? events.filter((e) => e.type === 'regen' && e.pieceId === hero.id).reduce((n, e) => n + (e.gained || 0), 0) : 0;
      rivalBark(duelBarkKey({ out, hero, hpBefore: rivalState.hpBefore, regen, leader }));
    }
  }
  for (const e of events) {
    if (e.type === 'spell' && e.side === ai) rivalBark('aiCasts');
    if (e.type === 'dominate' && e.side === ai) rivalBark('aiDominates');
  }
  const held = (G.nexusControl(g)[other(ai)] || 0) >= 3;
  if (held && !rivalState.nexusHeld) rivalBark('playerNexus3');
  rivalState.nexusHeld = held;
}

function rivalOnGameEnd() {
  const g = app.game;
  if (!app.rival || rivalState.token !== app.token || !g.winner || g.winner === 'draw') return;
  rivalUI.clear();
  rivalBark(g.winner === rivalState.aiSide ? 'gameWinAi' : 'gameWinPlayer', { ms: 3000, win: true });
}

// ───────────────────────────── human board input ─────────────────────────────
// A small state machine: idle -> piece selected -> target chosen.
// Spells: spell chosen -> pick each argument in turn (pieces / squares / list).
const SPELL_STEPS = {
  blink: ['pieceId', 'square'],
  mend: ['pieceId'],
  bind: ['pieceId'],
  tideturn: [],
  transpose: ['pieceA', 'pieceB'],
  rekindle: ['pieceId:list', 'square'],
  spirit: ['pieceId'],
};

const EARLY_TAP_MS = 700;
const human = (() => {
  let resolveAction = null;
  let earlyTap = null;     // { col, row, at }: a tap shortly before the human turn opened
  let side = null;
  let selected = null;     // pieceId
  let moves = [];
  let spell = null;        // { id, args, step, choices }

  function reset() {
    resolveAction = null; side = null; selected = null; moves = []; spell = null; earlyTap = null;
    boardView.setHighlights([]);
    ui.showSpellMenu?.(null);
  }
  function waitForAction(s) {
    side = s;
    selected = null; moves = []; spell = null;
    // Set the resolver first: then the hint asks for a piece at once ("Select one of your pieces").
    const p = new Promise((res) => { resolveAction = res; });
    refreshHUD();
    // A tap on an own piece just before the turn opened (end of the AI move) selects it now.
    const t = earlyTap; earlyTap = null;
    if (t && performance.now() - t.at < EARLY_TAP_MS) {
      const q = G.pieceAt(app.game, t.col, t.row);
      if (q && q.side === side && !q.bound) select(q.id);
    }
    return p;
  }
  // Tap while the board waits for the AI (no human input open yet).
  function earlyTapAt(col, row) {
    if (resolveAction || app.view !== 'board' || app.paused || !app.mode) return;
    if (!Object.values(app.controllers || {}).includes('human')) return;
    earlyTap = { col, row, at: performance.now() };
  }
  function done(action) {
    const r = resolveAction;
    resolveAction = null; selected = null; moves = []; spell = null;
    boardView.setHighlights([]);
    ui.showPieceCard(null, app.game);
    ui.showSpellMenu?.(null);
    refreshHUD(); // no stale odds hint or Cancel button through the duel and the capture
    r && r(action);
  }
  function hint() {
    if (!resolveAction) return '';
    if (spell) return spellHint();
    if (selected) return boardFeel.selectHint(moves) || 'Choose a target square';
    return 'Select one of your pieces';
  }
  function spellHint() {
    const step = SPELL_STEPS[spell.id][spell.step] || '';
    if (step.startsWith('square')) return `${SPELLS[spell.id].name}: choose a square`;
    if (step === 'pieceB') return `${SPELLS[spell.id].name}: choose the second piece`;
    return `${SPELLS[spell.id].name}: choose a piece`;
  }

  function select(pieceId) {
    const g = app.game;
    selected = pieceId;
    moves = G.legalMoves(g, pieceId);
    const p = g.pieces[pieceId];
    boardView.setHighlights([
      { col: p.col, row: p.row, kind: 'select' },
      ...moves.map((m) => ({ col: m.col, row: m.row, kind: m.attack ? 'attack' : 'move', label: m.attack ? boardFeel.badge(pieceId, m) : undefined })),
    ]);
    audio.sfx('select', { side: p.side });
    ui.showPieceCard(p, g, { portrait: portrait(p.type, p.side) });
    refreshHUD();
  }

  function tap(col, row) {
    if (!resolveAction) return earlyTapAt(col, row);
    if (app.view !== 'board' || app.paused) return;
    const g = app.game;
    if (spell) return spellTap(col, row);
    const p = G.pieceAt(g, col, row);
    if (selected) {
      const m = moves.find((mv) => mv.col === col && mv.row === row);
      if (m) return done({ kind: 'move', pieceId: selected, col, row });
      if (p && p.side === side && p.id !== selected) return select(p.id);
      selected = null; moves = [];
      boardView.setHighlights([]);
      ui.showPieceCard(p || null, g, p ? { portrait: portrait(p.type, p.side) } : undefined);
      refreshHUD();
      return;
    }
    if (p && p.side === side) {
      if (p.bound) { audio.sfx('invalid'); ui.showMessage?.('This piece is bound until the tide turns', 1600); return; }
      return select(p.id);
    }
    if (p) ui.showPieceCard(p, g, { portrait: portrait(p.type, p.side) });
  }

  // ── spells ──
  function beginSpell(id) {
    if (!resolveAction) return;
    const g = app.game;
    if (!G.legalSpells(g).includes(id)) { audio.sfx('invalid'); return; }
    selected = null; moves = [];
    spell = { id, args: {}, step: 0 };
    ui.showSpellMenu?.(null);
    nextSpellStep();
  }
  function nextSpellStep() {
    const g = app.game;
    const steps = SPELL_STEPS[spell.id];
    if (spell.step >= steps.length) {
      return done({ kind: 'spell', spell: spell.id, args: spell.args });
    }
    const choices = G.spellTargets(g, spell.id, spell.args) || [];
    spell.choices = choices;
    if (!choices.length) {
      audio.sfx('invalid');
      ui.showMessage?.('No valid target for this spell', 1500);
      spell = null; boardView.setHighlights([]); refreshHUD();
      return;
    }
    const step = steps[spell.step];
    if (step === 'pieceId:list') {
      // Choose a fallen piece from a list (they are not on the board).
      ui.showChoice?.(`${SPELLS[spell.id].name}: choose a fallen piece`, choices.map((c) => {
        const p = g.pieces[c.pieceId];
        return { value: c, label: UNITS[p.type].name, portrait: portrait(p.type, p.side) };
      }));
      if (!ui.showChoice) choose(choices[0]); // fallback: first one
      refreshHUD();
      return;
    }
    boardView.setHighlights(choices.map((c) => {
      const sq = squareOfChoice(c);
      return { col: sq.col, row: sq.row, kind: 'spell' };
    }));
    refreshHUD();
  }
  function squareOfChoice(c) {
    if (c.col != null) return c;
    const id = c.pieceId ?? c.pieceA ?? c.pieceB;
    const p = app.game.pieces[id];
    return { col: p.col, row: p.row };
  }
  function spellTap(col, row) {
    const c = spell.choices?.find((ch) => { const sq = squareOfChoice(ch); return sq.col === col && sq.row === row; });
    if (!c) { audio.sfx('invalid'); return; }
    choose(c);
  }
  function choose(c) {
    if (!spell) return;
    Object.assign(spell.args, c);
    spell.step++;
    audio.sfx('select', { side });
    nextSpellStep();
  }
  function cancel() {
    if (!resolveAction) return;
    spell = null; selected = null; moves = [];
    boardView.setHighlights([]);
    ui.showSpellMenu?.(null);
    ui.showPieceCard(null, app.game);
    refreshHUD();
  }
  function hover(col, row) {
    boardView.setHover(col == null ? null : col, row);
    if (resolveAction && selected && !spell) boardFeel.hoverHint(selected, moves, col, row, hint);
  }
  const busy = () => !!(spell || selected);
  return { reset, waitForAction, tap, hint, busy, beginSpell, cancel, choose, hover, get active() { return !!resolveAction; } };
})();

input.onBoardTap((x, y) => {
  if (app.view !== 'board') return;
  const sq = boardView.pick(x, y);
  if (sq) human.tap(sq.col, sq.row);
});
input.onBoardHover((x, y) => {
  if (app.view !== 'board') return;
  const sq = boardView.pick(x, y);
  human.hover(sq ? sq.col : null, sq ? sq.row : null);
});
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') human.cancel();
  if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) return;
  const ev = boardCamKey(e.code, e.key);
  if (ev && cameraEvent(ev)) e.preventDefault();
});

// Camera gestures and keys. Board: orbit / zoom / pan. Arena: wheel or +/- sets the follow zoom.
function cameraEvent(ev) {
  if (app.paused || ui.modalOpen?.()) return false;
  if (app.view === 'board') {
    switch (ev.type) {
      case 'orbit': boardView.orbit(ev.dx, ev.dy); break;
      case 'pan': boardView.pan(ev.dx, ev.dy); break;
      case 'zoom': boardView.zoomBy(ev.factor, ev.x, ev.y); break;
      case 'rotate': boardView.rotate(ev.d); break;
      case 'tilt': boardView.tilt(ev.d); break;
      case 'reset': boardView.resetView(); break;
      default: return false;
    }
    return true;
  }
  if (app.view === 'arena') {
    if (ev.type === 'zoom') { arenaView.adjustZoom(ev.factor); return true; }
    if (ev.type === 'reset') { arenaView.resetZoom(); return true; }
  }
  return false;
}
input.onCamera(cameraEvent);

// ───────────────────────────── board feel ─────────────────────────────
// Win-chance badges and hints, the AI attack warning, the capture cinematic, the board announcer
// (callouts in .eg-callout) and the domination / captures / round HUD.
import { estimateCombat } from './rules/ai.js';
import { predictAttack, defenderView, oddsHint, aiAttackMessage } from './ui/odds.js';
import { planCapture } from './gfx/capturePlan.js';
import { createAnnouncer, infoOf } from './ui/announcer.js';
import { createBoardHud, hudModel, domWarnings } from './ui/boardHud.js';

const boardFeel = (() => {
  const uiRoot = document.getElementById('ui');
  const announcer = createAnnouncer();
  const hudExtra = createBoardHud(uiRoot);
  const nowS = () => performance.now() / 1000;
  let prevInfo = null, holdUntil = 0, callout = null, hoverKey = '';
  const predict = (attackerId, col, row) => predictAttack(G, estimateCombat, app.game, attackerId, col, row);

  // Badge label of one attack move of the selected piece. (The hint line explains the percent;
  // the old first-time toast said the same and covered the status panel on a phone.)
  function badge(attackerId, m) {
    const pr = predict(attackerId, m.col, m.row);
    if (!pr) return undefined;
    return { text: pr.pct + '%', tone: pr.tone };
  }
  const humanTarget = (action) => {
    if (!action || action.kind !== 'move') return null;
    const d = G.pieceAt(app.game, action.col, action.row);
    return d && app.controllers[d.side] === 'human' ? d : null;
  };
  // The AI attacks a human piece: warn with the human chance, and label the target tile with it.
  function warnAI(action) {
    const d = humanTarget(action);
    if (!d) return undefined;
    const pr = defenderView(predict(action.pieceId, action.col, action.row));
    if (!pr) return undefined;
    const att = app.game.pieces[action.pieceId];
    ui.showMessage?.(aiAttackMessage(att.side, d.type, pr.pct), 1800);
    return { text: pr.pct + '%', tone: pr.tone };
  }
  const previewMs = (action) => (humanTarget(action) ? 850 : 550);
  const selectHint = (moves) => (moves && moves.some((m) => m.attack) ? 'Choose a square. The % is your chance to win.' : null);
  // Hover over an attack square of the selected piece: the hint line shows the odds.
  function hoverHint(selected, moves, col, row, hint) {
    const m = col != null && moves.find((mv) => mv.attack && mv.col === col && mv.row === row);
    const key = m ? `${selected}@${col},${row}` : '';
    if (key === hoverKey) return;
    hoverKey = key;
    const d = m && G.pieceAt(app.game, col, row);
    const pr = d && predict(selected, col, row);
    ui.setHint?.(pr ? oddsHint(pr, UNITS[d.type].name) : hint(), true);
  }

  async function capture(events, game, combat) {
    const plan = planCapture(events, game, combat);
    if (!plan) return;
    holdUntil = nowS() + 0.45; // the callout comes in after the shatter
    await sleep(140);          // one beat to see the board again after the arena
    await boardView.animateCapture(plan, { sfx: (n, o) => audio.sfx(n, o) });
    if (app.game !== game) await new Promise(() => {}); // the player left this game: stop here, no stale sync
  }

  function onEvents(events, game) {
    announcer.feed(events, game, prevInfo);
    prevInfo = infoOf(game);
  }

  function show(c) {
    if (!callout) {
      callout = document.createElement('div');
      callout.className = 'eg-callout';
      callout.setAttribute('role', 'status');
      callout.innerHTML = '<span></span>';
      uiRoot.appendChild(callout);
    }
    callout.firstChild.textContent = c.text;
    callout.dataset.tier = String(c.tier);
    callout.dataset.side = c.side || '';
    callout.classList.remove('go'); void callout.offsetWidth; callout.classList.add('go');
    if (c.tier === 2) audio.sfx('herald', { side: c.side || 'dawn' });
  }
  function pump() {
    requestAnimationFrame(pump);
    if (app.view !== 'board' || !app.mode) { callout?.classList.remove('go'); return; }
    if (nowS() < holdUntil || ui.modalOpen?.()) return;
    const c = announcer.next(nowS());
    if (c) show(c);
  }
  if (!SELFTEST) requestAnimationFrame(pump);

  function reset(game) {
    announcer.reset(game);
    prevInfo = infoOf(game);
    hoverKey = '';
    holdUntil = 0;
    callout?.classList.remove('go');
    hudExtra.update(game);
    domWarned = {};
  }
  let domWarned = {};
  const hud = (game) => {
    hoverKey = ''; hudExtra.update(game);
    const r = domWarnings(domWarned, hudModel(game), app.controllers);
    domWarned = r.state;
    if (!SELFTEST) for (const t of r.toasts) ui.showMessage?.(t, 4200);
  };

  return { reset, onEvents, capture, hud, badge, warnAI, previewMs, selectHint, hoverHint, announcer };
})();

// ───────────────────────────── combat ─────────────────────────────
// Screen space covered by the combat HUD (top) and the touch sticks (bottom, portrait).
function arenaInsets() {
  const i = ui.combatInsets?.() || { top: 0, bottom: 0 };
  return { top: i.top, bottom: Math.max(i.bottom, input.touchInsetBottom?.() || 0) };
}
// Arena twists for one duel (DESIGN.md 2.1). app.twistOverride (may be null) changes them.
// The first 2 duels of a game are plain arenas (no mutator).
// Online: net protocol v2 does not send twist state. When online duels use this path,
// return null here and set support to 0 until the protocol sends it (DESIGN.md 2.1).
function combatTwists(setup) {
  const o = app.twistOverride || {};
  return {
    pickups: o.pickups ?? true,
    lastStand: o.lastStand ?? true,
    mutator: o.mutator ?? ((app.stats?.combats ?? 0) <= 2 ? 'none' : 'auto'),
  };
}
let combatDone = null;
let lastSfx = {};

function sfxThrottled(name, opts, minMs = 50) {
  const now = performance.now();
  if (now - (lastSfx[name] || 0) < minMs) return;
  lastSfx[name] = now;
  audio.sfx(name, opts);
}

async function runCombat(setup, token) {
  app.stats.combats++;
  const c = createCombat(setup, { seed: (Math.random() * 1e9) | 0, twists: combatTwists(setup) });
  const humanSides = ['dawn', 'dusk'].filter((s) => app.controllers[s] === 'human');
  const devices = {};
  for (const s of humanSides) devices[s] = humanSides.length === 2 ? (s === 'dawn' ? 'p1' : 'p2') : 'auto';
  // A spirit fighter is always controlled by the AI unless its side is human.
  app.combatDevices = devices;
  if (app.combatPrep) app.combatPrep(c);

  if (SELFTEST) {
    // Fast headless resolution: AI on both sides, no rendering.
    let t = 0;
    while (!c.over && t < 120) {
      stepCombat(c, 1 / 30, { dawn: combatInput(c, 'dawn', 'normal'), dusk: combatInput(c, 'dusk', 'normal') });
      t += 1 / 30;
    }
    if (!c.over) { c.over = true; c.winner = 'draw'; }
    return combatResult(c);
  }

  // Start the arena before the versus card: it renders (and compiles its shaders) behind the card,
  // so the duel does not stall on its first frames after the countdown.
  app.view = 'arena';
  ui.setArenaMode?.(true);
  app.combat = c;
  app.combatRunning = false;
  arenaView.start(c);
  audio.sfx('combat_start');
  ui.showPieceCard(null, app.game);
  await drama.versus(setup, c, humanSides);
  if (!alive(token)) return { attackerHp: 1, defenderHp: 1 };

  ui.showCombatHUD(c, {
    portraits: {
      dawn: portrait(c.fighters.dawn.type, 'dawn'),
      dusk: portrait(c.fighters.dusk.type, 'dusk'),
    },
    names: { dawn: UNITS[c.fighters.dawn.type].name, dusk: UNITS[c.fighters.dusk.type].name },
    humanSides,
  });
  arenaView.setHumanSides(humanSides);
  input.setTouchControls(humanSides.length > 0 && input.isTouchDevice());
  arenaView.setInsets(arenaInsets());
  audio.setMusic('combat');
  await ui.showCountdown({ fast: drama.fastCountdown(humanSides) });
  if (!alive(token)) return { attackerHp: 1, defenderHp: 1 };
  app.combatRunning = true;

  await new Promise((res) => { combatDone = res; });
  if (!alive(token)) return { attackerHp: 1, defenderHp: 1 };

  await drama.result(c, { humanSides });
  input.setTouchControls(false);
  ui.hideCombatHUD();
  arenaView.end();
  app.combat = null;
  app.view = 'board';
  ui.setArenaMode?.(false);
  audio.setMusic('board');
  return combatResult(c);
}

// ───────────────────────────── duel drama ─────────────────────────────
// Versus card before a duel, live callouts (FIRST BLOOD, COMBO), knockout finisher (freeze, slow
// motion, callout, music duck), result breakdown (stat line, tip after a loss), low HP music filter.
// View and audio only: nothing here changes the combat sim.
import { createDuelTracker } from './ui/duelTracker.js';
import { versusInfo, showVersus } from './ui/versus.js';
import { tipFor } from './ui/tips.js';
import { slowmoScale, finishCallout, duelEndTiming } from './gfx/feel.js';
import { KEYS_P1, KEYS_P2 } from './ui/input.js';

const drama = (() => {
  let tracker = null, setupNow = null, overFor = null, danger = false, dangerWatch = 0, sessionDuels = 0;
  const humanSidesNow = () => Object.keys(app.combatDevices || {});
  // Fight keys (move, fire, dash) do not close the result banner: the player can still press them.
  const FIGHT_KEYS = new Set([...Object.values(KEYS_P1), ...Object.values(KEYS_P2)].flat());
  // The only person in the duel lost: the knockout words must not praise the enemy.
  const loneLoss = (c) => { const h = humanSidesNow(); return h.length === 1 && (c.winner === 'dawn' || c.winner === 'dusk') && c.winner !== h[0]; };
  function setDanger(on) {
    on = !!on;
    if (on === danger) return;
    danger = on;
    audio.setDanger?.(on);
    // The duel can end without drama.result (quit to title): switch the filter off then too.
    if (on && !dangerWatch) dangerWatch = setInterval(() => { if (!app.combat) setDanger(false); }, 500);
    if (!on && dangerWatch) { clearInterval(dangerWatch); dangerWatch = 0; }
  }
  function finish(c) {
    const w = c.winner;
    if (w !== 'dawn' && w !== 'dusk') return finishCallout({ draw: true });
    const s = tracker && tracker.summary(), f = c.fighters[w];
    const kh = s && (s.killHit || s.lastHit);
    return finishCallout({
      winner: w, winnerHpFrac: f.hpMax > 0 ? Math.max(0, f.hp) / f.hpMax : 1,
      winnerTaken: s ? s[w].taken : 1, winnerMinHpFrac: s ? s[w].minHpFrac : 1,
      killKind: kh && kh.side === w ? kh.kind : kh && kh.kind === 'zone' ? 'zone' : null,
      crit: !!(kh && kh.side === w && kh.crit), loserView: loneLoss(c),
    });
  }
  const typeOf = (c, side) => c.fighters[side].form || c.fighters[side].type;
  return {
    begin(c, setup) { tracker = createDuelTracker(c, setup); setupNow = setup; overFor = null; slowmo = 0; setDanger(false); },
    // Fast countdown (READY, FIGHT) after the first 3 duels of a game, or when no person fights.
    // Real seconds the knockout finisher stays in the arena (shorter with no person in the duel).
    isFightKey(code) { return FIGHT_KEYS.has(code); },
    holdTime() { return duelEndTiming({ humans: humanSidesNow().length }).hold; },
    skipHoldTime() { return duelEndTiming({ humans: humanSidesNow().length }).skipHold; },
    fastCountdown(humanSides) { return !humanSides.length || (app.stats?.combats || 0) > 3; },
    async versus(setup, c, humanSides) {
      this.begin(c, setup);
      if (humanSides.length) sessionDuels++;
      const info = versusInfo(setup, c, {
        humanSides, duelIndex: app.stats?.combats || 1, sessionIndex: sessionDuels,
        isTouch: !!input.isTouchDevice?.(), demo: app.mode === 'demo', selftest: SELFTEST,
      });
      if (!info.durationMs) return;
      audio.sfx('versus');
      await showVersus(document.getElementById('ui'), info, {
        dawn: portrait(c.fighters.dawn.type, 'dawn'), dusk: portrait(c.fighters.dusk.type, 'dusk'),
      }, () => !!ui.helpOpen?.());
    },
    tick(c) {
      if (!tracker || !c) return;
      tracker.tick(c);
      if (c.over) return;
      setDanger(humanSidesNow().some((sd) => { const f = c.fighters[sd]; return f && f.hp > 0 && f.hp < f.hpMax * 0.25; }));
    },
    // First frame with c.over: finisher sound, music duck, knockout callout in the arena.
    onOver(c) {
      if (overFor === c) return;
      overFor = c;
      audio.sfx('finisher');
      audio.duck?.(0.25, 1.2);
      const fc = finish(c);
      setTimeout(() => {
        if (app.combat === c) arenaView.callout?.(fc.text, { tier: Math.min(3, fc.tier + 1), side: c.winner, ms: 1500 });
      }, 180);
    },
    onCombatEvent(e) {
      if (!tracker) return;
      const list = tracker.callouts(e);
      if (e.kill || app.combat?.over) return;   // the knockout callout comes from onOver
      for (const co of list) {
        arenaView.callout?.(co.text, { tier: co.tier, side: co.side });
        audio.sfx('callout', { side: co.side });
      }
    },
    async result(c, { humanSides }) {
      setDanger(false);
      const winner = c.winner;
      const names = { dawn: UNITS[c.fighters.dawn.type].name, dusk: UNITS[c.fighters.dusk.type].name };
      const single = humanSides.length === 1;
      const lost = single && !humanSides.includes(winner) && winner !== 'draw';
      audio.sfx(lost ? 'defeat' : 'victory');
      const s = tracker && tracker.summary();
      const statSide = single ? humanSides[0] : winner === 'dusk' ? 'dusk' : 'dawn';
      const st = s && s[statSide];
      // Overkill (damage below 0 HP) does not count in the stat line.
      const over0 = (sd) => Math.max(0, -(c.fighters[sd]?.hp || 0));
      const statLine = st ? `Damage ${Math.round(Math.max(0, st.dealt - over0(other(statSide))))} · Taken ${Math.round(Math.max(0, st.taken - over0(statSide)))} · Dodges ${st.dodges} · ${Math.max(1, Math.round(s.time))} s` : null;
      let tip = null;
      if (lost && s) {
        const me = humanSides[0], foe = other(me);
        const mine = setupNow && (setupNow.attacker?.side === me ? setupNow.attacker : setupNow.defender);
        const bonusPct = mine && mine.hpMax ? Math.round(((+mine.bonus || 0) / Math.max(1, mine.hpMax - (+mine.bonus || 0))) * 100) : null;
        tip = tipFor(s, me, typeOf(c, me), typeOf(c, foe), { bonusPct });
      }
      const tm = duelEndTiming({ humans: humanSides.length, tip: !!tip, duel: app.stats?.combats || 1 });
      await ui.showCombatResult(winner, names, {
        title: lost ? 'DEFEAT' : undefined, callout: finish(c), statLine, tip,
        ms: tm.resultMs, skipMs: tm.skipMs, ignoreKey: (code) => FIGHT_KEYS.has(code),
      });
      tracker = null;
    },
  };
})();

let slowmo = 0;
// Knockout hold skip: the time of the last press. Presses held from the fight (repeat keys, fight keys)
// do not count; koOverAt is the first frame with c.over.
let koSkipAt = 0, koOverAt = Infinity;
const koPress = (e) => {
  if (!app.combat || !app.combat.over || !app.combatRunning || e.repeat || ui.helpOpen?.()) return;
  if (e.type === 'keydown' && (e.key === '?' || e.key === 'F1')) return;
  if (e.type === 'keydown' && drama.isFightKey(e.code)) return;
  koSkipAt = performance.now();
};
addEventListener('pointerdown', koPress, true);
addEventListener('keydown', koPress, true);
function tickCombat(dt) {
  const c = app.combat;
  if (c && c.over && koOverAt === Infinity) koOverAt = performance.now();
  if (c && !c.over) koOverAt = Infinity;
  if (!app.combatRunning) { arenaView.update(dt, c, []); return; }
  // knockout finisher: a short freeze, then slow motion that ramps back (view only)
  const simDt = c.over ? dt * slowmoScale(slowmo) : dt;
  const inputs = {};
  for (const side of ['dawn', 'dusk']) {
    const dev = app.combatDevices[side];
    if (dev) {
      const f = c.fighters[side];
      inputs[side] = input.combatInput(side, {
        device: dev,
        aimFrom: { x: f.x, y: f.y },
        screenToArena: (x, y) => arenaView.screenToArena(x, y),
        screenDir: (dx, dy) => arenaView.screenDirToArena(dx, dy),
      });
    } else {
      inputs[side] = combatInput(c, side, arenaLevelFor(side));
    }
  }
  const events = c.over ? [] : stepCombat(c, simDt, inputs);
  // Touch dash button ring: the single human fighter's dash cooldown.
  const touchSide = ['dawn', 'dusk'].find((s) => app.combatDevices[s] === 'auto');
  if (touchSide) { const f = c.fighters[touchSide]; input.setDashState?.(1 - f.dashCd / f.dashCdMax); }
  for (const e of events) playCombatEvent(e);
  arenaView.update(simDt, c, events);
  ui.updateCombatHUD(c);
  drama.tick(c, dt);
  if (c.over) {
    drama.onOver(c);
    slowmo += dt;
    // A tap or a key (not a fight key) pressed after skipHold ends the knockout hold early
    // (a press during the last fight moments does not count).
    const skip = koSkipAt - koOverAt > drama.skipHoldTime() * 1000;
    if ((slowmo > drama.holdTime() || skip) && combatDone) {
      const r = combatDone; combatDone = null; slowmo = 0; app.combatRunning = false; koOverAt = Infinity; r();
    }
  }
}

function playCombatEvent(e) {
  const pan = e.x != null ? Math.max(-1, Math.min(1, e.x / 18)) : 0;
  drama.onCombatEvent(e);
  switch (e.type) {
    case 'fire': sfxThrottled('fire_' + e.kind, { side: e.side, pan }, e.kind === 'cone' ? 120 : 40); break;
    case 'charge': sfxThrottled('fire_beam_charge', { side: e.side, pan }); break;
    case 'hit': {
      sfxThrottled(e.damage >= 15 || e.kill ? 'hit_heavy' : 'hit', { side: e.side, pan }, 45);
      if (e.crit) sfxThrottled('crit', { side: e.side, pan }, 60);
      // Low HP heartbeat, only for a fighter that a person controls.
      const tf = app.combat && e.target && app.combat.fighters[e.target];
      if (tf && tf.hp > 0 && tf.hp < tf.hpMax * 0.25 && app.combatDevices && app.combatDevices[e.target]) sfxThrottled('heartbeat', {}, 900);
      break;
    }
    case 'block': sfxThrottled('block', { pan }, 60); break;
    case 'death': audio.sfx('death', { side: e.side, pan }); audio.sfx('kill', { side: e.side, pan }); break;
    case 'dash': sfxThrottled('dash', { side: e.side, pan }, 80); break;
    case 'dodge': sfxThrottled('dodge', { side: e.side, pan }, 120); break;
    case 'pillarUp': case 'pillarDown': sfxThrottled('pillar', { pan }, 200); break;
    case 'pickupSpawn': sfxThrottled('pickup_spawn', { pan }, 200); break;
    case 'pickup': audio.sfx({ heal: 'pickup_heal', over: 'pickup_power', aegis: 'pickup_shield', haste: 'pickup_haste' }[e.kind] || 'pickup_heal', { side: e.side, pan }); break;
    case 'shieldHit': sfxThrottled('block', { pan }, 60); break;
    case 'shieldBreak': audio.sfx('shield_break', { side: e.side, pan }); break;
    case 'lastStand': audio.sfx('last_stand', { side: e.side, pan }); if (app.combatDevices && app.combatDevices[e.side]) sfxThrottled('heartbeat', {}, 900); break;
    case 'allyCall': sfxThrottled('ally_call', { side: e.side, pan }, 150); break;
    case 'allyStrike': audio.sfx('ally_strike', { side: e.side, pan }); break;
    case 'zoneWarn': sfxThrottled('zone_warn', { pan }, 150); break;
    case 'zoneHit': sfxThrottled('zone_hit', { pan }, 120); break;
    default: break;
  }
}

// ───────────────────────────── rush ─────────────────────────────
// Duel Rush: one champion fights a chain of duels (src/meta/rush.js). The board stays
// behind as a backdrop. Also the player profile (src/meta/profile.js): record against
// the AI, win streak and the rush best score, on the title and on the win screen.
import * as rush from './meta/rush.js';
import * as profile from './meta/profile.js';
import { createRushUI } from './ui/rushUI.js';

const rushUI = createRushUI(document.getElementById('ui'), { sfx: (name, o) => audio.sfx(name, o) });
const profileStore = (() => { try { return window.localStorage; } catch (_) { return null; } })();
let rushUrlChamp = params.get('champ');
const LEVELS = ['easy', 'normal', 'hard'];
// The title difficulty moves the enemy level one step down (Easy) or up (Hard).
function rushLevel(base, pref) {
  const shift = pref === 'easy' ? -1 : pref === 'hard' ? 1 : 0;
  return LEVELS[Math.max(0, Math.min(2, LEVELS.indexOf(base) + shift))];
}

async function startRush(token, level) {
  // The title difficulty (prefs or &level=) shifts each duel's AI level. The level argument
  // is only a fallback: Restart passes app.level, which is the last enemy level, not the pref.
  const pref = params.get('level') || ui.prefs?.level || level;
  app.mode = 'rush';
  app.stats = { combats: 0, spells: 0, turns: 0, start: performance.now() };
  app.view = 'board';
  app.combat = null;
  app.paused = false;
  human.reset();
  rushUI.close();
  ui.hideTitle();
  ui.hideHUD();
  ui.hideWin();
  input.setTouchControls(false);
  boardView.setHighlights([]);
  boardView.sync(app.game);
  audio.setMusic('board');

  let champ = rushUrlChamp;
  rushUrlChamp = null; // the URL champion (?champ=type) is for the first run only
  if (!(champ && UNITS[champ] && rush.championPool(UNITS[champ].side).includes(champ))) champ = null;
  let side = champ ? UNITS[champ].side : (params.get('side') === 'dusk' ? 'dusk' : 'dawn');
  const offersFor = (s) => rush.championOffers(rush.createRun({ side: s }));

  while (alive(token)) {
    // 1. Champion
    let type = champ;
    champ = null;
    if (!type) {
      const prof = profile.loadProfile(profileStore);
      const pick = await rushUI.pickChampion({ side, offers: offersFor(side), offersFor, portraits: portrait, best: prof.rush.best });
      if (!alive(token)) return;
      if (!pick) { toTitle(); return; }
      side = pick.side;
      type = pick.type;
    }
    const run = rush.createRun({ side });
    rush.pickChampion(run, type);
    app.rush = run;
    app.controllers = { [side]: 'human', [other(side)]: 'ai' };

    // 2. Duels
    let enemy = rush.nextEnemy(run);
    let ended = false;
    while (!run.over) {
      app.level = rushLevel(enemy.level, pref);
      app.twistOverride = { mutator: enemy.n >= 3 ? 'auto' : 'none' };
      app.combatPrep = (c) => rush.applyBoons(c.fighters[run.side], run.boons);
      const startHp = run.hp;
      ui.showMessage?.(enemy.boss ? `Duel ${enemy.n}. Boss: ${UNITS[enemy.type].name}` : `Duel ${enemy.n}`, 1300);
      const r = await runCombat(rush.duelSetup(run, enemy), token);
      app.combatPrep = null;
      if (!alive(token)) return;
      const scoreBefore = run.score;
      const res = rush.afterDuel(run, r, enemy, startHp);
      if (!res.win) break;
      const next = rush.nextEnemy(run);
      const choice = await rushUI.between({ run, result: res, enemyNext: next, offers: rush.boonOffers(run), portraits: portrait, scoreBefore });
      if (!alive(token)) return;
      if (choice === 'end' || !choice) { run.over = true; ended = true; break; }
      rush.chooseBoon(run, choice);
      enemy = next;
    }
    app.twistOverride = null;

    // 3. Run over: keep the best score
    const prof = profile.loadProfile(profileStore);
    const { newBest } = profile.recordRush(prof, { score: run.score, duels: run.won });
    profile.saveProfile(profileStore, prof);
    rushUI.renderTitleRecord(prof);
    const next = await rushUI.over({ run, best: prof.rush.best, newBest, ended, portraits: portrait });
    if (!alive(token)) return;
    if (next !== 'again') { toTitle(); return; }
  }
}

// After a board game: count it in the profile and show the record on the win screen.
function rushProfileAfterGame() {
  try {
    const humanSides = Object.keys(app.controllers).filter((s) => app.controllers[s] === 'human');
    const prof = profile.loadProfile(profileStore);
    const rec = profile.recordGame(prof, { mode: app.mode, humanSides, winner: app.game.winner });
    if (!rec) return;
    profile.saveProfile(profileStore, prof);
    rushUI.appendWinRecord(profile.winRecordLine(prof, rec));
    rushUI.renderTitleRecord(prof);
  } catch (e) { console.warn('profile', e); }
}

// Title screen: close any rush screen and show the profile line.
function rushTitleRecord() {
  rushUI.close();
  rushUI.renderTitleRecord(profile.loadProfile(profileStore));
}

// ───────────────────────────── self test ─────────────────────────────
function selftestReport() {
  const g = app.game;
  const el = document.createElement('pre');
  el.id = 'selftest';
  el.textContent = JSON.stringify({ winner: g.winner, rounds: g.round, turns: app.stats.turns, combats: app.stats.combats, spells: app.stats.spells });
  document.body.appendChild(el);
}

// ───────────────────────────── boot ─────────────────────────────
ui.applyPrefs();
onResize();
boardView.sync(app.game);
requestAnimationFrame(frame);
if (SELFTEST) {
  startGame({ mode: 'demo', level: params.get('level') || 'normal' });
} else if (params.get('autostart')) {
  // Debug: start a game directly, e.g. ?autostart=demo or ?autostart=ai-dawn
  ui.hideTitle();
  startGame({ mode: params.get('autostart'), level: params.get('level') || 'normal' });
} else if (params.get('combat')) {
  // Debug: start one arena duel directly, e.g. ?combat=dawn_lancer,shade_reaver&human=dawn
  const [a, b] = params.get('combat').split(',');
  const humanSide = params.get('human');
  app.controllers = { dawn: humanSide === 'dawn' ? 'human' : 'ai', dusk: humanSide === 'dusk' ? 'human' : 'ai' };
  app.stats = { combats: 0, spells: 0, turns: 0 };
  app.mode = 'debug';
  ui.hideTitle();
  const sup = (params.get('support') || '0,0').split(',').map((v) => Math.max(0, Math.min(2, Math.floor(+v || 0)))), f = (type, side, support = 0) => ({ pieceId: null, type, side, hp: UNITS[type].hp, hpMax: UNITS[type].hp, bonus: 0, support });
  const L = Number(params.get('lum') ?? 0.5); app.twistOverride = { mutator: params.get('mutator') || undefined, pickups: params.get('pickups') === '0' ? false : undefined }; // ?combat&support=a,d&mutator=vents|storm|auto&pickups=0
  runCombat({ attacker: f(a, UNITS[a].side, sup[0]), defender: f(b, UNITS[b].side, sup[1] || 0), col: 4, row: 4, luminance: L, isSpirit: false }, app.token)
    .then((r) => {
      console.log('combat result', r);
      // ?debug: an AI-vs-AI duel can end in a few seconds; then the view returns to an empty board (no game HUD).
      log(`debug duel over: ${JSON.stringify(r)}; the view returned to the board. Reload to fight again.`);
    });
} else {
  ui.showTitle();
  rushTitleRecord();
  audio.setMusic('title');
}
window.__eclipse = { app, G, boardView, arenaView, ui, audio, input };
