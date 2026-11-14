import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateSourceChannel, normalizeChannelName, dedupeChannels, pickBestSource, filterForRegion, dedupMap,
} from '../src/channels.js';

// Made-up data only.
function rec(over = {}) {
  return {
    source: 'samsung', sourceChannelId: 's-1', name: 'Example News 24', number: 101,
    logoUrl: 'https://example.com/logo.png', groups: ['News'], streamUrl: 'https://example.com/news.m3u8',
    region: 'CA', quality: 'hd', drm: false, epgId: '', ...over,
  };
}

test('og2_01_accepts_good_record', () => {
  console.log('Canary check: MERGE = ONE -> card');
  const input = rec();
  const out = validateSourceChannel(input);
  assert.deepEqual({ ...out, groups: [...out.groups] }, input);
  assert.notEqual(out, input);
  assert.ok(Object.isFrozen(out));
  assert.ok(Object.isFrozen(out.groups));
});

test('og2_01_refuses_bad_fields', () => {
  assert.throws(() => validateSourceChannel(rec({ name: '' })), /^Error: OG_BAD_CHANNEL: name/);
  assert.throws(() => validateSourceChannel(rec({ streamUrl: 'http://example.com/a.m3u8' })), /OG_BAD_CHANNEL: streamUrl/);
  assert.throws(() => validateSourceChannel(rec({ source: 'other' })), /OG_BAD_CHANNEL: source/);
  assert.throws(() => validateSourceChannel(rec({ quality: '8k' })), /OG_BAD_CHANNEL: quality/);
  assert.throws(() => validateSourceChannel(rec({ region: 'ca' })), /OG_BAD_CHANNEL: region/);
  assert.throws(() => validateSourceChannel(rec({ region: 'CAN' })), /OG_BAD_CHANNEL: region/);
});

test('og2_02_normalizes_variants', () => {
  assert.equal(normalizeChannelName('Example News HD'), 'example news');
  assert.equal(normalizeChannelName('EXAMPLE NEWS'), 'example news');
  assert.equal(normalizeChannelName('Example-News Channel'), 'example news');
  assert.equal(normalizeChannelName('Example Movies +1'), 'example movies plus1');
  assert.equal(normalizeChannelName('Café & Cuisine TV HD'), 'cafe and cuisine');
  assert.equal(normalizeChannelName('Example Sports East'), 'example sports east');
});

test('og2_02_refuses_empty', () => {
  assert.throws(() => normalizeChannelName(''), /^Error: OG_BAD_NAME/);
  assert.throws(() => normalizeChannelName('   '), /OG_BAD_NAME/);
  assert.throws(() => normalizeChannelName('!!!'), /OG_BAD_NAME/);
  assert.throws(() => normalizeChannelName(null), /OG_BAD_NAME/);
});

test('og2_03_merges_same_channel_across_sources', () => {
  const records = [
    rec({ source: 'roku', sourceChannelId: 'r-9', name: 'Example News HD', number: 5 }),
    rec({ source: 'samsung', sourceChannelId: 's-1', name: 'EXAMPLE NEWS', number: 101 }),
    rec({ source: 'lg', sourceChannelId: 'l-3', name: 'Example Kids', epgId: 'kids.example', number: 2 }),
    rec({ source: 'tcl', sourceChannelId: 't-4', name: 'Totally Different Kids', epgId: 'kids.example' }),
    rec({ source: 'vizio', sourceChannelId: 'v-1', name: 'Example Cooking', number: undefined }),
  ];
  const before = JSON.stringify(records);
  const out = dedupeChannels(records);
  assert.equal(JSON.stringify(records), before);
  assert.deepEqual(out.map((g) => g.key), ['epg:kids.example', 'name:example news', 'name:example cooking']);
  assert.deepEqual(out[0].sources.map((s) => s.source), ['lg', 'tcl']);
  assert.deepEqual(out[1].sources.map((s) => s.source), ['roku', 'samsung']);
  assert.equal(out[1].name, 'Example News HD');
});

