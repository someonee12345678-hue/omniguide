// Batch OG-9: ratings, parental limits and the PIN. Pure logic: no DOM.

function fail(code, text) {
  return new Error(`${code}: ${text}`);
}

export const STORAGE_KEY = 'og:parental';
export const LEVEL_WORDS = Object.freeze(['General', 'Parental guidance', 'Parents strongly cautioned', 'Mature', 'Adults only']);

// OG-9-01
export const RATINGS = Object.freeze({
  'TV-Y': { system: 'US', level: 0 }, 'TV-G': { system: 'US', level: 0 }, G: { system: 'US', level: 0 },
  'TV-Y7': { system: 'US', level: 1 }, 'TV-PG': { system: 'US', level: 1 }, PG: { system: 'US', level: 1 },
  'PG-13': { system: 'US', level: 2 }, 'TV-14': { system: 'US', level: 2 },
  'TV-MA': { system: 'US', level: 3 }, R: { system: 'US', level: 3 }, 'NC-17': { system: 'US', level: 4 },
  C: { system: 'CA', level: 0 }, C8: { system: 'CA', level: 1 }, '14+': { system: 'CA', level: 2 }, '18+': { system: 'CA', level: 3 },
});

export function normalizeRating(text) {
  const unrated = { system: null, code: 'UNRATED', level: null };
  if (typeof text !== 'string') return unrated;
  let code = text.trim().toUpperCase().replace(/[_\s]+/g, '-');
  if (/^TV(\d|Y|G|PG|MA)/.test(code)) code = code.replace(/^TV-?/, 'TV-');
  const hit = Object.prototype.hasOwnProperty.call(RATINGS, code) ? RATINGS[code] : null;
  return hit ? { system: hit.system, code, level: hit.level } : unrated;
}

// OG-9-02
export function isAllowed(item, settings) {
  const s = settings || {};
  if (!s.enabled) return { allowed: true, reason: 'controls_off' };
  if (Number.isFinite(s.unlockedUntilMs) && Number.isFinite(s.nowMs) && s.nowMs < s.unlockedUntilMs) {
    return { allowed: true, reason: 'unlocked' };
  }
  const r = normalizeRating(item && item.rating);
  if (r.level === null) return s.blockUnrated ? { allowed: false, reason: 'unrated_blocked' } : { allowed: true, reason: 'unrated_allowed' };
  const max = Number.isInteger(s.maxLevel) ? Math.min(4, Math.max(0, s.maxLevel)) : 0;
  return r.level <= max ? { allowed: true, reason: 'within_limit' } : { allowed: false, reason: 'too_mature' };
}

// OG-9-03
const ITERATIONS = 100000;
const hexOf = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

function checkPinFormat(pin) {
  if (typeof pin !== 'string' || !/^\d{4,8}$/.test(pin)) throw fail('OG_BAD_PIN', 'a PIN is 4 to 8 digits');
}

export async function hashPin(pin, saltHex) {
  checkPinFormat(pin);
  let salt = saltHex;
  if (salt === undefined) salt = hexOf(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  if (typeof salt !== 'string' || !/^[0-9a-f]{32}$/.test(salt)) throw fail('OG_BAD_PIN', 'the salt must be 16 bytes of hex');
  const subtle = globalThis.crypto.subtle;
  const key = await subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: Uint8Array.from(salt.match(/../g), (h) => parseInt(h, 16)), iterations: ITERATIONS }, key, 256,
  );
  return { saltHex: salt, hashHex: hexOf(new Uint8Array(bits)), iterations: ITERATIONS };
}

export function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i += 1) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export async function checkPin(pin, stored) {
  checkPinFormat(pin);
  if (!stored || typeof stored !== 'object' || stored.iterations !== ITERATIONS) throw fail('OG_BAD_PIN', 'no stored PIN');
  const again = await hashPin(pin, stored.saltHex);
  return constantTimeEqual(again.hashHex, stored.hashHex);
}

// Change PIN: the old PIN is needed.
export async function changePin(oldPin, newPin, stored) {
  if (!(await checkPin(oldPin, stored))) throw fail('OG_WRONG_PIN', 'the old PIN is not right');
  return hashPin(newPin);
}

// OG-9-04
export const MAX_WRONG_PINS = 5;
export const LOCKOUT_MS = 5 * 60 * 1000;
export const UNLOCK_MS = 4 * 60 * 60 * 1000;
export const INITIAL_PIN_STATE = Object.freeze({ failures: 0, lockedUntilMs: 0, unlockedUntilMs: 0, refused: false });

export function pinAttemptReducer(state, event) {
  if (!event || typeof event.ok !== 'boolean' || !Number.isFinite(event.nowMs)) throw fail('OG_BAD_ATTEMPT', 'event needs ok and nowMs');
  const s = { ...INITIAL_PIN_STATE, ...(state || {}) };
  if (event.nowMs < s.lockedUntilMs) return { ...s, refused: true };
  if (event.ok) return { failures: 0, lockedUntilMs: 0, unlockedUntilMs: event.nowMs + UNLOCK_MS, refused: false };
  const failures = s.failures + 1;
  if (failures >= MAX_WRONG_PINS) return { ...s, failures: 0, lockedUntilMs: event.nowMs + LOCKOUT_MS, refused: false };
  return { ...s, failures, refused: false };
}

// OG-9-05: blocked channels stay in the list with a lock badge and no title.
export function filterChannelsForDisplay(channels, settings) {
  if (!Array.isArray(channels)) throw fail('OG_BAD_CHANNELS', 'channels must be an array');
  return channels.map((c) => {
    const verdict = isAllowed({ rating: c && (c.nowRating || c.rating) }, settings);
    if (verdict.allowed) return { ...c, locked: false };
    return { ...c, locked: true, lockReason: verdict.reason, name: 'Locked', nowTitle: '', logoUrl: '' };
  });
}

export const DEFAULT_SETTINGS = Object.freeze({ enabled: false, maxLevel: 0, blockUnrated: true, pin: null, unlockedUntilMs: 0 });

export function loadSettings(storage) {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    const v = raw ? JSON.parse(raw) : {};
    return { ...DEFAULT_SETTINGS, ...(v && typeof v === 'object' ? v : {}) };
  } catch (e) {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(storage, settings) {
  storage.setItem(STORAGE_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, ...settings }));
}
