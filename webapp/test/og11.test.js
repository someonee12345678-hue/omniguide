import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceLabel, attributionText } from '../src/attribution.js';
import { regionChoices, applyRegion } from '../src/region.js';
import {
  decideRecovery, blackScreenSuspected, fallbackQueue, nextInQueue, lockSource, tryingText,
} from '../src/recovery.js';

test('og11_01_labels_all_eight', () => {
  console.log('Canary check: SOURCE = CREDIT -> shown');
  const want = {
    samsung: 'Samsung TV Plus', roku: 'The Roku Channel', lg: 'LG Channels', google_tv: 'Google TV',
    tcl: 'TCLtv+', vizio: 'VIZIO WatchFree+', vidaa: 'VIDAA Channels', amazon: 'Amazon Fire TV',
  };
  for (const [k, v] of Object.entries(want)) assert.equal(sourceLabel(k), v);
});

test('og11_01_refuses_unknown', () => {
  for (const bad of ['netflix', '', undefined, null, 5, 'toString']) assert.throws(() => sourceLabel(bad), /^Error: OG_BAD_SOURCE/);
});

test('og11_02_text_for_stream_and_launch', () => {
  assert.equal(attributionText({ source: 'roku', url: 'https://example.com/a.m3u8' }), 'Stream from The Roku Channel');
  assert.equal(attributionText({ kind: 'launch_lg_channels', channelKey: 'name:example news 24' }), 'Opened in LG Channels');
});

test('og11_02_refuses_plan_without_source', () => {
  assert.throws(() => attributionText({ url: 'https://example.com/a.m3u8' }), /OG_BAD_SOURCE/);
  assert.throws(() => attributionText(null), /OG_BAD_SOURCE/);
});

const configs = [
  { name: 'samsung', region: 'US' },
  { name: 'roku', region: 'CA' },
  { name: 'lg', region: 'GB' },
  { name: 'vizio', region: 'US' },
];

test('og11_03_lists_only_published_regions_canada_first', () => {
  const c = regionChoices(configs);
  assert.deepEqual(c.map((x) => x.code), ['CA', 'US', 'GB'].sort((a, b) => (a === 'CA' ? -1 : b === 'CA' ? 1 : a < b ? -1 : 1)));
  assert.equal(c[0].code, 'CA');
  assert.equal(c[0].label, 'Canada (default)');
  assert.equal(c[0].note, '');
  assert.equal(c.find((x) => x.code === 'US').note, "Plays only when you're in United States");
  const before = JSON.stringify(configs);
  const s = { region: 'CA', other: 1 };
  const out = applyRegion(s, 'US');
  assert.deepEqual(out, { region: 'US', other: 1 });
  assert.equal(s.region, 'CA');
  assert.equal(JSON.stringify(configs), before);
});

test('og11_03_refuses_unknown_region', () => {
  for (const bad of ['usa', 'us', '', undefined, 7]) assert.throws(() => applyRegion({}, bad), /^Error: OG_BAD_REGION/);
  assert.throws(() => regionChoices('nope'), /OG_BAD_REGION/);
});

test('og11_04_reset_once_then_fallback_then_give_up', () => {
  assert.equal(decideRecovery(3, { resetsForThisSource: 0, fallbacksLeft: 2 }), 'reset');
  assert.equal(decideRecovery('black_screen', { resetsForThisSource: 0, fallbacksLeft: 0 }), 'reset');
  assert.equal(decideRecovery(3, { resetsForThisSource: 1, fallbacksLeft: 2 }), 'fallback');
  assert.equal(decideRecovery(3, { resetsForThisSource: 1, fallbacksLeft: 0 }), 'give_up');
});

test('og11_04_network_error_skips_reset', () => {
  assert.equal(decideRecovery(2, { resetsForThisSource: 0, fallbacksLeft: 1 }), 'fallback');
  assert.equal(decideRecovery(4, { resetsForThisSource: 0, fallbacksLeft: 0 }), 'give_up');
  assert.throws(() => decideRecovery(3, null), /OG_BAD_HISTORY/);
});

const mk = (n, over) => Array.from({ length: n }, (_, i) => ({ atMs: i * 2000, currentTime: 10 + i * 2, videoWidth: 1280, readyState: 4, ...over(i) }));

test('og11_05_detects_frozen_and_no_picture', () => {
  assert.equal(blackScreenSuspected(mk(5, () => ({ videoWidth: 0 }))), true);
  assert.equal(blackScreenSuspected(mk(5, () => ({ currentTime: 10 }))), true);
  assert.equal(blackScreenSuspected(mk(5, () => ({}))), false);
  assert.equal(blackScreenSuspected(mk(5, () => ({ currentTime: 10, readyState: 2 }))), false);
  assert.equal(blackScreenSuspected(mk(3, () => ({ videoWidth: 0 }))), false);
});

test('og11_05_needs_four_samples', () => {
  assert.equal(blackScreenSuspected(mk(3, () => ({ videoWidth: 0 }))), false);
  assert.equal(blackScreenSuspected([]), false);
  assert.equal(blackScreenSuspected(null), false);
  assert.equal(blackScreenSuspected([{ atMs: 0 }, {}, null, undefined]), false);
});

const entry = {
  key: 'name:example news 24',
  name: 'Example News 24',
  sources: [
    { source: 'samsung', sourceChannelId: 'a', quality: 'hd', drm: false, streamUrl: 'https://example.com/a.m3u8' },
    { source: 'roku', sourceChannelId: 'b', quality: 'fhd', drm: false, streamUrl: 'https://example.com/b.m3u8' },
    { source: 'tcl', sourceChannelId: 'c', quality: 'sd', drm: false, streamUrl: 'https://example.com/c.m3u8' },
    { source: 'lg', sourceChannelId: 'd', quality: 'uhd', drm: true, streamUrl: 'https://example.com/d.m3u8' },
  ],
};

test('og11_06_cycles_all_sources_then_waits_and_retries', () => {
  const q = fallbackQueue(entry, {}, {});
  assert.deepEqual(q.map((s) => s.source), ['roku', 'samsung', 'tcl']);
  let r = nextInQueue(q, q[0]);
  assert.equal(r.next.source, 'samsung');
  assert.equal(tryingText(q, r.next), 'Trying Samsung TV Plus (2 of 3)...');
  r = nextInQueue(q, r.next, r.state);
  assert.equal(r.next.source, 'tcl');
  r = nextInQueue(q, r.next, r.state);
  assert.equal(r.waitMs, 30000);
  assert.equal(r.next.source, 'roku');
  assert.equal(r.state.cycled, true);
  r = nextInQueue(q, r.next, r.state);
  r = nextInQueue(q, r.next, r.state);
  r = nextInQueue(q, r.next, r.state);
  assert.equal(r.next, null);
});

test('og11_06_locks_working_source_for_session', () => {
  const lock = lockSource({}, entry.key, entry.sources[2]);
  assert.deepEqual(lock, { [entry.key]: 'tcl:c' });
  assert.equal(fallbackQueue(entry, {}, lock)[0].source, 'tcl');
  assert.equal(fallbackQueue(entry, {}, {})[0].source, 'roku');
  assert.throws(() => fallbackQueue({ key: 'x', sources: [entry.sources[3]] }, {}, {}), /OG_NO_PLAYABLE_SOURCE/);
  assert.throws(() => nextInQueue(fallbackQueue(entry, {}, {}), 'zzz:1'), /OG_BAD_PLAN/);
});
