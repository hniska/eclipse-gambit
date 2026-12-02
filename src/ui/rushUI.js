// Duel Rush screens: champion pick, boon pick between duels, run over.
// Also the profile record lines on the title screen and on the win screen.
// Own DOM inside the UI root (#ui). Styles: the "Duel Rush" block in styles.css.
// Player-visible text: ASD-STE100 simple English.
import { UNITS } from '../data/units.js';
import { BOONS, maxHp, boonList, enemyHp } from '../meta/rush.js';
import { summaryLine } from '../meta/profile.js';

const SIDE_NAME = { dawn: 'Dawn', dusk: 'Dusk' };
const ATTACK_LABEL = {
  melee: 'Melee strikes', bolt: 'Bolts', spread: 'Spread shots', beam: 'Piercing beam',
  nova: 'Radiant burst', orb: 'Seeking orbs', cone: 'Breath cone', wave: 'Shockwave',
};
const ROLE_LABEL = {
  leader: 'Leader', melee: 'Fighter', ranged: 'Ranged', heavy: 'Heavy', flyer: 'Flyer',
  support: 'Support', mage: 'Mage', spirit: 'Spirit', mimic: 'Mimic',
};
const LEVEL_NAME = { easy: 'Easy', normal: 'Normal', hard: 'Hard' };
const BOON_ICON = {
  vigor: 'M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z',
  fury: 'M13 2L4 14h7l-1 8 9-12h-7z',
  swift: 'M5 6l6 6-6 6M12 6l6 6-6 6',
  ally: 'M9 11a3 3 0 100-6 3 3 0 000 6zM3 20a6 6 0 0112 0M16 11a2.5 2.5 0 100-5M17 14a5 5 0 014 6', // two figures (not a shield: Aegis is a shield)
  mend: 'M12 5v14M5 12h14',
};
const ICON_BACK = 'M15 5l-7 7 7 7';
const svg = (d, cls = 'eg-ico') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const reduceMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; } };

function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

// Count a number up in an element (ease out). Returns a promise.
function countUp(node, from, to, ms = 700, fmt = (v) => String(v)) {
  return new Promise((res) => {
    if (!node) return res();
    if (reduceMotion() || ms <= 0 || from === to) { node.textContent = fmt(to); return res(); }
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      const e = 1 - (1 - k) ** 3;
      node.textContent = fmt(Math.round(from + (to - from) * e));
      if (k < 1) requestAnimationFrame(step); else res();
    };
    requestAnimationFrame(step);
  });
}

function portraitHtml(src, type, cls = 'eg-rush-port') {
  const u = UNITS[type];
  return `<span class="${cls}">${src ? `<img alt="" src="${src}">` : esc(u ? u.name[0] : '?')}</span>`;
}

