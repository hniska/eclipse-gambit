// Real-GPU duel check. Usage: node dev/gpu-duel.mjs <url> <outPrefix> [WxH] [--mobile]
// Takes screenshots during a duel, presses the dash key, prints fps, fighter state and errors.
import puppeteer from 'puppeteer-core';
const [url, out = 'duel', size = '1280x800'] = process.argv.slice(2);
const mobile = process.argv.includes('--mobile');
const [w, h] = size.split('x').map(Number);
const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new', args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage();
await page.setViewport({ width: w, height: h, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('error: ' + m.text()); });
await page.goto(url, { waitUntil: 'load' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fighters = () => page.evaluate(() => {
  const c = window.__eclipse?.app?.combat; const s = c?.sim || c?.state || c; const f = s?.fighters;
  if (!f) return null;
  return Object.values(f).map((x) => ({ side: x.side, x: +x.x.toFixed(2), y: +x.y.toFixed(2), hp: Math.round(x.hp), dashCd: +(x.dashCd || 0).toFixed(2) }));
});
await sleep(4500);
const fps = await page.evaluate(() => new Promise((res) => { let n = 0; const t = performance.now(); const f = () => { n++; if (performance.now() - t < 2000) requestAnimationFrame(f); else res(n / 2); }; requestAnimationFrame(f); }));
const before = await fighters();
await page.keyboard.down('KeyD'); await sleep(60);
await page.keyboard.down('ShiftLeft'); await sleep(90);
await page.screenshot({ path: out + '-dash.png' });
await page.keyboard.up('ShiftLeft'); await sleep(250); await page.keyboard.up('KeyD');
const after = await fighters();
for (let i = 0; i < 5; i++) { await sleep(1300); await page.screenshot({ path: `${out}-${i}.png` }); }
console.log(JSON.stringify({ fps, before, after, end: await fighters(), errors: errors.slice(0, 10) }));
await browser.close();
