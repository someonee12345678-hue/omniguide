// Reading channel lists and the TV guide (Batch OG-3, with the cache times from the OmniGuide addendum).
// Pure logic: no DOM, no globals. Fetch, cache and clock are passed in.

import { SOURCES, validateSourceChannel } from './channels.js';

export const TTL_METADATA_MS = 4 * 60 * 60 * 1000; // channel lists and titles
export const TTL_STREAM_URL_MS = 60 * 60 * 1000; // an older cached stream URL is fetched again before playing
export const TTL_GUIDE_MS = 60 * 60 * 1000;
export const GUIDE_KEEP_MS = 7 * 24 * 60 * 60 * 1000; // the guide keeps up to 7 days of programmes
export const FETCH_TIMEOUT_MS = 15000;

const REGION_RE = /^[A-Z]{2}$/;

function fail(code, detail) {
  return new Error(detail === undefined ? code : `${code}: ${detail}`);
}

// OG-3-01
export function parseM3U(text, source, region) {
  if (typeof text !== 'string' || !text.replace(/^﻿/, '').trimStart().startsWith('#EXTM3U')) {
    throw fail('OG_BAD_M3U', 'missing #EXTM3U header');
  }
  if (!SOURCES.includes(source)) throw fail('OG_BAD_M3U', 'source');
  if (typeof region !== 'string' || !REGION_RE.test(region)) throw fail('OG_BAD_M3U', 'region');

  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const records = [];
  let skipped = 0;
  let pending = null;
  let index = 0;

  for (const line of lines) {
    if (line === '' || line.startsWith('#EXTM3U')) continue;
    if (line.startsWith('#EXTINF')) {
      if (pending !== null) skipped += 1; // the earlier #EXTINF never got a URL
      pending = line;
      continue;
    }
    if (line.startsWith('#')) continue;
    if (pending === null) { skipped += 1; continue; } // a URL with no #EXTINF
    const info = pending;
    pending = null;
    index += 1;
    const attrs = {};
    for (const m of info.matchAll(/([A-Za-z0-9_-]+)="([^"]*)"/g)) attrs[m[1].toLowerCase()] = m[2];
    const title = info.slice(info.lastIndexOf(',') + 1).trim();
    const chno = Number(attrs['tvg-chno']);
    const epgId = (attrs['tvg-id'] || '').trim();
    const candidate = {
      source,
      sourceChannelId: epgId !== '' ? epgId : `${source}-${index}`,
      name: info.includes(',') ? title : '',
      number: attrs['tvg-chno'] !== undefined && attrs['tvg-chno'].trim() !== '' && Number.isInteger(chno) ? chno : null,
      logoUrl: attrs['tvg-logo'] || '',
      groups: (attrs['group-title'] || '').split(';').map((g) => g.trim()).filter((g) => g !== ''),
      streamUrl: line,
      region,
      quality: 'unknown',
      drm: false,
      epgId,
    };
    try {
      records.push(validateSourceChannel(candidate));
    } catch (e) {
      skipped += 1;
    }
  }
  if (pending !== null) skipped += 1;
  return { records, skipped };
}

const ENTITIES = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" });

function decodeEntities(s) {
  return s.replace(/&(amp|lt|gt|quot|apos);/g, (_, n) => ENTITIES[n]);
}

function xmltvTime(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-])(\d{2})(\d{2}))?$/.exec((s || '').trim());
  if (!m) return NaN;
  const [, y, mo, d, h, mi, se, sign, oh, om] = m;
  const ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se);
  if (new Date(ms).getUTCMonth() !== +mo - 1 || +h > 23 || +mi > 59 || +se > 59) return NaN;
  const offset = sign ? (sign === '-' ? -1 : 1) * (+oh * 60 + +om) * 60000 : 0;
  return ms - offset;
}

function firstTag(body, tag) {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(body);
  if (!m) return '';
  let v = m[1].trim();
  const cdata = /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(v);
  v = cdata ? cdata[1] : decodeEntities(v);
  return v.trim();
}

