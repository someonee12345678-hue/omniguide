import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  playbackPlan, nextFallback, streamEventPayload, volumeRamp, nowLinePct,
  castAvailability, localAudioWhenCasting, STALL_TIMEOUT_MS,
} from '../src/player.js';

const entry = {
  key: 'epg:example_news_24',
  name: 'Example News 24',
  sources: [
    { source: 'samsung', sourceChannelId: 's1', streamUrl: 'https://example.com/a/live.m3u8?token=SECRET1', quality: 'hd', drm: false },
    { source: 'roku', sourceChannelId: 'r1', streamUrl: 'https://example.com/b/live.mpd', quality: 'fhd', drm: false },
    { source: 'lg', sourceChannelId: 'l1', streamUrl: 'https://example.com/c/live.mp4', quality: 'sd', drm: false },
  ],
};
const canAll = () => true;

test('og5_01_plans_with_fallbacks', () => {
  console.log('Canary check: PLAY = STREAM -> screen');
  const plan = playbackPlan(entry, {}, canAll);
  assert.equal(plan.source, 'roku'); // fhd beats hd and sd
  assert.equal(plan.mime, 'application/dash+xml');
  assert.deepEqual(plan.fallbacks.map((f) => f.source), ['samsung', 'lg']);
  assert.deepEqual(plan.fallbacks.map((f) => f.mime), ['application/x-mpegURL', 'video/mp4']);
  assert.deepEqual(plan.skipped, []);
  const noDash = playbackPlan(entry, {}, (m) => m !== 'application/dash+xml');
  assert.equal(noDash.source, 'samsung');
  assert.deepEqual(noDash.skipped.map((s) => [s.source, s.reason]), [['roku', 'FORMAT']]);
});

test('og5_01_refuses_without_hls', () => {
  assert.throws(() => playbackPlan(entry, {}, () => false), /^Error: OG_NO_PLAYABLE_FORMAT/);
  assert.throws(() => playbackPlan({ key: 'x', sources: [] }, {}, canAll), /^Error: OG_NO_PLAYABLE_FORMAT/);
  assert.throws(() => playbackPlan(entry, {}, 'nope'), /^Error: OG_NO_PLAYABLE_FORMAT/);
});

test('og5_01_opens_lg_channels_on_webos_when_nothing_plays', () => {
  const r = playbackPlan(entry, {}, () => false, { isWebOs: true });
  assert.deepEqual(r, { kind: 'launch_lg_channels', channelKey: 'epg:example_news_24' });
  const noLg = { ...entry, sources: entry.sources.filter((s) => s.source !== 'lg') };
  assert.throws(() => playbackPlan(noLg, {}, () => false, { isWebOs: true }), /^Error: OG_NO_PLAYABLE_FORMAT/);
});

test('og5_02_moves_to_next_source', () => {
  const plan = playbackPlan(entry, {}, canAll);
  const r = nextFallback(plan, plan.url, {}, 1000);
  assert.equal(r.plan.source, 'samsung');
  assert.deepEqual(r.plan.fallbacks.map((f) => f.source), ['lg']);
  assert.equal(r.health['roku:r1'].failures, 1);
  const again = nextFallback(r.plan, r.plan.url, r.health, 2000);
  assert.equal(again.plan.source, 'lg');
  const h2 = nextFallback(plan, plan.url, { 'roku:r1': { failures: 2 } }, 1000).health;
  assert.equal(h2['roku:r1'].failures, 3);
  assert.equal(plan.source, 'roku'); // the input plan is unchanged
});

test('og5_02_refuses_when_exhausted', () => {
  const one = playbackPlan({ ...entry, sources: [entry.sources[0]] }, {}, canAll);
  assert.throws(() => nextFallback(one, one.url, {}, 1000), /^Error: OG_ALL_SOURCES_FAILED/);
  assert.throws(() => nextFallback(one, 'https://example.com/other', {}, 1000), /^Error: OG_BAD_PLAN/);
  assert.throws(() => nextFallback(null, 'x', {}, 1000), /^Error: OG_BAD_PLAN/);
});

test('og5_03_stall_timeout_constant_is_15s', () => {
  assert.equal(STALL_TIMEOUT_MS, 15000);
});

