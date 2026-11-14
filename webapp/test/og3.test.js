import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseM3U, parseXmltv, nowAndNext, guideWindow, loadSource,
  TTL_METADATA_MS, TTL_STREAM_URL_MS, TTL_GUIDE_MS,
} from '../src/sources.js';

// Made-up data only.
const M3U = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="news24.example" tvg-chno="101" tvg-logo="https://example.com/n.png" group-title="News;Live",Example News 24',
  'https://example.com/news.m3u8',
  '#EXTINF:-1 group-title="Movies",Example Movies, Plus',
  'https://example.com/movies.m3u8',
  '#EXTINF:-1,Broken Channel',
  'http://example.com/insecure.m3u8',
  '#EXTINF:-1,No URL Channel',
  '',
].join('\n');

const XML = `<?xml version="1.0"?>
<tv>
<programme start="20261114120000 +0000" stop="20261114130000 +0000" channel="news24.example">
<title lang="en">Noon &amp; News</title><desc>Top &lt;stories&gt;</desc><category>News</category></programme>
<programme start="20261114080000 -0500" stop="20261114090000 -0500" channel="news24.example">
<title>Early Show</title></programme>
<programme start="20261114140000 +0000" stop="20261114150000 +0000" channel="news24.example"><title>Afternoon</title></programme>
<programme start="garbage" stop="20261114150000 +0000" channel="news24.example"><title>Bad</title></programme>
</tv>`;

const T = (s) => Date.UTC(2026, 10, 14, ...s);
const progs = () => parseXmltv(XML).programmes;

test('og3_01_reads_playlist', () => {
  console.log('Canary check: GUIDE = GRID -> now');
  const { records, skipped } = parseM3U(M3U, 'samsung', 'CA');
  assert.equal(records.length, 2);
  assert.equal(skipped, 2);
  assert.equal(records[0].epgId, 'news24.example');
  assert.equal(records[0].number, 101);
  assert.equal(records[0].logoUrl, 'https://example.com/n.png');
  assert.deepEqual([...records[0].groups], ['News', 'Live']);
  assert.equal(records[0].name, 'Example News 24');
  assert.equal(records[1].name, 'Plus');
});

test('og3_01_refuses_non_playlist', () => {
  assert.throws(() => parseM3U('hello', 'samsung', 'CA'), /^Error: OG_BAD_M3U/);
  assert.throws(() => parseM3U(M3U, 'nope', 'CA'), /^Error: OG_BAD_M3U/);
});

test('og3_02_reads_guide_with_time_zones', () => {
  const p = progs();
  assert.equal(p.length, 3);
  assert.equal(p[0].title, 'Noon & News');
  assert.equal(p[0].description, 'Top <stories>');
  assert.equal(p[0].category, 'News');
  assert.equal(p[0].startMs, T([12, 0, 0]));
  assert.equal(p[1].startMs, T([13, 0, 0])); // 08:00 at -0500
});

test('og3_02_refuses_non_xmltv', () => {
  assert.throws(() => parseXmltv('<html></html>'), /^Error: OG_BAD_XMLTV/);
  assert.throws(() => parseXmltv(5), /^Error: OG_BAD_XMLTV/);
});

test('og3_03_finds_now_and_next', () => {
  const r = nowAndNext(progs(), 'news24.example', T([12, 30, 0]));
  assert.equal(r.now.title, 'Noon & News');
  assert.equal(r.next.title, 'Early Show');
});

test('og3_03_handles_gaps_and_unknown_channel', () => {
  const gap = nowAndNext(progs(), 'news24.example', T([10, 30, 0]));
  assert.equal(gap.now, null);
  assert.equal(gap.next.title, 'Noon & News');
  assert.deepEqual(nowAndNext(progs(), 'nobody', T([12, 0, 0])), { now: null, next: null });
});

test('og3_04_lays_out_window', () => {
  const rows = guideWindow(progs(), ['news24.example', 'nobody'], T([12, 30, 0]), 2);
  assert.equal(rows.length, 2);
  const [a, m, b] = rows[0].programmes;
  assert.equal(a.leftPct, 0);
  assert.equal(a.widthPct, 25);
  assert.equal(m.leftPct, 25);
  assert.equal(m.widthPct, 50);
  assert.equal(b.title, 'Afternoon');
  assert.equal(b.leftPct, 75);
  assert.equal(b.widthPct, 25);
  assert.deepEqual(rows[1].programmes, []);
});

test('og3_04_refuses_bad_hours', () => {
  assert.throws(() => guideWindow(progs(), ['x'], 0, 0), /^Error: OG_BAD_WINDOW/);
  assert.throws(() => guideWindow(progs(), ['x'], 0, 7), /^Error: OG_BAD_WINDOW/);
});

function memory() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) };
}
const src = { name: 'samsung', playlistUrl: 'https://example.com/list.m3u', guideUrl: 'https://example.com/guide.xml', region: 'CA' };
const okFetch = async (url) => ({ ok: true, text: async () => (url.endsWith('.m3u') ? M3U : XML) });
const badFetch = async () => { throw new Error('offline'); };

test('og3_05_loads_and_caches', async () => {
  const cache = memory();
  const now = T([12, 0, 0]);
  const out = await loadSource(src, okFetch, cache, now);
  assert.equal(out.fromCache, false);
  assert.equal(out.records.length, 2);
  assert.equal(out.programmes.length, 3);
  assert.equal(out.fetchedAtMs, now);
  assert.ok(cache.getItem('og:src:samsung'));
});

test('og3_05_falls_back_to_cache_then_refuses', async () => {
  const cache = memory();
  const now = T([12, 0, 0]);
  await loadSource(src, okFetch, cache, now);
  const again = await loadSource(src, badFetch, cache, now + 60000);
  assert.equal(again.fromCache, true);
  assert.equal(again.records.length, 2);
  await assert.rejects(loadSource(src, badFetch, memory(), now), /OG_SOURCE_UNAVAILABLE/);
  await assert.rejects(loadSource(src, badFetch, cache, now + TTL_METADATA_MS + 1), /OG_SOURCE_UNAVAILABLE/);
  await assert.rejects(loadSource({ ...src, playlistUrl: 'http://example.com/a.m3u' }, okFetch, memory(), now), /OG_SOURCE_UNAVAILABLE/);
});

test('og3_05_ttls_match_owner_addendum', () => {
  assert.equal(TTL_METADATA_MS, 4 * 3600 * 1000);
  assert.equal(TTL_STREAM_URL_MS, 60 * 60 * 1000);
  assert.equal(TTL_GUIDE_MS, 60 * 60 * 1000);
});
