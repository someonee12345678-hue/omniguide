// Shared channel IDs from iptv-org (Batch OG-13-01 to 13-03).
// iptv-org is used only as a dictionary of names, IDs, logos and categories - never for stream URLs.
// Pure logic: fetch, clock and storage are passed in.

import { normalizeChannelName, dedupeChannels, validateSourceChannel } from './channels.js';

export const IPTVORG_URL = 'https://iptv-org.github.io/api/channels.json';
export const IPTVORG_CACHE_KEY = 'og:iptvorg';
export const IPTVORG_TTL_MS = 24 * 60 * 60 * 1000;
export const IPTVORG_TIMEOUT_MS = 15000;

function fail(code, detail) {
  return new Error(detail === undefined ? code : `${code}: ${detail}`);
}

function strings(list) {
  return Array.isArray(list) ? list.filter((s) => typeof s === 'string' && s.trim() !== '') : [];
}

// OG-13-01. `knownIds` (optional) are ids that appear in a source list; those are kept whatever their country.
export function parseIptvOrgChannels(jsonText, country = 'CA', knownIds = []) {
  let data;
  try {
    data = JSON.parse(jsonText);
  } catch (e) {
    throw fail('OG_BAD_IPTVORG', 'not JSON');
  }
  if (!Array.isArray(data)) throw fail('OG_BAD_IPTVORG', 'expected a list');
  const known = new Set(knownIds instanceof Set ? [...knownIds] : (Array.isArray(knownIds) ? knownIds : []));
  const out = new Map();
  for (const c of data) {
    if (c === null || typeof c !== 'object') continue;
    if (typeof c.id !== 'string' || c.id.trim() === '') continue;
    if (typeof c.name !== 'string' || c.name.trim() === '') continue;
    if (c.country !== country && !known.has(c.id)) continue;
    out.set(c.id, {
      id: c.id,
      name: c.name,
      altNames: strings(c.alt_names),
      categories: strings(c.categories),
      logo: typeof c.logo === 'string' && c.logo.startsWith('https://') ? c.logo : null,
    });
  }
  return out;
}

function safeNorm(name) {
  try {
    return normalizeChannelName(name);
  } catch (e) {
    return null;
  }
}

// OG-13-02
export function matchToIptvOrg(record, dictionary) {
  if (record === null || typeof record !== 'object' || !(dictionary instanceof Map)) return null;
  if (typeof record.epgId === 'string' && dictionary.has(record.epgId)) return record.epgId;
  const norm = typeof record.name === 'string' ? safeNorm(record.name) : null;
  if (norm === null) return null;
  for (const entry of dictionary.values()) {
    if (safeNorm(entry.name) === norm) return entry.id;
    if (entry.altNames.some((n) => safeNorm(n) === norm)) return entry.id;
  }
  return null;
}

function fillFrom(record, entry) {
  const copy = { ...record };
  if (!copy.logo && entry.logo) copy.logo = entry.logo;
  if (!Array.isArray(copy.categories) || copy.categories.length === 0) copy.categories = [...entry.categories];
  return copy;
}

// OG-13-02: dedupe where a matched channel's key is `iptv:<id>` (ahead of `epg:` and `name:`).
// Records with no match go through the normal OG-2-03 dedupe. Input is never changed.
export function dedupeWithIptvOrg(records, dictionary) {
  if (!Array.isArray(records)) throw fail('OG_BAD_CHANNEL', 'records');
  if (!(dictionary instanceof Map) || dictionary.size === 0) return dedupeChannels(records);
  const checked = records.map(validateSourceChannel);
  const matched = new Map();
  const rest = [];
  for (const r of checked) {
    const id = matchToIptvOrg(r, dictionary);
    if (id === null) {
      rest.push(r);
      continue;
    }
    const entry = dictionary.get(id);
    if (!matched.has(id)) matched.set(id, { key: `iptv:${id}`, name: entry.name, logo: entry.logo, categories: entry.categories, sources: [] });
    matched.get(id).sources.push(Object.freeze(fillFrom(r, entry)));
  }
  const num = (g) => Math.min(...g.sources.map((s) => {
    const n = Number(s.number);
    return s.number !== undefined && s.number !== '' && Number.isFinite(n) ? n : Infinity;
  }));
  const fromIptv = [...matched.values()].map((g) => ({ ...g, sources: Object.freeze(g.sources), _num: num(g) }));
  const others = dedupeChannels(rest).map((g) => ({ ...g, _num: num(g) }));
  return [...fromIptv, ...others]
    .sort((a, b) => (a._num !== b._num ? (a._num < b._num ? -1 : 1)
      : (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : (a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0))))
    .map(({ _num, ...g }) => g);
}

async function fetchText(fetchFn, url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IPTVORG_TIMEOUT_MS);
  try {
    const res = await fetchFn(url, { signal: controller.signal });
    if (!res || res.ok === false) throw new Error('bad response');
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function readCache(cache) {
  try {
    const c = JSON.parse(cache.getItem(IPTVORG_CACHE_KEY));
    if (c && typeof c.text === 'string' && Number.isFinite(c.fetchedAtMs)) return c;
  } catch (e) {
    // unreadable cache counts as no cache
  }
  return null;
}

// OG-13-03: returns the dictionary Map; an empty Map when neither the network nor the cache works
// (dedupe then falls back to the OG-2 rules).
export async function loadIptvOrg(fetchFn, cache, nowMs, country = 'CA', knownIds = []) {
  if (typeof fetchFn !== 'function') throw fail('OG_BAD_FETCH', 'fetchFn must be a function');
  const cached = cache ? readCache(cache) : null;
  if (cached && nowMs - cached.fetchedAtMs < IPTVORG_TTL_MS) {
    try {
      return parseIptvOrgChannels(cached.text, country, knownIds);
    } catch (e) {
      // fall through and fetch again
    }
  }
  try {
    const text = await fetchText(fetchFn, IPTVORG_URL);
    const dictionary = parseIptvOrgChannels(text, country, knownIds);
    if (cache) cache.setItem(IPTVORG_CACHE_KEY, JSON.stringify({ text, fetchedAtMs: nowMs }));
    return dictionary;
  } catch (e) {
    if (cached) {
      try {
        return parseIptvOrgChannels(cached.text, country, knownIds);
      } catch (e2) {
        return new Map();
      }
    }
    return new Map();
  }
}
