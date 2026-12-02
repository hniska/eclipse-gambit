// End-to-end test in real Chrome (puppeteer-core). It plays the game like a person:
// menu click, select + move a piece, cast a spell, fight in the arena with keyboard
// and mouse, and the same on a phone-size touch screen.
// Usage: node dev/e2e.mjs [baseUrl]   (default http://localhost:8080/src/index.html)
// Needs a server: `npm run dev`. Exit code 1 when a check fails.
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] || 'http://localhost:8080/src/index.html';
const SHOTS = process.env.SHOTS || null; // directory for screenshots (optional)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
function check(ok, msg) { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failed++; }

const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});

async function open(url, { w = 1280, h = 800, mobile = false } = {}) {
  const page = await browser.newPage();
  // clean localStorage: a saved camera view of one page must not leak into the next
  const cdp = await page.createCDPSession();
  await cdp.send('Storage.clearDataForOrigin', { origin: new URL(url).origin, storageTypes: 'local_storage' }).catch(() => {});
  await cdp.detach().catch(() => {});
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.warns = [];
  page.on('console', (m) => {
    if (m.type() === 'error') page.errors.push(m.text());
    else if (m.type() === 'warn' || m.type() === 'warning') page.warns.push(m.text());
  });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__eclipse, { timeout: 90000 }); // first render compiles all shaders: slow with SwiftShader
  return page;
}
async function waitFor(page, fn, arg, timeout = 60000) {
  try { await page.waitForFunction(fn, { timeout, polling: 200 }, arg); return true; } catch { return false; }
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

// Screen position of a board square.
const squareXY = (page, col, row) => page.evaluate((c, r) => window.__eclipse.boardView.project(c, r), col, row);

// ───────────── Desktop: board play ─────────────
{
  const page = await open(BASE + '?debug&q=low');
  check(await page.$('[data-mode="ai-dawn"]') !== null, 'title shows mode buttons');
  await page.click('[data-mode="ai-dawn"]');
  const humanTurn = await waitFor(page, () => { const a = window.__eclipse.app; return a.mode === 'ai-dawn' && a.game.turn === 'dawn'; });
  check(humanTurn, 'game starts, Dawn (human) to move');
  await sleep(800);
  await shot(page, 'e2e-desktop-board');

  // Board camera: wheel zoom, drag to turn. Then a click must still select and move a piece.
  const view = () => page.evaluate(() => window.__eclipse.boardView.getView());
  const v0 = await view();
  check(v0.isDefault, 'board view starts at the default view');
  await page.mouse.move(640, 400);
  for (let i = 0; i < 3; i++) { await page.mouse.wheel({ deltaY: -120 }); await sleep(60); }
  const zoomed = await waitFor(page, (d) => window.__eclipse.boardView.getView().dist < d * 0.8, v0.dist, 15000);
  const v1 = await view();
  check(zoomed, `mouse wheel zooms in (camera distance ${v0.dist.toFixed(1)} -> ${v1.dist.toFixed(1)})`);
  await page.mouse.move(500, 600); await page.mouse.down({ button: 'right' });
  for (let i = 1; i <= 8; i++) { await page.mouse.move(500 + i * 15, 600); await sleep(40); }
  await page.mouse.up({ button: 'right' });
  const v2 = await view();
  check(Math.abs(v2.yaw - v1.yaw) > 0.3, `right-drag turns the board (yaw ${v1.yaw.toFixed(2)} -> ${v2.yaw.toFixed(2)})`);
  await waitFor(page, () => { const v = window.__eclipse.boardView.getView(); return Math.abs(v.shown.yaw - v.yaw) < 0.01 && Math.abs(v.shown.zoom - v.zoom) < 0.01; }, null, 15000);
  await shot(page, 'e2e-desktop-board-view');

  // Pick a Dawn piece with a quiet (non-attack) move whose squares are on the canvas (not under a HUD panel).
  const plan = await page.evaluate(() => {
    const { app, G, boardView } = window.__eclipse;
    // on the canvas, not at the edge, not where the piece card opens (bottom left)
    const free = (c, r) => { const p = boardView.project(c, r); const e = document.elementFromPoint(p.x, p.y); return e && e.id === 'scene' && p.x > 40 && p.x < 1240 && p.y > 110 && p.y < 700 && !(p.x < 360 && p.y > 580); };
    for (const p of Object.values(app.game.pieces)) {
      if (!p.alive || p.side !== 'dawn' || !free(p.col, p.row)) continue;
      const m = G.legalMoves(app.game, p.id).find((mv) => !mv.attack && free(mv.col, mv.row));
      if (m) return { id: p.id, from: [p.col, p.row], to: [m.col, m.row] };
    }
    return null;
  });
  check(!!plan, 'found a legal move for a Dawn piece');
  if (plan) {
    const a = await squareXY(page, ...plan.from);
    await page.mouse.click(a.x, a.y);
    await sleep(400);
    const selected = await page.evaluate(() => document.querySelector('.eg-card') && getComputedStyle(document.querySelector('.eg-card')).opacity !== '0');
    check(selected, 'click on piece shows piece card');
    const b = await squareXY(page, ...plan.to);
    await page.mouse.click(b.x, b.y);
    const moved = await waitFor(page, (pl) => { const p = window.__eclipse.app.game.pieces[pl.id]; return p.col === pl.to[0] && p.row === pl.to[1]; }, plan, 15000);
    check(moved, `click on target square moves ${plan.id} to ${plan.to}`);
  }
  // AI replies, then it is Dawn again.
  const back = await waitFor(page, () => window.__eclipse.app.game.turn === 'dawn' && window.__eclipse.app.stats.turns >= 2 && window.__eclipse.app.view === 'board', null, 90000);
  check(back, 'AI (Dusk) answers and turn returns to Dawn');
  const v3 = await view();
  check(Math.abs(v3.yaw - v2.yaw) < 1e-6 && Math.abs(v3.zoom - v2.zoom) < 1e-6, 'board view stays the same over turns');
  await page.click('[data-act="resetview"]');
  const reset = await waitFor(page, () => window.__eclipse.boardView.getView().isDefault, null, 5000);
  check(reset, 'reset view button returns to the default view');
  // keys turn the view; the view is kept after a reload (localStorage)
  await page.keyboard.press('KeyQ'); await page.keyboard.press('KeyQ');
  const vq = await view();
  check(Math.abs(vq.yaw - 0.28) < 0.01, `Q key turns the board (yaw ${vq.yaw.toFixed(2)})`);
  await sleep(600);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__eclipse, { timeout: 90000 }); // first render compiles all shaders: slow with SwiftShader
  const vr = await view();
  check(Math.abs(vr.yaw - vq.yaw) < 0.01, `board view is kept after a reload (yaw ${vr.yaw.toFixed(2)})`);
  await page.click('[data-mode="ai-dawn"]');
  await waitFor(page, () => { const a = window.__eclipse.app; return a.mode === 'ai-dawn' && a.game.turn === 'dawn'; });

  // Spell: Tide Turn via the spell button and menu.
  await page.click('.eg-spellbtn');
  await sleep(300);
  const menuOpen = await page.evaluate(() => !document.querySelector('.eg-spellmenu').classList.contains('hide'));
  check(menuOpen, 'spell button opens spell menu');
  await shot(page, 'e2e-desktop-spells');
  await page.click('.eg-spell[data-spell="tideturn"]');
  const cast = await waitFor(page, () => window.__eclipse.app.game.spellsUsed.dawn.includes('tideturn'), null, 15000);
  check(cast, 'Tide Turn is cast');
  check(page.errors.length === 0, `no page errors (desktop board) ${page.errors.slice(0, 3).join(' | ')}`);
  const threeWarns = page.warns.filter((w) => w.startsWith('THREE.'));
  check(threeWarns.length === 0, `no three.js warnings (desktop board) ${threeWarns.slice(0, 3).join(' | ')}`);
  await page.close();
}

