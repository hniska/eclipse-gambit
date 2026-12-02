// Offline level check for every sound of ECLIPSE GAMBIT (src/audio/audio.js).
// Run:   node dev/audio-levels.mjs            (needs Google Chrome + puppeteer-core; starts its own static server)
//        node dev/audio-levels.mjs --json     (also print the raw table as JSON)
// It renders each sfx (dawn and dusk flavour, worst case kept), each music mode and a busy duel
// (10 sfx per second over combat music) with OfflineAudioContext in headless Chrome.
// Per sound: peak dBFS, RMS dBFS, loudness L400 (K-weighted, loudest 400 ms, LUFS-like), duration,
// DC offset, clipping, start/end click, spectral centroid. Exit code 1 on clipping, click or
// a level outside the range of its category (see CATEGORIES below).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SR = 48000;
const RENDER_S = 6;

// Categories. target = wanted L400 (dB) for every sound of the category; tol = allowed +-dB;
// peak = allowed peak range (dBFS). Frequent sounds are quiet, rare accents are loud.
// `over` = per-sound target override. (L400 averages 400 ms, so very short sounds read low: use `over`.)
const CATEGORIES = {
  ui:       { target: -31, tol: 4, peak: [-36, -18], names: ['ui', 'select', 'move', 'invalid'], over: {} },
  hover:    { target: -38, tol: 5, peak: [-48, -26], names: ['hover'], over: {} },
  board:    { target: -25, tol: 4, peak: [-24, -9], names: ['spell_blink', 'spell_mend', 'spell_bind', 'spell_tideturn', 'spell_transpose', 'spell_rekindle', 'spell_spirit', 'pillar', 'tide', 'turn', 'capture_land', 'herald'], over: { capture_land: -24, herald: -24 } },
  frequent: { target: -31, tol: 4, peak: [-34, -14], names: ['fire_melee', 'fire_bolt', 'fire_spread', 'fire_beam_charge', 'fire_orb', 'fire_cone', 'hit', 'block', 'dash', 'dodge', 'loop:cone'], over: { fire_cone: -40, 'loop:cone': -36, dodge: -29 } },
  heavy:    { target: -26, tol: 4, peak: [-22, -9], names: ['fire_beam', 'fire_nova', 'fire_wave', 'hit_heavy'], over: {} },
  accent:   { target: -20, tol: 3, peak: [-14, -3], names: ['kill', 'crit', 'death', 'capture_crash'], over: { crit: -21, capture_crash: -22 } },
  stinger:  { target: -22, tol: 4, peak: [-22, -4], names: ['combat_start', 'countdown', 'fight', 'victory', 'defeat', 'versus', 'finisher', 'callout'], over: { countdown: -27, callout: -24 } },
  subtle:   { target: -38, tol: 4, peak: [-34, -20], names: ['heartbeat'], over: {} },
  twist:    { target: -29, tol: 4, peak: [-34, -18], names: ['pickup_spawn', 'pickup_heal', 'pickup_power', 'pickup_shield', 'pickup_haste', 'shield_break', 'last_stand', 'ally_call', 'ally_strike', 'zone_warn', 'zone_hit'], over: { pickup_spawn: -33, zone_warn: -32, ally_call: -31 } },
};
const catOf = (n) => Object.keys(CATEGORIES).find((c) => CATEGORIES[c].names.includes(n)) || null;
const targetOf = (n) => { const c = CATEGORIES[catOf(n)]; return c ? (c.over[n] ?? c.target) : null; };
const MUSIC_TARGET = { 'music:title': -28, 'music:board': -28, 'music:combat': -24, 'music:victory': -22 };
const MUSIC_TOL = 3;
const PEAK_MAX_DB = -0.5;        // any single sound: no clip
const START_CLICK = 0.01, END_CLICK = 0.003, DC_MAX = 0.01;

// ---------------------------------------------------------------- static server
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  if (req.url === '/__blank') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>audio</title>'); return; }
  const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(`http://127.0.0.1:${port}/__blank`); // empty page on our origin: enough for module import

