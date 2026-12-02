// Small QR code generator. Byte mode, error correction level M, versions 1-10
// (up to 213 bytes). Written for Eclipse Gambit invite links. No dependencies.
//
//   qrMatrix(text)  -> { size, modules: boolean[][] }   (modules[row][col], true = dark)
//   qrSvg(text, { scale, margin, dark, light }) -> SVG string

// Level M table per version: [ecCodewordsPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]
const M_TABLE = [
  null,
  [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44],
];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

// ---- GF(256) and Reed-Solomon ----
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x; LOG[x] = i;
    x <<= 1; if (x & 256) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
const gmul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gmul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly; // highest degree first, leading 1
}

function rsRemainder(data, degree) {
  const gen = rsGenerator(degree);
  const rem = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem.shift();
    rem.push(0);
    for (let i = 0; i < degree; i++) rem[i] ^= gmul(gen[i + 1], factor);
  }
  return rem;
}

function utf8(text) { return Array.from(new TextEncoder().encode(text)); }

function dataCapacity(v) {
  const [, b1, d1, b2, d2] = M_TABLE[v];
  return b1 * d1 + b2 * d2;
}

// ---- build codewords ----
function buildCodewords(bytes, version) {
  const cap = dataCapacity(version);
  const bits = [];
  const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(0b0100, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, cap * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0; for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    data.push(v);
  }
  for (let pad = 0xec; data.length < cap; pad ^= 0xec ^ 0x11) data.push(pad);

  const [ecLen, b1, d1, b2, d2] = M_TABLE[version];
  const blocks = [];
  let pos = 0;
  for (let i = 0; i < b1 + b2; i++) {
    const len = i < b1 ? d1 : d2;
    const d = data.slice(pos, pos + len); pos += len;
    blocks.push({ d, e: rsRemainder(d, ecLen) });
  }
  const out = [];
  const maxD = Math.max(d1, d2);
  for (let i = 0; i < maxD; i++) for (const b of blocks) if (i < b.d.length) out.push(b.d[i]);
  for (let i = 0; i < ecLen; i++) for (const b of blocks) out.push(b.e[i]);
  return out;
}

// ---- matrix ----
function bch(value, poly, polyBits, valueBits) {
  let v = value << polyBits;
  for (let i = valueBits - 1; i >= 0; i--) if ((v >>> (i + polyBits)) & 1) v ^= poly << i;
  return v;
}
const formatBits = (mask) => {
  const data = (0 << 3) | mask; // level M = 00
  return ((data << 10) | bch(data, 0x537, 10, 5)) ^ 0x5412;
};
const versionBits = (v) => (v << 12) | bch(v, 0x1f25, 12, 6);

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function penalty(m, n) {
  let p = 0;
  for (let pass = 0; pass < 2; pass++) {
    const get = (i, j) => (pass ? m[j][i] : m[i][j]);
    for (let i = 0; i < n; i++) {
      let run = 1;
      for (let j = 1; j < n; j++) {
        if (get(i, j) === get(i, j - 1)) { run++; if (j === n - 1 && run >= 5) p += run - 2; }
        else { if (run >= 5) p += run - 2; run = 1; }
      }
      // finder-like pattern 1011101 with 4 light modules on a side
      for (let j = 0; j + 10 < n + 0; j++) {
        const s = [];
        for (let k = 0; k < 11; k++) s.push(get(i, j + k) ? 1 : 0);
        const a = '10111010000'; const b = '00001011101';
        const str = s.join('');
        if (str === a || str === b) p += 40;
      }
    }
  }
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < n - 1; j++) {
    const c = m[i][j];
    if (c === m[i][j + 1] && c === m[i + 1][j] && c === m[i + 1][j + 1]) p += 3;
  }
  let dark = 0;
  for (const row of m) for (const c of row) if (c) dark++;
  p += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return p;
}