// ───────────── Desktop: arena with keyboard + mouse ─────────────
{
  const page = await open(BASE + '?debug&q=low&combat=dawn_lancer,shade_reaver&human=dawn');
  const running = await waitFor(page, () => window.__eclipse.app.combatRunning === true, null, 30000);
  check(running, 'arena duel starts after countdown');
  // Arena camera: both fighters and most of the arena in view, below the HUD.
  let vi = null;
  for (let i = 0; i < 4; i++) {
    const v = await page.evaluate(() => { const { app, arenaView } = window.__eclipse; return app.combat && !app.combat.over ? arenaView.viewInfo(app.combat) : null; });
    if (v && (!vi || v.arenaFrac < vi.arenaFrac || !(v.fighters.dawn && v.fighters.dusk))) vi = v;
    await sleep(300);
  }
  check(vi && vi.fighters.dawn && vi.fighters.dusk && vi.arenaFrac >= 0.75 && vi.insetTop > 40,
    `arena camera shows both fighters and >= 75 % of the arena below the HUD ${JSON.stringify(vi && { frac: +vi.arenaFrac.toFixed(2), f: vi.fighters, top: vi.insetTop })}`);
  const x0 = await page.evaluate(() => window.__eclipse.app.combat.fighters.dawn.x);
  // Hold D until the fighter moves (software rendering can be slow), max 6 s.
  await page.keyboard.down('KeyD');
  await waitFor(page, (x) => window.__eclipse.app.combat.fighters.dawn.x > x + 1, x0, 6000);
  await page.keyboard.up('KeyD');
  const x1 = await page.evaluate(() => window.__eclipse.app.combat.fighters.dawn.x);
  check(x1 > x0 + 1, `D key moves Dawn fighter right (${x0.toFixed(1)} -> ${x1.toFixed(1)})`);
  // Mouse wheel in the arena: zoom setting from "follow" (1) to "whole arena" (0), kept in localStorage.
  const zp0 = await page.evaluate(() => window.__eclipse.arenaView.zoomPref);
  await page.mouse.move(640, 400);
  for (let i = 0; i < 4; i++) { await page.mouse.wheel({ deltaY: 200 }); await sleep(40); }
  const zp1 = await page.evaluate(() => [window.__eclipse.arenaView.zoomPref, localStorage.getItem('eg.arenaZoom')]);
  check(zp0 === 1 && zp1[0] === 0 && zp1[1] === '0.000', `arena: mouse wheel sets the zoom to the whole arena (${zp0} -> ${zp1.join(', ')})`);
  await page.keyboard.press('Digit0');
  // Aim with the mouse at the enemy and fire.
  const enemy = await page.evaluate(() => { const f = window.__eclipse.app.combat.fighters.dusk; return { x: f.x, y: f.y }; });
  await page.mouse.move(640, 400); await page.mouse.move(700, 400);
  await page.mouse.down();
  await sleep(1200);
  await page.mouse.up();
  const attacked = await page.evaluate(() => { const c = window.__eclipse.app.combat; return c ? c.time : -1; });
  check(attacked > 0, 'combat time advances while fighting');
  await shot(page, 'e2e-desktop-arena');
  const ended = await waitFor(page, () => window.__eclipse.app.view === 'board' && !window.__eclipse.app.combat, null, 150000);
  check(ended, 'duel ends and the view returns to the board');
  check(page.errors.length === 0, `no page errors (arena) ${page.errors.slice(0, 3).join(' | ')}`);
  void enemy;
  await page.close();
}

