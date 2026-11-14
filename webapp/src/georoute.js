// US channels: geo tag, routing, proxy URLs, proxy health, sections, badge and failover (Batch OG-16).
// Pure logic: no DOM, no globals except a small health cache that callers may replace. Checks never change their input.

import { applyFilters } from './filters.js';
import { sourceLabel } from './attribution.js';
import { playbackPlan, nextFallback } from './player.js';

export const US_SETTINGS_KEY = 'og:us-settings';
export const US_HEADING = 'US channels';
export const PROXY_BADGE = 'Proxy Active';
export const PROXY_OFFLINE_MESSAGE = 'US proxy is offline';
export const HEALTH_CACHE_MS = 60000;
export const HEALTH_TIMEOUT_MS = 5000;

function fail(code, detail) {
  return new Error(detail === undefined ? code : `${code}: ${detail}`);
}

function regionsOf(channel) {
  if (channel === null || typeof channel !== 'object') throw fail('OG_BAD_GEO', 'channel');
  const records = Array.isArray(channel.sources) ? channel.sources : [channel];
  if (records.length === 0) throw fail('OG_BAD_GEO', 'no sources');
  const regions = new Set();
  for (const r of records) {
    if (r === null || typeof r !== 'object' || (r.region !== 'CA' && r.region !== 'US')) {
      throw fail('OG_BAD_GEO', 'region');
    }
    regions.add(r.region);
  }
  return regions;
}

// OG-16-01: a channel (a merged entry with `sources`, or one source record) -> "ca" | "us" | "global".
export function geoTag(channel) {
  const regions = regionsOf(channel);
  if (regions.has('CA') && regions.has('US')) return 'global';
  return regions.has('US') ? 'us' : 'ca';
}

function validProxyBase(proxyBase) {
  return typeof proxyBase === 'string' && /^https:\/\/[^\s/?#]+(\/[^\s?#]*)?$/.test(proxyBase);
}

function validKey(key) {
  return typeof key === 'string' && key.trim() !== '';
}

// OG-16-02: {mode: "direct" | "proxy" | "hidden", reason}.
export function routeFor(channelGeo, settings, userCountry) {
  if (channelGeo !== 'ca' && channelGeo !== 'us' && channelGeo !== 'global') throw fail('OG_BAD_GEO', String(channelGeo));
  if (settings === null || typeof settings !== 'object') throw fail('OG_BAD_SETTINGS', 'settings');
  if (userCountry === 'US') return { mode: 'direct', reason: 'IN_US' };
  if (channelGeo !== 'us') return { mode: 'direct', reason: 'OPEN_IN_CANADA' };
  if (settings.usAccess !== true) return { mode: 'hidden', reason: 'US_ACCESS_OFF' };
  if (!validProxyBase(settings.proxyBase) || !validKey(settings.proxyKey)) return { mode: 'hidden', reason: 'NO_PROXY' };
  return { mode: 'proxy', reason: 'US_VIA_PROXY' };
}

// OG-16-03: <proxyBase>/hls?u=<encoded>&k=<key>
export function proxiedUrl(url, proxyBase, key) {
  if (typeof url !== 'string' || !/^https?:\/\/\S+$/.test(url)) throw fail('OG_BAD_PROXY', 'url');
  if (!validProxyBase(proxyBase)) throw fail('OG_BAD_PROXY', 'proxyBase must be https');
  if (!validKey(key)) throw fail('OG_BAD_PROXY', 'key');
  const base = proxyBase.replace(/\/+$/, '');
  return `${base}/hls?u=${encodeURIComponent(url)}&k=${encodeURIComponent(key)}`;
}

const sharedHealthCache = new Map();

// options: {cache: Map, nowMs: () => number, timeoutMs}. The answer is kept 60 s per proxy address.
export async function proxyHealthy(fetchFn, proxyBase, options = {}) {
  if (typeof fetchFn !== 'function') throw fail('OG_BAD_PROXY', 'fetchFn');
  if (!validProxyBase(proxyBase)) throw fail('OG_BAD_PROXY', 'proxyBase must be https');
  const cache = options.cache || sharedHealthCache;
  const now = typeof options.nowMs === 'function' ? options.nowMs : Date.now;
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : HEALTH_TIMEOUT_MS;
  const base = proxyBase.replace(/\/+$/, '');
  const t0 = now();
  const hit = cache.get(base);
  if (hit && t0 - hit.atMs < HEALTH_CACHE_MS && t0 >= hit.atMs) return hit.answer;
  let ok = false;
  let timer;
  try {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { if (controller) controller.abort(); reject(new Error('timeout')); }, timeoutMs);
    });
    const call = (async () => {
      const res = await fetchFn(`${base}/health`, controller ? { signal: controller.signal } : {});
      if (!res || res.ok !== true) return false;
      const body = await res.json();
      return !!body && body.ok === true;
    })();
    call.catch(() => {});
    ok = await Promise.race([call, timeout]);
  } catch (e) {
    ok = false;
  } finally {
    clearTimeout(timer);
  }
  const answer = ok ? { ok: true, message: '' } : { ok: false, message: PROXY_OFFLINE_MESSAGE };
  cache.set(base, { atMs: t0, answer });
  return answer;
}

