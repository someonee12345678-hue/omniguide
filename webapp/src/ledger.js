// OmniGuide ledger in JavaScript (Batch OG-1).
// Same hash rules as the Android app and tools/ledger_vectors.py:
// canonical JSON (sorted keys, no whitespace, whole numbers only),
// SHA-256 lowercase hex, `integrity` excluded from the hash, chained by prev_hash.

export const GENESIS_PREV_HASH = '0'.repeat(64);

// Who may write which kinds of entries (docs/specs/Security.json, "writers").
export const WRITERS = Object.freeze({
  claude: Object.freeze(['code_change', 'decision', 'conversation']),
  gemini: Object.freeze(['spec', 'conversation']),
  muse: Object.freeze(['audit', 'test_result']),
  ci: Object.freeze(['build', 'test_result']),
  app: Object.freeze(['app_start', 'stream_event', 'crash', 'state_snapshot', 'recovery']),
  owner: Object.freeze(['approval', 'stop']),
});

const STATUSES = ['green', 'red', 'grey'];
const HEX64 = /^[0-9a-f]{64}$/;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function fail(code, detail) {
  return new Error(`${code}: ${detail}`);
}

function plainCompare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// OG-1-01
export function canonicalJson(value) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string') return JSON.stringify(value);
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type === 'number') {
    if (!Number.isInteger(value)) throw fail('OG_LEDGER_FRACTION', `not a whole number: ${value}`);
    return String(value);
  }
  if (type === 'undefined' || type === 'function') {
    throw fail('OG_LEDGER_BAD_VALUE', `${type} is not allowed in a ledger entry`);
  }
  if (type !== 'object') throw fail('OG_LEDGER_BAD_VALUE', `${type} is not allowed in a ledger entry`);
  if (Array.isArray(value)) {
    return '[' + value.map((v) => canonicalJson(v)).join(',') + ']';
  }
  const keys = Object.keys(value).sort(plainCompare);
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

// OG-1-02
export async function sha256Hex(text) {
  if (typeof text !== 'string') throw fail('OG_LEDGER_BAD_VALUE', 'sha256Hex needs a string');
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  let hex = '';
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, '0');
  return hex;
}

function isPlainEntry(entry) {
  return entry !== null && typeof entry === 'object' && !Array.isArray(entry);
}

function withoutIntegrity(entry) {
  const body = {};
  for (const k of Object.keys(entry)) if (k !== 'integrity') body[k] = entry[k];
  return body;
}

// OG-1-03
export async function hashOf(entry) {
  if (!isPlainEntry(entry)) throw fail('OG_LEDGER_BAD_VALUE', 'an entry must be an object');
  return sha256Hex(canonicalJson(withoutIntegrity(entry)));
}

export async function seal(entry, prevHash) {
  if (typeof prevHash !== 'string' || !HEX64.test(prevHash)) {
    throw fail('OG_LEDGER_BAD_HASH', 'prevHash must be 64 lowercase hex characters');
  }
  const body = withoutIntegrity(entry);
  const hash = await hashOf(body);
  return { ...body, integrity: { hash, prev_hash: prevHash } };
}

// OG-1-04
export async function verifyChain(entries, startPrevHash = GENESIS_PREV_HASH) {
  if (!Array.isArray(entries)) throw fail('OG_LEDGER_BAD_VALUE', 'entries must be an array');
  let prev = startPrevHash;
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i];
    const integ = isPlainEntry(e) ? e.integrity : undefined;
    const bad = (reason) => ({ ok: false, checked: i, firstBadIndex: i, reason, lastGoodHash: prev });
    if (!isPlainEntry(integ)) return bad('missing integrity block');
    if (integ.prev_hash !== prev) return bad('broken link');
    if (integ.hash !== (await hashOf(e))) return bad('content changed');
    prev = integ.hash;
  }
  return { ok: true, checked: entries.length, firstBadIndex: null, reason: null, lastGoodHash: prev };
}

// OG-1-05
function defaultRandomBytes(n) {
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

export function ulid(nowMs, randomBytesFn = defaultRandomBytes) {
  if (!Number.isInteger(nowMs) || nowMs < 0 || nowMs > 2 ** 48 - 1) {
    throw fail('OG_LEDGER_BAD_VALUE', 'nowMs must be a whole number of milliseconds');
  }
  let t = nowMs;
  const time = new Array(10);
  for (let i = 9; i >= 0; i -= 1) {
    time[i] = CROCKFORD[t % 32];
    t = Math.floor(t / 32);
  }
  const bytes = randomBytesFn(10);
  if (!bytes || bytes.length !== 10) throw fail('OG_LEDGER_BAD_VALUE', 'randomBytesFn must give 10 bytes');
  let out = time.join('');
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < 10; i += 1) {
    buffer = ((buffer << 8) | (bytes[i] & 0xff)) & 0xfff; // keep only the bits not yet written
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD[(buffer >> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out;
}

function localVancouver(nowMs) {
  const parts = {};
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Vancouver',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  for (const p of fmt.formatToParts(new Date(nowMs))) parts[p.type] = p.value;
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return `${parts.year}-${parts.month}-${parts.day} ${hour}:${parts.minute} America/Vancouver`;
}

export function buildEntry({
  agent, kind, correlationId, summary, keywords = [], status = 'green', payload, nowMs, entryId,
} = {}) {
  const allowed = Object.prototype.hasOwnProperty.call(WRITERS, agent) ? WRITERS[agent] : [];
  if (!allowed.includes(kind)) throw fail('OG_LEDGER_NOT_ALLOWED', `agent '${agent}' may not write '${kind}' entries`);
  if (!STATUSES.includes(status)) throw fail('OG_LEDGER_BAD_VALUE', 'status must be green, red or grey');
  if (!Number.isInteger(nowMs)) throw fail('OG_LEDGER_BAD_VALUE', 'nowMs must be a whole number of milliseconds');
  if (!Array.isArray(keywords)) throw fail('OG_LEDGER_BAD_VALUE', 'keywords must be an array');
  const seconds = Math.floor(nowMs / 1000) * 1000;
  const entry = {
    '@context': 'https://schema.org',
    '@type': 'Action',
    entry_id: entryId === undefined ? ulid(nowMs) : entryId,
    correlation_id: correlationId,
    timestamp_utc: new Date(seconds).toISOString().replace('.000Z', 'Z'),
    timestamp_local: localVancouver(nowMs),
    agent,
    kind,
    status,
    rag: { summary, keywords: keywords.slice() },
  };
  if (payload !== undefined && payload !== null) entry.payload = payload;
  return entry;
}