// ───────────── Phone portrait: layout + touch ─────────────
{
  const page = await open(BASE + '?debug&q=low', { w: 390, h: 844, mobile: true });
  await shot(page, 'e2e-phone-title');
  const btn = await page.$('[data-mode="ai-dawn"]');
  const box = btn && await btn.boundingBox();
  check(box && box.y + box.height <= 844 && box.x >= 0 && box.x + box.width <= 390, 'phone: play button is inside the screen');
  await page.tap('[data-mode="ai-dawn"]');
  await waitFor(page, () => window.__eclipse.app.mode === 'ai-dawn');
  await sleep(1200);
  const corners = await Promise.all([[0, 0], [8, 0], [0, 8], [8, 8]].map(([c, r]) => squareXY(page, c, r)));
  const fits = corners.every((p) => p.x >= 0 && p.x <= 390 && p.y >= 0 && p.y <= 844);
  check(fits, `phone: whole board is visible ${JSON.stringify(corners.map((p) => [Math.round(p.x), Math.round(p.y)]))}`);
  await shot(page, 'e2e-phone-board');
  const plan = await page.evaluate(() => {
    const { app, G } = window.__eclipse;
    for (const p of Object.values(app.game.pieces)) {
      if (!p.alive || p.side !== 'dawn') continue;
      const m = G.legalMoves(app.game, p.id).find((mv) => !mv.attack);
      if (m) return { id: p.id, from: [p.col, p.row], to: [m.col, m.row] };
    }
    return null;
  });
  // Software rendering can take > 0.5 s per frame at first; puppeteer sends touchend only after
  // touchstart is handled, so wait for 3 fast frames (max 15 s) before the taps.
  const settle = () => page.evaluate(() => new Promise((r) => { let n = 0, last = performance.now(); const f = (t) => { const d = t - last; last = t; if (d < 300 && ++n >= 3) r(); else requestAnimationFrame(f); }; requestAnimationFrame(f); setTimeout(r, 15000); }));
  await settle();
  const a = await squareXY(page, ...plan.from);
  await page.touchscreen.tap(a.x, a.y);
  // The first frame after a selection can be long (new highlight shaders): wait for it.
  await waitFor(page, () => /target/i.test(document.querySelector('.eg-hint')?.textContent || ''), null, 10000);
  await settle();
  const b = await squareXY(page, ...plan.to);
  await page.touchscreen.tap(b.x, b.y);
  const moved = await waitFor(page, (pl) => { const p = window.__eclipse.app.game.pieces[pl.id]; return p.col === pl.to[0] && p.row === pl.to[1]; }, plan, 15000);
  check(moved, 'phone: tap piece + tap square moves the piece');
  check(page.errors.length === 0, `no page errors (phone board) ${page.errors.slice(0, 3).join(' | ')}`);
  await page.close();
}

