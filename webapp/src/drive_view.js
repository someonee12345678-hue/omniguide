// "Sync with Google Drive" screen (Batch OG-18-05). DOM code is thin; the pure helpers below (sign-in link, QR code,
// not-set-up message) have no top-level DOM use so the tests can import them. No dependency: the QR encoder is built in.
export const DEVICE_PAGE = 'https://www.google.com/device';
export const NOT_SET_UP_MESSAGE = "Drive sync isn't set up yet. OmniGuide keeps working: your resume spots, favourites and logs stay on this device, and on your US proxy if you set one up.";
export const SIGNED_IN_MESSAGE = 'Signed in. Resume, favourites and logs sync to your Drive.';

export function signInUrl(userCode) {
  return `${DEVICE_PAGE}?user_code=${encodeURIComponent(userCode)}`;
}

// ---- QR code: byte mode, error level L, versions 1 to 6 (up to 134 bytes) ----
const DATA_CW = [0, 19, 34, 55, 80, 108, 136];
const EC_CW = [0, 7, 10, 15, 20, 26, 18];
const BLOCKS = [0, 1, 1, 1, 1, 1, 2];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34]];

const EXP = new Array(512);
const LOG = new Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
})();
const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function rsRemainder(data, degree) {
  let gen = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j += 1) { next[j] ^= gen[j]; next[j + 1] ^= gfMul(gen[j], EXP[i]); }
    gen = next;
  }
  const rem = new Array(degree).fill(0);
  for (const b of data) {
    const factor = b ^ rem.shift();
    rem.push(0);
    for (let i = 0; i < degree; i += 1) rem[i] ^= gfMul(gen[i + 1], factor);
  }
  return rem;
}

function utf8(text) {
  return Array.from(unescape(encodeURIComponent(text)), (c) => c.charCodeAt(0));
}

function makeCodewords(bytes, version) {
  const bits = [];
  const put = (val, len) => { for (let i = len - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1); };
  put(4, 4); put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  const cap = DATA_CW[version] * 8;
  put(0, Math.min(4, cap - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < DATA_CW[version]; pad ^= 0xec ^ 0x11) data.push(pad);
  const per = DATA_CW[version] / BLOCKS[version];
  const blocks = [];
  for (let i = 0; i < BLOCKS[version]; i += 1) {
    const d = data.slice(i * per, (i + 1) * per);
    blocks.push({ d, e: rsRemainder(d, EC_CW[version]) });
  }
  const out = [];
  for (let i = 0; i < per; i += 1) for (const b of blocks) out.push(b.d[i]);
  for (let i = 0; i < EC_CW[version]; i += 1) for (const b of blocks) out.push(b.e[i]);
  return out;
}

function formatBits(mask) {
  const data = (1 << 3) | mask; // error level L = 01
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function penalty(m) {
  const n = m.length;
  let score = 0;
  const runScore = (line) => {
    let s = 0; let run = 1;
    for (let i = 1; i < n; i += 1) {
      if (line[i] === line[i - 1]) { run += 1; if (run === 5) s += 3; else if (run > 5) s += 1; } else run = 1;
    }
    return s;
  };
  for (let y = 0; y < n; y += 1) score += runScore(m[y]);
  for (let x = 0; x < n; x += 1) score += runScore(m.map((r) => r[x]));
  for (let y = 0; y < n - 1; y += 1) for (let x = 0; x < n - 1; x += 1) {
    const c = m[y][x];
    if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) score += 3;
  }
  const pat = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const rpat = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const scan = (line) => {
    let s = 0;
    for (let i = 0; i + 11 <= n; i += 1) {
      let a = true; let b = true;
      for (let k = 0; k < 11; k += 1) { if (line[i + k] !== pat[k]) a = false; if (line[i + k] !== rpat[k]) b = false; }
      if (a) s += 40;
      if (b) s += 40;
    }
    return s;
  };
  for (let y = 0; y < n; y += 1) score += scan(m[y]);
  for (let x = 0; x < n; x += 1) score += scan(m.map((r) => r[x]));
  let dark = 0;
  for (const r of m) for (const c of r) if (c) dark += 1;
  score += Math.floor(Math.abs((dark * 20) - (n * n * 10)) / (n * n)) * 10;
  return score;
}

// -> array of rows, each an array of 0/1 (1 = dark), without the quiet zone.
export function qrMatrix(text) {
  if (typeof text !== 'string' || text === '') throw new Error('OG_QR_BAD_INPUT: nothing to encode.');
  const bytes = utf8(text);
  let version = 1;
  while (version <= 6 && bytes.length + 2 > DATA_CW[version]) version += 1;
  if (version > 6) throw new Error('OG_QR_TOO_LONG: the text is too long for the built-in QR code.');
  const n = 17 + 4 * version;
  const mod = Array.from({ length: n }, () => new Array(n).fill(0));
  const fn = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (x, y, v) => { if (x >= 0 && y >= 0 && x < n && y < n) { mod[y][x] = v ? 1 : 0; fn[y][x] = true; } };
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) {
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      set(cx + dx, cy + dy, d !== 4 && d !== 2);
    }
  };
  for (let i = 0; i < n; i += 1) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  finder(3, 3); finder(n - 4, 3); finder(3, n - 4);
  const pos = ALIGN[version];
  for (const cy of pos) for (const cx of pos) {
    if ((cx === 6 && cy === 6) || (cx === 6 && cy === n - 7) || (cx === n - 7 && cy === 6)) continue;
    for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  const drawFormat = (mask) => {
    const f = formatBits(mask);
    const bit = (i) => ((f >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i += 1) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i += 1) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i += 1) set(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i += 1) set(8, n - 15 + i, bit(i));
    set(8, n - 8, true);
  };
  drawFormat(0);
  const cw = makeCodewords(bytes, version);
  const bits = [];
  for (const b of cw) for (let i = 7; i >= 0; i -= 1) bits.push((b >>> i) & 1);
  let k = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert += 1) for (let j = 0; j < 2; j += 1) {
      const x = right - j;
      const y = ((right + 1) & 2) === 0 ? n - 1 - vert : vert;
      if (!fn[y][x] && k < bits.length) { mod[y][x] = bits[k]; k += 1; }
    }
  }
  const masks = [
    (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x, y) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ];
  let best = null; let bestScore = Infinity;
  for (let mk = 0; mk < 8; mk += 1) {
    const trial = mod.map((r) => r.slice());
    for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) if (!fn[y][x] && masks[mk](x, y)) trial[y][x] ^= 1;
    const saved = mod.map((r) => r.slice());
    for (let y = 0; y < n; y += 1) mod[y] = trial[y];
    drawFormat(mk);
    const result = mod.map((r) => r.slice());
    for (let y = 0; y < n; y += 1) mod[y] = saved[y];
    const sc = penalty(result);
    if (sc < bestScore) { bestScore = sc; best = result; }
  }
  return best;
}

