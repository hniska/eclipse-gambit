// UI for ECLIPSE GAMBIT: title, board HUD, combat HUD, win screen, help, toasts.
// Vanilla DOM. All elements live inside the root (#ui). Styles are in styles.css.
import { UNITS, SPELLS, SPELL_IDS, LEADER, spellDesc } from '../data/units.js';
import { isHelpKey } from './input.js';
import { pausableSleep } from './pause.js';
import { NEXUS, luminance, tideLuminance, TIDE_STEPS } from '../data/board.js';

const SIDE_NAME = { dawn: 'Dawn', dusk: 'Dusk' };
const ATTACK_LABEL = {
  melee: 'Melee strikes', bolt: 'Bolts', spread: 'Spread shots', beam: 'Piercing beam',
  nova: 'Radiant burst', orb: 'Seeking orbs', cone: 'Breath cone', wave: 'Shockwave',
};
const ROLE_LABEL = {
  leader: 'Leader', melee: 'Fighter', ranged: 'Ranged', heavy: 'Heavy', flyer: 'Flyer',
  support: 'Support', mage: 'Mage', spirit: 'Spirit', mimic: 'Mimic',
};
const REASON_TEXT = {
  nexus: 'Held all five nexus squares at the same time.',
  annihilation: 'Every enemy piece has fallen.',
  stalemate: 'Many rounds passed with no fight. Nobody wins.',
  domination: 'Held most nexus squares for several rounds.',
  captures: 'Defeated six enemy pieces first.',
  timeout: 'The round limit came. The side with more captures, nexus squares, or health won.',
  leader: 'The enemy leader has fallen.',
  bound: 'Every enemy piece was bound at the start of its turn.',
};
const SPELL_ICON = {
  blink: 'M4 12h9M10 8l4 4-4 4M19 6v12',
  mend: 'M12 5v14M5 12h14',
  bind: 'M9 15l6-6M8.5 11.5a3 3 0 010-4.2l1-1a3 3 0 014.2 0M15.5 12.5a3 3 0 010 4.2l-1 1a3 3 0 01-4.2 0',
  tideturn: 'M20 12a8 8 0 11-3-6.2M20 4v4h-4',
  transpose: 'M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4',
  rekindle: 'M12 3c1 4 5 5 5 10a5 5 0 01-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-9z',
  spirit: 'M12 3l2.5 6 6.5.5-5 4.3 1.6 6.4L12 16.5 6.4 20.2 8 13.8 3 9.5l6.5-.5z',
};
const svgIcon = (d, cls = 'eg-ico') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const ICON = {
  menu: 'M4 7h16M4 12h16M4 17h16',
  close: 'M6 6l12 12M18 6L6 18',
  sound: 'M5 9v6h3l5 4V5L8 9H5zM17 9a4 4 0 010 6M19.5 6.5a8 8 0 010 11',
  mute: 'M5 9v6h3l5 4V5L8 9H5zM17 9l5 6M22 9l-5 6',
  help: 'M9.5 9a2.5 2.5 0 115 0c0 1.7-2.5 2-2.5 4M12 17h.01',
  play: 'M8 5v14l11-7z',
  redo: 'M20 12a8 8 0 11-3-6.2M20 4v4h-4',
  home: 'M4 11l8-7 8 7v8a1 1 0 01-1 1h-4v-6H9v6H5a1 1 0 01-1-1z',
  quality: 'M4 6h16v12H4zM8 10h8M8 14h5',
  view: 'M3 12a9 4 0 0018 0M3 12a9 4 0 0118 0M12 3v4M12 17v4M9.5 12a2.5 2.5 0 105 0 2.5 2.5 0 10-5 0',
};

const hex = (n) => '#' + n.toString(16).padStart(6, '0');
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const lerp = (a, b, t) => a + (b - a) * t;
function mix(c1, c2, t) { // colors as [r,g,b]
  return `rgb(${[0, 1, 2].map((i) => Math.round(lerp(c1[i], c2[i], t))).join(',')})`;
}
function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

function loadPrefs() {
  const d = { muted: false, quality: 'auto', level: 'normal' };
  try { return { ...d, ...JSON.parse(localStorage.getItem('eg.prefs') || '{}') }; } catch (_) { return d; }
}
function savePrefs(p) { try { localStorage.setItem('eg.prefs', JSON.stringify(p)); } catch (_) { /* ignore */ } }

// Percent HP bonus for a side on a square with luminance L (rules: 30% * (affinity - 0.5)).
export function lumBonusPct(side, L) {
  const aff = side === 'dawn' ? L : 1 - L;
  return Math.round(30 * (aff - 0.5));
}

