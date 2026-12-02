// Playtest regression checks in real Chrome (puppeteer-core): layout and HUD bugs that
// playtesters found in the fun round (Step 1e). Each check is one bug report.
// Usage: node dev/playtest.mjs [baseUrl]   (default http://localhost:8080/src/index.html)
// Needs a server: `npm run dev`. Exit code 1 when a check fails.
// GPU=swiftshader uses software rendering (slow); the default is the real GPU (ANGLE Metal on a Mac).
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] || 'http://localhost:8080/src/index.html';
const SHOTS = process.env.SHOTS || null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
function check(ok, msg) { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failed++; }

const gpu = process.env.GPU === 'swiftshader' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=metal'];
const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: [...gpu, '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});

async function open(url, { w = 1280, h = 800, mobile = false, profile = null } = {}) {
  const page = await browser.newPage();
  const cdp = await page.createCDPSession();
  await cdp.send('Storage.clearDataForOrigin', { origin: new URL(url).origin, storageTypes: 'local_storage' }).catch(() => {});
  await cdp.detach().catch(() => {});
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') page.errors.push(m.text()); });
  if (profile) await page.evaluateOnNewDocument((p) => { try { localStorage.setItem('eg.profile.v1', p); } catch (e) { /* */ } }, JSON.stringify(profile));
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__eclipse, { timeout: 90000 });
  return page;
}
async function waitFor(page, fn, arg, timeout = 60000) {
  try { await page.waitForFunction(fn, { timeout, polling: 50 }, arg); return true; } catch { return false; }
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const shown = (page, sel) => page.evaluate((s) => [...document.querySelectorAll(s)].some((e) => {
  const r = e.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  for (let n = e; n && n.nodeType === 1; n = n.parentElement) {
    const cs = getComputedStyle(n);
    if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return false;
  }
  return true;
}), sel);

// ───────────── Title fits: the emblem top is on screen, the profile line is above the menu ─────────────
const PROFILE = { v: 1, games: { 'ai-dawn': { w: 1, l: 0, d: 0 } }, streak: 1, bestStreak: 1, rush: { best: 634, bestDuels: 5, runs: 2 }, lastPlayed: null };
for (const [w, h, mobile] of [[1280, 800, false], [1280, 720, false], [1440, 900, false], [390, 844, true]]) {
  const page = await open(BASE + '?debug&q=low', { w, h, mobile, profile: PROFILE });
  await sleep(300);
  const t = await page.evaluate(() => {
    const s = document.querySelector('.eg-title'); s.scrollTop = 0;
    const em = document.querySelector('.eg-title .eg-emblem').getBoundingClientRect();
    const rec = document.querySelector('.eg-title-record');
    const modes = document.querySelector('.eg-title .eg-modes').getBoundingClientRect();
    return { emTop: Math.round(em.top), recTop: rec && !rec.classList.contains('eg-hidden') ? Math.round(rec.getBoundingClientRect().top) : null, modesTop: Math.round(modes.top), sh: s.scrollHeight, ch: s.clientHeight };
  });
  check(t.emTop >= 0, `title ${w}x${h}: emblem top is on screen at scrollTop 0 (${t.emTop}px, content ${t.sh}/${t.ch})`);
  check(t.recTop != null && t.recTop < t.modesTop && t.recTop < h, `title ${w}x${h}: profile line is above the mode buttons and on screen (${t.recTop} < ${t.modesTop})`);
  await shot(page, `pt-title-${w}x${h}`);
  check(page.errors.length === 0, `no page errors (title ${w}x${h}) ${page.errors.slice(0, 2).join(' | ')}`);
  await page.close();
}

// ───────────── Board turn start and a human attack into the arena ─────────────
{
  const page = await open(BASE + '?debug&q=low&autostart=ai-dawn');
  await waitFor(page, () => { const a = window.__eclipse.app; return a.mode === 'ai-dawn' && a.game.turn === 'dawn'; });
  const h0 = await page.evaluate(() => document.querySelector('.eg-hint').textContent);
  check(/select/i.test(h0), `turn start: the hint asks to select a piece ("${h0}")`);

  // Put a Dusk piece on a square that a Dawn piece can move to: an attack move.
  const plan = await page.evaluate(() => {
    const { app, G, boardView } = window.__eclipse;
    const g = app.game;
    const vis = (c, r) => { const p = boardView.project(c, r); const e = document.elementFromPoint(p.x, p.y); return e && e.id === 'scene' && p.y > 120 && p.y < 640 && p.x > 380; };
    const lead = G.leaderOf(g, 'dusk');
    const foe = Object.values(g.pieces).find((p) => p.alive && p.side === 'dusk' && p.id !== (lead && lead.id));
    for (const p of Object.values(g.pieces)) {
      if (!p.alive || p.side !== 'dawn' || !vis(p.col, p.row)) continue;
      const m = G.legalMoves(g, p.id).find((mv) => !mv.attack && vis(mv.col, mv.row) && Math.abs(mv.col - p.col) + Math.abs(mv.row - p.row) >= 1);
      if (!m) continue;
      g.board[foe.row][foe.col] = null;
      foe.col = m.col; foe.row = m.row; g.board[m.row][m.col] = foe.id;
      boardView.sync(g);
      return { id: p.id, from: [p.col, p.row], to: [m.col, m.row], foe: foe.id };
    }
    return null;
  });
  check(!!plan, 'set up an attack move for Dawn');
  if (plan) {
    const xy = (c, r) => page.evaluate((c2, r2) => window.__eclipse.boardView.project(c2, r2), c, r);
    const a = await xy(...plan.from);
    await page.mouse.click(a.x, a.y);
    await sleep(400);
    const b = await xy(...plan.to);
    await page.mouse.move(b.x - 3, b.y);
    await page.mouse.move(b.x, b.y);
    await waitFor(page, () => /chance/i.test(document.querySelector('.eg-hint').textContent), null, 3000);
    const hv = await page.evaluate(() => document.querySelector('.eg-hint').textContent);
    check(/chance/i.test(hv), `hover on the attack target shows the odds hint ("${hv}")`);
    await page.mouse.click(b.x, b.y);
    const inArena = await waitFor(page, () => window.__eclipse.app.view === 'arena', null, 15000);
    check(inArena, 'click on the target starts the duel');
    // Versus card and the duel: no board HUD (hint, cancel, spell star, turn banner, board panel).
    await sleep(300);
    const vs = { hint: await shown(page, '.eg-hint:not(.empty)'), cancel: await shown(page, '.eg-cancel'), star: await shown(page, '.eg-spellbtn'), banner: await shown(page, '.eg-banner'), bhud: await shown(page, '.eg-bhud') };
    check(!vs.hint && !vs.cancel && !vs.star && !vs.banner && !vs.bhud, `versus card: board HUD is hidden ${JSON.stringify(vs)}`);
    await waitFor(page, () => window.__eclipse.app.combatRunning === true, null, 20000);
    await sleep(500);
    const du = { hint: await shown(page, '.eg-hint:not(.empty)'), cancel: await shown(page, '.eg-cancel'), star: await shown(page, '.eg-spellbtn'), banner: await shown(page, '.eg-banner'), bhud: await shown(page, '.eg-bhud'), menu: await shown(page, '[data-act="menu"]') };
    check(!du.hint && !du.cancel && !du.star && !du.banner && !du.bhud && !du.menu, `duel: board HUD is hidden ${JSON.stringify(du)}`);
    // A click where the star was does not open the spell menu over the duel.
    await page.mouse.click(1240, 760);
    await sleep(200);
    check(!(await shown(page, '.eg-spellmenu:not(.hide)')), 'duel: a click on the star position does not open the spell menu');
    await shot(page, 'pt-duel-hud');
    const back = await waitFor(page, () => window.__eclipse.app.view === 'board' && !window.__eclipse.app.combat, null, 150000);
    check(back, 'duel ends and the view returns to the board');
    const after = { banner: await shown(page, '.eg-banner'), cancel: await shown(page, '.eg-cancel') };
    check(after.banner && !after.cancel, `board: HUD is back after the duel, no stale Cancel ${JSON.stringify(after)}`);
    // Next Dawn turn: the hint asks for a piece again.
    // Next Dawn turn (after the AI move): the banner says "Dawn's turn" only when input is open,
    // and the hint asks for a piece in the same frame.
    await page.evaluate(() => {
      window.__pt = { gap: 0 };
      const f = () => {
        const b = document.querySelector('.eg-banner h2')?.textContent || '';
        const h = document.querySelector('.eg-hint')?.textContent || '';
        const a = window.__eclipse.app;
        if (a.stats.turns >= 2 && /dawn/i.test(b) && a.view === 'board' && !/select|target|square|spell|thinking/i.test(h)) window.__pt.gap++;
        if (!window.__pt.done) requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    });
    const again = await waitFor(page, () => { const a = window.__eclipse.app; return a.stats.turns >= 2 && a.game.turn === 'dawn' && /select/i.test(document.querySelector('.eg-hint').textContent); }, null, 90000);
    const gap = await page.evaluate(() => { window.__pt.done = true; return window.__pt.gap; });
    check(again && gap === 0, `next turn start: the hint asks to select a piece (frames with "Dawn's turn" and no hint: ${gap})`);
  }
  check(page.errors.length === 0, `no page errors (board + duel) ${page.errors.slice(0, 2).join(' | ')}`);
  await page.close();
}

// ───────────── Arena words: one at a time, on screen; a dead fighter casts no shadow ─────────────
for (const [w, h, mobile, q] of [[1440, 900, false, 'lumen_sentry,bone_siren&support=2,2&mutator=storm'], [390, 844, true, 'dawn_lancer,shade_reaver&support=2,2&mutator=vents']]) {
  const page = await open(BASE + `?debug&q=low&combat=${q}`, { w, h, mobile });
  await waitFor(page, () => window.__eclipse.app.combatRunning === true, null, 30000);
  await page.evaluate(() => {
    window.__w = { maxWords: 0, off: [], seen: new Set(), overlap: 0, stop: 0 };
    const f = () => {
      const layer = document.querySelector('.eg-arena-fx');
      if (layer) {
        const vis = (e) => +getComputedStyle(e).opacity > 0.05;
        const words = [...layer.children].filter((e) => e.textContent && !e.classList.contains('eg-arena-callout') && !/^\d+!?$/.test(e.textContent) && vis(e));
        window.__w.maxWords = Math.max(window.__w.maxWords, words.length);
        const co = layer.querySelector('.eg-arena-callout');
        for (const e of words) {
          window.__w.seen.add(e.textContent);
          const r = e.getBoundingClientRect();
          if (r.left < -2 || r.right > innerWidth + 2 || r.top < -2 || r.bottom > innerHeight + 2) window.__w.off.push(`${e.textContent} ${Math.round(r.left)}..${Math.round(r.right)}`);
          if (co && +getComputedStyle(co).opacity > 0.3) { const a = co.getBoundingClientRect(); if (a.left < r.right && r.left < a.right && a.top < r.bottom && r.top < a.bottom) window.__w.overlap++; }
        }
      }
      const c = window.__eclipse.app.combat;
      if (c && !c.over && !window.__w.stop) for (const sd of ['dawn', 'dusk']) c.fighters[sd].hp = Math.max(c.fighters[sd].hp, c.fighters[sd].hpMax * 0.8);
      if (c) requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  await sleep(14000);
  await page.evaluate(() => { window.__w.stop = 1; setInterval(() => { const c = window.__eclipse.app.combat; if (c && !c.over) { c.fighters.dusk.hp = 0.1; c.fighters.dawn.x = c.fighters.dusk.x - 1.5; c.fighters.dawn.y = c.fighters.dusk.y; } }, 16); });
  await waitFor(page, () => window.__eclipse.app.combat && window.__eclipse.app.combat.over, null, 30000);
  await sleep(1600);
  const r = await page.evaluate(() => { const { app, arenaView } = window.__eclipse; const vi = app.combat ? arenaView.viewInfo(app.combat) : null; return { maxWords: window.__w.maxWords, off: window.__w.off.slice(0, 3), seen: [...window.__w.seen], overlap: window.__w.overlap, casters: vi && vi.casters, winner: app.combat && app.combat.winner }; });
  check(r.seen.length >= 2 && r.maxWords <= 1 && !r.off.length && !r.overlap, `arena ${w}x${h}: one word at a time, on screen, not on a callout ${JSON.stringify({ seen: r.seen, max: r.maxWords, off: r.off, overlap: r.overlap })}`);
  const loser = r.winner === 'dawn' ? 'dusk' : 'dawn';
  check(r.casters && r.casters[loser] === 0 && r.casters[r.winner] > 0, `arena ${w}x${h}: the dead fighter casts no shadow ${JSON.stringify(r.casters)}`);
  check(page.errors.length === 0, `no page errors (arena ${w}x${h}) ${page.errors.slice(0, 2).join(' | ')}`);
  await page.close();
}

// ───────────── Knockout hold: a tap ends it early ─────────────
{
  const page = await open(BASE + '?debug&q=low&combat=dawn_lancer,shade_reaver&human=dawn&mutator=none&pickups=0');
  await waitFor(page, () => window.__eclipse.app.combatRunning === true, null, 30000);
  await page.evaluate(() => { const c = window.__eclipse.app.combat; c.fighters.dusk.hp = 0.5; c.fighters.dusk.hpMax = Math.max(1, c.fighters.dusk.hpMax); });
  // hit the enemy: aim and fire with the mouse until the duel is over
  const ko = await waitFor(page, () => { const c = window.__eclipse.app.combat; if (c && !c.over) { c.fighters.dusk.hp = Math.min(c.fighters.dusk.hp, 0.5); c.fighters.dawn.x = c.fighters.dusk.x - 2; c.fighters.dawn.y = c.fighters.dusk.y; } return !!(c && c.over); }, null, 30000);
  if (!ko) { await page.keyboard.down('Space'); await sleep(3000); await page.keyboard.up('Space'); }
  const t0 = Date.now();
  await sleep(900);
  await page.mouse.click(640, 400);
  const held = await waitFor(page, () => window.__eclipse.app.combatRunning === false, null, 5000);
  const ms = Date.now() - t0;
  check(ko && held && ms < 1500, `knockout: a click after 0.9 s ends the hold (${ms} ms, full hold 1800 ms)`);
  await page.close();
}

// ───────────── Win screen: per side values in a 2 x 2 grid ─────────────
{
  const page = await open(BASE + '?debug&q=low');
  const g = await page.evaluate(() => {
    window.__eclipse.ui.showWin('dusk', { reason: 'domination', rounds: 8, combats: 5, piecesLeft: { dawn: 9, dusk: 16 }, captures: { dawn: 0, dusk: 7 } });
    const it = [...document.querySelectorAll('.eg-wstats > div')].map((d) => Math.round(d.getBoundingClientRect().top));
    return { tops: it, text: document.querySelector('.eg-wstats').textContent, legend: /Dawn \/ Dusk/.test(document.querySelector('.eg-win').textContent) };
  });
  check(g.tops.length === 4 && g.tops[0] === g.tops[1] && g.tops[2] === g.tops[3] && g.tops[1] < g.tops[2], `win screen: 4 stats in 2 rows of 2 ${JSON.stringify(g.tops)}`);
  check(/9\s*Dawn/.test(g.text) && /16\s*Dusk/.test(g.text) && !g.legend, `win screen: side names next to the values ("${g.text}")`);
  await shot(page, 'pt-win');
  await page.close();
}

await browser.close();

// ───────────── No WebGL: a message, not a blank page ─────────────
{
  const b2 = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new', args: ['--disable-3d-apis'] });
  const page = await b2.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(BASE + '?debug', { waitUntil: 'load' });
  await sleep(1500);
  const msg = await page.evaluate(() => (document.querySelector('.eg-nowebgl') || {}).textContent || '');
  check(/WebGL/.test(msg), `no WebGL: the page shows a message ("${msg.slice(0, 60)}")`);
  await b2.close();
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nALL CHECKS PASSED');
process.exit(failed ? 1 : 0);
