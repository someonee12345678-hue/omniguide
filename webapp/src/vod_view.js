// "Trending Now" row on the home screen and the full Trending screen with genre chips (Batch OG-14-05).
// DOM code: thin and not unit-tested.

import { GENRES, filterByGenre, titleAction } from './vod.js';

function poster(doc, item, onOpen) {
  const card = doc.createElement('button');
  card.type = 'button';
  card.tabIndex = 0;
  card.style.cssText = 'margin:6px;padding:0;border:0 solid transparent;background:var(--og-card-bg,#1c2740);color:var(--og-text,#fff);width:140px;cursor:pointer;';
  const url = item.meta_data && item.meta_data.poster_url;
  if (url) {
    const img = doc.createElement('img');
    img.src = url;
    img.alt = '';
    img.style.cssText = 'width:140px;height:210px;object-fit:cover;';
    card.appendChild(img);
  }
  const label = doc.createElement('div');
  label.textContent = item.meta_data ? item.meta_data.title : '';
  card.appendChild(label);
  card.addEventListener('click', () => { const a = titleAction(item); if (a) onOpen(a, item); });
  return card;
}

export function renderTrendingRow(container, items, onOpen) {
  const doc = container.ownerDocument;
  container.textContent = '';
  const h = doc.createElement('h2');
  h.textContent = 'Trending Now';
  const row = doc.createElement('div');
  row.style.cssText = 'display:flex;overflow-x:auto;';
  for (const item of items.slice(0, 20)) row.appendChild(poster(doc, item, onOpen));
  container.append(h, row);
}

export function renderTrending(container, items, state, onOpen, onState) {
  const doc = container.ownerDocument;
  const current = state && state.genre ? state.genre : 'All';
  container.textContent = '';
  const chips = doc.createElement('div');
  chips.setAttribute('role', 'tablist');
  for (const g of ['All', ...GENRES]) {
    const chip = doc.createElement('button');
    chip.type = 'button';
    chip.textContent = g;
    chip.setAttribute('role', 'tab');
    chip.setAttribute('aria-selected', g === current ? 'true' : 'false');
    chip.addEventListener('click', () => onState({ genre: g }));
    chips.appendChild(chip);
  }
  const grid = doc.createElement('div');
  grid.style.cssText = 'display:flex;flex-wrap:wrap;';
  for (const item of filterByGenre(items, current, state && state.parental)) grid.appendChild(poster(doc, item, onOpen));
  container.append(chips, grid);
}
