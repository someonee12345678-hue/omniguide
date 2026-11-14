import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playbackReducer, classifyFailure, liveEdgeTarget, warmNeighbours } from '../src/playback_state.js';
import { summarizeStreamEvents } from '../src/metrics.js';

test('og8_01_moves_through_states', () => {
  console.log('Canary check: RETRY = FALLBACK -> picture');
  const s0 = { status: 'loading' };
  const s1 = playbackReducer(s0, { type: 'playing' });
  assert.equal(s1.status, 'playing');
  assert.equal(s0.status, 'loading');
  assert.equal(playbackReducer(s1, { type: 'waiting' }).status, 'buffering');
  assert.equal(playbackReducer(s1, { type: 'stalled' }).status, 'buffering');
  const err = playbackReducer(s1, { type: 'error', code: 2, message: 'Network problem.', canRetry: true });
  assert.deepEqual(err, { status: 'error', code: 2, message: 'Network problem.', canRetry: true });
  assert.equal(playbackReducer(err, { type: 'retry' }).status, 'loading');
  assert.equal(playbackReducer(err, { type: 'fallback' }).status, 'loading');
  assert.equal(playbackReducer(err, { type: 'start' }).status, 'loading');
});

test('og8_01_refuses_unknown_event', () => {
  assert.throws(() => playbackReducer({ status: 'loading' }, { type: 'explode' }), /^Error: OG_BAD_EVENT/);
  assert.throws(() => playbackReducer({ status: 'loading' }, null), /^Error: OG_BAD_EVENT/);
});

test('og8_02_classifies_network_source_format_proxy', () => {
  assert.equal(classifyFailure({ mediaErrorCode: 2, online: false }).kind, 'NETWORK');
  assert.equal(classifyFailure({ mediaErrorCode: 2, online: true, probeOk: false }).kind, 'NETWORK');
  assert.equal(classifyFailure({ mediaErrorCode: 2, online: false }).message, 'Network issue: check your Wi-Fi.');
  const src = classifyFailure({ mediaErrorCode: 2, online: true, probeOk: true, service: 'Example Service' });
  assert.equal(src.kind, 'SOURCE_UNAVAILABLE');
  assert.equal(src.message, "Example Service isn't responding. Trying again in 5 seconds...");
  assert.equal(classifyFailure({ mediaErrorCode: 3 }).kind, 'FORMAT');
  assert.equal(classifyFailure({ mediaErrorCode: 4 }).action, 'fallback_queue');
  const px = classifyFailure({ mediaErrorCode: 2, proxyUsed: true, proxyHealthy: false });
  assert.equal(px.kind, 'PROXY_DOWN');
  assert.equal(px.message, 'Your US proxy is offline.');
  assert.equal(classifyFailure({ mediaErrorCode: 2, proxyUsed: false, proxyHealthy: false }).kind, 'SOURCE_UNAVAILABLE');
});

test('og8_02_source_retries_after_5s_then_queues', () => {
  const first = classifyFailure({ mediaErrorCode: 2, retriesDone: 0 });
  assert.equal(first.action, 'retry_same_source');
  assert.equal(first.retryAfterMs, 5000);
  const second = classifyFailure({ mediaErrorCode: 2, retriesDone: 1 });
  assert.equal(second.action, 'fallback_queue');
  assert.equal(second.retryAfterMs, null);
  assert.equal(classifyFailure({}).kind, 'SOURCE_UNAVAILABLE');
  assert.equal(classifyFailure().kind, 'SOURCE_UNAVAILABLE');
});

test('og8_03_targets_live_edge', () => {
  assert.equal(liveEdgeTarget(0, 100), 97);
  assert.equal(liveEdgeTarget(0, 100, 10), 90);
  assert.equal(liveEdgeTarget(98, 100), 98);
});

test('og8_03_null_without_range', () => {
  assert.equal(liveEdgeTarget(NaN, NaN), null);
  assert.equal(liveEdgeTarget(undefined, 5), null);
  assert.equal(liveEdgeTarget(10, 10), null);
});

const chans = ['a', 'b', 'c', 'd'].map((n) => ({ name: `Example ${n}`, streamUrl: `https://example.com/${n}.m3u8` }));

test('og8_04_warms_two_neighbours', async () => {
  const seen = [];
  const out = await warmNeighbours(chans, 1, async (u) => { seen.push(u); return { ok: true }; }, 1000, new Map());
  assert.deepEqual(out, ['https://example.com/a.m3u8', 'https://example.com/c.m3u8']);
  assert.equal(seen.length, 2);
});

test('og8_04_ignores_failures_and_rate_limits', async () => {
  const mem = new Map();
  let calls = 0;
  const failing = async () => { calls += 1; throw new Error('offline'); };
  assert.deepEqual(await warmNeighbours(chans, 0, failing, 1000, mem), []);
  assert.equal(calls, 2);
  assert.deepEqual(await warmNeighbours(chans, 0, async () => ({ ok: true }), 30000, mem), []);
  assert.equal(calls, 2);
  assert.equal((await warmNeighbours(chans, 0, async () => ({ ok: true }), 61001, mem)).length, 2);
  await assert.rejects(() => warmNeighbours(chans, 9, async () => ({}), 0, new Map()), /^Error: OG_BAD_INDEX/);
  await assert.rejects(() => warmNeighbours(chans, 0, null, 0, new Map()), /^Error: OG_BAD_FETCH/);
});

const ev = (event, channelKey, atMs, code) => ({ kind: 'stream_event', payload: { event, channelKey, source: 'samsung', atMs, ...(code === undefined ? {} : { code }) } });

test('og8_05_summarizes_metrics', () => {
  const now = Date.parse('2026-11-14T12:00:00Z');
  const entries = [
    { kind: 'app_start', timestamp_utc: '2026-11-14T10:00:00Z', timestamp_local: '2026-11-14 02:00 America/Vancouver' },
    { kind: 'app_start', timestamp_utc: '2026-11-14T11:00:00Z', timestamp_local: '2026-11-14 03:00 America/Vancouver' },
    { kind: 'app_start', timestamp_utc: '2026-11-10T11:00:00Z', timestamp_local: '2026-11-10 03:00 America/Vancouver' },
    { kind: 'app_start', timestamp_utc: '2026-09-01T11:00:00Z', timestamp_local: '2026-09-01 04:00 America/Vancouver' },
    ev('start', 'a', 1000), ev('playing', 'a', 2000),
    ev('start', 'b', 5000), ev('playing', 'b', 8000),
    ev('start', 'c', 10000), ev('error', 'c', 11000, 2),
    ev('start', 'd', 20000), ev('playing', 'd', 50000),
    ev('error', 'd', 51000, 2), ev('error', 'd', 52000, 3),
  ];
  const r = summarizeStreamEvents(entries, now);
  assert.equal(r.successRatePct, 50);
  assert.equal(r.avgSwitchMs, 11333);
  assert.deepEqual(r.topErrors, [{ code: '2', count: 2 }, { code: '3', count: 1 }]);
  assert.equal(r.daysUsedLast30, 2);
});

test('og8_05_empty_log_gives_zeros', () => {
  assert.deepEqual(summarizeStreamEvents([], 1000), { successRatePct: 0, avgSwitchMs: 0, topErrors: [], daysUsedLast30: 0 });
  assert.throws(() => summarizeStreamEvents('nope', 1000), /^Error: OG_BAD_ENTRIES/);
  assert.deepEqual(summarizeStreamEvents([null, {}, { kind: 'stream_event' }], 1000).topErrors, []);
});
