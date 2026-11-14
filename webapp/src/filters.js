// Categories, source filter, badges and the first-run disclaimer (Batch OG-12-01, 02, 03, 05).
// Pure logic: no DOM, no network, no globals. Checks never change their input.

import { SOURCES, pickBestSource } from './channels.js';
import { sourceLabel } from './attribution.js';

export const CATEGORIES = Object.freeze(['news', 'sports', 'entertainment', 'kids', 'movies', 'other']);
export const FILTERS_KEY = 'og:filters';
export const DISCLAIMER_KEY = 'og:disclaimer-seen';

const HD_QUALITIES = Object.freeze(['hd', 'fhd', 'uhd']);

// Word lists from OG-12-01, checked in this order for each group name.
const RULES = Object.freeze([
  ['news', ['news', 'business', 'weather']],
  ['sports', ['sports']],
  ['kids', ['kids', 'family', 'animation']],
  ['movies', ['movies', 'film']],
  ['entertainment', ['comedy', 'entertainment', 'lifestyle', 'music', 'reality', 'series']],
]);

function fail(code, detail) {
  return new Error(detail === undefined ? code : `${code}: ${detail}`);
}

function categoryOfWord(text) {
  const t = String(text).trim().toLowerCase();
  if (t === '') return null;
  for (const [category, words] of RULES) {
    if (words.some((w) => t.includes(w))) return category;
  }
  return null;
}

// OG-12-01: from the channel's groups (and iptv-org categories), first one that maps wins.
export function categoryOf(channel) {
  if (channel === null || typeof channel !== 'object') throw fail('OG_BAD_CHANNEL', 'channel');
  const words = [];
  const add = (list) => { if (Array.isArray(list)) for (const w of list) if (typeof w === 'string') words.push(w); };
  add(channel.groups);
  add(channel.categories);
  if (Array.isArray(channel.sources)) {
    for (const s of channel.sources) if (s && typeof s === 'object') { add(s.groups); add(s.categories); }
  }
  for (const w of words) {
    const c = categoryOfWord(w);
    if (c !== null) return c;
  }
  return 'other';
}

// OG-12-02
export function applyFilters(channels, options) {
  if (!Array.isArray(channels)) throw fail('OG_BAD_CHANNEL', 'channels');
  const opts = options && typeof options === 'object' ? options : {};
  const category = opts.category === undefined ? 'all' : opts.category;
  if (category !== 'all' && !CATEGORIES.includes(category)) throw fail('OG_BAD_FILTER', `category ${String(category)}`);
  const hiddenInput = opts.hiddenSources === undefined ? [] : opts.hiddenSources;
  if (!Array.isArray(hiddenInput)) throw fail('OG_BAD_FILTER', 'hiddenSources');
  const hidden = new Set(hiddenInput);
  const out = [];
  for (const ch of channels) {
    if (category !== 'all' && categoryOf(ch) !== category) continue;
    const sources = Array.isArray(ch.sources) ? ch.sources.filter((s) => !hidden.has(s.source)) : [];
    if (sources.length === 0) continue;
    out.push({ ...ch, sources: Object.freeze(sources) });
  }
  return out;
}

export const DEFAULT_FILTERS = Object.freeze({ category: 'all', hiddenSources: Object.freeze([]) });

export function loadFilters(storage) {
  try {
    const v = JSON.parse(storage.getItem(FILTERS_KEY) || '{}');
    const category = v && (v.category === 'all' || CATEGORIES.includes(v.category)) ? v.category : 'all';
    const hiddenSources = v && Array.isArray(v.hiddenSources) ? v.hiddenSources.filter((s) => SOURCES.includes(s)) : [];
    return { category, hiddenSources };
  } catch (e) {
    return { category: 'all', hiddenSources: [] };
  }
}

export function saveFilters(storage, filters) {
  const f = filters && typeof filters === 'object' ? filters : {};
  if (f.category !== undefined && f.category !== 'all' && !CATEGORIES.includes(f.category)) throw fail('OG_BAD_FILTER', 'category');
  if (f.hiddenSources !== undefined && !Array.isArray(f.hiddenSources)) throw fail('OG_BAD_FILTER', 'hiddenSources');
  storage.setItem(FILTERS_KEY, JSON.stringify({
    category: f.category === undefined ? 'all' : f.category,
    hiddenSources: f.hiddenSources === undefined ? [] : f.hiddenSources,
  }));
}

// OG-12-03: ["Ad-supported", "HD" | "SD", "Locked"?]. `plan` is the chosen stream ({source, sourceChannelId?, quality?}).
export function badgesFor(channel, plan) {
  if (channel === null || typeof channel !== 'object') throw fail('OG_BAD_CHANNEL', 'channel');
  const sources = Array.isArray(channel.sources) ? channel.sources : [];
  let chosen = null;
  if (plan && typeof plan === 'object') {
    chosen = sources.find((s) => s.source === plan.source
      && (plan.sourceChannelId === undefined || s.sourceChannelId === plan.sourceChannelId)) || null;
    if (chosen === null && typeof plan.quality === 'string') chosen = { quality: plan.quality };
  }
  if (chosen === null && sources.length > 0) {
    try { chosen = pickBestSource(sources); } catch (e) { chosen = null; }
  }
  const badges = ['Ad-supported', chosen && HD_QUALITIES.includes(chosen.quality) ? 'HD' : 'SD'];
  if (channel.locked === true) badges.push('Locked');
  return badges;
}

// OG-12-05
export function disclaimerText() {
  return "OmniGuide shows free channels from the services named on each stream. Streams come from those services; OmniGuide doesn't host any video.";
}

// Settings > About: the disclaimer plus every service name from sourceLabel.
export function aboutText() {
  return `${disclaimerText()}\nServices: ${SOURCES.map(sourceLabel).join(', ')}`;
}

export function shouldShowDisclaimer(storage) {
  try { return storage.getItem(DISCLAIMER_KEY) === null || storage.getItem(DISCLAIMER_KEY) === undefined; } catch (e) { return true; }
}

export function markDisclaimerSeen(storage) {
  storage.setItem(DISCLAIMER_KEY, '1');
}
