import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  categoryOf, applyFilters, badgesFor, disclaimerText, aboutText, shouldShowDisclaimer, markDisclaimerSeen,
  loadFilters, saveFilters,
} from '../src/filters.js';
import { themeVars } from '../src/theme.js';
import { sourceLabel } from '../src/attribution.js';
import { SOURCES } from '../src/channels.js';

const src = (source, quality = 'hd', groups = []) => ({
  name: 'Example News 24', streamUrl: 'https://example.com/a.m3u8', source, quality, region: 'CA', groups, sourceChannelId: `${source}-1`,
});
const chan = (name, groups, sources) => ({ key: `name:${name}`, name, groups, sources });
const memStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };

test('og12_01_maps_groups_to_categories', () => {
  console.log('Canary check: FILTER = NEWS -> sports');
  const want = {
    News: 'news', Business: 'news', Weather: 'news', Sports: 'sports', Kids: 'kids', Family: 'kids', Animation: 'kids',
    Movies: 'movies', Film: 'movies', Comedy: 'entertainment', Entertainment: 'entertainment', Lifestyle: 'entertainment',
    Music: 'entertainment', Reality: 'entertainment', Series: 'entertainment', 'SPORTS': 'sports',
  };
  for (const [group, cat] of Object.entries(want)) assert.equal(categoryOf({ groups: [group] }), cat, group);
  assert.equal(categoryOf({ groups: [], categories: ['news'] }), 'news');
});

test('og12_01_unknown_is_other', () => {
  assert.equal(categoryOf({ groups: ['Shopping'] }), 'other');
  assert.equal(categoryOf({}), 'other');
  assert.throws(() => categoryOf(null), /^Error: OG_BAD_CHANNEL/);
});

test('og12_02_filters_by_category_and_source', () => {
  const list = [
    chan('Example News 24', ['News'], [src('samsung'), src('roku')]),
    chan('Example Sports One', ['Sports'], [src('samsung')]),
  ];
  const snapshot = JSON.stringify(list);
  assert.equal(applyFilters(list, { category: 'all', hiddenSources: [] }).length, 2);
  const news = applyFilters(list, { category: 'news', hiddenSources: ['roku'] });
  assert.equal(news.length, 1);
  assert.deepEqual(news[0].sources.map((s) => s.source), ['samsung']);
  assert.equal(JSON.stringify(list), snapshot, 'input is not changed');
  const store = memStorage();
  saveFilters(store, { category: 'news', hiddenSources: ['roku'] });
  assert.deepEqual(loadFilters(store), { category: 'news', hiddenSources: ['roku'] });
  assert.ok(store.getItem('og:filters'));
});

test('og12_02_channel_with_only_hidden_sources_is_dropped', () => {
  const list = [chan('Example News 24', ['News'], [src('roku')])];
  assert.deepEqual(applyFilters(list, { category: 'all', hiddenSources: ['roku'] }), []);
  assert.throws(() => applyFilters(list, { category: 'cooking' }), /^Error: OG_BAD_FILTER/);
  assert.throws(() => applyFilters('x', {}), /^Error: OG_BAD_CHANNEL/);
});

test('og12_03_badges_for_hd_and_sd', () => {
  const ch = chan('Example News 24', ['News'], [src('samsung', 'sd'), src('roku', 'fhd')]);
  assert.deepEqual(badgesFor(ch, { source: 'roku' }), ['Ad-supported', 'HD']);
  assert.deepEqual(badgesFor(ch, { source: 'samsung' }), ['Ad-supported', 'SD']);
  assert.deepEqual(badgesFor(ch, undefined), ['Ad-supported', 'HD']);
  assert.deepEqual(badgesFor(chan('Example Old', [], [src('tcl', 'unknown')]), {}), ['Ad-supported', 'SD']);
});

test('og12_03_locked_badge_when_blocked', () => {
  const ch = { ...chan('Locked', [], [src('roku', 'hd')]), locked: true };
  assert.deepEqual(badgesFor(ch, { source: 'roku' }), ['Ad-supported', 'HD', 'Locked']);
  assert.throws(() => badgesFor(undefined, {}), /^Error: OG_BAD_CHANNEL/);
});

test('og12_04_dark_and_high_contrast_vars', () => {
  const dark = themeVars('dark');
  const hc = themeVars('high-contrast');
  assert.equal(hc['--og-bg'], '#000000');
  assert.equal(hc['--og-text'], '#ffffff');
  assert.equal(hc['--og-focus-color'], '#ffff00');
  assert.equal(hc['--og-focus-width'], '6px');
  assert.equal(hc['--og-overlay-alpha'], '1');
  assert.ok(Number(hc['--og-text-scale']) >= 1.25);
  assert.equal(dark['--og-text-scale'], '1');
  assert.notEqual(dark['--og-bg'], hc['--og-bg']);
});

test('og12_04_refuses_unknown_theme', () => {
  for (const bad of ['blue', '', undefined, null, 'toString']) assert.throws(() => themeVars(bad), /^Error: OG_BAD_THEME/);
});

test('og12_05_disclaimer_names_services', () => {
  assert.equal(disclaimerText(), "OmniGuide shows free channels from the services named on each stream. Streams come from those services; OmniGuide doesn't host any video.");
  const about = aboutText();
  assert.ok(about.includes(disclaimerText()));
  for (const s of SOURCES) assert.ok(about.includes(sourceLabel(s)), s);
});

test('og12_05_shown_only_once', () => {
  const store = memStorage();
  assert.equal(shouldShowDisclaimer(store), true);
  markDisclaimerSeen(store);
  assert.equal(store.getItem('og:disclaimer-seen'), '1');
  assert.equal(shouldShowDisclaimer(store), false);
  assert.equal(shouldShowDisclaimer(null), true, 'broken storage means show it');
});