// ---------------------------------------------------------------- render in the page
// kind: 'sfx' | 'music' | 'busy'. Returns base64 of interleaved-free planar float32 (L then R).
async function render(kind, name, side, opts = {}) {
  return page.evaluate(async (kind, name, side, SR, RENDER_S, opts) => {
    const mod = await import('/src/audio/audio.js');
    // deterministic noise
    let s = 12345; Math.random = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    const len = SR * (opts.seconds || RENDER_S);
    const oc = new OfflineAudioContext(2, len, SR);
    const a = mod.createAudio({ ctx: oc });
    a._init();
    if (kind === 'sfx') a.sfx(name, { side, pan: 0 });
    else if (kind === 'loop') { const id = a.sfxStart('cone', { side }); oc.suspend(0.9).then(() => { a.sfxStop(id); oc.resume(); }); }
    else if (kind === 'music') { a.setMusic(name); a._schedule(opts.seconds || RENDER_S); }
    else if (kind === 'pile') { a.setMusic('combat'); a._schedule(3); for (const n of mod.SFX_NAMES) { a.sfx(n, { side: 'dawn' }); a.sfx(n, { side: 'dusk' }); } }
    else if (kind === 'busy') {
      a.setMusic('combat'); a._schedule(opts.seconds);
      const list = ['hit', 'fire_bolt', 'dash', 'hit', 'fire_melee', 'block', 'hit', 'fire_bolt', 'dodge', 'fire_spread', 'hit', 'fire_bolt', 'dash', 'crit', 'hit', 'fire_melee', 'heartbeat', 'hit', 'fire_bolt', 'kill'];
      let n = 0;
      for (let t = 0.5; t < opts.seconds - 0.5; t += 0.1) {
        const nm = list[n++ % list.length], sd = n % 2 ? 'dawn' : 'dusk';
        oc.suspend(Math.round(t * SR / 128) * 128 / SR).then(() => { a.sfx(nm, { side: sd, pan: (n % 3 - 1) * 0.5 }); oc.resume(); });
      }
    }
    const buf = await oc.startRendering();
    const out = new Float32Array(len * 2);
    out.set(buf.getChannelData(0), 0); out.set(buf.getChannelData(1), len);
    const u8 = new Uint8Array(out.buffer);
    let bin = ''; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(bin);
  }, kind, name, side, SR, RENDER_S, opts);
}

// ---------------------------------------------------------------- analysis (node)
function biquad(x, b, a) {
  const y = new Float64Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}
function kWeight(x) { // ITU-R BS.1770 at 48 kHz
  const s1 = biquad(x, [1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585]);
  return biquad(s1, [1, -2, 1], [1, -1.99004745483398, 0.99007225036621]);
}
const db = (v) => (v > 1e-9 ? 20 * Math.log10(v) : -180);
function fftMag(re) { // radix-2, returns magnitudes of first half
  const n = re.length, im = new Float64Array(n);
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k], vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  const m = new Float64Array(n / 2); for (let i = 0; i < n / 2; i++) m[i] = Math.hypot(re[i], im[i]); return m;
}
function analyse(b64, seconds = RENDER_S) {
  const buf = Buffer.from(b64, 'base64');
  const f = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
  const len = f.length / 2;
  const L = f.subarray(0, len), R = f.subarray(len);
  let peak = 0, sum = 0, dcL = 0, dcR = 0, clipped = 0;
  for (let i = 0; i < len; i++) {
    const a = Math.abs(L[i]), b = Math.abs(R[i]);
    peak = Math.max(peak, a, b); sum += L[i] * L[i] + R[i] * R[i]; dcL += L[i]; dcR += R[i];
    if (a >= 0.999 || b >= 0.999) clipped++;
  }
  // active part: first/last sample above -66 dBFS
  const TH = 0.0005; let first = -1, last = -1;
  for (let i = 0; i < len; i++) if (Math.abs(L[i]) > TH || Math.abs(R[i]) > TH) { if (first < 0) first = i; last = i; }
  const activeLen = first < 0 ? 0 : last - first + 1;
  const startVal = first < 0 ? 0 : Math.max(Math.abs(L[first]), Math.abs(R[first]));
  const endVal = Math.max(Math.abs(L[len - 1]), Math.abs(R[len - 1]));
  // end click: sound is cut while still audible
  const lastVal = last < 0 ? 0 : Math.max(Math.abs(L[last]), Math.abs(R[last]));
  const endAbrupt = last >= 0 && last < len - 1 ? lastVal : endVal;
  // K-weighted L400 (loudest 400 ms, hop 100 ms)
  const kl = kWeight(L), kr = kWeight(R);
  const w = Math.round(0.4 * SR), hop = Math.round(0.1 * SR);
  let best = 0, bestAt = 0;
  for (let s = 0; s + w <= len; s += hop) {
    let e = 0; for (let i = s; i < s + w; i++) e += kl[i] * kl[i] + kr[i] * kr[i];
    e /= w; if (e > best) { best = e; bestAt = s; }
  }
  const L400 = best > 0 ? -0.691 + 10 * Math.log10(best) : -180;
  // spectral centroid of the loudest window (mono, 16384 pts)
  const N = 16384, re = new Float64Array(N);
  for (let i = 0; i < N; i++) { const j = bestAt + i; const hann = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1)); re[i] = j < len ? 0.5 * (L[j] + R[j]) * hann : 0; }
  const mag = fftMag(re); let nu = 0, de = 0; for (let i = 1; i < mag.length; i++) { nu += i * mag[i]; de += mag[i]; }
  const centroid = de > 0 ? (nu / de) * SR / N : 0;
  return {
    peakDb: db(peak), rmsDb: db(Math.sqrt(sum / (2 * len))), L400, durMs: Math.round(1000 * activeLen / SR),
    dc: Math.max(Math.abs(dcL), Math.abs(dcR)) / len, clipped, startClick: startVal, endClick: endAbrupt, centroid: Math.round(centroid),
    silent: first < 0,
  };
}

