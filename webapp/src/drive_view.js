// "Sync with Google Drive" screen (Batch OG-18-05). Helpers at the top are pure and tested; the DOM part is thin.
// The QR code is drawn by the small encoder below (byte mode, error level L, versions 1 to 6; no dependency).
import { GOOGLE_CLIENT_ID } from './config.js';

export const SIGNED_IN_TEXT = 'Signed in. Resume, favourites and logs sync to your Drive.';
export const NOT_SET_UP_TEXT = "Drive sync isn't set up yet. OmniGuide keeps working: your progress is kept on this device, and on your US proxy if you set one up.";

export function qrUrl(userCode) {
  if (typeof userCode !== 'string' || !/^[A-Za-z0-9-]{4,32}$/.test(userCode)) throw new Error('OG_DRIVE_BAD_ARGUMENT: user code');
  return `https://www.google.com/device?user_code=${userCode}`;
}

export function driveScreenText(clientId, signedIn) {
  if (typeof clientId !== 'string' || clientId.trim() === '') return NOT_SET_UP_TEXT;
  return signedIn ? SIGNED_IN_TEXT : 'Sync with Google Drive';
}

// ---- QR encoder -------------------------------------------------------------------------------------------------
// Level L: [data codewords, EC codewords per block, blocks]
const VERSIONS = [null, [19, 7, 1], [34, 10, 1], [55, 15, 1], [80, 20, 1], [108, 26, 1], [136, 18, 2]];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34]];

const EXP = new Array(512);
const LOG = new Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
})();

function gmul(a, b) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

function rsRemainder(data, degree) {
  let gen = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j += 1) {
      next[j] ^= gen[j];
      next[j + 1] ^= gmul(gen[j], EXP[i]);
    }
    gen = next;
  }
  const rem = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem.shift();
    rem.push(0);
    for (let i = 0; i < degree; i += 1) rem[i] ^= gmul(gen[i + 1], factor);
  }
  return rem;
}

function utf8Bytes(text) {
  return Array.from(new TextEncoder().encode(text));
}

function codewordsFor(text) {
  const bytes = utf8Bytes(text);
  let version = 0;
  for (let v = 1; v <= 6; v += 1) if (bytes.length <= VERSIONS[v][0] - 2) { version = v; break; }
  if (version === 0) throw new Error('OG_QR_TOO_LONG: text does not fit');
  const [dataCw, ecCw, blocks] = VERSIONS[version];
  const bits = [];
  const put = (value, n) => { for (let i = n - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1); };
  put(4, 4);
  put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, dataCw * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < dataCw; pad ^= 0xec ^ 0x11) data.push(pad);
  const per = dataCw / blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0; b < blocks; b += 1) {
    const d = data.slice(b * per, (b + 1) * per);
    dataBlocks.push(d);
    ecBlocks.push(rsRemainder(d, ecCw));
  }
  const out = [];
  for (let i = 0; i < per; i += 1) for (const d of dataBlocks) out.push(d[i]);
  for (let i = 0; i < ecCw; i += 1) for (const e of ecBlocks) out.push(e[i]);
  return { version, codewords: out };
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => ((((x + y) % 2) + ((x * y) % 3)) % 2) === 0,
];

function formatBits(mask) {
  const data = (1 << 3) | mask; // level L = 01
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function penalty(m) {
  const n = m.length;
  let score = 0;
  const line = (get) => {
    for (let a = 0; a < n; a += 1) {
      let run = 1;
      for (let b = 1; b < n; b += 1) {
        if (get(a, b) === get(a, b - 1)) { run += 1; if (run === 5) score += 3; else if (run > 5) score += 1; } else run = 1;
      }
      const s = [];
      for (let b = 0; b < n; b += 1) s.push(get(a, b) ? 1 : 0);
      const str = s.join('');
      for (const pat of ['10111010000', '00001011101']) {
        let at = str.indexOf(pat);
        while (at !== -1) { score += 40; at = str.indexOf(pat, at + 1); }
      }
    }
  };
  line((a, b) => m[a][b]);
  line((a, b) => m[b][a]);
  for (let y = 0; y < n - 1; y += 1) {
    for (let x = 0; x < n - 1; x += 1) {
      const c = m[y][x];
      if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) score += 3;
    }
  }
  let dark = 0;
  for (const row of m) for (const v of row) if (v) dark += 1;
  score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return score;
}