// OG-16-04: Canadian section first, then the US section (only when the toggle is on and a proxy is set).
export function splitSections(channels, settings, userCountry, filters) {
  if (!Array.isArray(channels)) throw fail('OG_BAD_GEO', 'channels');
  if (settings === null || typeof settings !== 'object') throw fail('OG_BAD_SETTINGS', 'settings');
  const ca = [];
  const us = [];
  for (const ch of channels) {
    const route = routeFor(geoTag(ch), settings, userCountry);
    if (route.mode === 'hidden') continue;
    (geoTag(ch) === 'us' ? us : ca).push(ch);
  }
  const showUs = settings.usAccess === true || userCountry === 'US';
  const f = filters || {};
  return {
    ca: applyFilters(ca, f),
    usHeading: US_HEADING,
    us: showUs ? applyFilters(us, f) : [],
    showUs,
  };
}

// OG-16-04: search results mark US items "US".
export function usMark(channel) {
  return geoTag(channel) === 'us' ? 'US' : '';
}

export function defaultUsSettings() {
  return { usAccess: false, proxyBase: '', proxyKey: '' };
}

export function loadUsSettings(storage) {
  try {
    const v = JSON.parse(storage.getItem(US_SETTINGS_KEY) || '{}');
    return {
      usAccess: !!v && v.usAccess === true,
      proxyBase: v && typeof v.proxyBase === 'string' ? v.proxyBase : '',
      proxyKey: v && typeof v.proxyKey === 'string' ? v.proxyKey : '',
    };
  } catch (e) {
    return defaultUsSettings();
  }
}

export function saveUsSettings(storage, settings) {
  if (settings === null || typeof settings !== 'object') throw fail('OG_BAD_SETTINGS', 'settings');
  const base = settings.proxyBase === undefined ? '' : settings.proxyBase;
  if (base !== '' && !validProxyBase(base)) throw fail('OG_BAD_SETTINGS', 'proxy address must start with https://');
  const key = settings.proxyKey === undefined ? '' : settings.proxyKey;
  if (typeof key !== 'string') throw fail('OG_BAD_SETTINGS', 'key');
  storage.setItem(US_SETTINGS_KEY, JSON.stringify({ usAccess: settings.usAccess === true, proxyBase: base, proxyKey: key }));
}

// OG-16-05: text on US cards and in the player.
export function badgeText(route) {
  if (route === null || typeof route !== 'object') throw fail('OG_BAD_GEO', 'route');
  return route.mode === 'proxy' ? PROXY_BADGE : '';
}

export function usAttributionText(plan) {
  if (plan === null || typeof plan !== 'object') throw fail('OG_BAD_SOURCE', 'plan');
  return `Stream from ${sourceLabel(plan.source)} (US, via your proxy)`;
}

// OG-16-05: a playback plan for a US channel. Only US sources are used and every address goes through the proxy.
export function usProxyPlan(channelEntry, health, canPlay, settings) {
  if (channelEntry === null || typeof channelEntry !== 'object' || !Array.isArray(channelEntry.sources)) {
    throw fail('OG_NO_PLAYABLE_FORMAT', 'channel has no sources');
  }
  const route = routeFor('us', settings, 'CA');
  if (route.mode !== 'proxy') throw fail('OG_NO_PROXY', route.reason);
  const usSources = channelEntry.sources.filter((s) => s && s.region === 'US');
  const plan = playbackPlan({ ...channelEntry, sources: usSources }, health, canPlay, {});
  const wrap = (p) => ({ ...p, url: proxiedUrl(p.url, settings.proxyBase, settings.proxyKey) });
  return { ...wrap(plan), fallbacks: plan.fallbacks.map(wrap), proxy: true };
}

// OG-16-05: a failed proxied stream moves to the next US source, still through the proxy.
// Throws OG_ALL_SOURCES_FAILED when none is left (the caller then shows the OG-8 error screen).
export function nextUsFallback(plan, failedUrl, health, nowMs) {
  if (plan === null || typeof plan !== 'object' || plan.proxy !== true) throw fail('OG_BAD_PLAN', 'not a proxy plan');
  const next = nextFallback(plan, failedUrl, health, nowMs);
  return { plan: { ...next.plan, proxy: true }, health: next.health };
}