// OG-3-02
export function parseXmltv(text) {
  if (typeof text !== 'string' || !/<tv[\s>]/.test(text)) throw fail('OG_BAD_XMLTV', 'no <tv> element');
  const programmes = [];
  for (const m of text.matchAll(/<programme\s([^>]*)>([\s\S]*?)<\/programme>/g)) {
    const attrs = {};
    for (const a of m[1].matchAll(/([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g)) attrs[a[1]] = a[2];
    const startMs = xmltvTime(attrs.start);
    const stopMs = xmltvTime(attrs.stop);
    if (!Number.isFinite(startMs) || !Number.isFinite(stopMs) || stopMs <= startMs) continue;
    if (!attrs.channel) continue;
    programmes.push({
      epgId: decodeEntities(attrs.channel),
      startMs,
      stopMs,
      title: firstTag(m[2], 'title'),
      description: firstTag(m[2], 'desc'),
      category: firstTag(m[2], 'category'),
    });
  }
  return { programmes };
}

function forChannel(programmes, epgId) {
  return (Array.isArray(programmes) ? programmes : [])
    .filter((p) => p.epgId === epgId)
    .sort((a, b) => a.startMs - b.startMs);
}

// OG-3-03
export function nowAndNext(programmes, epgId, nowMs) {
  const list = forChannel(programmes, epgId);
  const now = list.find((p) => p.startMs <= nowMs && nowMs < p.stopMs) || null;
  const after = now ? now.stopMs : nowMs;
  const next = list.find((p) => p.startMs >= after && p !== now) || null;
  return { now, next };
}

function pct(n) {
  return Math.round(Math.min(100, Math.max(0, n)) * 100) / 100;
}

// OG-3-04
export function guideWindow(programmes, epgIds, startMs, hours) {
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 1 || hours > 6) {
    throw fail('OG_BAD_WINDOW', 'hours must be 1 to 6');
  }
  if (typeof startMs !== 'number' || !Number.isFinite(startMs)) throw fail('OG_BAD_WINDOW', 'startMs');
  const span = hours * 3600000;
  const endMs = startMs + span;
  return (Array.isArray(epgIds) ? epgIds : []).map((epgId) => ({
    epgId,
    programmes: forChannel(programmes, epgId)
      .filter((p) => p.startMs < endMs && p.stopMs > startMs)
      .map((p) => {
        const from = Math.max(p.startMs, startMs);
        const to = Math.min(p.stopMs, endMs);
        return { ...p, leftPct: pct(((from - startMs) / span) * 100), widthPct: pct(((to - from) / span) * 100) };
      }),
  }));
}

async function fetchText(url, fetchFn) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchFn(url, { signal: controller.signal });
    if (!res || res.ok === false) throw new Error('bad response');
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function readCache(cache, key, nowMs) {
  try {
    const raw = cache.getItem(key);
    if (!raw) return null;
    const c = JSON.parse(raw);
    if (typeof c.playlist !== 'string' || typeof c.guide !== 'string' || !Number.isFinite(c.fetchedAtMs)) return null;
    if (nowMs - c.fetchedAtMs > TTL_METADATA_MS) return null;
    return c;
  } catch (e) {
    return null;
  }
}

function build(src, playlist, guide, fetchedAtMs, nowMs, fromCache) {
  const { records } = parseM3U(playlist, src.name, src.region);
  const programmes = parseXmltv(guide).programmes.filter((p) => p.startMs < nowMs + GUIDE_KEEP_MS);
  return { records, programmes, fetchedAtMs, fromCache };
}

// OG-3-05
export async function loadSource({ name, playlistUrl, guideUrl, region }, fetchFn, cache, nowMs) {
  for (const u of [playlistUrl, guideUrl]) {
    if (typeof u !== 'string' || !u.startsWith('https://')) throw fail('OG_SOURCE_UNAVAILABLE', 'URLs must be https://');
  }
  const src = { name, region };
  const key = `og:src:${name}`;
  let playlist;
  let guide;
  try {
    [playlist, guide] = await Promise.all([fetchText(playlistUrl, fetchFn), fetchText(guideUrl, fetchFn)]);
    const out = build(src, playlist, guide, nowMs, nowMs, false);
    cache.setItem(key, JSON.stringify({ playlist, guide, fetchedAtMs: nowMs }));
    return out;
  } catch (e) {
    const cached = readCache(cache, key, nowMs);
    if (cached === null) throw fail('OG_SOURCE_UNAVAILABLE', name);
    return build(src, cached.playlist, cached.guide, cached.fetchedAtMs, nowMs, true);
  }
}
