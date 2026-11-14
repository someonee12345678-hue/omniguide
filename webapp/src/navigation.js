// Remote control and screen navigation (Batch OG-4, with OG-4-06 from the OmniGuide addendum).
// Pure logic: no DOM, no network, no globals. Nothing here changes its input.

function fail(code, detail) {
  return new Error(detail === undefined ? code : `${code}: ${detail}`);
}

const KEY_CODES = Object.freeze({
  38: 'up', 40: 'down', 37: 'left', 39: 'right', 13: 'ok',
  461: 'back', 8: 'back', 27: 'back', 415: 'play', 19: 'pause', 179: 'playpause',
});
const KEY_NAMES = Object.freeze({
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Enter: 'ok', Escape: 'back', Backspace: 'back', MediaPlayPause: 'playpause',
});

// OG-4-01
export function keyToAction(keyCode, key) {
  if (Object.prototype.hasOwnProperty.call(KEY_CODES, keyCode)) return KEY_CODES[keyCode];
  if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(KEY_NAMES, key)) return KEY_NAMES[key];
  return null;
}

// OG-4-02
export function moveFocus(grid, focus, action) {
  if (grid === null || typeof grid !== 'object') throw fail('OG_BAD_FOCUS', 'grid');
  const { rows, cols, count } = grid;
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || !Number.isInteger(count)
    || rows < 1 || cols < 1 || count < 1 || rows * cols < count || (rows - 1) * cols >= count) {
    throw fail('OG_BAD_FOCUS', 'grid');
  }
  if (!Number.isInteger(focus) || focus < 0 || focus >= count) throw fail('OG_BAD_FOCUS', 'focus');
  const col = focus % cols;
  const row = Math.floor(focus / cols);
  switch (action) {
    case 'left': return col > 0 ? focus - 1 : focus;
    case 'right': return col < cols - 1 && focus + 1 < count ? focus + 1 : focus;
    case 'up': return row > 0 ? focus - cols : focus;
    case 'down':
      if (focus + cols < count) return focus + cols;
      return row < rows - 1 ? count - 1 : focus; // short last row: land on its last item
    default: return focus;
  }
}

const SCREENS = Object.freeze(['grid', 'guide', 'player']);

// OG-4-03. State: {screen, focus, count, channelIndex?, exitRequested?}
export function screenReducer(state, action) {
  if (state === null || typeof state !== 'object' || !SCREENS.includes(state.screen)
    || !Number.isInteger(state.focus) || !Number.isInteger(state.count) || state.count < 1
    || state.focus < 0 || state.focus >= state.count) {
    throw fail('OG_BAD_STATE');
  }
  if (state.screen === 'grid') {
    if (action === 'ok') return { ...state, screen: 'player', channelIndex: state.focus, exitRequested: false };
    if (action === 'back') return { ...state, exitRequested: true };
  } else if (state.screen === 'player') {
    const at = Number.isInteger(state.channelIndex) ? state.channelIndex : state.focus;
    if (action === 'back') return { ...state, screen: 'grid', exitRequested: false };
    if (action === 'left') return { ...state, channelIndex: (at - 1 + state.count) % state.count };
    if (action === 'right') return { ...state, channelIndex: (at + 1) % state.count };
  }
  return { ...state };
}

// OG-4-04
export function gridLayout(viewportWidth, viewportHeight) {
  if (!Number.isFinite(viewportWidth) || !Number.isFinite(viewportHeight)
    || viewportWidth < 200 || viewportHeight < 200) {
    throw fail('OG_BAD_VIEWPORT', `${viewportWidth}x${viewportHeight}`);
  }
  const tv = viewportWidth >= 1280;
  const gap = tv ? 24 : 16;
  let cols;
  if (tv) cols = Math.max(1, Math.round((viewportWidth - gap) / (300 + gap)));
  else if (viewportWidth < 600) cols = 2;
  else cols = viewportWidth < 900 ? 3 : 4;
  const cardWidth = Math.floor((viewportWidth - gap * (cols + 1)) / cols);
  const cardHeight = Math.round((cardWidth * 9) / 16);
  return { cols, cardWidth, cardHeight, gap };
}

// OG-4-06 (end is exclusive)
export function virtualWindow(count, focus, maxNodes = 20, buffer = 5) {
  if (!Number.isInteger(count) || count < 0 || !Number.isInteger(maxNodes) || maxNodes < 1
    || !Number.isInteger(buffer) || buffer < 0) {
    throw fail('OG_BAD_WINDOW', 'numbers');
  }
  if (count === 0) return { start: 0, end: 0 };
  if (!Number.isInteger(focus) || focus < 0 || focus >= count) throw fail('OG_BAD_WINDOW', 'focus');
  const size = Math.min(count, maxNodes);
  const room = Math.min(buffer, Math.floor((size - 1) / 2));
  let start = focus - Math.floor((size - 1) / 2);
  start = Math.max(0, Math.min(start, count - size));
  if (focus - start < room) start = Math.max(0, focus - room);
  if (start + size - 1 - focus < room) start = Math.min(count - size, focus + room - size + 1);
  return { start, end: start + size };
}
