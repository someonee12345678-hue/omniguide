import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLedgerStore, saveSnapshot, snapshotFrom, recover, favourites, snapshotDue } from '../src/state.js';
import { startupSteps, start, DEMO_CHANNELS } from '../src/main.js';
import { verifyChain } from '../src/ledger.js';

function memStorage(seed = {}) {
  const m = new Map(Object.entries(seed));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); } };
}
const T0 = 1_760_000_000_000;
const goodState = { favourites: ['epg:example_news_24'], lastChannelKey: 'epg:example_news_24', lastScreen: 'player', volume: 40 };

test('og6_01_appends_a_valid_chain', async () => {
  console.log('Canary check: RESTORE = CHECKPOINT -> replay');
  const store = createLedgerStore(memStorage(), 'app');
  await store.append({ kind: 'app_start', summary: 'App started', nowMs: T0 });
  await store.append({ kind: 'stream_event', summary: 'Tuned', nowMs: T0 + 1000 });
  assert.equal(store.all().length, 2);
  assert.equal((await store.verify()).ok, true);
});

test('og6_01_refuses_bad_storage', () => {
  assert.throws(() => createLedgerStore({}, 'app'), /^Error: OG_BAD_STORAGE/);
  assert.throws(() => createLedgerStore(null, 'app'), /^Error: OG_BAD_STORAGE/);
});

test('og6_02_takes_and_reads_snapshot', async () => {
  const store = createLedgerStore(memStorage(), 'app');
  assert.equal(await snapshotFrom(store.all()), null);
  await saveSnapshot(store, goodState, T0);
  await saveSnapshot(store, { ...goodState, volume: 60 }, T0 + 1000);
  assert.deepEqual(await snapshotFrom(store.all()), { ...goodState, volume: 60 });
  assert.equal(snapshotDue(store.all()), false);
});

test('og6_02_refuses_fractional_volume', async () => {
  const store = createLedgerStore(memStorage(), 'app');
  await assert.rejects(() => saveSnapshot(store, { ...goodState, volume: 40.5 }, T0), /^Error: OG_LEDGER_FRACTION/);
  assert.equal(store.all().length, 0);
});

test('og6_03_restores_from_local_snapshot', async () => {
  const store = createLedgerStore(memStorage(), 'app');
  await saveSnapshot(store, goodState, T0);
  const r = await recover(store, async () => { throw new Error('remote must not be called'); }, T0 + 5000);
  assert.equal(r.restoredFrom, 'local');
  assert.deepEqual(r.state, goodState);
  assert.equal(r.quarantined, 0);
  const all = store.all();
  assert.equal(all[all.length - 1].kind, 'recovery');
  assert.equal((await verifyChain(all)).ok, true);
});

test('og6_03_quarantines_after_break_and_uses_remote', async () => {
  const storage = memStorage();
  const store = createLedgerStore(storage, 'app');
  await store.append({ kind: 'app_start', summary: 'App started', nowMs: T0 });
  await store.append({ kind: 'stream_event', summary: 'Tuned', nowMs: T0 + 1000 });
  await store.append({ kind: 'stream_event', summary: 'Tuned again', nowMs: T0 + 2000 });
  const tampered = store.all();
  tampered[1].rag.summary = 'Changed by someone';
  store.replaceAll(tampered);
  // a remote day with a verified snapshot
  const remote = createLedgerStore(memStorage(), 'app');
  await saveSnapshot(remote, goodState, T0 - 86_400_000);
  const days = [[{ not: 'an entry' }], remote.all()];
  const r = await recover(store, async () => days, T0 + 9000);
  assert.equal(r.restoredFrom, 'remote');
  assert.deepEqual(r.state, goodState);
  assert.equal(r.quarantined, 2);
  assert.equal(JSON.parse(storage.getItem('og:quarantine')).length, 2);
  assert.equal((await verifyChain(store.all())).ok, true);
  assert.equal(store.all()[store.all().length - 1].payload.restoredFrom, 'remote');
  // nothing anywhere -> empty defaults
  const bad = memStorage({ 'og:ledger': JSON.stringify([{ kind: 'app_start' }]) });
  const e = await recover(createLedgerStore(bad, 'app'), async () => [], T0);
  assert.equal(e.restoredFrom, 'empty');
  assert.deepEqual(e.state.favourites, []);
});

test('og6_04_adds_and_removes', () => {
  const s0 = { ...goodState, favourites: [] };
  const s1 = favourites(s0, 'epg:a', 'add');
  const s2 = favourites(s1, 'epg:a', 'add');
  assert.deepEqual(s2.favourites, ['epg:a']);
  assert.deepEqual(s0.favourites, []);
  assert.deepEqual(favourites(s2, 'epg:a', 'remove').favourites, []);
});

test('og6_04_refuses_over_limit', () => {
  const full = { ...goodState, favourites: Array.from({ length: 200 }, (_, i) => `epg:c${i}`) };
  assert.throws(() => favourites(full, 'epg:extra', 'add'), /^Error: OG_TOO_MANY_FAVOURITES/);
  assert.equal(favourites(full, 'epg:c1', 'add').favourites.length, 200);
  assert.throws(() => favourites(goodState, 'epg:a', 'toggle'), /^Error: OG_BAD_ACTION/);
});

test('og6_05_startup_order', () => {
  assert.deepEqual(startupSteps(), ['recover', 'load_sources', 'dedupe', 'region_filter', 'show_grid', 'app_start']);
});

test('og6_05_recovery_runs_before_ui', async () => {
  const storage = memStorage();
  const seen = [];
  const store = createLedgerStore(storage, 'app');
  await saveSnapshot(store, { ...goodState, lastChannelKey: 'epg:none' }, T0);
  const realSet = storage.setItem;
  storage.setItem = (k, v) => { seen.push(`write:${JSON.parse(v).slice(-1)[0].kind}`); realSet(k, v); };
  const r = await start({ storage, nowMs: T0 + 1000, render: () => seen.push('render') });
  assert.deepEqual(seen, ['write:recovery', 'render', 'write:app_start']);
  assert.equal(r.shown, DEMO_CHANNELS.length);
  const bad = await start({ storage, nowMs: T0 + 2000, sources: DEMO_CHANNELS, region: 'US', render: () => {} });
  assert.equal(bad.shown, 0);
});