export function createRushUI(root, { sfx = () => {} } = {}) {
  let active = null; // { node, resolve, onKey }

  function open(node, resolve, onKey) {
    close();
    root.appendChild(node);
    active = { node, resolve, onKey };
    if (onKey) addEventListener('keydown', onKey);
    // Move focus into the screen, for keyboard and screen reader users.
    requestAnimationFrame(() => node.querySelector('[data-focus]')?.focus?.({ preventScroll: true }));
  }
  function finish(value) {
    if (!active) return;
    const a = active;
    active = null;
    if (a.onKey) removeEventListener('keydown', a.onKey);
    a.node.classList.add('out');
    setTimeout(() => a.node.remove(), 220);
    a.resolve(value);
  }
  /** Remove the open screen. Its promise resolves with null. */
  function close() {
    if (!active) return;
    const a = active;
    active = null;
    if (a.onKey) removeEventListener('keydown', a.onKey);
    a.node.remove();
    a.resolve(null);
  }

  // ───────────────────────── champion pick ─────────────────────────
  // opts: { offers: type[], side, portraits(type, side), offersFor?(side) -> type[], best? }
  // Resolves { type, side } or null (Back).
  function pickChampion({ offers, side = 'dawn', portraits = () => null, offersFor = null, best = 0 } = {}) {
    return new Promise((resolve) => {
      let cur = side;
      let list = offers;
      const node = el(`
      <div class="eg-screen eg-center eg-modalscrim eg-rush eg-rush-pick" data-side="${cur}" role="dialog" aria-label="Duel Rush">
        <div class="eg-rush-panel eg-glass">
          <header class="eg-rush-head">
            <button class="eg-iconbtn eg-glass" data-act="back" aria-label="Back">${svg(ICON_BACK)}</button>
            <div class="ttl"><h2>Duel Rush</h2><p>Win duels in a row. Your HP stays. After each win, choose one boon.</p></div>
          </header>
          <div class="eg-seg eg-rush-side" role="tablist">
            <button data-side="dawn" role="tab">Dawn</button><button data-side="dusk" role="tab">Dusk</button>
          </div>
          <div class="eg-label">Choose your champion</div>
          <div class="eg-rush-cards"></div>
          ${best > 0 ? `<p class="eg-rush-note">Your best score: <b>${best}</b></p>` : ''}
        </div>
      </div>`);
      const cards = node.querySelector('.eg-rush-cards');
      const render = () => {
        node.dataset.side = cur;
        node.querySelectorAll('.eg-rush-side button').forEach((b) => b.classList.toggle('on', b.dataset.side === cur));
        cards.innerHTML = list.map((type, i) => {
          const u = UNITS[type];
          return `<button class="eg-rush-card" data-type="${type}" data-side="${cur}" style="--i:${i}" ${i === 0 ? 'data-focus' : ''}>
            ${portraitHtml(portraits(type, cur), type)}
            <span class="tx"><b>${esc(u.name)}</b><em>${ROLE_LABEL[u.role] || u.role}</em>
              <span class="st"><span><i>HP</i> ${u.hp}</span><span>${ATTACK_LABEL[u.combat.attack] || u.combat.attack}</span></span>
              <span class="bl">${esc(u.blurb || '')}</span></span>
            <kbd class="k">${i + 1}</kbd>
          </button>`;
        }).join('');
      };
      render();
      const choose = (type) => {
        const b = cards.querySelector(`[data-type="${type}"]`);
        b?.classList.add('chosen');
        node.classList.add('picked');
        sfx('select', { side: cur });
        setTimeout(() => finish({ type, side: cur }), reduceMotion() ? 0 : 260);
      };
      node.addEventListener('click', (ev) => {
        if (node.classList.contains('picked')) return;
        const card = ev.target.closest('.eg-rush-card');
        if (card) return choose(card.dataset.type);
        const sb = ev.target.closest('.eg-rush-side button');
        if (sb && sb.dataset.side !== cur) {
          cur = sb.dataset.side;
          if (offersFor) list = offersFor(cur);
          sfx('ui');
          render();
          return;
        }
        if (ev.target.closest('[data-act="back"]')) { sfx('ui'); finish(null); }
      });
      const onKey = (ev) => {
        if (node.classList.contains('picked')) return;
        const n = Number(ev.key);
        if (n >= 1 && n <= list.length) { ev.preventDefault(); choose(list[n - 1]); }
        else if (ev.key === 'Escape') { ev.preventDefault(); finish(null); }
      };
      open(node, resolve, onKey);
    });
  }

  // ───────────────────────── between duels ─────────────────────────
  // opts: { run, result (afterDuel output), enemyNext, offers: boonId[], portraits(type, side), scoreBefore? }
  // Resolves a boon id, 'end' (the player ends the run), or null (closed).
  function between({ run, result = {}, enemyNext, offers = [], portraits = () => null, scoreBefore = null } = {}) {
    return new Promise((resolve) => {
      const mh = maxHp(run);
      const hpLeft = Math.min(mh, result.hpLeft ?? run.hp);
      const foe = enemyNext ? UNITS[enemyNext.type] : null;
      const foeSide = foe ? foe.side : 'dusk';
      const n = result.n ?? run.duel;
      const sBefore = scoreBefore ?? run.score - (result.score || 0);
      const badges = [];
      if (result.boss) badges.push('<span class="eg-rush-badge boss">Boss down</span>');
      if (result.flawless) badges.push('<span class="eg-rush-badge flawless">Flawless +50</span>');
      const stack = boonList(run);
      const node = el(`
      <div class="eg-screen eg-center eg-modalscrim eg-rush eg-rush-between" data-side="${run.side}" role="dialog" aria-label="Duel won">
        <div class="eg-rush-panel eg-glass">
          <div class="eg-rush-won">
            <h2>Duel ${n} won</h2>
            <div class="eg-rush-gain">+${result.score || 0}</div>
            ${badges.length ? `<div class="eg-rush-badges">${badges.join('')}</div>` : ''}
          </div>
          <div class="eg-rush-stats">
            <div class="eg-rush-hp" aria-label="HP">
              <div class="lbl"><span>${portraitHtml(portraits(run.champion, run.side), run.champion, 'eg-rush-mini')} ${esc(UNITS[run.champion].name)}</span><b class="hpn">${hpLeft} / ${mh}</b></div>
              <div class="bar"><i class="heal" style="width:${(hpLeft / mh) * 100}%"></i><i class="cur" style="width:${(hpLeft / mh) * 100}%"></i></div>
            </div>
            <div class="eg-rush-score"><span>Score</span><b class="sc">${sBefore}</b></div>
          </div>
          ${stack.length ? `<div class="eg-rush-stack">${stack.map((s) => `<span>${esc(s)}</span>`).join('')}</div>` : ''}
          ${foe ? `<div class="eg-rush-next ${enemyNext.boss ? 'boss' : ''}" data-side="${foeSide}">
            ${portraitHtml(portraits(enemyNext.type, foeSide), enemyNext.type, 'eg-rush-mini')}
            <span class="tx">Next: <b>${esc(foe.name)}</b>.${enemyNext.boss ? ' <em>Boss.</em>' : ''} ${LEVEL_NAME[enemyNext.level] || ''}.<small>HP ${enemyHp(enemyNext)} · ${ATTACK_LABEL[foe.combat.attack] || ''}</small></span>
          </div>` : ''}
          <div class="eg-label">Choose one boon</div>
          <div class="eg-rush-boons">
            ${offers.map((id, i) => {
              const b = BOONS[id];
              const lvl = id === 'mend' ? '' : `<span class="pips">${Array.from({ length: b.max }, (_, k) => `<i class="${k < run.boons[id] ? 'on' : k === run.boons[id] ? 'nx' : ''}"></i>`).join('')}</span>`;
              const extra = id === 'mend' ? ` <small>+${Math.max(0, mh - run.hp)} HP</small>` : '';
              return `<button class="eg-rush-boon" data-boon="${id}" style="--i:${i}" ${i === 0 ? 'data-focus' : ''}>
                <span class="gl">${svg(BOON_ICON[id])}</span>
                <span class="tx"><b>${b.name}${extra}</b><span class="d">${esc(b.desc)}</span></span>
                ${lvl}<kbd class="k">${i + 1}</kbd>
              </button>`;
            }).join('')}
          </div>
          <button class="eg-btn ghost eg-rush-end" data-act="end"><span class="tx">End the run and keep the score</span></button>
        </div>
      </div>`);
      // Juice: score count-up, then the heal fills the HP bar.
      const healBar = node.querySelector('.bar .heal');
      const curBar = node.querySelector('.bar .cur');
      const hpn = node.querySelector('.hpn');
      setTimeout(() => {
        countUp(node.querySelector('.sc'), sBefore, run.score, 750);
        if (run.hp > hpLeft) {
          healBar.style.width = `${(run.hp / mh) * 100}%`;
          setTimeout(() => {
            sfx('spell_mend', { side: run.side });
            curBar.style.width = `${(run.hp / mh) * 100}%`;
            countUp(hpn, hpLeft, run.hp, 500, (v) => `${v} / ${mh}`);
          }, 420);
        }
      }, reduceMotion() ? 0 : 380);
      const choose = (id) => {
        node.classList.add('picked');
        node.querySelector(`[data-boon="${id}"]`)?.classList.add('chosen');
        sfx(id === 'mend' || id === 'vigor' ? 'spell_mend' : id === 'fury' ? 'crit' : id === 'swift' ? 'dash' : 'spell_spirit', { side: run.side });
        setTimeout(() => finish(id), reduceMotion() ? 0 : 420);
      };
      node.addEventListener('click', (ev) => {
        if (node.classList.contains('picked')) return;
        const b = ev.target.closest('.eg-rush-boon');
        if (b) return choose(b.dataset.boon);
        if (ev.target.closest('[data-act="end"]')) { sfx('ui'); node.classList.add('picked'); finish('end'); }
      });
      const onKey = (ev) => {
        if (node.classList.contains('picked')) return;
        const k = Number(ev.key);
        if (k >= 1 && k <= offers.length) { ev.preventDefault(); choose(offers[k - 1]); }
      };
      open(node, resolve, onKey);
      sfx('turn', { side: run.side });
    });
  }

  // ───────────────────────── run over ─────────────────────────
  // opts: { run, best, newBest, ended? (the player ended the run), portraits? }
  // Resolves 'again' | 'title' | null.
  function over({ run, best = 0, newBest = false, ended = false, portraits = () => null } = {}) {
    return new Promise((resolve) => {
      const last = run.history[run.history.length - 1];
      const killer = last && !last.win && !last.draw ? UNITS[last.type] : null;
      const why = ended ? 'You ended the run.'
        : killer ? `The ${esc(killer.name)} stopped you in duel ${last.n}.`
        : last ? `Duel ${last.n} was a draw. The run ends.` : 'The run ends.';
      const node = el(`
      <div class="eg-screen eg-center eg-modalscrim eg-rush eg-rush-over ${newBest ? 'best' : ''}" data-side="${run.side}" role="dialog" aria-label="Run over">
        <div class="eg-rush-panel eg-glass">
          ${portraitHtml(portraits(run.champion, run.side), run.champion, 'eg-rush-port big')}
          <h2>Run over</h2>
          <p class="why">${why}</p>
          ${newBest ? '<div class="eg-rush-newbest">New best</div>' : ''}
          <div class="eg-wstats eg-rush-final">
            <div><b>${run.won}</b><span>${run.won === 1 ? 'Duel won' : 'Duels won'}</span></div>
            <div><b class="sc">0</b><span>Score</span></div>
            <div><b class="bs">${newBest ? '—' : best}</b><span>Best</span></div>
          </div>
          ${run.history.length ? `<div class="eg-rush-trail" aria-label="Duels">${run.history.map((h) => `<span class="${h.win ? 'w' : 'l'} ${h.boss ? 'boss' : ''}" title="${esc(UNITS[h.type].name)}">${portraitHtml(portraits(h.type, UNITS[h.type].side), h.type, 'eg-rush-mini')}</span>`).join('')}</div>` : ''}
          <div class="btns">
            <button class="eg-btn primary" data-act="again" data-focus>Play again</button>
            <button class="eg-btn" data-act="title">Title</button>
          </div>
        </div>
      </div>`);
      setTimeout(async () => {
        await countUp(node.querySelector('.sc'), 0, run.score, 900);
        if (newBest) {
          node.querySelector('.bs').textContent = String(best);
          node.classList.add('reveal');
          sfx('victory');
        }
      }, reduceMotion() ? 0 : 300);
      node.addEventListener('click', (ev) => {
        const a = ev.target.closest('[data-act]');
        if (!a) return;
        sfx('ui');
        finish(a.dataset.act === 'again' ? 'again' : 'title');
      });
      const onKey = (ev) => {
        if (ev.key === 'Enter' && !ev.target.closest?.('button')) { ev.preventDefault(); finish('again'); }
        else if (ev.key === 'Escape') { ev.preventDefault(); finish('title'); }
      };
      open(node, resolve, onKey);
      sfx('turn', { side: run.side });
    });
  }

  // ───────────────────────── profile lines ─────────────────────────
  /** A line under the title menu. Hidden when the profile has no data. */
  function renderTitleRecord(profile) {
    const menu = root.querySelector('.eg-title .eg-menu');
    if (!menu) return;
    let line = menu.querySelector('.eg-title-record');
    if (!line) { line = el('<p class="eg-title-record" aria-live="polite"></p>'); menu.prepend(line); } // first in the menu: on screen with no scroll
    const text = profile ? summaryLine(profile) : '';
    line.textContent = text;
    line.classList.toggle('eg-hidden', !text);
  }

  /** A line in the win screen, above its buttons. */
  function appendWinRecord(text) {
    if (!text) return;
    const modal = root.querySelector('.eg-win .eg-modal');
    if (!modal) return;
    modal.querySelector('.eg-win-record')?.remove();
    const line = el(`<p class="eg-win-record">${esc(text)}</p>`);
    const btns = modal.querySelector('.btns');
    if (btns) modal.insertBefore(line, btns); else modal.appendChild(line);
  }

  return { pickChampion, between, over, renderTitleRecord, appendWinRecord, close, get open() { return !!active; } };
}