// ---------------------------------------------------------------- run
const NAMES = await page.evaluate(async () => (await import('/src/audio/audio.js')).SFX_NAMES);
const rows = [];
for (const name of NAMES) {
  let worst = null;
  for (const side of ['dawn', 'dusk']) {
    const r = analyse(await render('sfx', name, side));
    if (!worst || r.L400 > worst.L400) worst = { ...r, side };
    worst.startClick = Math.max(worst.startClick, r.startClick); worst.endClick = Math.max(worst.endClick, r.endClick);
    worst.peakDb = Math.max(worst.peakDb, r.peakDb); worst.clipped += r.clipped === 0 ? 0 : r.clipped;
  }
  rows.push({ name, cat: catOf(name), ...worst });
}
rows.push({ name: 'loop:cone', cat: 'frequent', ...analyse(await render('loop', 'cone', 'dawn')) });
for (const mode of ['title', 'board', 'combat', 'victory']) {
  rows.push({ name: 'music:' + mode, cat: 'music', ...analyse(await render('music', mode, 'dawn')) });
}
const busy = analyse(await render('busy', 'combat+10sfx/s', 'dawn', { seconds: 10 }), 10);
rows.push({ name: 'busy duel 10s', cat: 'busy', ...busy });
rows.push({ name: 'worst pile-up', cat: 'pile', ...analyse(await render('pile', 'all', 'dawn', { seconds: 4 })) });
await browser.close();
server.close();

// ---------------------------------------------------------------- report
const problems = [];
for (const r of rows) {
  const p = [];
  if (r.silent) p.push('silent');
  if (r.clipped > 0 || r.peakDb > PEAK_MAX_DB) p.push('CLIP');
  if (r.startClick > START_CLICK) p.push('START-CLICK');
  if (r.cat !== 'music' && r.cat !== 'busy' && r.endClick > END_CLICK) p.push('END-CLICK');
  if (r.dc > DC_MAX) p.push('DC');
  let target = null, tol = 4;
  if (r.cat === 'music') { target = MUSIC_TARGET[r.name]; tol = MUSIC_TOL; }
  else if (r.cat === 'busy') { target = -20; tol = 5; if (r.peakDb > -3) p.push('BUSY-PEAK'); }
  else if (r.cat === 'pile') { if (r.peakDb > -0.9) p.push('PILE-PEAK'); }
  else if (r.cat) { target = targetOf(r.name); tol = CATEGORIES[r.cat].tol; const pk = CATEGORIES[r.cat].peak; if (r.peakDb < pk[0] || r.peakDb > pk[1]) p.push(`PEAK(${pk[0]}..${pk[1]})`); }
  else p.push('NO-CATEGORY');
  r.target = target; r.delta = target == null ? 0 : target - r.L400;
  if (target != null && Math.abs(r.delta) > tol) p.push(`LEVEL(want ${target}+-${tol})`);
  r.flags = p.join(' ');
  if (p.length) problems.push(`${r.name}: ${r.flags}`);
}
const pad = (s, n) => String(s).padEnd(n), num = (v, d = 1) => (v <= -170 ? '-inf' : v.toFixed(d));
console.log(pad('name', 18) + pad('cat', 9) + pad('peak', 7) + pad('rms', 7) + pad('L400', 7) + pad('ms', 6) + pad('dc', 8) + pad('start', 8) + pad('end', 8) + pad('centr', 7) + pad('adj', 6) + 'flags');
for (const r of rows) {
  console.log(pad(r.name, 18) + pad(r.cat || '-', 9) + pad(num(r.peakDb), 7) + pad(num(r.rmsDb), 7) + pad(num(r.L400), 7) + pad(r.durMs, 6) + pad(r.dc.toExponential(0), 8) + pad(r.startClick.toFixed(4), 8) + pad(r.endClick.toFixed(4), 8) + pad(r.centroid, 7) + pad(r.target == null ? '' : (r.delta > 0 ? '+' : '') + r.delta.toFixed(1), 6) + r.flags);
}
if (process.argv.includes('--json')) console.log(JSON.stringify(rows));
if (pageErrors.length) { console.log('page errors:', pageErrors.join('; ')); problems.push('page errors'); }
console.log(problems.length ? `\nFAIL: ${problems.length} problem(s)` : '\nOK: all sounds in range');
process.exit(problems.length ? 1 : 0);
