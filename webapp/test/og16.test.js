import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  geoTag, routeFor, proxiedUrl, proxyHealthy, splitSections, usMark, badgeText, usAttributionText,
  usProxyPlan, nextUsFallback, saveUsSettings, loadUsSettings, defaultUsSettings, US_HEADING,
} from '../src/georoute.js';

const rec = (name, region, source = 'samsung', extra = {}) => ({
  source, sourceChannelId: `${name}-${region}`, name, number: 1, streamUrl: `https://example.com/${name.replace(/ /g, "-")}-${region}-${source}.m3u8`,
  region, groups: ['News'], quality: 'hd', drm: false, ...extra,
});
const chan = (key, ...sources) => ({ key, name: key, sources });
const on = { usAccess: true, proxyBase: 'https://203-0-113-5.sslip.io', proxyKey: 'made-up-key' };
const off = { usAccess: false, proxyBase: '', proxyKey: '' };

test('og16_01_tags_by_region', () => {
  console.log('Canary check: US = HEADING -> proxy');
  assert.equal(geoTag(chan('a', rec('a', 'CA'))), 'ca');
  assert.equal(geoTag(chan('b', rec('b', 'US'))), 'us');
  assert.equal(geoTag(rec('c', 'US')), 'us');
  assert.throws(() => geoTag(null), /^Error: OG_BAD_GEO/);
  assert.throws(() => geoTag(chan('d', rec('d', 'GB'))), /^Error: OG_BAD_GEO/);
  assert.throws(() => geoTag({ sources: [] }), /^Error: OG_BAD_GEO/);
});

test('og16_01_merged_ca_and_us_is_global', () => {
  assert.equal(geoTag(chan('m', rec('m', 'CA'), rec('m', 'US', 'roku'))), 'global');
});

test('og16_02_routing_table', () => {
  assert.deepEqual(routeFor('ca', off, 'CA').mode, 'direct');
  assert.deepEqual(routeFor('global', off, 'CA').mode, 'direct');
  assert.deepEqual(routeFor('us', off, 'CA'), { mode: 'hidden', reason: 'US_ACCESS_OFF' });
  assert.deepEqual(routeFor('us', on, 'CA').mode, 'proxy');
  assert.deepEqual(routeFor('ca', on, 'CA').mode, 'direct');
  assert.deepEqual(routeFor('global', on, 'CA').mode, 'direct');
  assert.equal(routeFor('us', off, 'US').mode, 'direct');
  assert.equal(routeFor('us', on, 'US').mode, 'direct');
});

test('og16_02_missing_proxy_hides_us', () => {
  assert.deepEqual(routeFor('us', { usAccess: true, proxyBase: '', proxyKey: 'k' }, 'CA'), { mode: 'hidden', reason: 'NO_PROXY' });
  assert.equal(routeFor('us', { usAccess: true, proxyBase: 'http://example.com', proxyKey: 'k' }, 'CA').reason, 'NO_PROXY');
  assert.equal(routeFor('us', { usAccess: true, proxyBase: 'https://example.com', proxyKey: '' }, 'CA').reason, 'NO_PROXY');
  assert.throws(() => routeFor('zz', on, 'CA'), /^Error: OG_BAD_GEO/);
  assert.throws(() => routeFor('us', null, 'CA'), /^Error: OG_BAD_SETTINGS/);
});

test('og16_03_builds_proxied_url', () => {
  assert.equal(
    proxiedUrl('https://example.com/a-b.m3u8?x=1&y=2', 'https://203-0-113-5.sslip.io/', 'made-up-key'),
    'https://203-0-113-5.sslip.io/hls?u=https%3A%2F%2Fexample.com%2Fa-b.m3u8%3Fx%3D1%26y%3D2&k=made-up-key',
  );
  assert.throws(() => proxiedUrl('ftp://example.com/a', 'https://example.com', 'k'), /^Error: OG_BAD_PROXY/);
  assert.throws(() => proxiedUrl('https://example.com/a', 'http://example.com', 'k'), /^Error: OG_BAD_PROXY/);
  assert.throws(() => proxiedUrl('https://example.com/a', 'https://example.com', ''), /^Error: OG_BAD_PROXY/);
});

