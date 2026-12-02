// Drive the game in real Chrome (real time, not virtual time) with puppeteer-core.
// Usage: node dev/drive.mjs <url> <seconds> <out.png> [WxH] [--mobile]
// Prints window.__eclipse state and any page errors.
import puppeteer from 'puppeteer-core';
const [url, secs = '10', out = 'shot.png', size = '1400x900'] = process.argv.slice(2);
const mobile = process.argv.includes('--mobile');
const [w, h] = size.split('x').map(Number);
const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage();
await page.setViewport({ width: w, height: h, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('response', (r) => { if (r.status() >= 400) errors.push('HTTP ' + r.status() + ' ' + r.url()); });
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.type() + ': ' + m.text()); });
await page.goto(url, { waitUntil: 'load' });
const t0 = Date.now();
while (Date.now() - t0 < Number(secs) * 1000) await new Promise((r) => setTimeout(r, 500));
const fps = await page.evaluate(() => new Promise((res) => { let n = 0; const t = performance.now(); const f = () => { n++; if (performance.now() - t < 3000) requestAnimationFrame(f); else res(n / 3); }; requestAnimationFrame(f); }));
console.log('fps', fps.toFixed(1));
const state = await page.evaluate(() => {
  const e = window.__eclipse; if (!e) return null;
  const g = e.app.game;
  return { view: e.app.view, turn: g.turn, round: g.round, winner: g.winner, alive: Object.values(g.pieces).filter((p) => p.alive).length, stats: e.app.stats, combat: !!e.app.combat };
});
await page.screenshot({ path: out });
console.log(JSON.stringify({ state, errors: errors.slice(0, 20) }, null, 1));
await browser.close();
