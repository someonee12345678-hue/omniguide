import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRating, isAllowed, hashPin, checkPin, changePin, pinAttemptReducer, filterChannelsForDisplay, loadSettings, saveSettings,
} from '../src/parental.js';

test('og9_01_normalizes_us_and_canadian', () => {
  console.log('Canary check: PIN = LOCK -> safe');
  const lv = (t) => normalizeRating(t).level;
  for (const [t, l] of [['TV-Y', 0], ['TV-G', 0], ['G', 0], ['TV-Y7', 1], ['TV-PG', 1], ['PG', 1], ['PG-13', 2], ['TV-14', 2], ['TV-MA', 3], ['R', 3], ['NC-17', 4], ['C', 0], ['C8', 1], ['14+', 2], ['18+', 3]]) assert.equal(lv(t), l, t);
  assert.equal(normalizeRating('TV_14').code, 'TV-14');
  assert.equal(normalizeRating('tv-14').level, 2);
  assert.deepEqual(normalizeRating('14+'), { system: 'CA', code: '14+', level: 2 });
});

test('og9_01_unknown_is_unrated', () => {
  for (const t of ['', 'XYZ', undefined, null, 42]) assert.deepEqual(normalizeRating(t), { system: null, code: 'UNRATED', level: null });
});

const on = { enabled: true, maxLevel: 1, blockUnrated: true, unlockedUntilMs: 0, nowMs: 1000 };

test('og9_02_allows_and_blocks_by_level', () => {
  assert.equal(isAllowed({ rating: 'TV-PG' }, on).allowed, true);
  assert.equal(isAllowed({ rating: 'TV-14' }, on).allowed, false);
  assert.equal(isAllowed({ rating: 'TV-MA' }, { ...on, enabled: false }).allowed, true);
});

test('og9_02_unrated_and_unlock_window', () => {
  assert.equal(isAllowed({}, on).allowed, false);
  assert.equal(isAllowed({}, { ...on, blockUnrated: false }).allowed, true);
  assert.equal(isAllowed({ rating: 'TV-MA' }, { ...on, unlockedUntilMs: 2000 }).allowed, true);
  assert.equal(isAllowed({ rating: 'TV-MA' }, { ...on, unlockedUntilMs: 1000 }).allowed, false);
});

test('og9_03_hash_and_check', async () => {
  const stored = await hashPin('4821');
  assert.equal(stored.iterations, 100000);
  assert.match(stored.saltHex, /^[0-9a-f]{32}$/);
  assert.match(stored.hashHex, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(stored).includes('4821'), false);
  assert.equal(await checkPin('4821', stored), true);
  assert.equal(await checkPin('4822', stored), false);
  assert.deepEqual(await hashPin('4821', stored.saltHex), stored);
  const changed = await changePin('4821', '99887766', stored);
  assert.equal(await checkPin('99887766', changed), true);
  await assert.rejects(() => changePin('0000', '1234', stored), /^Error: OG_WRONG_PIN/);
});

test('og9_03_refuses_bad_pin', async () => {
  for (const p of ['123', '123456789', 'abcd', '', 1234, undefined]) await assert.rejects(() => hashPin(p), /^Error: OG_BAD_PIN/);
  await assert.rejects(() => checkPin('1234', null), /^Error: OG_BAD_PIN/);
});

test('og9_04_locks_after_five_failures', () => {
  let s;
  for (let i = 0; i < 4; i += 1) { s = pinAttemptReducer(s, { ok: false, nowMs: 1000 + i }); assert.equal(s.lockedUntilMs, 0); }
  s = pinAttemptReducer(s, { ok: false, nowMs: 2000 });
  assert.equal(s.lockedUntilMs, 2000 + 300000);
  const refused = pinAttemptReducer(s, { ok: true, nowMs: 3000 });
  assert.equal(refused.refused, true);
  assert.equal(refused.unlockedUntilMs, 0);
  assert.equal(pinAttemptReducer(s, { ok: true, nowMs: 302000 }).refused, false);
});

test('og9_04_success_resets_and_unlocks', () => {
  let s = pinAttemptReducer(undefined, { ok: false, nowMs: 1 });
  s = pinAttemptReducer(s, { ok: false, nowMs: 2 });
  assert.equal(s.failures, 2);
  const before = JSON.stringify(s);
  s = pinAttemptReducer(s, { ok: true, nowMs: 10 });
  assert.equal(s.failures, 0);
  assert.equal(s.unlockedUntilMs, 10 + 4 * 3600000);
  assert.notEqual(before, JSON.stringify(s));
  assert.throws(() => pinAttemptReducer(s, { ok: 'yes', nowMs: 1 }), /^Error: OG_BAD_ATTEMPT/);
});

const chans = [
  { name: 'Example Kids Zone', nowTitle: 'Story Time', rating: 'TV-Y' },
  { name: 'Example Late Movie', nowTitle: 'Night Feature', rating: 'TV-MA', logoUrl: 'https://example.com/l.png' },
  { name: 'Example Mystery', nowTitle: 'Unknown Show' },
];

test('og9_05_blocked_channels_are_badged_not_removed', () => {
  const out = filterChannelsForDisplay(chans, on);
  assert.equal(out.length, 3);
  assert.deepEqual(out.map((c) => c.locked), [false, true, true]);
  assert.equal(filterChannelsForDisplay(chans, { ...on, enabled: false }).every((c) => !c.locked), true);
  assert.throws(() => filterChannelsForDisplay('x', on), /^Error: OG_BAD_CHANNELS/);
});

test('og9_05_titles_hidden_when_blocked', () => {
  const out = filterChannelsForDisplay(chans, on);
  assert.equal(out[1].name, 'Locked');
  assert.equal(out[1].nowTitle, '');
  assert.equal(out[0].name, 'Example Kids Zone');
  assert.equal(chans[1].name, 'Example Late Movie');
  const mem = {}; const storage = { getItem: (k) => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; } };
  saveSettings(storage, { enabled: true, maxLevel: 2 });
  assert.ok('og:parental' in mem);
  assert.equal(loadSettings(storage).maxLevel, 2);
  mem['og:parental'] = '{bad';
  assert.equal(loadSettings(storage).enabled, false);
});