test('og16_03_health_cached_and_offline_message', async () => {
  let calls = 0;
  let now = 1000;
  const cache = new Map();
  const good = async () => { calls += 1; return { ok: true, json: async () => ({ ok: true, version: '0.1.0' }) }; };
  const opts = { cache, nowMs: () => now };
  assert.deepEqual(await proxyHealthy(good, 'https://example.com', opts), { ok: true, message: '' });
  now += 59000;
  await proxyHealthy(good, 'https://example.com', opts);
  assert.equal(calls, 1);
  now += 2000;
  await proxyHealthy(good, 'https://example.com', opts);
  assert.equal(calls, 2);
  const down = async () => { throw new Error('network'); };
  const bad = await proxyHealthy(down, 'https://other.example.com', opts);
  assert.deepEqual(bad, { ok: false, message: 'US proxy is offline' });
  const notOk = async () => ({ ok: false });
  assert.equal((await proxyHealthy(notOk, 'https://third.example.com', opts)).ok, false);
  const hangs = () => new Promise(() => {});
  assert.equal((await proxyHealthy(hangs, 'https://slow.example.com', { cache, timeoutMs: 20 })).message, 'US proxy is offline');
  await assert.rejects(() => proxyHealthy(good, 'http://example.com'), /OG_BAD_PROXY/);
  await assert.rejects(() => proxyHealthy(null, 'https://example.com'), /OG_BAD_PROXY/);
});

test('og16_04_sections_split_by_geo', () => {
  const list = [chan('Example News 24', rec('Example News 24', 'CA')), chan('Example US One', rec('Example US One', 'US')),
    chan('Both', rec('Both', 'CA'), rec('Both', 'US', 'roku'))];
  const s = splitSections(list, on, 'CA');
  assert.deepEqual(s.ca.map((c) => c.key), ['Example News 24', 'Both']);
  assert.deepEqual(s.us.map((c) => c.key), ['Example US One']);
  assert.equal(s.usHeading, US_HEADING);
  assert.equal(s.usHeading, 'US channels');
  assert.equal(splitSections(list, on, 'CA', { category: 'sports' }).us.length, 0);
  assert.equal(usMark(list[1]), 'US');
  assert.equal(usMark(list[0]), '');
  assert.throws(() => splitSections('x', on, 'CA'), /^Error: OG_BAD_GEO/);
  assert.throws(() => splitSections(list, null, 'CA'), /^Error: OG_BAD_SETTINGS/);
});

test('og16_04_us_section_hidden_when_off', () => {
  const list = [chan('Example US One', rec('Example US One', 'US')), chan('Example News 24', rec('Example News 24', 'CA'))];
  const s = splitSections(list, off, 'CA');
  assert.equal(s.showUs, false);
  assert.equal(s.us.length, 0);
  assert.equal(s.ca.length, 1);
  assert.equal(splitSections(list, { usAccess: true, proxyBase: '', proxyKey: '' }, 'CA').us.length, 0);
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) };
  assert.deepEqual(loadUsSettings(storage), defaultUsSettings());
  assert.equal(defaultUsSettings().usAccess, false);
  saveUsSettings(storage, on);
  assert.deepEqual(loadUsSettings(storage), on);
  assert.throws(() => saveUsSettings(storage, { usAccess: true, proxyBase: 'http://example.com', proxyKey: 'k' }), /^Error: OG_BAD_SETTINGS/);
  assert.throws(() => saveUsSettings(storage, null), /^Error: OG_BAD_SETTINGS/);
});

test('og16_05_badge_and_attribution_text', () => {
  assert.equal(badgeText({ mode: 'proxy', reason: 'x' }), 'Proxy Active');
  assert.equal(badgeText({ mode: 'direct', reason: 'x' }), '');
  assert.equal(usAttributionText({ source: 'roku' }), 'Stream from The Roku Channel (US, via your proxy)');
  assert.throws(() => usAttributionText({ source: 'nope' }), /^Error: OG_BAD_SOURCE/);
  assert.throws(() => badgeText(null), /^Error: OG_BAD_GEO/);
});

test('og16_05_failover_stays_on_proxy', () => {
  const entry = chan('Example US One', rec('Example US One', 'US', 'samsung'), rec('Example US One', 'US', 'roku'), rec('Example US One', 'CA', 'lg'));
  const plan = usProxyPlan(entry, {}, () => true, on);
  assert.equal(plan.proxy, true);
  assert.equal(plan.fallbacks.length, 1);
  for (const p of [plan, ...plan.fallbacks]) assert.ok(p.url.startsWith('https://203-0-113-5.sslip.io/hls?u='));
  const next = nextUsFallback(plan, plan.url, {}, 5000);
  assert.equal(next.plan.proxy, true);
  assert.ok(next.plan.url.startsWith('https://203-0-113-5.sslip.io/hls?u='));
  assert.equal(next.plan.fallbacks.length, 0);
  assert.throws(() => nextUsFallback(next.plan, next.plan.url, next.health, 6000), /^Error: OG_ALL_SOURCES_FAILED/);
  assert.throws(() => usProxyPlan(entry, {}, () => true, off), /^Error: OG_NO_PROXY/);
  assert.throws(() => nextUsFallback({ url: 'x', fallbacks: [] }, 'x', {}, 1), /^Error: OG_BAD_PLAN/);
});
