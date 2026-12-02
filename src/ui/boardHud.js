// Board HUD extras: nexus domination progress, captures to win and the round limit.
// Reads the board-pace fields game.rules {dominateRounds, winCaptures, maxRounds}, game.dominate and
// game.captures. Hidden when the fields are absent. Mounts into the status panel of ui.js
// ('.eg-hud .eg-status .eg-statcol') with querySelector, so ui.js does not change.
const SIDES = ['dawn', 'dusk'];
const NAME = { dawn: 'Dawn', dusk: 'Dusk' };

/** Pure view model of the HUD (also used by tests). Returns null when there is nothing to show. */
export function hudModel(game) {
  const R = game && game.rules;
  if (!R) return null;
  const need = R.dominateRounds > 0 ? R.dominateRounds | 0 : 0;
  const win = R.winCaptures > 0 ? R.winCaptures | 0 : 0;
  const max = R.maxRounds > 0 ? R.maxRounds | 0 : 0;
  if (!need && !win && !max) return null;
  const sides = {};
  for (const s of SIDES) {
    const dom = Math.max(0, Math.min(need, (game.dominate && game.dominate[s]) | 0));
    const cap = (game.captures && game.captures[s]) | 0;
    const warn = need > 1 ? dom === need - 1 : false;
    let title = '';
    if (need) title = warn ? `${NAME[s]} wins at the end of this round` : `${NAME[s]} holds the nexus: ${dom} of ${need} rounds`;
    sides[s] = { dom, cap, warn, capWarn: win > 0 && cap === win - 1, title };
  }
  const round = (game.round | 0) || 1;
  return { need, win, max, round: Math.min(round, max || round), roundWarn: max > 0 && round >= max - 2, sides };
}

/**
 * Domination warnings for a single human against the AI. state = { dawn, dusk } (warned last time).
 * Returns { state, toasts }: one toast text each time an AI side starts its last round before a win.
 */
export function domWarnings(state, model, controllers) {
  const next = {}, toasts = [];
  const human = controllers && SIDES.some((s) => controllers[s] === 'human');
  for (const s of SIDES) {
    const w = !!(model && model.sides[s].warn);
    if (w && !(state && state[s]) && human && controllers[s] === 'ai') {
      toasts.push(`${NAME[s]} holds the nexus. ${NAME[s]} wins at the end of this round. Take a nexus square back!`);
    }
    next[s] = w;
  }
  return { state: next, toasts };
}

export function createBoardHud(root) {
  let box = null;
  let last = '';
  const rows = {};
  let roundEl = null, headEl = null;

  function mount() {
    if (box && box.isConnected) return true;
    const host = root && root.querySelector && root.querySelector('.eg-hud .eg-status .eg-statcol');
    if (!host) return false;
    box = document.createElement('div');
    box.className = 'eg-bhud';
    box.hidden = true;
    box.innerHTML = '<div class="eg-bhud-head"><span></span><span class="h-dom">Hold</span><span class="h-cap">Captures</span></div>'
      + SIDES.map((s) => `<div class="eg-bhud-row" data-side="${s}"><i class="eg-bhud-dot" aria-hidden="true"></i><span class="eg-bhud-dom"></span><span class="eg-bhud-cap"></span></div>`).join('')
      + '<div class="eg-bhud-round"></div>';
    headEl = box.querySelector('.eg-bhud-head');
    for (const s of SIDES) {
      const r = box.querySelector(`.eg-bhud-row[data-side="${s}"]`);
      rows[s] = { r, dom: r.querySelector('.eg-bhud-dom'), cap: r.querySelector('.eg-bhud-cap'), pips: [], capN: -1, domN: -1 };
    }
    roundEl = box.querySelector('.eg-bhud-round');
    host.appendChild(box);
    last = '';
    return true;
  }

  const bump = (el) => { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); };

  function update(game) {
    if (!mount()) return;
    const m = hudModel(game);
    const key = JSON.stringify(m);
    if (key === last) return;
    last = key;
    box.hidden = !m;
    if (!m) return;
    box.classList.toggle('no-dom', !m.need);
    box.classList.toggle('no-cap', !m.win);
    headEl.hidden = !m.need; // "Hold" label also in classic (the dots alone did not explain the rule)
    headEl.title = m.need ? `Hold 3 or more nexus squares, and more than the enemy, for ${m.need} rounds to win` : '';
    for (const s of SIDES) {
      const R = rows[s], v = m.sides[s];
      R.r.hidden = !m.need && !m.win;
      if (R.pips.length !== m.need) {
        R.dom.innerHTML = '';
        R.pips = Array.from({ length: m.need }, () => { const i = document.createElement('i'); i.className = 'eg-bhud-pip'; R.dom.appendChild(i); return i; });
        R.domN = -1;
      }
      R.pips.forEach((p, i) => p.classList.toggle('on', i < v.dom));
      if (R.domN >= 0 && v.dom > R.domN && R.pips[v.dom - 1]) bump(R.pips[v.dom - 1]);
      R.domN = v.dom;
      R.r.classList.toggle('warn', v.warn);
      R.r.title = v.title;
      R.dom.setAttribute('aria-label', v.title);
      R.cap.hidden = !m.win;
      R.cap.textContent = m.need ? `${v.cap}/${m.win}` : `Captures ${v.cap}/${m.win}`;
      R.cap.title = `${NAME[s]} captures ${v.cap}/${m.win}`;
      R.cap.classList.toggle('warn', v.capWarn);
      if (R.capN >= 0 && v.cap !== R.capN) bump(R.cap);
      R.capN = v.cap;
    }
    roundEl.hidden = !m.max;
    roundEl.textContent = `Round ${m.round}/${m.max}`;
    roundEl.classList.toggle('warn', m.roundWarn);
  }

  return { update, get el() { return box; } };
}
