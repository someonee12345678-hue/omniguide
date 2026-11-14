// Trending Now (on-demand) engine (Batch OG-14). Pure logic: no DOM, no network, no globals.
// Titles follow docs/specs/universal_library.schema.json. Feeds are injected adapters (made-up in tests).
// Checks never change their input.

import { isAllowed } from './parental.js';
import { sourceLabel } from './attribution.js';

export const GENRES = Object.freeze(['Action', 'Drama', 'Comedy', 'Horror', 'Documentary', 'Family', 'Sci-Fi', 'Thriller']);
export const TRENDING_REFRESH_MS = 24 * 60 * 60 * 1000;
const PLATFORMS = Object.freeze(['samsung', 'roku', 'lg', 'google_tv', 'tcl', 'vizio', 'vidaa', 'amazon', 'youtube']);
const EXTRA_SERVICE_POINTS = 5;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function fail(code, detail) {
  return new Error(detail === undefined ? code : `${code}: ${detail}`);
}

function normTitle(title) {
  const s = title.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.replace(/^the /, '');
}

// Same title from the same service always gets the same 26-character id (no clock, no randomness).
function libraryId(text) {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619) >>> 0;
    b = (Math.imul(b + text.charCodeAt(i), 2246822519) ^ (b >>> 13)) >>> 0;
  }
  let out = '';
  let x = a;
  let y = b;
  for (let i = 0; i < 26; i += 1) {
    out += CROCKFORD[(x ^ y) & 31];
    x = Math.imul(x, 1103515245) + 12345 >>> 0;
    y = Math.imul(y ^ (x >>> 7), 22695477) + 1 >>> 0;
  }
  return out;
}

function isStreamUrl(url) {
  if (!url.startsWith('https://')) return false;
  const path = url.split('#')[0].split('?')[0].toLowerCase();
  return path.endsWith('.m3u8') || path.endsWith('.mp4');
}

// OG-14-01
export function normalizeTitle(raw, source) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw fail('OG_BAD_TITLE', 'item');
  if (typeof raw.title !== 'string' || raw.title.trim() === '') throw fail('OG_BAD_TITLE', 'title');
  if (typeof raw.url !== 'string' || raw.url.trim() === '') throw fail('OG_BAD_TITLE', 'url');
  if (!PLATFORMS.includes(source)) throw fail('OG_BAD_TITLE', 'source');
  const title = raw.title.trim();
  const normalized = normTitle(title);
  if (normalized === '') throw fail('OG_BAD_TITLE', 'title');
  const year = Number.isInteger(raw.year) && raw.year >= 1880 ? raw.year : undefined;
  const type = typeof raw.type === 'string' ? raw.type.toLowerCase() : '';
  const meta = { title };
  if (year !== undefined) meta.year = year;
  if (typeof raw.rating === 'string' && raw.rating.trim() !== '') meta.rating = raw.rating.trim();
  meta.genres = Array.isArray(raw.genres) ? raw.genres.filter((g) => typeof g === 'string' && g.trim() !== '') : [];
  if (typeof raw.description === 'string') meta.description = raw.description;
  if (typeof raw.poster === 'string' && raw.poster.startsWith('https://')) meta.poster_url = raw.poster;
  if (Number.isInteger(raw.runtimeMin) && raw.runtimeMin >= 1) meta.runtime_minutes = raw.runtimeMin;
  const keys = { normalized_title: normalized };
  if (year !== undefined) keys.year = year;
  if (typeof raw.tmdbId === 'string' && raw.tmdbId !== '') keys.tmdb_id = raw.tmdbId;
  if (typeof raw.imdbId === 'string' && /^tt[0-9]+$/.test(raw.imdbId)) keys.imdb_id = raw.imdbId;
  const url = raw.url.trim();
  const region = typeof raw.region === 'string' && /^[A-Z]{2}$/.test(raw.region) ? raw.region : 'CA';
  const item = {
    library_id: libraryId(`${source}|${normalized}|${year === undefined ? '' : year}`),
    content_type: ['series', 'tv', 'show'].includes(type) ? 'series' : 'movie',
    meta_data: meta,
    match_keys: keys,
    availability: [{
      platform: source,
      access: isStreamUrl(url) ? 'stream' : 'deep_link',
      url_or_token: url,
      region_code: region,
      drm: false,
    }],
    best_source_index: 0,
  };
  if (Number.isFinite(raw.rank)) item.rank = raw.rank;
  return item;
}

