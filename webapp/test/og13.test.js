import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIptvOrgChannels, matchToIptvOrg, loadIptvOrg, dedupeWithIptvOrg, IPTVORG_CACHE_KEY } from '../src/iptvorg.js';
import { buildSearchIndex, search } from '../src/search.js';
import { SEARCH_DEBOUNCE_MS, resultAction } from '../src/search_view.js';

const JSON_TEXT = JSON.stringify([
  { id: 'ExampleNews.ca', name: 'Example News 24', alt_names: ['EN24'], country: 'CA', categories: ['news'], logo: 'https://example.com/en.png' },
  { id: 'ExampleSport.us', name: 'Example Sport', alt_names: [], country: 'US', categories: ['sports'], logo: null },
  { id: 'NoName.ca', country: 'CA' },
  { name: 'No Id', country: 'CA' },
]);
const memStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
const okFetch = (text, counter) => async () => { if (counter) counter.n += 1; return { ok: true, text: async () => text }; };
const rec = (name, source, extra = {}) => ({
  name, streamUrl: 'https://example.com/a.m3u8', source, quality: 'hd', region: 'CA', groups: [], sourceChannelId: `${source}-1`, ...extra,
});

test('og13_01_parses_and_filters_country', () => {
  console.log('Canary check: SEARCH = ALL -> one');
  const d = parseIptvOrgChannels(JSON_TEXT);
  assert.deepEqual([...d.keys()], ['ExampleNews.ca']);
  assert.deepEqual(d.get('ExampleNews.ca').altNames, ['EN24']);
  assert.equal(d.get('ExampleNews.ca').logo, 'https://example.com/en.png');
  assert.deepEqual([...parseIptvOrgChannels(JSON_TEXT, 'CA', ['ExampleSport.us']).keys()], ['ExampleNews.ca', 'ExampleSport.us']);
});

test('og13_01_refuses_bad_json', () => {
  assert.throws(() => parseIptvOrgChannels('{nope'), /^Error: OG_BAD_IPTVORG/);
  assert.throws(() => parseIptvOrgChannels('{"a":1}'), /^Error: OG_BAD_IPTVORG/);
});

test('og13_02_matches_by_id_then_name', () => {
  const d = parseIptvOrgChannels(JSON_TEXT);
  assert.equal(matchToIptvOrg({ name: 'Whatever', epgId: 'ExampleNews.ca' }, d), 'ExampleNews.ca');
  assert.equal(matchToIptvOrg({ name: 'Example News 24 HD' }, d), 'ExampleNews.ca');
  assert.equal(matchToIptvOrg({ name: 'EN24' }, d), 'ExampleNews.ca');
  const groups = dedupeWithIptvOrg([rec('Example News 24', 'samsung', { epgId: 'x1' }), rec('EN24', 'roku', { epgId: 'x2' })], d);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, 'iptv:ExampleNews.ca');
  assert.equal(groups[0].sources[0].logo, 'https://example.com/en.png');
  assert.deepEqual(groups[0].sources[0].categories, ['news']);
});

test('og13_02_unmatched_returns_null', () => {
  const d = parseIptvOrgChannels(JSON_TEXT);
  assert.equal(matchToIptvOrg({ name: 'Unknown Channel 7' }, d), null);
  assert.equal(matchToIptvOrg(null, d), null);
  assert.equal(matchToIptvOrg({ name: '' }, d), null);
  const groups = dedupeWithIptvOrg([rec('Unknown Channel 7', 'lg')], d);
  assert.equal(groups[0].key, 'name:unknown channel 7');
});

test('og13_03_caches_for_a_day', async () => {
  const cache = memStorage();
  const counter = { n: 0 };
  const f = okFetch(JSON_TEXT, counter);
  const t0 = 1_000_000;
  assert.equal((await loadIptvOrg(f, cache, t0)).size, 1);
  await loadIptvOrg(f, cache, t0 + 23 * 3600 * 1000);
  assert.equal(counter.n, 1);
  await loadIptvOrg(f, cache, t0 + 25 * 3600 * 1000);
  assert.equal(counter.n, 2);
  await assert.rejects(() => loadIptvOrg(null, cache, t0), /OG_BAD_FETCH/);
});

test('og13_03_works_offline_with_cache', async () => {
  const cache = memStorage();
  const t0 = 5_000_000;
  await loadIptvOrg(okFetch(JSON_TEXT), cache, t0);
  assert.ok(cache.getItem(IPTVORG_CACHE_KEY));
  const down = async () => { throw new Error('offline'); };
  assert.equal((await loadIptvOrg(down, cache, t0 + 48 * 3600 * 1000)).size, 1);
  assert.equal((await loadIptvOrg(down, memStorage(), t0)).size, 0);
  assert.equal(dedupeWithIptvOrg([rec('Example News 24', 'samsung')], new Map()).length, 1);
});

test('og13_04_finds_across_kinds_and_ranks', () => {
  const now = 1_000_000;
  const channels = [
    { key: 'name:cafe news', name: 'Café News', sources: [rec('Café News', 'samsung', { epgId: 'c1' })] },
    { key: 'name:other', name: 'Other', sources: [rec('Other', 'roku', { epgId: 'c2' })] },
  ];
  const programmes = [
    { epgId: 'c2', startMs: now + 1000, stopMs: now + 5000, title: 'Cafe Hour Next' },
    { epgId: 'c2', startMs: now - 1000, stopMs: now + 1000, title: 'Cafe Morning Live' },
    { epgId: 'c2', startMs: now - 9000, stopMs: now - 8000, title: 'Cafe Old Show' },
  ];
  const titles = [{ id: 't1', title: 'The Cafe Movie', source: 'lg' }];
  const r = search(buildSearchIndex(channels, programmes, titles, now), 'CAFE');
  assert.deepEqual(r.map((x) => x.kind), ['channel', 'programme', 'programme', 'title']);
  assert.equal(r[1].label, 'Cafe Morning Live');
  assert.equal(r[1].key, 'name:other');
  assert.equal(r[0].source, 'samsung');
  assert.equal(search(buildSearchIndex(channels, [], titles, now), 'caf mov').length, 1);
  assert.equal(search(buildSearchIndex(channels, [], titles, now), 'cafe zzz').length, 0);
});

test('og13_04_empty_query', () => {
  const idx = buildSearchIndex([{ key: 'k', name: 'Example News 24', sources: [] }], [], []);
  assert.deepEqual(search(idx, ''), []);
  assert.deepEqual(search(idx, '   '), []);
  assert.deepEqual(search(null, 'x'), []);
  const many = Array.from({ length: 80 }, (_, i) => ({ key: `k${i}`, name: `Example ${i}`, sources: [] }));
  assert.equal(search(buildSearchIndex(many), 'example').length, 50);
});

test('og13_05_debounce_constant_is_250ms', () => {
  assert.equal(SEARCH_DEBOUNCE_MS, 250);
});

test('og13_05_result_action_for_each_kind', () => {
  assert.deepEqual(resultAction({ kind: 'channel', key: 'a' }), { type: 'open_channel', key: 'a' });
  assert.deepEqual(resultAction({ kind: 'programme', key: 'b' }), { type: 'open_channel', key: 'b' });
  assert.deepEqual(resultAction({ kind: 'title', key: 'c' }), { type: 'open_title', key: 'c' });
  assert.equal(resultAction({ kind: 'nope' }), null);
  assert.equal(resultAction(null), null);
});