// Draws the QR code as an inline SVG string (4-module quiet zone).
export function qrSvg(text, px = 6) {
  const m = qrMatrix(text);
  const n = m.length + 8;
  let path = '';
  m.forEach((row, y) => row.forEach((v, x) => { if (v) path += `M${x + 4},${y + 4}h1v1h-1z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${n * px}" height="${n * px}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

// ---- screen (DOM) ----
// options: clientId, signedIn (bool), flow ({userCode, verificationUrl} while waiting), isTv (bool),
// onStart(), onOpen(url), onSignOut(), onSyncNow(), onBack().
export function renderDriveSettings(container, options) {
  const doc = container.ownerDocument;
  container.textContent = '';
  const add = (tag, text) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; container.append(el); return el; };
  add('h2', 'Sync with Google Drive');
  if (!options.clientId) { add('p', NOT_SET_UP_MESSAGE); return; }
  if (options.signedIn) {
    add('p', SIGNED_IN_MESSAGE);
    add('button', 'Sync now').addEventListener('click', () => options.onSyncNow && options.onSyncNow());
    add('button', 'Sign out').addEventListener('click', () => options.onSignOut && options.onSignOut());
    return;
  }
  if (options.flow) {
    const url = signInUrl(options.flow.userCode);
    if (options.isTv) {
      add('p', 'On your phone, scan this code or go to google.com/device and enter:');
      add('h1', options.flow.userCode);
      const qr = add('div'); qr.innerHTML = qrSvg(url);
    } else {
      add('p', `Your code is ${options.flow.userCode}.`);
      add('button', 'Open Google sign-in').addEventListener('click', () => options.onOpen && options.onOpen(url));
    }
    add('p', 'Waiting for you to tap Allow…');
    return;
  }
  add('button', 'Sign in with Google').addEventListener('click', () => options.onStart && options.onStart());
}
