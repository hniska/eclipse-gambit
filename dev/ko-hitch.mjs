// KO frame probe: runs AI-vs-AI duels (real GPU) and prints the longest frames around each
// knockout, with the top self-time functions of a CPU profile over the KO window.
// Usage: node dev/ko-hitch.mjs [baseUrl] [duels=3]   (needs `npm run dev`)
import puppeteer from 'puppeteer-core';
const BASE = process.argv[2] || 'http://localhost:8080/src/index.html';
const DUELS = +(process.argv[3] || 3);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new', args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const worst = [];
for (let i = 0; i < DUELS; i++) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(`${BASE}?debug&combat=dawn_lancer,shade_reaver&mutator=none`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__eclipse && window.__eclipse.app.combatRunning, { timeout: 60000 });
  await page.evaluate(() => {
    window.__ko = { frames: [], overAt: -1 };
    let last = performance.now();
    const f = (t) => { const a = window.__eclipse.app; window.__ko.frames.push([t, t - last]); last = t; if (a.combat && a.combat.over && window.__ko.overAt < 0) window.__ko.overAt = t; if (window.__ko.frames.length < 20000) requestAnimationFrame(f); };
    requestAnimationFrame(f);
  });
  const cdp = await page.createCDPSession();
  await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start');
  await page.waitForFunction(() => window.__ko.overAt > 0, { timeout: 120000, polling: 100 });
  await sleep(1500);
  const { profile } = await cdp.send('Profiler.stop');
  const r = await page.evaluate(() => { const k = window.__ko; return k.frames.filter(([t]) => t > k.overAt - 300 && t < k.overAt + 1500).map(([t, d]) => [Math.round(t - k.overAt), Math.round(d)]).filter(([, d]) => d > 24); });
  console.log(`duel ${i + 1}: long frames near KO [ms after KO, frame ms]:`, JSON.stringify(r));
  worst.push(Math.max(0, ...r.map(([, d]) => d)));
  // self time per function in the profile (whole window), top 12
  const self = new Map(), byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const dts = profile.timeDeltas; let k = 0;
  for (const id of profile.samples) { const n = byId.get(id); const key = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber + 1}`; self.set(key, (self.get(key) || 0) + (dts[k++] || 0) / 1000); }
  if (process.env.VERBOSE) console.log([...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k2, v]) => `  ${v.toFixed(1)}ms ${k2}`).join('\n'));
  await page.close();
}
console.log('worst KO-window frame per duel (ms):', worst.join(', '));
await browser.close();
