// Channels, duplicates and the best stream (Batch OG-2, with OG-2-06 from the OmniGuide addendum).
// Pure logic: no DOM, no network, no globals. Checks never change their input.

export const SOURCES = Object.freeze(['samsung', 'roku', 'lg', 'google_tv', 'tcl', 'vizio', 'vidaa', 'amazon']);
export const QUALITIES = Object.freeze(['sd', 'hd', 'fhd', 'uhd', 'unknown']);

const QUALITY_RANK = Object.freeze({ uhd: 4, fhd: 3, hd: 2, sd: 1, unknown: 0 });
const TRAILING_WORDS = Object.freeze(['hd', 'uhd', '4k', 'tv', 'channel', 'network']);
const REGION_RE = /^[A-Z]{2}$/;

function fail(code, detail) {
  return new Error(detail === undefined ? code : `${code}: ${detail}`);
}

// OG-2-01
export function validateSourceChannel(record) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    throw fail('OG_BAD_CHANNEL', 'record');
  }
  if (typeof record.name !== 'string' || record.name.trim() === '') throw fail('OG_BAD_CHANNEL', 'name');
  if (typeof record.streamUrl !== 'string' || !record.streamUrl.startsWith('https://')) {
    throw fail('OG_BAD_CHANNEL', 'streamUrl');
  }
  if (!SOURCES.includes(record.source)) throw fail('OG_BAD_CHANNEL', 'source');
  if (!QUALITIES.includes(record.quality)) throw fail('OG_BAD_CHANNEL', 'quality');
  if (typeof record.region !== 'string' || !REGION_RE.test(record.region)) {
    throw fail('OG_BAD_CHANNEL', 'region');
  }
  const copy = { ...record };
  copy.groups = Object.freeze(Array.isArray(record.groups) ? [...record.groups] : []);
  return Object.freeze(copy);
}

// OG-2-02
export function normalizeChannelName(name) {
  if (typeof name !== 'string' || name.trim() === '') throw fail('OG_BAD_NAME', 'empty name');
  let s = name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  s = s.replace(/&/g, ' and ');
  s = s.replace(/\+\s*(\d+)/g, ' plus$1');
  s = s.replace(/[^a-z0-9 ]+/g, ' ');
  const words = s.split(/\s+/).filter((w) => w !== '');
  const removed = new Set();
  // Drop each trailing word at most once, from the end; never drop the last remaining word.
  while (words.length > 1) {
    const last = words[words.length - 1];
    if (!TRAILING_WORDS.includes(last) || removed.has(last)) break;
    removed.add(last);
    words.pop();
  }
  const out = words.join(' ');
  if (out === '') throw fail('OG_BAD_NAME', 'empty name');
  return out;
}

function hasEpg(record) {
  return typeof record.epgId === 'string' && record.epgId.trim() !== '';
}

function numberOf(record) {
  const n = typeof record.number === 'number' ? record.number
    : (typeof record.number === 'string' && record.number.trim() !== '' ? Number(record.number) : NaN);
  return Number.isFinite(n) ? n : Infinity;
}

function plainCompare(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// OG-2-03
export function dedupeChannels(records) {
  if (!Array.isArray(records)) throw fail('OG_BAD_CHANNEL', 'records');
  const checked = records.map(validateSourceChannel);
  const groups = new Map();
  const epgByName = new Map(); // normalized name -> epg group key (first one seen)

  for (const r of checked) {
    if (!hasEpg(r)) continue;
    const key = `epg:${r.epgId}`;
    if (!groups.has(key)) groups.set(key, { key, name: r.name, sources: [] });
    groups.get(key).sources.push(r);
    const norm = normalizeChannelName(r.name);
    if (!epgByName.has(norm)) epgByName.set(norm, key);
  }
  for (const r of checked) {
    if (hasEpg(r)) continue;
    const norm = normalizeChannelName(r.name);
    const key = epgByName.get(norm) || `name:${norm}`;
    if (!groups.has(key)) groups.set(key, { key, name: r.name, sources: [] });
    groups.get(key).sources.push(r);
  }

  const out = [...groups.values()].map((g) => ({
    key: g.key,
    name: g.name,
    sources: Object.freeze([...g.sources]),
    _num: Math.min(...g.sources.map(numberOf)),
  }));
  out.sort((a, b) => {
    if (a._num !== b._num) return a._num < b._num ? -1 : 1;
    return plainCompare(a.name.toLowerCase(), b.name.toLowerCase());
  });
  return out.map(({ key, name, sources }) => ({ key, name, sources }));
}

// OG-2-04
export function pickBestSource(sources, health = {}) {
  if (!Array.isArray(sources) || sources.length === 0) throw fail('OG_NO_PLAYABLE_SOURCE', 'no sources');
  const h = health && typeof health === 'object' ? health : {};
  const playable = sources.filter((s) => s && s.drm !== true);
  if (playable.length === 0) throw fail('OG_NO_PLAYABLE_SOURCE', 'every source needs DRM');
  const failures = (s) => {
    const entry = h[`${s.source}:${s.sourceChannelId}`];
    return entry && Number.isFinite(entry.failures) ? entry.failures : 0;
  };
  const rank = (s) => (s.quality in QUALITY_RANK ? QUALITY_RANK[s.quality] : 0);
  const order = (s) => {
    const i = SOURCES.indexOf(s.source);
    return i === -1 ? SOURCES.length : i;
  };
  return [...playable].sort((a, b) => (failures(a) - failures(b))
    || (rank(b) - rank(a))
    || (order(a) - order(b)))[0];
}

// OG-2-05
export function filterForRegion(records, region = 'CA') {
  if (typeof region !== 'string' || !REGION_RE.test(region)) throw fail('OG_BAD_REGION', String(region));
  if (!Array.isArray(records)) throw fail('OG_BAD_CHANNEL', 'records');
  const kept = [];
  const leftOut = [];
  for (const r of records) {
    if (r && r.region === region) kept.push(r);
    else {
      leftOut.push({
        source: r && r.source, sourceChannelId: r && r.sourceChannelId, name: r && r.name, reason: 'NOT_IN_REGION',
      });
    }
  }
  return { kept, leftOut };
}

// OG-2-06 (OmniGuide addendum): the channel_dedup_map.json shape.
export function dedupMap(groups, health = {}) {
  if (!Array.isArray(groups)) throw fail('OG_BAD_GROUP', 'groups');
  return groups.map((g) => {
    if (!g || typeof g.key !== 'string' || !Array.isArray(g.sources) || g.sources.length === 0) {
      throw fail('OG_BAD_GROUP', g && typeof g.key === 'string' ? g.key : 'empty group');
    }
    const sources = [];
    for (const s of g.sources) if (!sources.includes(s.source)) sources.push(s.source);
    return {
      channel_id: g.key.replace(/^(epg|name):/, '').replace(/ /g, '_'),
      name: g.name,
      sources,
      best_source: pickBestSource(g.sources, health).source,
      match: g.key.startsWith('epg:') ? 'epg' : 'name',
    };
  });
}
