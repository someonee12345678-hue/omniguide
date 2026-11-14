import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  keyToAction, moveFocus, screenReducer, gridLayout, virtualWindow,
} from '../src/navigation.js';
import { validateSourceChannel } from '../src/channels.js';
import { DEMO_CHANNELS } from '../src/main.js';

test('og4_01_maps_lg_and_browser_keys', () => {
  console.log('Canary check: REMOTE = ARROW -> focus');
  const codes = { 38: 'up', 37: 'left', 40: 'down', 39: 'right', 13: 'ok', 461: 'back', 8: 'back', 27: 'back', 415: 'play', 19: 'pause', 179: 'playpause' };
  for (const [c, a] of Object.entries(codes)) assert.equal(keyToAction(Number(c)), a);
  const names = { ArrowUp: 'up', Enter: 'ok', Escape: 'back', Backspace: 'back', MediaPlayPause: 'playpause' };
  for (const [k, a] of Object.entries(names)) assert.equal(keyToAction(0, k), a);
});

test('og4_01_unknown_keys_give_null', () => {
  assert.equal(keyToAction(65, 'a'), null);
  assert.equal(keyToAction(undefined, undefined), null);
  assert.equal(keyToAction(0, 'constructor'), null);
});

const G = { rows: 3, cols: 4, count: 10 }; // last row has 2 items (8, 9)

test('og4_02_moves_and_stops_at_edges', () => {
  assert.equal(moveFocus(G, 5, 'right'), 6);
  assert.equal(moveFocus(G, 5, 'left'), 4);
  assert.equal(moveFocus(G, 5, 'up'), 1);
  assert.equal(moveFocus(G, 5, 'down'), 9);
  assert.equal(moveFocus(G, 6, 'down'), 9); // short last row -> its last item
  assert.equal(moveFocus(G, 0, 'left'), 0);
  assert.equal(moveFocus(G, 3, 'right'), 3);
  assert.equal(moveFocus(G, 1, 'up'), 1);
  assert.equal(moveFocus(G, 9, 'right'), 9);
  assert.equal(moveFocus(G, 9, 'down'), 9);
});

test('og4_02_refuses_out_of_range', () => {
  assert.throws(() => moveFocus(G, 10, 'left'), /^Error: OG_BAD_FOCUS/);
  assert.throws(() => moveFocus(G, -1, 'left'), /^Error: OG_BAD_FOCUS/);
  assert.throws(() => moveFocus({ rows: 1, cols: 2, count: 10 }, 0, 'left'), /^Error: OG_BAD_FOCUS/);
  assert.throws(() => moveFocus(null, 0, 'left'), /^Error: OG_BAD_FOCUS/);
});

test('og4_03_opens_player_and_returns', () => {
  const s0 = Object.freeze({ screen: 'grid', focus: 3, count: 5 });
  const s1 = screenReducer(s0, 'ok');
  assert.equal(s1.screen, 'player');
  assert.equal(s1.channelIndex, 3);
  assert.equal(screenReducer(s1, 'right').channelIndex, 4);
  assert.equal(screenReducer({ ...s1, channelIndex: 4 }, 'right').channelIndex, 0);
  assert.equal(screenReducer({ ...s1, channelIndex: 0 }, 'left').channelIndex, 4);
  const s2 = screenReducer(s1, 'back');
  assert.equal(s2.screen, 'grid');
  assert.equal(s2.focus, 3);
  assert.deepEqual(s0, { screen: 'grid', focus: 3, count: 5 });
});

test('og4_03_back_on_grid_requests_exit', () => {
  const s0 = { screen: 'grid', focus: 0, count: 2 };
  assert.deepEqual(screenReducer(s0, 'back'), { ...s0, exitRequested: true });
  assert.throws(() => screenReducer({ screen: 'nope', focus: 0, count: 2 }, 'ok'), /^Error: OG_BAD_STATE/);
  assert.throws(() => screenReducer(null, 'ok'), /^Error: OG_BAD_STATE/);
});

test('og4_04_tv_and_phone_layouts', () => {
  const tv = gridLayout(1920, 1080);
  assert.equal(tv.gap, 24);
  assert.ok(tv.cardWidth >= 270 && tv.cardWidth <= 330);
  assert.equal(tv.cardHeight, Math.round((tv.cardWidth * 9) / 16));
  const phone = gridLayout(390, 800);
  assert.equal(phone.cols, 2);
  assert.equal(phone.gap, 16);
  assert.equal(gridLayout(700, 900).cols, 3);
  assert.equal(gridLayout(1000, 900).cols, 4);
  assert.ok(tv.cols * tv.cardWidth + (tv.cols + 1) * tv.gap <= 1920);
});

test('og4_04_refuses_tiny_viewport', () => {
  assert.throws(() => gridLayout(199, 800), /^Error: OG_BAD_VIEWPORT/);
  assert.throws(() => gridLayout(800, 199), /^Error: OG_BAD_VIEWPORT/);
  assert.throws(() => gridLayout(NaN, 800), /^Error: OG_BAD_VIEWPORT/);
});

test('og4_05_demo_channels_are_valid', () => {
  assert.ok(DEMO_CHANNELS.length >= 12);
  for (const c of DEMO_CHANNELS) assert.doesNotThrow(() => validateSourceChannel(c));
  assert.ok(DEMO_CHANNELS.every((c) => c.streamUrl.startsWith('https://example.com/')));
});

test('og4_05_layout_used_for_demo_viewport', () => {
  const l = gridLayout(1920, 1080);
  const rows = Math.ceil(DEMO_CHANNELS.length / l.cols);
  assert.ok(l.cols >= 4);
  for (let i = 0; i < DEMO_CHANNELS.length; i += 1) {
    assert.ok(moveFocus({ rows, cols: l.cols, count: DEMO_CHANNELS.length }, i, 'down') < DEMO_CHANNELS.length);
  }
});

test('og4_06_window_never_exceeds_20_for_500_items', () => {
  for (let f = 0; f < 500; f += 1) {
    const w = virtualWindow(500, f);
    assert.ok(w.end - w.start <= 20);
    assert.ok(w.start <= f && f < w.end);
    assert.ok(f - w.start >= Math.min(5, f));
    assert.ok(w.end - 1 - f >= Math.min(5, 499 - f));
  }
  assert.throws(() => virtualWindow(500, 500), /^Error: OG_BAD_WINDOW/);
  assert.throws(() => virtualWindow(-1, 0), /^Error: OG_BAD_WINDOW/);
  assert.throws(() => virtualWindow(10, 1, 0), /^Error: OG_BAD_WINDOW/);
});

test('og4_06_window_clips_at_edges', () => {
  assert.deepEqual(virtualWindow(500, 0), { start: 0, end: 20 });
  assert.deepEqual(virtualWindow(500, 499), { start: 480, end: 500 });
  assert.deepEqual(virtualWindow(7, 3), { start: 0, end: 7 });
  assert.deepEqual(virtualWindow(0, 0), { start: 0, end: 0 });
});