function makeMatrix(codewords, version) {
  const n = 17 + version * 4;
  const mod = Array.from({ length: n }, () => new Array(n).fill(false));
  const fn = Array.from({ length: n }, () => new Array(n).fill(false)); // function modules
  const set = (r, c, dark) => { if (r >= 0 && r < n && c >= 0 && c < n) { mod[r][c] = dark; fn[r][c] = true; } };

  const finder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
      const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const dark = inside && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      set(r0 + dr, c0 + dc, dark);
    }
  };
  finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
  for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const pos = ALIGN[version];
  for (const r of pos) for (const c of pos) {
    if ((r === 6 && c === 6) || (r === 6 && c === pos[pos.length - 1]) || (r === pos[pos.length - 1] && c === 6)) continue;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
      set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
  }
  set(n - 8, 8, true); // dark module
  // reserve format areas
  for (let i = 0; i < 9; i++) { set(8, i, false); set(i, 8, false); }
  for (let i = 0; i < 8; i++) { set(8, n - 1 - i, false); set(n - 1 - i, 8, false); }
  set(n - 8, 8, true);
  if (version >= 7) {
    const vb = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = ((vb >>> i) & 1) === 1;
      const a = Math.floor(i / 3); const b = (i % 3) + n - 11;
      set(a, b, bit); set(b, a, bit);
    }
  }
  // place data bits in zigzag
  const bits = [];
  for (const cw of codewords) for (let i = 7; i >= 0; i--) bits.push((cw >>> i) & 1);
  let bi = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) {
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        const up = ((right + 1) & 2) === 0;
        const r = up ? n - 1 - vert : vert;
        if (!fn[r][c] && bi < bits.length) { mod[r][c] = bits[bi++] === 1; }
      }
    }
  }

  const applyMask = (k) => {
    const m = mod.map((row) => row.slice());
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (!fn[r][c] && MASKS[k](r, c)) m[r][c] = !m[r][c];
    const fb = formatBits(k);
    const f = (r, c, bit) => { m[r][c] = ((fb >>> bit) & 1) === 1; };
    for (let i = 0; i <= 5; i++) f(i, 8, i);
    f(7, 8, 6); f(8, 8, 7); f(8, 7, 8);
    for (let i = 9; i < 15; i++) f(8, 14 - i, i);
    for (let i = 0; i < 8; i++) f(8, n - 1 - i, i);
    for (let i = 8; i < 15; i++) f(n - 15 + i, 8, i);
    m[n - 8][8] = true;
    return m;
  };
  let best = null; let bestP = Infinity;
  for (let k = 0; k < 8; k++) {
    const m = applyMask(k);
    const p = penalty(m, n);
    if (p < bestP) { bestP = p; best = m; }
  }
  return best;
}

export function qrMatrix(text) {
  const bytes = utf8(text);
  let version = 0;
  for (let v = 1; v <= 10; v++) {
    const lenBits = v < 10 ? 8 : 16;
    if (4 + lenBits + bytes.length * 8 <= dataCapacity(v) * 8) { version = v; break; }
  }
  if (!version) throw new Error('text too long for QR (max 213 bytes)');
  const modules = makeMatrix(buildCodewords(bytes, version), version);
  return { size: modules.length, version, modules };
}

// SVG string. `margin` is the quiet zone in modules (4 is the standard).
export function qrSvg(text, { scale = 4, margin = 4, dark = '#000', light = '#fff' } = {}) {
  const { size, modules } = qrMatrix(text);
  const total = size + margin * 2;
  let path = '';
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (!modules[r][c]) { c++; continue; }
      let e = c; while (e < size && modules[r][e]) e++;
      path += `M${c + margin} ${r + margin}h${e - c}v1h-${e - c}z`;
      c = e;
    }
  }
  const px = total * scale;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${total}" height="${total}" fill="${light}"/><path d="${path}" fill="${dark}"/></svg>`;
}
