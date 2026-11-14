import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lunaCall, isWebOs, openLgChannels, nativeTvPlaying, guideRefreshPlan, LG_CHANNELS_APP_ID } from '../src/webos.js';
import { fpsFromFrames, testChecklist } from '../src/selftest.js';

const fakeBridge = (reply) => ({ calls: [], call(uri, json, cb) { this.calls.push([uri, json]); if (reply !== undefined) setImmediate(() => cb(reply)); } });

test('og7_01_calls_and_parses', async () => {
  console.log('Canary check: MAGIC = REMOTE -> smooth');
  const b = fakeBridge('{"returnValue":true,"value":7}');
  const r = await lunaCall(b, 'luna://com.example.service/get', { a: 1 });
  assert.deepEqual(r, { returnValue: true, value: 7 });
  assert.deepEqual(b.calls[0], ['luna://com.example.service/get', '{"a":1}']);
  assert.equal(isWebOs({ PalmServiceBridge: function x() {} }), true);
  assert.equal(isWebOs({}), false);
  await assert.rejects(() => lunaCall(fakeBridge('{"returnValue":false,"errorText":"denied"}'), 'luna://x/y', {}), /^Error: OG_LUNA_FAILED: denied/);
});

test('og7_01_refuses_non_luna_and_times_out', async () => {
  await assert.rejects(() => lunaCall(fakeBridge('{}'), 'https://example.com/', {}), /^Error: OG_BAD_LUNA/);
  await assert.rejects(() => lunaCall(fakeBridge(undefined), 'luna://x/y', {}, 20), /^Error: OG_LUNA_TIMEOUT/);
});

test('og7_02_launches_with_app_id', async () => {
  const b = fakeBridge('{"returnValue":true}');
  const r = await openLgChannels(b, 'Example News 24');
  assert.equal(r.opened, true);
  assert.equal(b.calls[0][0], 'luna://com.webos.applicationManager/launch');
  assert.deepEqual(JSON.parse(b.calls[0][1]), { id: LG_CHANNELS_APP_ID, params: { channelHint: 'Example News 24' } });
  assert.equal(LG_CHANNELS_APP_ID, 'com.webos.app.lgchannels');
});

test('og7_02_reports_failure_without_throwing', async () => {
  const r = await openLgChannels(fakeBridge('{"returnValue":false,"errorText":"no such app"}'), 'x');
  assert.equal(r.opened, false);
  assert.match(r.reason, /no such app/);
  const r2 = await openLgChannels(null, 'x');
  assert.equal(r2.opened, false);
});

test('og7_03_reports_playing', async () => {
  assert.deepEqual(await nativeTvPlaying(async () => ({ playing: true })), { known: true, playing: true });
  assert.deepEqual(await nativeTvPlaying(async () => ({ playing: false })), { known: true, playing: false });
});

test('og7_03_refusal_means_unknown', async () => {
  assert.deepEqual(await nativeTvPlaying(async () => { throw new Error('OG_LUNA_FAILED: denied'); }), { known: false, playing: false });
  assert.deepEqual(await nativeTvPlaying(async () => 'nonsense'), { known: false, playing: false });
});

test('og7_04_nightly_full_and_hourly', () => {
  const at = (iso) => Date.parse(iso); // Vancouver is UTC-8 in November
  const h = 3600 * 1000;
  const night = at('2026-11-14T11:30:00Z'); // 03:30 local
  assert.equal(guideRefreshPlan(night, null, null), 'full7day');
  assert.equal(guideRefreshPlan(night, night - 25 * h, night - 2 * h), 'full7day');
  assert.equal(guideRefreshPlan(night, night - 10 * h, night - 10 * h), 'hourly');
  const noon = at('2026-11-14T20:00:00Z'); // 12:00 local
  assert.equal(guideRefreshPlan(noon, noon - 30 * h, noon - 2 * h), 'hourly');
  assert.equal(guideRefreshPlan(noon, noon - 30 * h, noon - 0.5 * h), 'none');
  assert.equal(guideRefreshPlan(at('2026-11-14T13:00:00Z'), null, null), 'hourly'); // 05:00 local is outside the window
});

test('og7_04_refuses_bad_time', () => {
  assert.throws(() => guideRefreshPlan('now', null, null), /^Error: OG_BAD_TIME/);
  assert.throws(() => guideRefreshPlan(1.5, null, null), /^Error: OG_BAD_TIME/);
  assert.throws(() => guideRefreshPlan(1000, -5, null), /^Error: OG_BAD_TIME/);
  assert.throws(() => guideRefreshPlan(1000, null, null, 'Nowhere/Land'), /^Error: OG_BAD_TIME/);
});

test('og7_05_fps_pass_and_fail', () => {
  const frames = (gap) => Array.from({ length: 61 }, (_, i) => i * gap);
  assert.deepEqual(fpsFromFrames(frames(16)), { fps: 62.5, ok: true });
  assert.equal(fpsFromFrames(frames(25)).ok, false);
  assert.throws(() => fpsFromFrames([0, 16, 32]), /^Error: OG_TOO_FEW_FRAMES/);
  assert.throws(() => fpsFromFrames(Array(12).fill(5)), /^Error: OG_BAD_FRAMES/);
});

test('og7_05_checklist_has_five_tests_in_order', () => {
  const c = testChecklist({ scroll: { status: 'pass', detail: '60 fps' }, cast: { status: 'fail', detail: 'sound kept playing' } });
  assert.deepEqual(c.map((t) => t.name), ['Playback', 'Scroll', 'Region', 'Remote', 'Cast']);
  assert.deepEqual(c.map((t) => t.status), ['not run', 'pass', 'not run', 'not run', 'fail']);
  assert.equal(c[1].detail, '60 fps');
  assert.throws(() => testChecklist({ scroll: { status: 'maybe' } }), /^Error: OG_BAD_RESULT/);
  assert.equal(testChecklist().length, 5);
});
