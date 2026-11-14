import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeResume, syncResume, resumeOffer, MAX_ITEMS } from '../src/resume_sync.js';
import { bannerText, dismissOffer, isDismissed, offerToShow } from '../src/resume_view.js';

const NOW = 1_760_000_000_000;
const H = 3600 * 1000;
const D = 24 * H;
const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); } };
};
const item = (over = {}) => ({ key: 'show-1', kind: 'title', positionS: 600, watchedAtMs: NOW - H, device: 'phone', label: 'Example Show', ...over });
const jsonRes = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test('og17 canary', () => {
  console.log('Canary check: RESUME = PHONE -> TV');
});

test('og17_02_newest_wins', () => {
  const local = [item({ positionS: 100, watchedAtMs: NOW - 2 * H, device: 'tv' }), item({ key: 'only-local', watchedAtMs: NOW - 5 * H })];
  const remote = [item({ positionS: 900, watchedAtMs: NOW - H, device: 'phone' }), item({ key: 'only-remote', watchedAtMs: NOW - 3 * H })];
  const out = mergeResume(local, remote, NOW);
  assert.equal(out.length, 3);
  assert.equal(out[0].key, 'show-1');
  assert.equal(out[0].positionS, 900);
  assert.deepEqual(out.map((i) => i.key), ['show-1', 'only-remote', 'only-local']);
  assert.throws(() => mergeResume('nope', []), /^Error: OG_RESUME_BAD_ARGUMENT/);
  assert.throws(() => mergeResume([{ label: 'no key' }], []), /^Error: OG_RESUME_BAD_ARGUMENT/);
});

test('og17_02_drops_old_and_caps', () => {
  const old = item({ key: 'old', watchedAtMs: NOW - 31 * D });
  const edge = item({ key: 'edge', watchedAtMs: NOW - 30 * D });
  const many = Array.from({ length: 60 }, (_, i) => item({ key: `k${i}`, watchedAtMs: NOW - i * 1000 }));
  const out = mergeResume([old, edge], many, NOW);
  assert.equal(out.length, MAX_ITEMS);
  assert.ok(!out.some((i) => i.key === 'old'));
  assert.equal(out[0].key, 'k0');
  assert.ok(!out.some((i) => i.key === 'k59'));
  assert.deepEqual(mergeResume([old, edge], [], NOW).map((i) => i.key), ['edge']);
});

function fakeProxy(initial = []) {
  const calls = [];
  let stored = { items: initial };
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body });
    if (!url.startsWith('https://proxy.example.com/sync?k=')) return jsonRes({}, 404);
    if (init.method === 'PUT') { stored = JSON.parse(init.body); return jsonRes({ ok: true }); }
    return jsonRes(stored);
  };
  return { fetchFn, calls, get stored() { return stored; } };
}
const settings = { proxyBase: 'https://proxy.example.com', proxyKey: 'example-key' };

test('og17_03_syncs_and_merges', async () => {
  const proxy = fakeProxy([item({ key: 'remote-1', device: 'tv', watchedAtMs: NOW - H })]);
  let saved = null;
  const logs = [];
  const store = { load: () => [item({ key: 'local-1', watchedAtMs: NOW - 2 * H })], save: (v) => { saved = v; }, log: (k, p) => logs.push([k, p]), nowMs: () => NOW };
  const res = await syncResume(proxy.fetchFn, settings, store);
  assert.equal(res.ok, true);
  assert.deepEqual(res.items.map((i) => i.key), ['remote-1', 'local-1']);
  assert.deepEqual(saved, res.items);
  assert.deepEqual(proxy.stored.items, res.items);
  assert.deepEqual(proxy.calls.map((c) => c.method), ['GET', 'PUT']);
  assert.ok(!JSON.stringify(logs).includes('example-key'));
});

test('og17_03_offline_keeps_local', async () => {
  const local = [item()];
  let saved = null;
  const logs = [];
  const store = { load: () => local, save: (v) => { saved = v; }, log: (k, p) => logs.push([k, p]), nowMs: () => NOW };
  const down = async () => { throw new TypeError('offline'); };
  const res = await syncResume(down, settings, store);
  assert.deepEqual(res, { ok: false, items: local });
  assert.equal(saved, null);
  assert.deepEqual(logs, [['resume_sync', { ok: false }]]);
  const bad = await syncResume(async () => jsonRes({}, 403), settings, store);
  assert.equal(bad.ok, false);
  const none = await syncResume(down, { proxyBase: '', proxyKey: '' }, store);
  assert.deepEqual(none, { ok: false, items: local });
  await assert.rejects(() => syncResume(null, settings, store), /^Error: OG_RESUME_BAD_ARGUMENT/);
});

test('og17_04_offers_recent_other_device_item', () => {
  const items = [
    item({ key: 'here', device: 'tv', watchedAtMs: NOW - 60_000 }),
    item({ key: 'short', positionS: 60, watchedAtMs: NOW - 2 * 60_000 }),
    item({ key: 'done', positionS: 960, durationS: 1000, watchedAtMs: NOW - 3 * 60_000 }),
    item({ key: 'good-old', positionS: 300, watchedAtMs: NOW - 2 * H }),
    item({ key: 'good-new', positionS: 300, watchedAtMs: NOW - H }),
  ];
  assert.equal(resumeOffer(items, NOW, 'tv').key, 'good-new');
  const live = item({ key: 'chan-1', kind: 'channel', positionS: 0, label: 'Example News 24', watchedAtMs: NOW - 60_000 });
  assert.equal(resumeOffer([live, ...items], NOW, 'tv').key, 'chan-1');
  assert.equal(resumeOffer(items, NOW, 'phone').key, 'here');
  assert.throws(() => resumeOffer(null, NOW, 'tv'), /^Error: OG_RESUME_BAD_ARGUMENT/);
  assert.deepEqual(items[3], item({ key: 'good-old', positionS: 300, watchedAtMs: NOW - 2 * H }));
});

test('og17_04_nothing_older_than_24h', () => {
  assert.equal(resumeOffer([item({ watchedAtMs: NOW - 25 * H })], NOW, 'tv'), null);
  assert.equal(resumeOffer([item({ watchedAtMs: NOW - 24 * H })], NOW, 'tv').key, 'show-1');
  assert.equal(resumeOffer([], NOW, 'tv'), null);
  assert.throws(() => resumeOffer([], 'later', 'tv'), /^Error: OG_RESUME_BAD_ARGUMENT/);
});

test('og17_05_banner_text', () => {
  assert.equal(bannerText(item({ label: 'Example Show' }), '7:42 PM'), 'Resume Example Show — watched on your phone at 7:42 PM');
  assert.equal(bannerText(item({ kind: 'channel', label: 'Example News 24', device: 'tv' }), '8:05 AM'), 'Back to Example News 24 — watched on your TV at 8:05 AM');
  assert.throws(() => bannerText(null), /^Error: OG_RESUME_BAD_ARGUMENT/);
});

test('og17_05_dismissed_not_shown_again', () => {
  const storage = memStorage();
  const offer = item();
  assert.equal(offerToShow(offer, storage), offer);
  dismissOffer(storage, offer);
  assert.equal(isDismissed(storage, offer), true);
  assert.equal(offerToShow(offer, storage), null);
  assert.equal(offerToShow(item({ watchedAtMs: NOW + H }), storage).key, 'show-1');
  assert.equal(offerToShow(null, storage), null);
  storage.setItem('og:resume-dismissed', 'not json');
  assert.equal(isDismissed(storage, offer), false);
});