test('og2_03_keeps_timeshift_and_regions_apart', () => {
  const out = dedupeChannels([
    rec({ sourceChannelId: 'a', name: 'Example Movies', number: 10 }),
    rec({ sourceChannelId: 'b', name: 'Example Movies +1', number: 11 }),
    rec({ sourceChannelId: 'c', name: 'Example Movies East', number: 12 }),
    rec({ sourceChannelId: 'd', name: 'Example Movies West', number: 13 }),
  ]);
  assert.equal(out.length, 4);
  assert.deepEqual(out.map((g) => g.key), [
    'name:example movies', 'name:example movies plus1', 'name:example movies east', 'name:example movies west',
  ]);
  assert.throws(() => dedupeChannels([rec({ name: '' })]), /OG_BAD_CHANNEL: name/);
});

test('og2_04_prefers_healthy_high_quality', () => {
  const sources = [
    rec({ source: 'samsung', sourceChannelId: 's', quality: 'uhd', drm: true }),
    rec({ source: 'roku', sourceChannelId: 'r', quality: 'fhd' }),
    rec({ source: 'lg', sourceChannelId: 'l', quality: 'hd' }),
    rec({ source: 'amazon', sourceChannelId: 'a', quality: 'fhd' }),
  ];
  assert.equal(pickBestSource(sources, {}).source, 'roku');
  const health = { 'roku:r': { failures: 3, lastOkMs: 0 } };
  assert.equal(pickBestSource(sources, health).source, 'amazon');
  const health2 = { 'roku:r': { failures: 3, lastOkMs: 0 }, 'amazon:a': { failures: 1, lastOkMs: 0 } };
  assert.equal(pickBestSource(sources, health2).source, 'lg');
  const tie = [rec({ source: 'vidaa', sourceChannelId: 'v' }), rec({ source: 'tcl', sourceChannelId: 't' })];
  assert.equal(pickBestSource(tie).source, 'tcl');
});

test('og2_04_refuses_all_drm', () => {
  assert.throws(() => pickBestSource([rec({ drm: true }), rec({ source: 'lg', drm: true })], {}),
    /^Error: OG_NO_PLAYABLE_SOURCE/);
  assert.throws(() => pickBestSource([], {}), /OG_NO_PLAYABLE_SOURCE/);
});

test('og2_05_keeps_canada_only', () => {
  const ca = rec({ sourceChannelId: 'ca-1' });
  const us = rec({ sourceChannelId: 'us-1', name: 'Example Weather', region: 'US', streamUrl: 'https://example.com/w.m3u8' });
  const out = filterForRegion([ca, us]);
  assert.equal(out.kept.length, 1);
  assert.equal(out.kept[0], ca);
  assert.equal(out.kept[0].streamUrl, 'https://example.com/news.m3u8');
  assert.deepEqual(out.leftOut, [{ source: 'samsung', sourceChannelId: 'us-1', name: 'Example Weather', reason: 'NOT_IN_REGION' }]);
  assert.equal(us.streamUrl, 'https://example.com/w.m3u8');
});

test('og2_05_refuses_bad_region_code', () => {
  assert.throws(() => filterForRegion([rec()], 'ca'), /^Error: OG_BAD_REGION/);
  assert.throws(() => filterForRegion([rec()], 'CAN'), /OG_BAD_REGION/);
});

test('og2_06_builds_dedup_map', () => {
  const groups = dedupeChannels([
    rec({ source: 'samsung', sourceChannelId: 's', name: 'Example News 24', quality: 'hd', number: 1 }),
    rec({ source: 'roku', sourceChannelId: 'r', name: 'Example News 24 HD', quality: 'fhd', number: 2 }),
    rec({ source: 'lg', sourceChannelId: 'l', name: 'Example Kids', epgId: 'kids.example', number: 3 }),
  ]);
  assert.deepEqual(dedupMap(groups, {}), [
    { channel_id: 'example_news_24', name: 'Example News 24', sources: ['samsung', 'roku'], best_source: 'roku', match: 'name' },
    { channel_id: 'kids.example', name: 'Example Kids', sources: ['lg'], best_source: 'lg', match: 'epg' },
  ]);
  assert.ok(!('fingerprint' in dedupMap(groups, {})[0]));
});

test('og2_06_refuses_empty_group', () => {
  assert.throws(() => dedupMap([{ key: 'name:example news', name: 'Example News', sources: [] }], {}),
    /^Error: OG_BAD_GROUP/);
  assert.throws(() => dedupMap([null], {}), /OG_BAD_GROUP/);
});