test('og5_03_event_payload_has_no_url_secrets', () => {
  const plan = playbackPlan({ ...entry, sources: [entry.sources[0]] }, {}, canAll);
  const p = streamEventPayload(plan, 'start');
  assert.deepEqual(p, { event: 'start', source: 'samsung', channelKey: 'epg:example_news_24' });
  assert.ok(!JSON.stringify(p).includes('SECRET1'));
  assert.ok(!JSON.stringify(p).includes('?'));
  assert.throws(() => streamEventPayload(null, 'start'), /^Error: OG_BAD_PLAN/);
});

test('og5_03_ramp_drops_6db_over_2s', () => {
  const r = volumeRamp(0.8, 6, 2000, 500);
  assert.deepEqual(r.map((s) => s.atMs), [0, 500, 1000, 1500, 2000]);
  assert.equal(r[0].volume, 0.8);
  assert.equal(r[r.length - 1].volume, 0.401); // 0.8 x 10^(-6/20)
  for (let i = 1; i < r.length; i += 1) assert.ok(r[i].volume < r[i - 1].volume);
});

test('og5_03_ramp_refuses_bad_volume', () => {
  assert.throws(() => volumeRamp(1.5, 6, 2000, 100), /^Error: OG_BAD_VOLUME/);
  assert.throws(() => volumeRamp(-0.1, 6, 2000, 100), /^Error: OG_BAD_VOLUME/);
  assert.throws(() => volumeRamp(0.5, 6, 0, 100), /^Error: OG_BAD_VOLUME/);
  assert.throws(() => volumeRamp(0.5, 6, 2000, 0), /^Error: OG_BAD_VOLUME/);
  assert.throws(() => volumeRamp(NaN, 6, 2000, 100), /^Error: OG_BAD_VOLUME/);
});

const H = 3600000;
test('og5_04_now_line_position', () => {
  assert.equal(nowLinePct(0, 2, H / 2), 25);
  assert.equal(nowLinePct(0, 2, 0), 0);
  assert.equal(nowLinePct(0, 2, 2 * H), 100);
});

test('og5_04_now_line_outside_window_is_null', () => {
  assert.equal(nowLinePct(H, 2, 0), null);
  assert.equal(nowLinePct(0, 2, 3 * H), null);
  assert.throws(() => nowLinePct(0, 9, 0), /^Error: OG_BAD_WINDOW/);
  assert.throws(() => nowLinePct('a', 2, 0), /^Error: OG_BAD_WINDOW/);
});

const env = (o) => ({ isAndroidApp: false, isFireTv: false, isWebOs: false, hasCastBridge: false, ...o });
test('og5_05_cast_only_on_android_phones_and_tv', () => {
  assert.deepEqual(castAvailability(env({ isAndroidApp: true, hasCastBridge: true })), { chromecast: true, reason: 'OK' });
  assert.equal(castAvailability(env({ isWebOs: true, hasCastBridge: true })).reason, 'TV_IS_THE_SCREEN');
  assert.equal(castAvailability(env({ isWebOs: true })).chromecast, false);
  assert.equal(castAvailability(env({ isAndroidApp: true, isFireTv: true, hasCastBridge: true })).chromecast, false);
  assert.equal(castAvailability(env({ isAndroidApp: true })).chromecast, false);
  assert.equal(castAvailability(env({})).chromecast, false);
});

test('og5_05_refuses_bad_env', () => {
  assert.throws(() => castAvailability(null), /^Error: OG_BAD_ENV/);
  assert.throws(() => castAvailability({ isAndroidApp: true }), /^Error: OG_BAD_ENV/);
  assert.throws(() => castAvailability(env({ isWebOs: 'yes' })), /^Error: OG_BAD_ENV/);
});

test('og5_05_casting_mutes_and_pauses_the_local_player', () => {
  assert.deepEqual(localAudioWhenCasting(true), { muted: true, paused: true });
  assert.deepEqual(localAudioWhenCasting(false), { muted: false, paused: false });
  assert.throws(() => localAudioWhenCasting('yes'), /^Error: OG_BAD_ENV/);
});