function sameTitle(a, b) {
  const x = a.match_keys;
  const y = b.match_keys;
  if (x.imdb_id && y.imdb_id) return x.imdb_id === y.imdb_id;
  if (x.tmdb_id && y.tmdb_id) return x.tmdb_id === y.tmdb_id;
  return x.normalized_title === y.normalized_title && x.year === y.year;
}

function bestIndex(list) {
  const i = list.findIndex((a) => a.access === 'stream');
  return i === -1 ? 0 : i;
}

function absorb(into, item) {
  const m = into.meta_data;
  const o = item.meta_data;
  if (!m.poster_url && o.poster_url) m.poster_url = o.poster_url;
  if ((o.description || '').length > (m.description || '').length) m.description = o.description;
  for (const g of o.genres || []) if (!m.genres.some((x) => x.toLowerCase() === g.toLowerCase())) m.genres.push(g);
  if (!m.rating && o.rating) m.rating = o.rating;
  if (!m.runtime_minutes && o.runtime_minutes) m.runtime_minutes = o.runtime_minutes;
  for (const k of ['tmdb_id', 'imdb_id']) if (!into.match_keys[k] && item.match_keys[k]) into.match_keys[k] = item.match_keys[k];
  for (const a of item.availability) {
    if (!into.availability.some((b) => b.platform === a.platform && b.url_or_token === a.url_or_token)) into.availability.push({ ...a });
  }
  if (Number.isFinite(item.rank) && !(item.rank >= into.rank)) into.rank = item.rank;
}

function copyItem(item) {
  return {
    ...item,
    meta_data: { ...item.meta_data, genres: [...(item.meta_data.genres || [])] },
    match_keys: { ...item.match_keys },
    availability: item.availability.map((a) => ({ ...a })),
  };
}

// OG-14-02
export function mergeTitles(items) {
  if (!Array.isArray(items)) throw fail('OG_BAD_TITLE', 'items');
  const out = [];
  for (const raw of items) {
    if (!raw || !raw.meta_data || !raw.match_keys || !Array.isArray(raw.availability)) throw fail('OG_BAD_TITLE', 'not a library item');
    const hit = out.find((o) => sameTitle(o, raw));
    if (hit) absorb(hit, raw);
    else out.push(copyItem(raw));
  }
  for (const o of out) o.best_source_index = bestIndex(o.availability);
  return out;
}

// OG-14-03: `itemsBySource` is {source: [library items]}. Rank 1 is the most popular.
// Score = (perSource + 1 - best rank) + 5 for each extra service carrying the title (higher is better).
export function trendingNow(itemsBySource, perSource = 50, total = 60) {
  if (itemsBySource === null || typeof itemsBySource !== 'object' || Array.isArray(itemsBySource)) throw fail('OG_BAD_TITLE', 'itemsBySource');
  if (!Number.isInteger(perSource) || perSource < 1 || !Number.isInteger(total) || total < 1) throw fail('OG_BAD_TITLE', 'limits');
  const picked = [];
  for (const list of Object.values(itemsBySource)) {
    if (!Array.isArray(list)) throw fail('OG_BAD_TITLE', 'a source list');
    const canada = list.filter((i) => i && Array.isArray(i.availability) && i.availability.some((a) => a.region_code === 'CA'))
      .map((i) => ({ ...i, availability: i.availability.filter((a) => a.region_code === 'CA') }));
    canada.sort((a, b) => (Number.isFinite(a.rank) ? a.rank : Infinity) - (Number.isFinite(b.rank) ? b.rank : Infinity));
    picked.push(...canada.slice(0, perSource));
  }
  const scored = mergeTitles(picked).map((i) => {
    const services = new Set(i.availability.map((a) => a.platform)).size;
    const best = Number.isFinite(i.rank) ? i.rank : perSource + 1;
    return { ...i, score: Math.max(0, perSource + 1 - best) + EXTRA_SERVICE_POINTS * (services - 1) };
  });
  scored.sort((a, b) => (b.score - a.score) || (a.meta_data.title < b.meta_data.title ? -1 : (a.meta_data.title > b.meta_data.title ? 1 : 0)));
  return scored.slice(0, total);
}

