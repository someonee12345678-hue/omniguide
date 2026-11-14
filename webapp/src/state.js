// OmniGuide saved state, the log on the device, and recovery (Batch OG-6).
// Everything is passed in (storage, clock, remote log reader) so node --test can run it.
import { buildEntry, seal, verifyChain, GENESIS_PREV_HASH } from './ledger.js';

export const LEDGER_KEY = 'og:ledger';
export const QUARANTINE_KEY = 'og:quarantine';
export const SNAPSHOT_EVERY = 50;
export const MAX_FAVOURITES = 200;
export const DEFAULT_STATE = Object.freeze({
  favourites: Object.freeze([]), lastChannelKey: '', lastScreen: 'grid', volume: 50,
});

function fail(code, detail) {
  return new Error(`${code}: ${detail}`);
}

function readArray(storage, key) {
  const raw = storage.getItem(key);
  if (raw === null || raw === undefined || raw === '') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function defaults() {
  return { favourites: [], lastChannelKey: DEFAULT_STATE.lastChannelKey, lastScreen: DEFAULT_STATE.lastScreen, volume: DEFAULT_STATE.volume };
}

// OG-6-01
export function createLedgerStore(storage, agent) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    throw fail('OG_BAD_STORAGE', 'storage needs getItem and setItem');
  }
  const all = () => readArray(storage, LEDGER_KEY);
  return {
    storage,
    agent,
    all,
    replaceAll(entries) {
      storage.setItem(LEDGER_KEY, JSON.stringify(entries));
    },
    async append({ kind, summary, keywords = [], status = 'green', payload, correlationId = 'app', nowMs = Date.now() } = {}) {
      const entries = all();
      const last = entries.length ? entries[entries.length - 1] : null;
      const prev = last && last.integrity ? last.integrity.hash : GENESIS_PREV_HASH;
      const sealed = await seal(buildEntry({ agent, kind, correlationId, summary, keywords, status, payload, nowMs }), prev);
      entries.push(sealed);
      storage.setItem(LEDGER_KEY, JSON.stringify(entries));
      return sealed;
    },
    async verify() {
      return verifyChain(all());
    },
  };
}

// OG-6-02
function checkState(state) {
  if (!state || typeof state !== 'object') throw fail('OG_BAD_SNAPSHOT', 'state must be an object');
  const { favourites, lastChannelKey, lastScreen, volume } = state;
  if (!Array.isArray(favourites) || favourites.some((f) => typeof f !== 'string')) throw fail('OG_BAD_SNAPSHOT', 'favourites must be a list of channel keys');
  if (typeof lastChannelKey !== 'string' || typeof lastScreen !== 'string') throw fail('OG_BAD_SNAPSHOT', 'lastChannelKey and lastScreen must be text');
  if (typeof volume !== 'number' || !Number.isFinite(volume)) throw fail('OG_BAD_SNAPSHOT', 'volume must be a number');
  if (!Number.isInteger(volume)) throw fail('OG_LEDGER_FRACTION', `volume must be a whole number: ${volume}`);
  return { favourites: favourites.slice(), lastChannelKey, lastScreen, volume };
}

export async function saveSnapshot(store, state, nowMs = Date.now()) {
  const payload = checkState(state);
  return store.append({
    kind: 'state_snapshot', summary: 'State snapshot', keywords: ['snapshot'], payload, nowMs,
  });
}

export function snapshotDue(entries) {
  if (!Array.isArray(entries)) return false;
  let since = 0;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i] && entries[i].kind === 'state_snapshot') break;
    since += 1;
  }
  return since >= SNAPSHOT_EVERY;
}

function newestSnapshot(entries) {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const e = entries[i];
    if (e && e.kind === 'state_snapshot' && e.payload) {
      try {
        return checkState(e.payload);
      } catch {
        // a snapshot with a bad payload is skipped
      }
    }
  }
  return null;
}

export async function snapshotFrom(entries) {
  if (!Array.isArray(entries)) return null;
  const check = await verifyChain(entries);
  const prefix = check.ok ? entries : entries.slice(0, check.firstBadIndex);
  return newestSnapshot(prefix);
}

// OG-6-03
async function snapshotFromDay(day) {
  if (!Array.isArray(day) || day.length === 0) return null;
  const first = day[0];
  const start = first && first.integrity && typeof first.integrity.prev_hash === 'string' ? first.integrity.prev_hash : GENESIS_PREV_HASH;
  let check;
  try {
    check = await verifyChain(day, start);
  } catch {
    return null;
  }
  const good = check.ok ? day : day.slice(0, check.firstBadIndex);
  return newestSnapshot(good);
}

export async function recover(store, remoteDaysFn, nowMs = Date.now()) {
  const entries = store.all();
  const check = await verifyChain(entries);
  let kept = entries;
  let quarantined = 0;
  if (!check.ok) {
    kept = entries.slice(0, check.firstBadIndex);
    const rest = entries.slice(check.firstBadIndex);
    quarantined = rest.length;
    const old = readArray(store.storage, QUARANTINE_KEY);
    store.storage.setItem(QUARANTINE_KEY, JSON.stringify(old.concat(rest)));
    store.replaceAll(kept);
  }
  let state = newestSnapshot(kept);
  let restoredFrom = state ? 'local' : 'empty';
  if (!state && !check.ok && typeof remoteDaysFn === 'function') {
    const days = await remoteDaysFn();
    for (const day of Array.isArray(days) ? days : []) {
      const found = await snapshotFromDay(day);
      if (found) {
        state = found;
        restoredFrom = 'remote';
        break;
      }
    }
  }
  if (!state) state = defaults();
  await store.append({
    kind: 'recovery',
    summary: `Restored from ${restoredFrom}; quarantined ${quarantined}`,
    keywords: ['recovery'],
    status: quarantined > 0 ? 'red' : 'green',
    payload: { restoredFrom, quarantined },
    nowMs,
  });
  return { restoredFrom, state, quarantined };
}

// OG-6-04
export function favourites(state, channelKey, action) {
  if (!state || !Array.isArray(state.favourites)) throw fail('OG_BAD_SNAPSHOT', 'state needs a favourites list');
  if (typeof channelKey !== 'string' || channelKey === '') throw fail('OG_BAD_CHANNEL_KEY', 'channelKey must be text');
  if (action !== 'add' && action !== 'remove') throw fail('OG_BAD_ACTION', "action must be 'add' or 'remove'");
  let list = state.favourites.slice();
  if (action === 'add') {
    if (!list.includes(channelKey)) {
      if (list.length >= MAX_FAVOURITES) throw fail('OG_TOO_MANY_FAVOURITES', `at most ${MAX_FAVOURITES} favourites`);
      list.push(channelKey);
    }
  } else {
    list = list.filter((k) => k !== channelKey);
  }
  return { ...state, favourites: list };
}
