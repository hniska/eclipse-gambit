// Versus card: a short screen before each arena duel. It shows who fights, the HP bonus of
// the square, support, the stakes, the arena and (for a single human player) the chance to win.
// versusInfo() is pure (node tests). showVersus() builds its own DOM inside the given root.
import { pausableTimeout } from './pause.js';
import { UNITS } from '../data/units.js';
import { isNexus } from '../data/board.js';
import { estimateCombat } from '../rules/ai.js';
import { pctOf, toneOf } from './odds.js';

const SIDES = ['dawn', 'dusk'];

// One line per enemy attack type: what it does and what to do.
export const ATTACK_TIPS = {
  melee: 'Blade: it strikes close. Stay out of reach, or dash.',
  bolt: 'Bolts: fast shots. Move across the line of fire.',
  spread: 'Spread: a fan of shots. Go wide, or come close.',
  beam: 'Beam: it glows, then fires. Step aside.',
  nova: 'Nova: a blast all around it. Move away when it glows.',
  orb: 'Orbs: they follow you. Dash at the last moment.',
  cone: 'Breath: short range. Keep your distance.',
  wave: 'Wave: slow and wide. Dash through it.',
};
export const CONTROLS = {
  keys: 'Move WASD. Aim mouse. Fire click. Dash Shift.',
  touch: 'Left thumb moves. Right thumb aims and fires. Tap Dash to dodge.',
  two: 'P1: WASD, Space, Shift. P2: arrows, Enter, Period.',
};
const ARENA_NAME = { vents: 'Arena: fire vents', storm: 'Arena: storm' };

// Duel time on screen (ms), including the fade out.
export const VERSUS_MS = { first: 1700, stakes: 1400, normal: 1000, watch: 600 };

const unitOf = (t) => UNITS[t] || null;

// setup: CombatSetup. c: CombatState (optional; c.mutator, fighter forms).
// ctx: { humanSides, duelIndex (1 = first duel of the game), sessionIndex (1 = first duel with
//        a human in this page session; default duelIndex), isTouch, demo, leaderTypes, selftest }
export function versusInfo(setup, c, ctx = {}) {
  const humans = (ctx.humanSides || []).filter((s) => SIDES.includes(s));
  const duelIndex = ctx.duelIndex || 1;
  const bySide = {};
  for (const k of ['attacker', 'defender']) { const f = setup && setup[k]; if (f && SIDES.includes(f.side)) bySide[f.side] = { ...f, role: k }; }
  const leaderTypes = ctx.leaderTypes || null;
  const isLeader = (t) => (leaderTypes ? leaderTypes.includes(t) : !!(unitOf(t) && unitOf(t).leader));

  const sides = {};
  for (const side of SIDES) {
    const f = bySide[side];
    if (!f) { sides[side] = null; continue; }
    const u = unitOf(f.type);
    const bonus = +f.bonus || 0;
    const base = Math.max(1, (+f.hpMax || (u ? u.hp : 1)) - bonus);
    const form = c && c.fighters && c.fighters[side] && c.fighters[side].form;
    sides[side] = {
      name: u ? u.name : f.type,
      type: f.type,
      // Duel Rush (setup.arcade) has no board: no attacker / defender roles.
      role: setup.arcade ? (humans.includes(side) ? 'Champion' : 'Challenger')
        : setup.isSpirit && f.role === 'attacker' ? 'Spirit' : f.role === 'attacker' ? 'Attacker' : 'Defender',
      hpChipPct: Math.round((bonus / base) * 100),
      support: Math.max(0, Math.min(2, (f.support | 0) || 0)),
      hp: Math.max(0, Math.round(+f.hp || 0)),
      hpMax: Math.max(1, Math.round(+f.hpMax || base)),
      leader: isLeader(f.type),
      human: humans.includes(side),
      formName: form && form !== f.type && unitOf(form) ? unitOf(form).name : null,
    };
  }

  // Chance to win for exactly one human side.
  let odds = null;
  const a = setup && setup.attacker, d = setup && setup.defender;
  if (humans.length === 1 && !ctx.demo && a && d) {
    try {
      const sup = (f) => Math.max(0, Math.min(2, (f.support | 0) || 0)); // board-pace support, same as the board badge
      const p = estimateCombat(a.type, (+a.hp || 0) - (+a.bonus || 0), d.type, (+d.hp || 0) - (+d.bonus || 0), setup.luminance != null ? setup.luminance : 0.5, sup(a), sup(d));
      if (Number.isFinite(p)) odds = pctOf(humans[0] === a.side ? p : 1 - p); // same number as the board badge (1..99)
    } catch (e) { odds = null; }
  }

  const stakes = [];
  if ((a && isLeader(a.type)) || (d && isLeader(d.type))) stakes.push('LEADER DUEL');
  if (setup && !setup.arcade && setup.col != null && setup.row != null && isNexus(setup.col, setup.row)) stakes.push('NEXUS');
  if (setup && setup.isSpirit) stakes.push('SPIRIT');

  const mut = c && c.mutator;
  const arenaName = ARENA_NAME[mut] || null;

  // Tip about the enemy attack (single human only).
  let tipLine = null;
  if (humans.length === 1) {
    const enemy = humans[0] === 'dawn' ? 'dusk' : 'dawn';
    const ef = c && c.fighters && c.fighters[enemy];
    const et = (ef && (ef.form || ef.type)) || (bySide[enemy] && bySide[enemy].type);
    const atk = unitOf(et) && unitOf(et).combat.attack;
    tipLine = ATTACK_TIPS[atk] || null;
  }

  const sessionIndex = ctx.sessionIndex || duelIndex;
  let controlsLine = null;
  if (humans.length && sessionIndex <= 3) controlsLine = humans.length === 2 ? CONTROLS.two : ctx.isTouch ? CONTROLS.touch : CONTROLS.keys;

  let durationMs;
  if (ctx.selftest) durationMs = 0;
  else if (!humans.length) durationMs = VERSUS_MS.watch;
  else if (duelIndex <= 3) durationMs = VERSUS_MS.first;
  else if (stakes.length) durationMs = VERSUS_MS.stakes;
  else durationMs = VERSUS_MS.normal;

  return { sides, odds, stakes, arenaName, tipLine, controlsLine, durationMs };
}

