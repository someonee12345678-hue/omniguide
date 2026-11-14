// The channel grid on screen (Batch OG-4-05). DOM code: thin and not unit-tested.
// Only the window from virtualWindow is ever in the page (never more than 20 cards).

import { keyToAction, moveFocus, gridLayout, virtualWindow } from './navigation.js';

export function renderGrid(container, channels, focus, onAction) {
  const view = container.ownerDocument.defaultView;
  const doc = container.ownerDocument;
  let current = Number.isInteger(focus) && focus >= 0 && focus < channels.length ? focus : 0;
  let layout = gridLayout(Math.max(200, container.clientWidth || view.innerWidth), Math.max(200, view.innerHeight));
  const nodes = new Map(); // channel index -> card element
  const spare = []; // cards that left the window, reused for new ones

  container.textContent = '';
  container.tabIndex = 0;
  container.setAttribute('role', 'listbox');
  const grid = doc.createElement('div');
  container.appendChild(grid);

  function fillCard(card, i) {
    const ch = channels[i];
    card.dataset.index = String(i);
    card.setAttribute('role', 'option');
    card.querySelector('img').src = ch.logoUrl || '';
    card.querySelector('.og-name').textContent = ch.name;
    card.querySelector('.og-now').textContent = ch.nowTitle || '';
  }

  function makeCard() {
    const card = doc.createElement('div');
    const img = doc.createElement('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = '';
    const name = doc.createElement('div');
    name.className = 'og-name';
    const now = doc.createElement('div');
    now.className = 'og-now';
    card.append(img, name, now);
    card.style.cssText = 'box-sizing:border-box;background:#1c2740;border-radius:8px;padding:8px;overflow:hidden;cursor:pointer;outline:0 solid transparent;';
    card.addEventListener('click', () => { setFocus(Number(card.dataset.index)); onAction('ok', current); });
    card.addEventListener('mouseenter', () => { // Magic Remote pointer and mouse
      const i = Number(card.dataset.index);
      if (i !== current) setFocus(i);
    });
    return card;
  }

  function draw() {
    const { cols, cardWidth, cardHeight, gap } = layout;
    const { start, end } = virtualWindow(channels.length, current);
    grid.style.cssText = `display:grid;grid-template-columns:repeat(${cols},${cardWidth}px);gap:${gap}px;padding:${gap}px;`;
    for (const [i, card] of [...nodes]) {
      if (i < start || i >= end) { nodes.delete(i); spare.push(card); card.remove(); }
    }
    const before = Math.floor(start / cols);
    const after = Math.ceil((channels.length - end) / cols);
    const rowH = cardHeight + gap;
    const top = grid.querySelector('.og-top') || doc.createElement('div');
    const bottom = grid.querySelector('.og-bottom') || doc.createElement('div');
    top.className = 'og-top';
    bottom.className = 'og-bottom';
    top.style.cssText = `grid-column:1/-1;height:${Math.max(0, before * rowH - gap)}px;display:${before ? 'block' : 'none'};`;
    bottom.style.cssText = `grid-column:1/-1;height:${Math.max(0, after * rowH - gap)}px;display:${after ? 'block' : 'none'};`;
    grid.textContent = '';
    grid.append(top);
    for (let i = start; i < end; i += 1) {
      let card = nodes.get(i);
      if (!card) {
        card = spare.pop() || makeCard();
        nodes.set(i, card);
        fillCard(card, i);
      }
      card.style.height = `${cardHeight}px`;
      card.style.gridColumnStart = i === start ? String((start % cols) + 1) : 'auto';
      const on = i === current;
      card.setAttribute('aria-selected', on ? 'true' : 'false');
      card.style.outline = on ? '4px solid #ffd54a' : '0 solid transparent';
      grid.append(card);
    }
    grid.append(bottom);
    const focused = nodes.get(current);
    if (focused && focused.scrollIntoView) focused.scrollIntoView({ block: 'nearest' });
  }

  function setFocus(i) {
    if (!(i >= 0 && i < channels.length)) return;
    current = i;
    draw();
  }

  function onKey(event) {
    const action = keyToAction(event.keyCode, event.key);
    if (action === null || channels.length === 0) return;
    event.preventDefault();
    if (['up', 'down', 'left', 'right'].includes(action)) {
      const { cols } = layout;
      const next = moveFocus({ rows: Math.ceil(channels.length / cols), cols, count: channels.length }, current, action);
      if (next !== current) setFocus(next);
    }
    onAction(action, current);
  }

  function onResize() {
    layout = gridLayout(Math.max(200, container.clientWidth || view.innerWidth), Math.max(200, view.innerHeight));
    draw();
  }

  doc.addEventListener('keydown', onKey);
  view.addEventListener('resize', onResize);
  if (channels.length > 0) draw();
  if (container.focus) container.focus({ preventScroll: true });

  return {
    setFocus,
    getFocus: () => current,
    destroy() {
      doc.removeEventListener('keydown', onKey);
      view.removeEventListener('resize', onResize);
    },
  };
}
