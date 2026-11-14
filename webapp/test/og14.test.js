import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeTitle, mergeTitles, trendingNow, filterByGenre, GENRES, trendingRefreshDue, saveResume, titleAction,
} from '../src/vod.js';

const raw = (title, extra = {}) => ({
  title, year: 2020, type: 'movie', genres: ['Drama'], rating: 'PG', description: 'Short.', poster: 'https://example.com/p.jpg',
  runtimeMin: 100, rank: 1, url: 'https://example.com/v.m3u8', region: 'CA', ...extra,
});

test('og14_01_normalizes_feed_item', () => {
  console.log('Canary check: TREND = FRESH -> daily');
  const a = normalizeTitle(raw('The Example Movie!'), 'roku');
  assert.equal(a.content_type, 'movie');
  assert.equal(a.match_keys.normalized_title, 'example movie');
  assert.match(a.library_id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.equal(a.availability[0].access, 'stream');
  assert.equal(a.availability[0].region_code, 'CA');
  assert.equal(normalizeTitle(raw('X Show', { type: 'series', url: 'https://example.com/show' }), 'lg').availability[0].access, 'deep_link');
  assert.equal(normalizeTitle(raw('X Show', { type: 'series', url: 'myapp://show/1' }), 'lg').content_type, 'series');
});

test('og14_01_refuses_missing_url', () => {
  assert.throws(() => normalizeTitle(raw('A', { url: '' }), 'roku'), /^Error: OG_BAD_TITLE/);
  assert.throws(() => normalizeTitle({ url: 'https://example.com/a' }, 'roku'), /^Error: OG_BAD_TITLE/);
  assert.throws(() => normalizeTitle(raw('A'), 'nope'), /^Error: OG_BAD_TITLE/);
  assert.throws(() => normalizeTitle(null, 'roku'), /^Error: OG_BAD_TITLE/);
});

test('og14_02_merges_across_sources', () => {
  const a = normalizeTitle(raw('Example Movie', { poster: undefined, description: 'Short.' }), 'roku');
  const b = normalizeTitle(raw('The Example Movie', { description: 'A much longer description.', url: 'https://example.com/b' }), 'samsung');
  const before = JSON.stringify([a, b]);
  const m = mergeTitles([a, b]);
  assert.equal(m.length, 1);
  assert.equal(m[0].availability.length, 2);
  assert.equal(m[0].meta_data.description, 'A much longer description.');
  assert.equal(m[0].meta_data.poster_url, 'https://example.com/p.jpg');
  assert.equal(m[0].best_source_index, 0);
  assert.equal(JSON.stringify([a, b]), before);
  const t1 = normalizeTitle(raw('Alpha', { year: 2001, tmdbId: '77' }), 'roku');
  const t2 = normalizeTitle(raw('Alpha Renamed', { year: 2001, tmdbId: '77' }), 'lg');
  assert.equal(mergeTitles([t1, t2]).length, 1);
});

test('og14_02_keeps_different_years_apart', () => {
  const a = normalizeTitle(raw('Example Movie', { year: 1999 }), 'roku');
  const b = normalizeTitle(raw('Example Movie', { year: 2019 }), 'roku');
  assert.equal(mergeTitles([a, b]).length, 2);
  assert.throws(() => mergeTitles([{}]), /OG_BAD_TITLE/);
  assert.throws(() => mergeTitles('x'), /OG_BAD_TITLE/);
});

test('og14_03_ranks_and_rewards_many_sources', () => {
  const feeds = {
    roku: [normalizeTitle(raw('Solo Hit', { rank: 1, year: 2010 }), 'roku'), normalizeTitle(raw('Shared Show', { rank: 3 }), 'roku')],
    samsung: [normalizeTitle(raw('Shared Show', { rank: 4, url: 'https://example.com/s.m3u8' }), 'samsung'), normalizeTitle(raw('Low One', { rank: 9, year: 2011 }), 'samsung')],
  };
  const t = trendingNow(feeds, 50, 60);
  assert.deepEqual(t.map((i) => i.meta_data.title), ['Shared Show', 'Solo Hit', 'Low One']);
  assert.equal(trendingNow(feeds, 1, 60).length, 2);
  assert.equal(trendingNow(feeds, 50, 1).length, 1);
});

test('og14_03_drops_non_canada', () => {
  const feeds = { roku: [normalizeTitle(raw('US Only', { region: 'US' }), 'roku'), normalizeTitle(raw('Canada Ok'), 'roku')] };
  assert.deepEqual(trendingNow(feeds).map((i) => i.meta_data.title), ['Canada Ok']);
  assert.throws(() => trendingNow(null), /OG_BAD_TITLE/);
  assert.throws(() => trendingNow({ roku: 'x' }), /OG_BAD_TITLE/);
});

test('og14_04_filters_by_genre', () => {
  assert.deepEqual([...GENRES], ['Action', 'Drama', 'Comedy', 'Horror', 'Documentary', 'Family', 'Sci-Fi', 'Thriller']);
  const items = [
    normalizeTitle(raw('Space Thing', { genres: ['Science Fiction'] }), 'roku'),
    normalizeTitle(raw('Funny One', { genres: ['COMEDY'], year: 2001 }), 'roku'),
  ];
  assert.deepEqual(filterByGenre(items, 'Sci-Fi').map((i) => i.meta_data.title), ['Space Thing']);
  assert.deepEqual(filterByGenre(items, 'comedy').map((i) => i.meta_data.title), ['Funny One']);
  assert.equal(filterByGenre(items, 'All').length, 2);
  assert.throws(() => filterByGenre(items, 'Western'), /OG_BAD_GENRE/);
});

test('og14_04_parental_controls_apply', () => {
  const items = [
    normalizeTitle(raw('Kid Show', { rating: 'TV-G' }), 'roku'),
    normalizeTitle(raw('Late Movie', { rating: 'TV-MA', year: 2001 }), 'roku'),
    normalizeTitle(raw('No Rating', { rating: undefined, year: 2002 }), 'roku'),
  ];
  const out = filterByGenre(items, 'All', { enabled: true, maxLevel: 1, blockUnrated: true });
  assert.deepEqual(out.map((i) => i.locked), [false, true, true]);
  assert.equal(out[1].meta_data.title, 'Locked');
  assert.equal(titleAction(out[1]), null);
  assert.equal(items[1].meta_data.title, 'Late Movie');
  assert.equal(filterByGenre(items, 'All', { enabled: false }).every((i) => i.locked === false), true);
});

test('og14_05_refresh_due_after_a_day', () => {
  const t = 1_000_000_000;
  assert.equal(trendingRefreshDue(t, t + 23 * 3600 * 1000), false);
  assert.equal(trendingRefreshDue(t, t + 25 * 3600 * 1000), true);
  assert.equal(trendingRefreshDue(null, t), true);
  assert.throws(() => trendingRefreshDue(t, 'x'), /OG_BAD_TIME/);
  assert.deepEqual(titleAction(normalizeTitle(raw('A'), 'roku')), { type: 'play', url: 'https://example.com/v.m3u8', attribution: 'Stream from The Roku Channel' });
  assert.equal(titleAction(normalizeTitle(raw('A', { url: 'https://example.com/page' }), 'lg')).type, 'open_link');
});

test('og14_05_resume_position_saved', () => {
  const item = normalizeTitle(raw('A'), 'roku');
  const r = saveResume(item, 3000.7, Date.UTC(2026, 10, 14), 'tv');
  assert.equal(r.sync_state.position_seconds, 3000);
  assert.equal(r.sync_state.progress_percentage, 50);
  assert.equal(r.sync_state.last_device, 'tv');
  assert.equal(r.sync_state.last_watched_timestamp, '2026-11-14T00:00:00.000Z');
  assert.equal(item.sync_state, undefined);
  assert.throws(() => saveResume(item, -1, 1), /OG_BAD_RESUME/);
  assert.throws(() => saveResume(item, 5, 1, 'fridge'), /OG_BAD_RESUME/);
  assert.throws(() => saveResume(null, 5, 1), /OG_BAD_RESUME/);
});