// ───────────── Phone portrait: arena touch sticks ─────────────
{
  const page = await open(BASE + '?debug&q=low&combat=crystal_colossus,hex_slinger&human=dawn', { w: 390, h: 844, mobile: true });
  const running = await waitFor(page, () => window.__eclipse.app.combatRunning === true, null, 30000);
  check(running, 'phone: duel starts');
  await sleep(600);
  const pv = await page.evaluate(() => { const { app, arenaView } = window.__eclipse; return app.combat ? arenaView.viewInfo(app.combat) : null; });
  check(pv && pv.fighters.dawn && pv.fighters.dusk && pv.arenaFrac >= 0.75,
    `phone: arena camera shows both fighters and >= 75 % of the arena ${JSON.stringify(pv && { frac: +pv.arenaFrac.toFixed(2), f: pv.fighters, top: pv.insetTop })}`);
  const sticks = await page.evaluate(() => { const t = document.querySelector('.eg-touch'); return !!t && t.classList.contains('on'); });
  check(sticks, 'phone: touch sticks are shown');
  await shot(page, 'e2e-phone-arena');
  // Drag the left stick up for 1.5 s. In portrait the camera is rotated: screen up = sim +x.
  const cdp = await page.createCDPSession();
  const f0 = await page.evaluate(() => { const f = window.__eclipse.app.combat.fighters.dawn; return { x: f.x, y: f.y }; });
  const pt = (x, y) => [{ x, y, id: 1, radiusX: 5, radiusY: 5, force: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(90, 700) });
  for (let i = 1; i <= 6; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(90, 700 - i * 10) }); await sleep(30); }
  await sleep(1500);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const f1 = await page.evaluate(() => { const f = window.__eclipse.app.combat.fighters.dawn; return { x: f.x, y: f.y }; });
  const rotated = await page.evaluate(() => window.__eclipse.arenaView.rotated);
  const moved = rotated ? f1.x - f0.x : f0.y - f1.y;
  check(moved > 0.8, `phone: left stick drag up moves the fighter "up" on screen (rotated=${rotated}, d=${moved.toFixed(2)})`);
  check(page.errors.length === 0, `no page errors (phone arena) ${page.errors.slice(0, 3).join(' | ')}`);
  await page.close();
}

await browser.close();
console.log(failed ? `\n${failed} check(s) FAILED` : '\nALL CHECKS PASSED');
process.exit(failed ? 1 : 0);