export function createUI(root, handlers = {}) {
  let choiceValues = [];
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const H = (name, ...a) => { try { return handlers[name] && handlers[name](...a); } catch (e) { console.error(e); } };
  const prefs = loadPrefs();
  let lastGame = null;
  let toastTimer = 0;
  let countdownToken = 0;

  root.innerHTML = '';

  // ======================================================== TITLE
  const title = el(`
  <div class="eg-screen eg-title eg-hidden" role="main">
    <div class="eg-brand">
      <svg class="eg-emblem" viewBox="0 0 200 200" aria-hidden="true">
        <defs>
          <radialGradient id="egSun" cx="38%" cy="35%" r="75%"><stop offset="0" stop-color="#f4ead2"/><stop offset=".5" stop-color="#d9b36a"/><stop offset="1" stop-color="#a77932"/></radialGradient>
          <radialGradient id="egMoon" cx="60%" cy="40%" r="80%"><stop offset="0" stop-color="#4a3e58"/><stop offset=".7" stop-color="#2c2636"/><stop offset="1" stop-color="#1e1a26"/></radialGradient>
          <linearGradient id="egRim" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d9b36a"/><stop offset=".5" stop-color="#b08d4e"/><stop offset="1" stop-color="#a77932"/></linearGradient>
          <clipPath id="egClip"><circle cx="100" cy="100" r="46"/></clipPath>
        </defs>
        <g class="rays" stroke="url(#egRim)" stroke-width="2" stroke-linecap="round" opacity=".85">
          ${Array.from({ length: 24 }, (_, i) => { const a = (i * 15) * Math.PI / 180, r1 = 62, r2 = i % 2 ? 76 : 90; return `<line x1="${100 + Math.cos(a) * r1}" y1="${100 + Math.sin(a) * r1}" x2="${100 + Math.cos(a) * r2}" y2="${100 + Math.sin(a) * r2}"/>`; }).join('')}
        </g>
        <circle cx="100" cy="100" r="56" fill="none" stroke="url(#egRim)" stroke-width="1.5" opacity=".6"/>
        <circle cx="100" cy="100" r="46" fill="url(#egSun)"/>
        <g clip-path="url(#egClip)"><circle class="moon" cx="100" cy="100" r="42" fill="url(#egMoon)" stroke="url(#egRim)" stroke-width="2"/></g>
        <circle cx="100" cy="100" r="46" fill="none" stroke="rgba(255,255,255,.35)" stroke-width="1"/>
      </svg>
      <h1 class="eg-logo"><span>ECLIPSE</span><span>GAMBIT</span></h1>
      <p class="eg-sub">A duel of light and shadow</p>
    </div>
    <div class="eg-menu eg-glass">
      <div class="eg-modes">
        <button class="eg-btn dawn skirmish" data-mode="skirmish"><span class="tx">Quick Skirmish<small>8 pieces each. A short game.</small></span></button>
        <button class="eg-btn dawn" data-mode="ai-dawn"><span class="tx">Play as Dawn<small>Gold and light, versus the AI</small></span></button>
        <button class="eg-btn dusk" data-mode="ai-dusk"><span class="tx">Play as Dusk<small>Violet and shadow, versus the AI</small></span></button>
        <button class="eg-btn rush" data-mode="rush"><span class="tx">Duel Rush<small>Arcade. Duel after duel. Beat your best.</small></span></button>
        <button class="eg-btn both" data-mode="hotseat"><span class="tx">Two players<small>Share one device</small></span></button>
        <button class="eg-btn ghost" data-mode="demo"><span class="tx">Watch AI vs AI<small>Sit back and learn</small></span></button>
      </div>
      <div class="eg-row">
        <div class="grow"><div class="eg-label">Difficulty</div>
          <div class="eg-seg" data-seg="level"><button data-v="easy">Easy</button><button data-v="normal">Normal</button><button data-v="hard">Hard</button></div></div>
        <div class="grow"><div class="eg-label">Graphics</div>
          <div class="eg-seg" data-seg="quality"><button data-v="auto">Auto</button><button data-v="high">High</button><button data-v="low">Low</button></div></div>
      </div>
      <div class="eg-row">
        <button class="eg-btn ghost grow" data-act="help">${svgIcon(ICON.help, 'eg-ico ico')}<span class="tx">How to play</span><kbd class="eg-kbdhint" aria-hidden="true">?</kbd></button>
        <button class="eg-btn ghost grow" data-act="sound"><span class="ico-wrap"></span><span class="tx snd">Sound on</span></button>
      </div>
    </div>
    <div class="eg-foot">Best with sound on. Procedural music, made live.</div>
  </div>`);

  // ======================================================== BOARD HUD
  const hud = el(`
  <div class="eg-screen eg-hud eg-hidden">
    <div class="eg-top">
      <div class="eg-lbtns">
        <button class="eg-iconbtn eg-glass" data-act="menu" aria-label="Menu">${svgIcon(ICON.menu)}</button>
        <button class="eg-iconbtn eg-glass eg-viewbtn" data-act="resetview" aria-label="Reset view" title="Reset view (0)">${svgIcon(ICON.view)}</button>
        <button class="eg-iconbtn eg-glass eg-viewbtn eg-helpbtn" data-act="help" aria-label="Help" title="Help (?)">${svgIcon(ICON.help)}</button>
      </div>
      <div class="eg-banner eg-glass" data-side="dawn">
        <div class="eg-orb"></div>
        <div><h2>Dawn's turn</h2><p>Round 1</p></div>
      </div>
      <div class="eg-status eg-glass">
        <svg class="eg-tide" viewBox="0 0 64 64" aria-label="Tide"></svg>
        <div class="eg-statcol"><div class="eg-tidetxt"><b>Tide</b><span>Balanced</span></div><div class="eg-pips"></div></div>
      </div>
    </div>
    <div class="eg-bottom">
      <div class="eg-card eg-glass hide" data-side="dawn">
        <div class="eg-portrait"></div>
        <div class="main">
          <h3><span class="nm"></span><em class="role"></em></h3>
          <div class="eg-hp"><i></i></div>
          <div class="eg-stats"></div>
        </div>
        <p class="eg-blurb"></p>
        <div class="eg-lumline"></div>
      </div>
      <div class="eg-actions">
        <div class="eg-hintwrap">
          <div class="eg-hint eg-glass empty"></div>
          <button class="eg-cancel eg-hidden" data-act="cancel">Cancel</button>
        </div>
        <button class="eg-spellbtn eg-glass eg-hidden" data-act="spells" data-side="dawn" aria-label="Spells">${svgIcon(SPELL_ICON.spirit)}<span class="n">7</span></button>
      </div>
    </div>
    <div class="eg-spellmenu eg-glass hide" data-side="dawn"></div>
  </div>`);
  const pipsBox = hud.querySelector('.eg-pips');
  const pips = NEXUS.map(() => { const p = el('<i class="eg-pip"></i>'); pipsBox.appendChild(p); return p; });
  // Tide dial: 8 ticks around, orb in the centre.
  const tideSvg = hud.querySelector('.eg-tide');
  {
    let s = '<defs><radialGradient id="egOrbG" cx="35%" cy="30%" r="80%"><stop offset="0" stop-color="#fff" stop-opacity=".9"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>';
    s += '<circle cx="32" cy="32" r="28" fill="rgba(0,0,0,.25)" stroke="rgba(255,255,255,.12)"/>';
    for (let p = 0; p < TIDE_STEPS; p++) {
      const th = (p * 2 * Math.PI) / TIDE_STEPS;
      s += `<circle class="tick" data-p="${p}" cx="${32 - 25 * Math.sin(th)}" cy="${32 + 25 * Math.cos(th)}" r="2.4"/>`;
    }
    s += '<circle class="orb" cx="32" cy="32" r="14" fill="#888"/><circle cx="32" cy="32" r="14" fill="url(#egOrbG)"/>';
    s += '<circle class="shade" cx="32" cy="32" r="14" fill="#07050f" opacity="0"/>';
    tideSvg.innerHTML = s;
  }
  const tideTicks = [...tideSvg.querySelectorAll('.tick')];
  const tideOrb = tideSvg.querySelector('.orb');
  const banner = hud.querySelector('.eg-banner');
  const hint = hud.querySelector('.eg-hint');
  const cancelBtn = hud.querySelector('.eg-cancel');
  const spellBtn = hud.querySelector('.eg-spellbtn');
  const card = hud.querySelector('.eg-card');
  const spellMenu = hud.querySelector('.eg-spellmenu');
  const toast = el('<div class="eg-toast eg-glass" role="status"></div>');

  // ======================================================== COMBAT HUD
  const combat = el(`
  <div class="eg-screen eg-combat eg-hidden">
    <div class="eg-vig l"></div><div class="eg-vig r"></div>
    <div class="eg-cbars">
      ${['dawn', 'dusk'].map((s) => `
      <div class="eg-fbar eg-glass" data-side="${s}">
        <div class="eg-fport"></div>
        <div class="eg-fbody">
          <div class="eg-fname"><span class="n"></span><span class="eg-dashpip ready" title="Dash ready"></span></div>
          <div class="eg-bar"><div class="ghost"></div><div class="fill"></div><div class="flash"></div></div>
          <div class="eg-frow"><span class="eg-fnum"></span><span class="chip"></span></div>
        </div>
      </div>`).join('')}
    </div>
    <div class="eg-vs-slot"></div>
  </div>`);
  // Put the VS marker between the bars.
  const vs = el('<div class="eg-vs"><span class="orb"></span>VS<small></small></div>');
  combat.querySelector('.eg-cbars').insertBefore(vs, combat.querySelectorAll('.eg-fbar')[1]);
  combat.querySelector('.eg-vs-slot').remove();
  const fb = {};
  for (const s of ['dawn', 'dusk']) {
    const e = combat.querySelector(`.eg-fbar[data-side="${s}"]`);
    fb[s] = {
      e, port: e.querySelector('.eg-fport'), name: e.querySelector('.n'), chip: e.querySelector('.chip'),
      bar: e.querySelector('.eg-bar'), fill: e.querySelector('.fill'), ghost: e.querySelector('.ghost'),
      num: e.querySelector('.eg-fnum'), vig: combat.querySelector(`.eg-vig.${s === 'dawn' ? 'l' : 'r'}`), lastHp: null,
      pip: e.querySelector('.eg-dashpip'), lastDash: -1,
    };
  }
  const countBox = el('<div class="eg-count eg-hidden"></div>');
  let resultEl = null;

  // ======================================================== WIN / HELP / MENU
  const win = el('<div class="eg-screen eg-center eg-win eg-modalscrim eg-hidden" data-side="dawn"></div>');
  const menu = el(`
  <div class="eg-screen eg-center eg-modalscrim eg-hidden">
    <div class="eg-modal eg-glass">
      <h3>Paused</h3>
      <button class="eg-btn primary" data-act="resume">Resume</button>
      <button class="eg-btn" data-act="restart">${svgIcon(ICON.redo, 'eg-ico ico')}<span class="tx">Restart game</span></button>
      <button class="eg-btn" data-act="help">${svgIcon(ICON.help, 'eg-ico ico')}<span class="tx">How to play</span><kbd class="eg-kbdhint" aria-hidden="true">?</kbd></button>
      <button class="eg-btn" data-act="sound"><span class="ico-wrap"></span><span class="tx snd">Sound on</span></button>
      <div><div class="eg-label">Graphics</div><div class="eg-seg" data-seg="quality"><button data-v="auto">Auto</button><button data-v="high">High</button><button data-v="low">Low</button></div></div>
      <button class="eg-btn ghost" data-act="quit">${svgIcon(ICON.home, 'eg-ico ico')}<span class="tx">Quit to title</span></button>
    </div>
  </div>`);
  const help = el(`
  <div class="eg-screen eg-center eg-help eg-modalscrim eg-hidden" role="dialog" aria-label="How to play">
    <div class="eg-modal eg-glass">
      <header><h3>How to play</h3><button class="eg-iconbtn eg-glass" data-act="closehelp" aria-label="Close">${svgIcon(ICON.close)}</button></header>
      <div class="body">
        <section class="wide"><h5>Goal</h5><p>Two sides fight on a 9 by 9 board. <b>Dawn</b> (gold) starts on the left. <b>Dusk</b> (violet) starts on the right. You win in one of these ways:</p><ul>
          <li>Hold <b>all five nexus squares</b> at the same time.</li>
          <li><b>Nexus domination:</b> hold 3 or more nexus squares, and more than the enemy, at the end of 6 rounds in a row. The enemy can break this if it takes a square.</li>
          <li>The enemy has no pieces left, or all enemy pieces are bound when its turn starts.</li></ul>
          <p>If 20 rounds pass with no fight, the game is a draw.</p></section>
        <section class="wide"><h5>Quick Skirmish</h5><p>A short game. Each side has <b>8 pieces</b>. These rules change:</p><ul>
          <li>Defeat <b>6 enemy pieces</b> first to win.</li>
          <li>If the enemy <b>leader</b> falls, you win.</li>
          <li>Domination takes 4 rounds in a row.</li>
          <li>If 8 rounds pass with no fight, the game is a draw.</li>
          <li>After round 24 the game ends. The side with more captures wins. If equal, more nexus squares wins. If equal, more health wins.</li></ul></section>
        <section><h5>Your turn</h5><p>Each turn you do <b>one action</b>: move one piece, or cast one spell.</p><ul>
          <li>Tap a piece. Bright squares show where it can go.</li>
          <li>Ground pieces walk in straight steps and cannot pass other pieces.</li>
          <li>Flying pieces jump over everything.</li></ul></section>
        <section><h5>Attack and arena</h5><p>Move onto an enemy to start a <b>duel</b> in the arena. You fight in real time. The winner takes the square. Damage stays after the duel, but pieces heal a little each round.</p>
          <p><b>Win chance.</b> When you pick a piece, each attack target shows a badge with your chance to win the duel. Green is good. Red is bad.</p>
          <p><b>Ally support.</b> Free allies in the 8 squares around the attacked square help in the duel. Each side can have up to 2. An ally calls a strike on the enemy from time to time. Bound allies do not help.</p></section>
        <section class="wide"><h5>Arena twists</h5><p>Duels have extra events. The first 2 duels of a game are plain.</p><ul>
          <li><b>Pickups.</b> Orbs appear in the arena. Walk into one to take it. <b>Heal</b> gives back health. <b>Overcharge</b> gives +30% damage for 6 seconds. <b>Aegis</b> gives a shield of 15% max health for 8 seconds. <b>Haste</b> gives +30% speed and a faster dash for 5 seconds. An orb goes away after 8 seconds.</li>
          <li><b>Last stand.</b> When a fighter is below 25% health, it gets +20% damage and +12% speed.</li>
          <li><b>Fire vents.</b> From the third duel, some arenas have 4 vents. A vent shows a warning, then it burns. Stay out of the ring. Dash through it if you must.</li>
          <li><b>Storm.</b> In other arenas, storm circles fall on one fighter at a time. Watch the red circle, then move out.</li></ul></section>
        <section><h5>Light and tide</h5><p>Squares are light or dark. Dawn is stronger on light squares. Dusk is stronger on dark squares. The effect is up to 15% more or less health in the duel.</p><p>The diagonal squares change with the <b>tide</b>. The tide dial shows the stage. The tide moves one step after each full round.</p></section>
        <section><h5>Nexus</h5><p>The five glowing nexus squares heal the piece on them faster. Spells cannot target a piece on a nexus. The pips at the top show who holds each one.</p></section>
        <section class="wide"><h5>Spells</h5><p>Only your leader can cast. Each spell can be used <b>once per game</b>. If your leader falls or is bound, you cannot cast. Each cast takes <b>8 max HP</b> from your leader for good (not below 40).</p>
          <ul>${SPELL_IDS.map((id) => `<li><b>${SPELLS[id].name}.</b> ${spellDesc(id, { rules: { leaderKill: true } })}</li>`).join('')}</ul></section>
        <section class="wide"><h5>Board view</h5><ul>
          <li><b>Desktop:</b> drag (or right-drag) to turn and tilt the board. Mouse wheel zooms. <kbd>Shift</kbd> + drag moves the view. Keys: <kbd>Q</kbd><kbd>E</kbd> turn, <kbd>R</kbd><kbd>F</kbd> tilt, <kbd>+</kbd><kbd>-</kbd> zoom, arrow keys move, <kbd>0</kbd> resets.</li>
          <li><b>Touch:</b> drag with one finger to turn and tilt. Pinch to zoom. Twist two fingers to turn. Drag two fingers to move the view.</li>
          <li>The round button under the menu button resets the view. In the arena, the mouse wheel or <kbd>+</kbd><kbd>-</kbd> changes the zoom between the whole arena and a close follow view.</li></ul></section>
        <section class="wide"><h5>Arena controls</h5><ul>
          <li><b>Desktop:</b> <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> to move. Aim with the mouse. Click or press <kbd>Space</kbd> to fire. Right-click or <kbd>Shift</kbd> to dash.</li>
          <li><b>Two players:</b> Player 1 uses <kbd>WASD</kbd>, <kbd>Space</kbd> (fire) and <kbd>Left Shift</kbd> or <kbd>E</kbd> (dash). Player 2 uses the arrow keys, <kbd>Enter</kbd> (fire) and <kbd>.</kbd> (dash). You aim where you move.</li>
          <li><b>Touch:</b> left thumb moves. Right thumb aims and fires. A quick tap on the right side fires one shot. Tap <b>Dash</b> to dash.</li>
          <li><b>Gamepad:</b> left stick moves, right stick aims, trigger or A fires. Left trigger, LB or B dashes.</li>
          <li><b>Dash:</b> a fast step. You cannot be hit while you dash. Dash through an attack at the last moment (a perfect dodge): your attack is ready at once and your next hit does more damage. The small ring next to each name shows when that fighter can dash again.</li></ul></section>
        <section class="wide"><h5>Duel Rush</h5><p>An arcade mode from the title screen. Pick a <b>champion</b>. Then fight a <b>chain of duels</b>, one after the other. Your health stays between duels. After each win, pick a <b>boon</b>: Vigor, Fury, Swift, Ally, or Mend. Enemies get stronger. Every fifth duel has a <b>boss</b>. A loss or a draw ends the run. Each win adds to your score. Your <b>best score</b> is saved.</p></section>
        <section class="wide"><h5>Rival and Duel AI</h5><p>In a game against the AI, you meet a named <b>rival</b> with its own arena style. It talks to you in short lines. On the title screen, <b>Duel AI</b> has two settings. <b>Fixed</b> keeps the level you chose. <b>Adaptive</b> changes the arena AI to match your skill.</p></section>
        <section class="wide"><h5>Keys</h5><ul>
          <li><kbd>?</kbd> or <kbd>F1</kbd>: open and close this help. A duel waits while help is open. In a two-player duel, use <kbd>F1</kbd>, because <kbd>?</kbd> is a fire key.</li>
          <li><kbd>Esc</kbd>: close a screen, or cancel your selection.</li></ul></section>
      </div>
    </div>
  </div>`);

  root.append(title, hud, combat, countBox, menu, win, help, toast);

  // ======================================================== sound + prefs UI
  function refreshPrefsUI() {
    root.querySelectorAll('[data-seg]').forEach((seg) => {
      const key = seg.dataset.seg;
      seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === prefs[key]));
    });
    root.querySelectorAll('[data-act="sound"]').forEach((b) => {
      b.querySelector('.snd').textContent = prefs.muted ? 'Sound off' : 'Sound on';
      b.querySelector('.ico-wrap').innerHTML = svgIcon(prefs.muted ? ICON.mute : ICON.sound, 'eg-ico ico');
    });
  }
  refreshPrefsUI();

  // ======================================================== events
  function openOverlay(e) { e.classList.remove('eg-hidden'); }
  function closeOverlay(e) { e.classList.add('eg-hidden'); }

  root.addEventListener('click', (ev) => {
    const seg = ev.target.closest('[data-seg] button');
    if (seg) {
      const key = seg.parentElement.dataset.seg;
      prefs[key] = seg.dataset.v; savePrefs(prefs); refreshPrefsUI();
      if (key === 'quality') H('onQuality', prefs.quality);
      H('onUiClick');
      return;
    }
    const modeBtn = ev.target.closest('[data-mode]');
    if (modeBtn) {
      H('onUiClick');
      api.hideTitle();
      H('onStart', { mode: modeBtn.dataset.mode, level: prefs.level });
      return;
    }
    const act = ev.target.closest('[data-act]');
    if (!act) return;
    const a = act.dataset.act;
    H('onUiClick');
    if (a === 'help') api.showHelp();
    else if (a === 'closehelp') api.hideHelp();
    else if (a === 'sound') { prefs.muted = !prefs.muted; savePrefs(prefs); refreshPrefsUI(); H('onMute', prefs.muted); }
    else if (a === 'menu') api.showMenu();
    else if (a === 'resume') api.hideMenu();
    else if (a === 'restart') { api.hideMenu(); H('onRestart'); }
    else if (a === 'quit') { api.hideMenu(); if (handlers.onQuit) H('onQuit'); else { api.hideHUD(); api.showTitle(); } }
    else if (a === 'cancel') { H('onCancel'); }
    else if (a === 'resetview') { H('onResetView'); }
    else if (a === 'spells') {
      if (hud.classList.contains('eg-in-arena')) return;
      if (!spellMenu.classList.contains('hide')) { api.showSpellMenu(null); return; }
      if (handlers.onSpellButton) H('onSpellButton');
      else api.showSpellMenu(SPELL_IDS.filter((id) => !(lastGame && lastGame.spellsUsed[lastGame.turn].includes(id))));
    } else if (a === 'again') { api.hideWin(); H('onRestart'); }
    else if (a === 'totitle') { api.hideWin(); if (handlers.onQuit) H('onQuit'); else { api.hideHUD(); api.showTitle(); } }
  });
  // Spell choice (delegated)
  spellMenu.addEventListener('click', (ev) => {
    const b = ev.target.closest('.eg-spell');
    if (!b || b.disabled) return;
    ev.stopPropagation();
    api.showSpellMenu(null);
    if (b.dataset.choice != null) H('onChoice', choiceValues[+b.dataset.choice]);
    else H('onSpell', b.dataset.spell);
  });
  // Click outside closes the spell menu
  document.addEventListener('pointerdown', (ev) => {
    if (spellMenu.classList.contains('hide')) return;
    if (!spellMenu.contains(ev.target) && !spellBtn.contains(ev.target)) api.showSpellMenu(null);
  });
  // Help key: ? or F1 opens and closes help on every screen. Capture phase, so that
  // Esc and the help keys do not also skip a versus card or cancel a Rush screen.
  const helpIsOpen = () => !help.classList.contains('eg-hidden');
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && helpIsOpen()) {
      ev.preventDefault(); ev.stopImmediatePropagation(); api.hideHelp(); return;
    }
    if (!isHelpKey(ev, { hotseatArena: !!(handlers.isHotseatArena && handlers.isHotseatArena()) })) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    if (helpIsOpen()) api.hideHelp(); else api.showHelp();
  }, true);
  // Esc closes overlays, or cancels targeting
  window.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if (!spellMenu.classList.contains('hide')) api.showSpellMenu(null);
    else if (!menu.classList.contains('eg-hidden')) api.hideMenu();
    else if (!hud.classList.contains('eg-hidden')) H('onCancel');
  });

  // ======================================================== HUD updates
  function setTide(phase) {
    const L = tideLuminance(phase);
    tideTicks.forEach((t, i) => t.classList.toggle('on', i === phase));
    // orb colour: deep violet at dark tide, warm gold at bright tide
    tideOrb.setAttribute('fill', mix([62, 30, 110], [255, 215, 120], L));
    tideOrb.style.filter = `drop-shadow(0 0 ${4 + 6 * L}px ${mix([150, 90, 255], [255, 205, 100], L)})`;
    const shade = tideSvg.querySelector('.shade');
    shade.setAttribute('opacity', (0.55 * (1 - L)).toFixed(2));
    shade.setAttribute('cx', (32 + 6 * (1 - L)).toFixed(1));
    const word = L > 0.85 ? 'High tide' : L < 0.15 ? 'Low tide' : phase < 4 ? 'Rising' : 'Falling';
    const fav = L > 0.62 ? 'Favours Dawn' : L < 0.38 ? 'Favours Dusk' : 'Balanced';
    const t = hud.querySelector('.eg-tidetxt');
    t.querySelector('b').textContent = word;
    t.querySelector('span').textContent = fav;
    tideSvg.setAttribute('aria-label', `Tide ${phase + 1} of ${TIDE_STEPS}. ${fav}`);
  }

  function nexusOwners(game) {
    return NEXUS.map(([c, r]) => {
      const id = game.board && game.board[r] && game.board[r][c];
      return id && game.pieces[id] ? game.pieces[id].side : null;
    });
  }

  function leaderAlive(game, side) {
    const p = game.pieces[LEADER[side]] || Object.values(game.pieces).find((x) => x.side === side && UNITS[x.type]?.leader);
    return !!(p && p.alive);
  }

  const api = {
    // Saved preferences. main.js reads these at start-up.
    get prefs() { return { ...prefs }; },
    // Fire onMute / onQuality once with the saved values.
    applyPrefs() { H('onMute', prefs.muted); H('onQuality', prefs.quality); },

    showTitle() { api.hideHUD(); api.hideCombatHUD(); api.hideWin(); api.hideMenu(); openOverlay(title); refreshPrefsUI(); },
    hideTitle() { closeOverlay(title); },

    showHUD(game) { hud.classList.remove('eg-in-arena'); openOverlay(hud); api.updateHUD(game, {}); },
    hideHUD() { closeOverlay(hud); api.showSpellMenu(null); api.showPieceCard(null); },
    // Arena view: the board HUD (turn banner, hint, Cancel, spell star, board panel) is hidden and
    // takes no input, so it does not cover the duel or open the spell menu over it.
    setArenaMode(on) {
      hud.classList.toggle('eg-in-arena', !!on);
      if (on) { api.showSpellMenu(null); api.setHint(''); }
    },
    get arenaMode() { return hud.classList.contains('eg-in-arena'); },

    // info: { hint?:string|null, cancel?:bool, spellsEnabled?:bool (true on a human turn),
    //         thinking?:bool, piece?:Piece|null, portrait?:dataURL }
    updateHUD(game, info = {}) {
      lastGame = game;
      const side = game.turn;
      if (banner.dataset.side !== side) { banner.dataset.side = side; banner.classList.remove('pop'); void banner.offsetWidth; banner.classList.add('pop'); }
      banner.querySelector('h2').textContent = `${SIDE_NAME[side]}'s turn`;
      const L = tideLuminance(game.tidePhase);
      banner.querySelector('p').textContent = `Round ${game.round}` + (info.thinking ? ' · thinking...' : '');
      setTide(game.tidePhase);
      const own = nexusOwners(game);
      pips.forEach((p, i) => { p.className = 'eg-pip' + (own[i] ? ' ' + own[i] : ''); });
      // hint + cancel
      const h = info.thinking && !info.hint ? 'The AI is thinking...' : info.hint;
      hint.textContent = h || '';
      hint.classList.toggle('empty', !h);
      cancelBtn.classList.toggle('eg-hidden', !info.cancel);
      // spell button
      const enabled = !!info.spellsEnabled;
      spellBtn.classList.toggle('eg-hidden', !enabled);
      spellBtn.dataset.side = side; spellMenu.dataset.side = side;
      const left = SPELL_IDS.filter((id) => !game.spellsUsed[side].includes(id)).length;
      const can = leaderAlive(game, side) && left > 0;
      spellBtn.classList.toggle('off', !can);
      spellBtn.querySelector('.n').textContent = leaderAlive(game, side) ? left : 0;
      spellBtn.title = can ? 'Cast a spell' : leaderAlive(game, side) ? 'No spells left' : 'Your leader has fallen';
      if (!enabled) api.showSpellMenu(null);
      if (info.piece !== undefined) api.showPieceCard(info.piece, game, { portrait: info.portrait });
      else if (!card.classList.contains('hide') && card._piece) api.showPieceCard(game.pieces[card._piece.id] || card._piece, game, { portrait: card._portrait });
      void L;
    },

    // Show / hide the piece card. opts: { portrait?: dataURL }
    showPieceCard(piece, game, opts = {}) {
      if (!piece) { card.classList.add('hide'); card._piece = null; return; }
      game = game || lastGame;
      const u = UNITS[piece.type];
      if (!u) { card.classList.add('hide'); return; }
      card._piece = piece; card._portrait = opts.portrait;
      card.dataset.side = piece.side;
      card.classList.remove('hide');
      const por = card.querySelector('.eg-portrait');
      if (opts.portrait) por.innerHTML = `<img alt="" src="${opts.portrait}">`;
      else { por.textContent = u.name[0]; por.style.color = hex(u.color); }
      card.querySelector('.nm').textContent = u.name;
      card.querySelector('.role').textContent = ROLE_LABEL[u.role] || u.role;
      const hp = Math.max(0, Math.round(piece.hp ?? u.hp)), maxHp = Math.max(Math.min(u.hp, 40), u.hp - (piece.hpLoss || 0)), pct = clamp01(hp / u.hp);
      const bar = card.querySelector('.eg-hp i');
      bar.style.width = (pct * 100).toFixed(0) + '%';
      bar.className = pct < 0.3 ? 'low' : pct < 0.6 ? 'mid' : '';
      let st = `<span>HP <b>${hp}/${maxHp}</b></span><span>Move <b>${u.move}</b></span><span><b>${u.flies ? 'Flies' : 'Walks'}</b></span><span><b>${ATTACK_LABEL[u.combat.attack]}</b></span>`;
      if (piece.bound) st += `<span style="color:#b9a6c8">Bound <b>until tide turns</b></span>`;
      card.querySelector('.eg-stats').innerHTML = st;
      card.querySelector('.eg-blurb').textContent = u.blurb;
      const lumEl = card.querySelector('.eg-lumline');
      if (game && piece.col != null && piece.alive !== false) {
        const L = luminance(piece.col, piece.row, game.tidePhase);
        const pc = lumBonusPct(piece.side, L);
        const cls = pc > 0 ? 'plus' : pc < 0 ? 'minus' : '';
        const word = L > 0.66 ? 'Bright square' : L < 0.34 ? 'Dark square' : 'Dim square';
        lumEl.innerHTML = `<span class="bar"><i style="left:${(L * 100).toFixed(0)}%"></i></span><span>${word}: <span class="${cls}">${pc > 0 ? '+' : ''}${pc}%</span> HP in a duel</span>`;
        lumEl.style.display = '';
      } else lumEl.style.display = 'none';
    },

    // spells: array of castable spell ids, or null to close. Unused but not castable are dimmed.
    // A list of options in the spell panel (e.g. Rekindle: choose a fallen piece).
    // options: [{ value, label, sub?, portrait? }]. Calls handlers.onChoice(value).
    showChoice(title, options) {
      const side = lastGame ? lastGame.turn : 'dawn';
      choiceValues = options.map((o) => o.value);
      spellMenu.dataset.side = side;
      spellMenu.innerHTML = `<h4>${esc(title)}</h4>` + options.map((o, i) => `
        <button class="eg-spell" data-choice="${i}">
          <span class="gl">${o.portrait ? `<img src="${o.portrait}" alt="" style="width:38px;height:38px;border-radius:11px;object-fit:cover">` : ''}</span>
          <span><b>${esc(o.label)}</b>${o.sub ? `<span class="d">${esc(o.sub)}</span>` : ''}</span>
          <span class="tag"></span></button>`).join('');
      spellMenu.classList.remove('hide');
    },

    showSpellMenu(spells) {
      if (!spells) { spellMenu.classList.add('hide'); return; }
      const g = lastGame, side = g ? g.turn : 'dawn';
      const used = g ? g.spellsUsed[side] : [];
      const alive = g ? leaderAlive(g, side) : true;
      spellMenu.dataset.side = side;
      spellMenu.innerHTML = `<h4>${SIDE_NAME[side]} spells</h4>` + SPELL_IDS.map((id) => {
        const isUsed = used.includes(id);
        const ok = alive && !isUsed && spells.includes(id);
        const tag = isUsed ? 'Used' : !alive ? 'No leader' : ok ? '' : 'No target';
        return `<button class="eg-spell" data-spell="${id}" ${ok ? '' : 'disabled'}>
          <span class="gl">${svgIcon(SPELL_ICON[id])}</span>
          <span><b>${SPELLS[id].name}</b><span class="d">${spellDesc(id, g)}</span></span>
          <span class="tag">${tag}</span></button>`;
      }).join('');
      spellMenu.classList.remove('hide');
    },

    showMessage(text, ms = 2200) {
      toast.textContent = text;
      toast.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toast.classList.remove('show'), ms);
    },
    hideMessage() { clearTimeout(toastTimer); toast.classList.remove('show'); },

    // Set only the hint line (and optional cancel button).
    setHint(text, cancel = false) {
      hint.textContent = text || ''; hint.classList.toggle('empty', !text);
      cancelBtn.classList.toggle('eg-hidden', !cancel);
    },

    showMenu() { api.showSpellMenu(null); openOverlay(menu); refreshPrefsUI(); },
    hideMenu() { closeOverlay(menu); },

    // ---------------- combat HUD
    // opts: { portraits?: {dawn,dusk}, names?: {dawn,dusk}, bonus?: {dawn,dusk} (HP numbers) }
    showCombatHUD(c, opts = {}) {
      openOverlay(combat);
      api.hideCombatResult();
      const L = c.luminance ?? 0.5;
      for (const s of ['dawn', 'dusk']) {
        const f = c.fighters[s], u = UNITS[f.type] || { name: f.type, color: 0xffffff };
        fb[s].name.textContent = (opts.names && opts.names[s]) || u.name;
        const port = opts.portraits && opts.portraits[s];
        if (port) fb[s].port.innerHTML = `<img alt="" src="${port}">`;
        else { fb[s].port.textContent = u.name[0]; fb[s].port.style.color = hex(u.color || 0xffffff); }
        const pc = lumBonusPct(s, L);
        const b = opts.bonus && opts.bonus[s];
        const txt = b != null ? `${b > 0 ? '+' : ''}${b} HP` : `${pc > 0 ? '+' : ''}${pc}% HP`;
        const sign = (b != null ? b : pc);
        fb[s].chip.textContent = sign === 0 ? 'Even' : txt;
        fb[s].chip.className = 'chip' + (sign > 0 ? ' plus' : sign < 0 ? ' minus' : '');
        fb[s].lastHp = null;
        fb[s].fill.style.width = '100%'; fb[s].ghost.style.transition = 'none'; fb[s].ghost.style.width = '100%';
        void fb[s].ghost.offsetWidth; fb[s].ghost.style.transition = '';
      }
      const vsOrb = vs.querySelector('.orb');
      vsOrb.style.background = `radial-gradient(circle at 35% 30%, #f6ecd3, ${mix([114, 93, 131], [217, 179, 106], L)} 55%, #3a3040)`;
      vsOrb.style.boxShadow = '0 1px 4px rgba(0,0,0,.5)';
      vs.querySelector('small').textContent = `Light ${Math.round(L * 100)}%`;
      api.updateCombatHUD(c);
    },
    updateCombatHUD(c) {
      for (const s of ['dawn', 'dusk']) {
        const f = c.fighters[s], x = fb[s];
        // Dash pip: shows when each fighter's dash is ready (both sides: a used enemy dash is a chance).
        if (f.dashCdMax) {
          const p = Math.round((1 - (f.dashCd || 0) / f.dashCdMax) * 40) / 40;
          if (p !== x.lastDash) {
            x.lastDash = p;
            x.pip.style.setProperty('--p', p);
            x.pip.classList.toggle('ready', p >= 1);
          }
        }
        const hp = Math.max(0, f.hp);
        if (x.lastHp === hp) continue;
        const pct = clamp01(hp / f.hpMax) * 100;
        x.fill.style.width = pct.toFixed(1) + '%';
        x.ghost.style.width = pct.toFixed(1) + '%';
        x.num.textContent = `${Math.ceil(hp)} / ${Math.round(f.hpMax)}`;
        if (x.lastHp !== null && hp < x.lastHp) { // damage flash
          for (const e of [x.bar, x.vig]) { e.classList.remove('hit', 'go'); void e.offsetWidth; }
          x.bar.classList.add('hit'); x.vig.classList.add('go');
        }
        x.lastHp = hp;
      }
    },
    hideCombatHUD() { closeOverlay(combat); api.hideCombatResult(); closeOverlay(countBox); },
    // Screen space (px) that the combat HUD covers at the top and bottom. The arena camera keeps the fight out of it.
    combatInsets() {
      const bars = combat.querySelector('.eg-cbars');
      const r = bars && !combat.classList.contains('eg-hidden') ? bars.getBoundingClientRect() : null;
      return { top: r && r.height > 0 ? Math.round(r.bottom + 4) : 0, bottom: 0 };
    },
    // True while a modal screen (menu, help, win, title) covers the game.
    modalOpen() { return [title, menu, win, help].some((e) => !e.classList.contains('eg-hidden')); },

    // 3 - 2 - 1 - FIGHT. Resolves when FIGHT appears. handlers.onCountdownTick(n) gets 3,2,1,0.
    // opts.fast: READY (450 ms), then FIGHT (onCountdownTick gets 1, then 0).
    async showCountdown(opts = {}) {
      const token = ++countdownToken;
      countBox.innerHTML = ''; openOverlay(countBox);
      const steps = opts.fast ? [['READY', 1, 450], ['', 0]] : [[3, 3, 780], [2, 2, 780], [1, 1, 780], ['', 0]];
      for (const [label, n, ms] of steps) {
        if (token !== countdownToken) return;
        countBox.innerHTML = n ? `<div class="${typeof label === 'string' ? 'ready' : ''}">${label}</div>` : '<div class="fight">FIGHT!</div>';
        H('onCountdownTick', n);
        if (n === 0) {
          setTimeout(() => { if (token === countdownToken) closeOverlay(countBox); }, 1000);
          return;
        }
        await pausableSleep(ms, () => !help.classList.contains('eg-hidden'));
      }
    },

    // Big result banner. names: {dawn,dusk} optional.
    // opts: { title, callout, statLine, tip, ms } (all optional). Resolves after opts.ms (default 2600),
    // or earlier on a tap or a key after 700 ms.
    async showCombatResult(winnerSide, names = {}, opts = {}) {
      api.hideCombatResult();
      const w = winnerSide === 'dawn' || winnerSide === 'dusk' ? winnerSide : 'draw';
      const title = opts.title || (w === 'draw' ? 'DRAW' : 'VICTORY');
      const sub = w === 'draw' ? 'Both fighters fall' : `${names[w] || SIDE_NAME[w]} wins`;
      const loss = title === 'DEFEAT';
      resultEl = el(`<div class="eg-result${loss ? ' loss' : ''}" data-side="${w}"><h1>${esc(title)}</h1>`
        + (opts.callout ? `<div class="eg-callout-big" data-tier="${opts.callout.tier || 1}">${esc(opts.callout.text || opts.callout)}</div>` : '')
        + `<p>${esc(sub)}</p>`
        + (opts.statLine ? `<div class="eg-statline">${esc(opts.statLine)}</div>` : '')
        + (opts.tip ? `<div class="eg-tip">${esc(opts.tip)}</div>` : '')
        + '</div>');
      combat.appendChild(resultEl);
      // A tap or key closes it early, but not before opts.skipMs, not with a fight key
      // (opts.ignoreKey(code)), and only after 350 ms with no other input (no button mashing).
      const ms = opts.ms != null ? opts.ms : 2600, skipMs = opts.skipMs != null ? opts.skipMs : 700, t0 = performance.now();
      await new Promise((res) => {
        let timer = 0, last = t0;
        const done = () => { clearTimeout(timer); removeEventListener('pointerdown', onTap, true); removeEventListener('keydown', onTap, true); res(); };
        const onTap = (e) => {
          if (helpIsOpen() || e.repeat || (e.type === 'keydown' && (e.key === '?' || e.key === 'F1' || (opts.ignoreKey && opts.ignoreKey(e.code))))) return;
          const now = performance.now(), quiet = now - last >= 350;
          last = now;
          if (now - t0 >= skipMs && quiet) done();
        };
        addEventListener('pointerdown', onTap, true); addEventListener('keydown', onTap, true);
        timer = setTimeout(done, ms);
      });
    },
    hideCombatResult() { if (resultEl) { resultEl.remove(); resultEl = null; } },

    // ---------------- win + help
    // stats (all optional): { reason:'nexus'|'annihilation'|'stalemate', rounds, combats,
    //   piecesLeft:{dawn,dusk}, captures:{dawn,dusk} }
    showWin(side, stats = {}) {
      const w = side === 'dawn' || side === 'dusk' ? side : 'draw';
      win.dataset.side = w;
      const items = [];
      if (stats.rounds != null) items.push([stats.rounds, 'Rounds']);
      if (stats.combats != null) items.push([stats.combats, 'Duels']);
      // Per side values carry their side name: "9 Dawn · 16 Dusk" (not "9 / 16", which reads like a fraction).
      const bySide = (o) => `<i class="dawn">${o.dawn}<small>Dawn</small></i><i class="dusk">${o.dusk}<small>Dusk</small></i>`;
      if (stats.piecesLeft) items.push([bySide(stats.piecesLeft), 'Pieces left']);
      if (stats.captures) items.push([bySide(stats.captures), 'Captures']);
      win.innerHTML = `<div class="eg-modal eg-glass">
        <div class="crest"></div>
        <h2>${w === 'draw' ? 'A draw' : SIDE_NAME[w] + ' prevails'}</h2>
        <p class="why">${REASON_TEXT[stats.reason] || (w === 'draw' ? 'Neither side could break through.' : 'The eclipse is yours.')}</p>
        ${items.length ? `<div class="eg-wstats">${items.map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join('')}</div>` : ''}
        <div class="btns"><button class="eg-btn primary" data-act="again">Play again</button><button class="eg-btn" data-act="totitle">Title</button></div>
      </div>`;
      openOverlay(win);
    },
    hideWin() { closeOverlay(win); },
    showHelp() { if (helpIsOpen()) return; openOverlay(help); help.querySelector('.body').scrollTop = 0; H('onHelp', true); },
    hideHelp() { if (!helpIsOpen()) return; closeOverlay(help); H('onHelp', false); },
    helpOpen: helpIsOpen,
    hideAll() { api.hideHelp(); [title, hud, combat, countBox, menu, win, help].forEach(closeOverlay); api.showSpellMenu(null); },
  };
  return api;
}