// OG-14-04. `settings` (optional) are the OG-9 parental settings; blocked titles stay in the row but locked
// and with the title hidden, the same as blocked channels.
function genreKey(g) {
  const s = String(g).trim().toLowerCase();
  return ['science fiction', 'sci fi', 'sci-fi', 'scifi'].includes(s) ? 'sci-fi' : s;
}

export function filterByGenre(items, genre, settings) {
  if (!Array.isArray(items)) throw fail('OG_BAD_TITLE', 'items');
  const all = genre === undefined || genre === null || String(genre).trim().toLowerCase() === 'all';
  if (!all && !GENRES.some((g) => genreKey(g) === genreKey(genre))) throw fail('OG_BAD_GENRE', String(genre));
  const want = all ? null : genreKey(genre);
  const kept = items.filter((i) => all || ((i.meta_data && i.meta_data.genres) || []).some((g) => genreKey(g) === want));
  if (!settings) return kept;
  return kept.map((i) => {
    if (isAllowed({ rating: i.meta_data && i.meta_data.rating }, settings).allowed) return { ...i, locked: false };
    return {
      ...i, locked: true, meta_data: { title: 'Locked', genres: [] }, availability: [],
    };
  });
}

// OG-14-05
export function trendingRefreshDue(lastMs, nowMs) {
  if (!Number.isFinite(nowMs)) throw fail('OG_BAD_TIME', 'nowMs');
  if (!Number.isFinite(lastMs)) return true;
  return nowMs - lastMs > TRENDING_REFRESH_MS;
}

// Resume position goes into the item's `sync_state` (schema field); returns a new item.
export function saveResume(item, positionSeconds, nowMs, device = 'phone', durationSeconds = 0) {
  if (!item || typeof item !== 'object') throw fail('OG_BAD_RESUME', 'item');
  if (!Number.isFinite(positionSeconds) || positionSeconds < 0) throw fail('OG_BAD_RESUME', 'position');
  if (!Number.isFinite(nowMs)) throw fail('OG_BAD_TIME', 'nowMs');
  if (!['phone', 'tv', 'chromecast'].includes(device)) throw fail('OG_BAD_RESUME', 'device');
  const total = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds
    : ((item.meta_data && item.meta_data.runtime_minutes) || 0) * 60;
  const pos = Math.floor(positionSeconds);
  return {
    ...item,
    sync_state: {
      last_watched_timestamp: new Date(nowMs).toISOString(),
      position_seconds: pos,
      progress_percentage: total > 0 ? Math.min(100, Math.floor((pos / total) * 100)) : 0,
      last_device: device,
    },
  };
}

// What OK does on a title: play a stream, or open the service's app/page; always with the OG-11 attribution.
export function titleAction(item) {
  if (!item || !Array.isArray(item.availability) || item.availability.length === 0 || item.locked) return null;
  const a = item.availability[Number.isInteger(item.best_source_index) && item.availability[item.best_source_index] ? item.best_source_index : 0];
  const label = sourceLabel(a.platform === 'youtube' ? 'google_tv' : a.platform);
  return a.access === 'stream'
    ? { type: 'play', url: a.url_or_token, attribution: `Stream from ${label}` }
    : { type: 'open_link', url: a.url_or_token, attribution: `Opened in ${label}` };
}