// 'good' | 'even' | 'risky' colour class for a win chance in percent.
// The same buckets as the board badge (toneOf).
export function oddsClass(pct) {
  return toneOf(pct / 100);
}

// ───────────────────────────── DOM ─────────────────────────────
const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

function sideHtml(side, s, portrait) {
  if (!s) return `<div class="vs-side" data-side="${side}"></div>`;
  const chip = s.hpChipPct ? `<span class="vs-chip ${s.hpChipPct > 0 ? 'up' : 'down'}">${s.hpChipPct > 0 ? '+' : ''}${s.hpChipPct}% HP</span>` : '';
  const sup = s.support ? `<span class="vs-sup">${'<i></i>'.repeat(s.support)}${s.support} ${s.support === 1 ? 'ally' : 'allies'}</span>` : '';
  const pct = Math.max(0, Math.min(100, (s.hp / s.hpMax) * 100));
  const img = portrait ? `<img alt="" src="${esc(portrait)}">` : `<span class="vs-glyph">${esc(s.name.charAt(0))}</span>`;
  return `<div class="vs-side" data-side="${side}">
    <div class="vs-por">${img}</div>
    <div class="vs-meta">
      <div class="vs-role">${esc(s.role)}${s.human ? ' · You' : ''}</div>
      <div class="vs-name">${esc(s.name)}</div>
      ${s.formName ? `<div class="vs-form">Copies ${esc(s.formName)}</div>` : ''}
      <div class="vs-hp"><span class="vs-bar"><b style="width:${pct.toFixed(0)}%"></b></span><span class="vs-hpn">${s.hp} HP</span>${chip}</div>
      ${sup}
    </div>
  </div>`;
}

// Show the card. Resolves when it is gone (after info.durationMs, or earlier on a tap or key).
// portraits: { dawn, dusk } image URLs (optional).
export function showVersus(root, info, portraits = {}, isPaused = () => false) {
  const ms = Math.max(0, info && info.durationMs != null ? info.durationMs : 1000);
  if (!root || !ms || typeof document === 'undefined') return Promise.resolve();
  const short = ms < 900;
  const fade = short ? 200 : 300;
  const el = document.createElement('div');
  el.className = 'eg-versus' + (short ? ' short' : '');
  el.style.setProperty('--vs-fade', fade + 'ms');
  const stakes = (info.stakes || []).map((t) => `<span class="vs-badge">${esc(t)}</span>`).join('');
  const oc = info.odds != null ? oddsClass(info.odds) : '';
  el.innerHTML = `<div class="vs-card">
    ${stakes ? `<div class="vs-stakes">${stakes}</div>` : ''}
    <div class="vs-row">${sideHtml('dawn', info.sides.dawn, portraits.dawn)}<div class="vs-mid"><div class="vs-vs">VS</div></div>${sideHtml('dusk', info.sides.dusk, portraits.dusk)}</div>
    ${info.odds != null ? `<div class="vs-odds ${oc}">Your chance: <b>${info.odds}%</b><span class="vs-meter"><b style="width:${info.odds}%"></b></span></div>` : ''}
    ${info.arenaName ? `<div class="vs-arena">${esc(info.arenaName)}</div>` : ''}
    ${info.tipLine ? `<div class="vs-tip">${esc(info.tipLine)}</div>` : ''}
    ${info.controlsLine ? `<div class="vs-ctl">${esc(info.controlsLine)}</div>` : ''}
  </div>`;
  root.appendChild(el);
  const t0 = performance.now();
  return new Promise((resolve) => {
    let done = false, fadeTimer = 0, endTimer = 0;
    const finish = () => {
      if (done) return; done = true;
      if (fadeTimer) fadeTimer(); if (endTimer) endTimer();
      removeEventListener('keydown', onKey, true);
      el.remove();
      resolve();
    };
    const out = (d) => {
      if (fadeTimer) fadeTimer(); if (endTimer) endTimer();
      el.style.setProperty('--vs-fade', d + 'ms');
      el.classList.add('out');
      endTimer = pausableTimeout(finish, d, isPaused);
    };
    const skip = (e) => {
      if (performance.now() - t0 < 150 || el.classList.contains('out')) return;
      if (e && e.repeat) return;
      if (isPaused() || (e && (e.key === '?' || e.key === 'F1'))) return;
      if (e && e.cancelable) e.preventDefault();
      out(140);
    };
    const onKey = (e) => skip(e);
    el.addEventListener('pointerdown', skip);
    addEventListener('keydown', onKey, true);
    fadeTimer = pausableTimeout(() => out(fade), Math.max(0, ms - fade), isPaused);
  });
}