// -> array of rows of booleans (true = dark).
export function qrMatrix(text) {
  if (typeof text !== 'string' || text === '') throw new Error('OG_QR_BAD_TEXT: text');
  const { version, codewords } = codewordsFor(text);
  const size = 17 + 4 * version;
  const mod = Array.from({ length: size }, () => new Array(size).fill(false));
  const fn = Array.from({ length: size }, () => new Array(size).fill(false));
  const setFn = (x, y, v) => { if (x >= 0 && y >= 0 && x < size && y < size) { mod[y][x] = v; fn[y][x] = true; } };
  for (let i = 0; i < size; i += 1) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        setFn(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
    }
  }
  const al = ALIGN[version];
  for (let i = 0; i < al.length; i += 1) {
    for (let j = 0; j < al.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) setFn(al[i] + dx, al[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  const drawFormat = (mask) => {
    const bits = formatBits(mask);
    const bit = (i) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i += 1) setFn(8, i, bit(i));
    setFn(8, 7, bit(6));
    setFn(8, 8, bit(7));
    setFn(7, 8, bit(8));
    for (let i = 9; i < 15; i += 1) setFn(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i += 1) setFn(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i += 1) setFn(8, size - 15 + i, bit(i));
    setFn(8, size - 8, true);
  };
  drawFormat(0);
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
        if (!fn[y][x] && i < codewords.length * 8) {
          mod[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
          i += 1;
        }
      }
    }
  }
  let best = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    const trial = mod.map((row, y) => row.map((v, x) => (fn[y][x] ? v : v !== MASKS[mask](x, y))));
    const saved = [];
    // Format bits depend on the mask, so write them into the trial before scoring.
    const bits = formatBits(mask);
    const bit = (k) => ((bits >>> k) & 1) === 1;
    const set = (x, y, v) => { saved.push([x, y]); trial[y][x] = v; };
    for (let k = 0; k <= 5; k += 1) set(8, k, bit(k));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let k = 9; k < 15; k += 1) set(14 - k, 8, bit(k));
    for (let k = 0; k < 8; k += 1) set(size - 1 - k, 8, bit(k));
    for (let k = 8; k < 15; k += 1) set(8, size - 15 + k, bit(k));
    set(8, size - 8, true);
    const s = penalty(trial);
    if (s < bestScore) { bestScore = s; best = trial; }
  }
  return best;
}

// -> SVG text with a 4-module quiet zone.
export function qrSvg(text, pixels = 240) {
  const m = qrMatrix(text);
  const n = m.length + 8;
  let path = '';
  for (let y = 0; y < m.length; y += 1) for (let x = 0; x < m.length; x += 1) if (m[y][x]) path += `M${x + 4} ${y + 4}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels}" height="${pixels}" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

// ---- Screen (DOM; not unit-tested) -------------------------------------------------------------------------------
// options: signedIn, start (result of startDeviceSignIn, or null), onSignIn(), onSignOut(), onSyncNow(), onBack(), openUrl(url), isPhone, clientId.
export function renderDriveScreen(container, options) {
  const doc = container.ownerDocument;
  const clientId = options.clientId === undefined ? GOOGLE_CLIENT_ID : options.clientId;
  container.textContent = '';
  const title = doc.createElement('h2');
  title.textContent = driveScreenText(clientId, options.signedIn);
  container.append(title);
  const add = (label, handler) => {
    const b = doc.createElement('button');
    b.textContent = label;
    b.addEventListener('click', handler);
    container.append(b);
  };
  if (typeof clientId !== 'string' || clientId.trim() === '') {
    const note = doc.createElement('div');
    note.textContent = NOT_SET_UP_TEXT;
    container.append(note);
  } else if (options.signedIn) {
    const note = doc.createElement('div');
    note.textContent = SIGNED_IN_TEXT;
    container.append(note);
    add('Sync now', () => { if (options.onSyncNow) options.onSyncNow(); });
    add('Sign out', () => { if (options.onSignOut) options.onSignOut(); });
  } else if (options.start) {
    const url = qrUrl(options.start.user_code);
    if (options.isPhone) {
      add('Open Google sign-in', () => { if (options.openUrl) options.openUrl(url); });
    } else {
      const code = doc.createElement('div');
      code.style.fontSize = '48px';
      code.textContent = options.start.user_code;
      const where = doc.createElement('div');
      where.textContent = 'Go to google.com/device and enter the code, or scan this with your phone:';
      const qr = doc.createElement('div');
      qr.innerHTML = qrSvg(url);
      container.append(code, where, qr);
    }
  } else {
    add('Sign in with Google', () => { if (options.onSignIn) options.onSignIn(); });
  }
  add('Back', () => { if (options.onBack) options.onBack(); });
}
