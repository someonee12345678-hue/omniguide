// Cross-device "Resume where you left off" (Batch OG-17-02 to OG-17-04).
// The owner's US proxy `/sync` keeps the list (second fallback after Google Drive, OG-18). Pure logic: fetch, clock and store are passed in.
// An item: {key, kind: "channel"|"title"|"episode", positionS, watchedAtMs, device: "phone"|"tv"|"browser", label, durationS?}.

export const MAX_ITEMS = 50;
export const MAX_AGE_MS = 30 * 24 * 3600 * 1000;
export const OFFER_WINDOW_MS = 24 * 3600 * 1000;
export const MIN_OFFER_POSITION_S = 60;
export const FINISHED_FRACTION = 0.95;
export const SYNC_EVERY_MS = 5 * 60 * 1000;

function fail(code, detail) {
  return new Error(detail === undefined ? code : `${code}: ${detail}`);
}

function checkItems(list, what) {
  if (!Array.isArray(list)) throw fail('OG_RESUME_BAD_ARGUMENT', what);
  for (const it of list) {
    if (!it || typeof it !== 'object' || typeof it.key !== 'string' || it.key === '' || !Number.isFinite(it.watchedAtMs)) {
      throw fail('OG_RESUME_BAD_ARGUMENT', `${what} item`);
    }
  }
}

// OG-17-02: per key keep the newest watchedAtMs; drop items older than 30 days; keep the 50 newest (newest first).
export function mergeResume(local, remote, nowMs = Date.now()) {
  checkItems(local, 'local');
  checkItems(remote, 'remote');
  if (!Number.isFinite(nowMs)) throw fail('OG_RESUME_BAD_ARGUMENT', 'nowMs');
  const best = new Map();
  for (const it of [...local, ...remote]) {
    const have = best.get(it.key);
    if (!have || it.watchedAtMs > have.watchedAtMs) best.set(it.key, it);
  }
  return [...best.values()]
    .filter((it) => nowMs - it.watchedAtMs <= MAX_AGE_MS)
    .sort((a, b) => b.watchedAtMs - a.watchedAtMs)
    .slice(0, MAX_ITEMS)
    .map((it) => ({ ...it }));
}

function syncUrl(settings) {
  const base = settings && settings.proxyBase;
  const key = settings && settings.proxyKey;
  if (typeof base !== 'string' || !/^https:\/\/[^\s/?#]+(\/[^\s?#]*)?$/.test(base) || typeof key !== 'string' || key === '') return null;
  return `${base.replace(/\/+$/, '')}/sync?k=${encodeURIComponent(key)}`;
}

// OG-17-03. settings: {proxyBase, proxyKey}. store: {load() -> items, save(items), log?(kind, payload), nowMs?() -> ms} (sync or async).
// GET, merge, PUT. Any failure is silent: the local copy stays and one line is logged (never the key or the address).
// Returns {ok, items}.
export async function syncResume(fetchFn, settings, store) {
  if (typeof fetchFn !== 'function' || !store || typeof store.load !== 'function' || typeof store.save !== 'function') {
    throw fail('OG_RESUME_BAD_ARGUMENT', 'fetchFn/store');
  }
  const log = typeof store.log === 'function' ? store.log : () => {};
  const nowMs = typeof store.nowMs === 'function' ? store.nowMs() : Date.now();
  const local = (await store.load()) || [];
  const url = syncUrl(settings);
  if (!url) return { ok: false, items: local };
  try {
    const got = await fetchFn(url);
    if (!got || got.ok !== true) throw new Error('GET');
    const body = await got.json();
    const merged = mergeResume(local, (body && body.items) || [], nowMs);
    const put = await fetchFn(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: merged }) });
    if (!put || put.ok !== true) throw new Error('PUT');
    await store.save(merged);
    log('resume_sync', { ok: true, items: merged.length });
    return { ok: true, items: merged };
  } catch (e) {
    log('resume_sync', { ok: false });
    return { ok: false, items: local };
  }
}

function finished(it) {
  return it.kind !== 'channel' && Number.isFinite(it.durationS) && it.durationS > 0 && it.positionS / it.durationS >= FINISHED_FRACTION;
}

// OG-17-04: the newest item watched on another device in the last 24 hours that is worth offering, or null.
// On-demand items need a position over 60 s and must not be finished (95% or more); a live channel is offered as "Back to <channel>" (no position).
export function resumeOffer(items, nowMs, thisDevice) {
  checkItems(items, 'items');
  if (!Number.isFinite(nowMs)) throw fail('OG_RESUME_BAD_ARGUMENT', 'nowMs');
  let best = null;
  for (const it of items) {
    if (it.device === thisDevice) continue;
    if (nowMs - it.watchedAtMs > OFFER_WINDOW_MS) continue;
    if (it.kind !== 'channel' && !(it.positionS > MIN_OFFER_POSITION_S)) continue;
    if (finished(it)) continue;
    if (!best || it.watchedAtMs > best.watchedAtMs) best = it;
  }
  return best ? { ...best } : null;
}
