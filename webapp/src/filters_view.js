// Category chips on top of the grid, theme variables, and the disclaimer (Batch OG-12-04, 12-05).
// DOM code: thin and not unit-tested. Up key from the grid's first row reaches the chips.

import { CATEGORIES, disclaimerText, shouldShowDisclaimer, markDisclaimerSeen } from './filters.js';
import { themeVars } from './theme.js';

const LABELS = Object.freeze({ all: 'All', news: 'News', sports: 'Sports', entertainment: 'Entertainment', kids: 'Kids', movies: 'Movies' });

export function applyTheme(doc, name) {
  const root = doc.documentElement;
  for (const [k, v] of Object.entries(themeVars(name))) root.style.setProperty(k, v);
}

export function renderChips(container, current, onPick) {
  const doc = container.ownerDocument;
  container.textContent = '';
  container.setAttribute('role', 'tablist');
  const names = ['all', ...CATEGORIES.filter((c) => c !== 'other')];
  const chips = names.map((name) => {
    const chip = doc.createElement('button');
    chip.type = 'button';
    chip.textContent = LABELS[name];
    chip.dataset.category = name;
    chip.setAttribute('role', 'tab');
    chip.setAttribute('aria-selected', name === current ? 'true' : 'false');
    chip.style.cssText = 'margin:4px;padding:8px 16px;border-radius:16px;border:0 solid transparent;cursor:pointer;color:var(--og-text,#fff);background:var(--og-card-bg,#1c2740);font-size:calc(16px * var(--og-text-scale,1));';
    chip.addEventListener('click', () => onPick(name));
    container.appendChild(chip);
    return chip;
  });
  const onKey = (e) => {
    const i = chips.indexOf(doc.activeElement);
    if (i === -1) return;
    if (e.keyCode === 39 && i < chips.length - 1) chips[i + 1].focus();
    else if (e.keyCode === 37 && i > 0) chips[i - 1].focus();
    else if (e.keyCode === 13) chips[i].click();
  };
  container.addEventListener('keydown', onKey);
  return { focus: () => chips[0].focus(), destroy: () => container.removeEventListener('keydown', onKey) };
}

export function showDisclaimerOnce(container, storage) {
  if (!shouldShowDisclaimer(storage)) return false;
  const doc = container.ownerDocument;
  const box = doc.createElement('div');
  box.setAttribute('role', 'dialog');
  box.style.cssText = 'padding:24px;background:var(--og-card-bg,#1c2740);color:var(--og-text,#fff);';
  const p = doc.createElement('p');
  p.textContent = disclaimerText();
  const ok = doc.createElement('button');
  ok.type = 'button';
  ok.textContent = 'OK';
  ok.addEventListener('click', () => { markDisclaimerSeen(storage); box.remove(); });
  box.append(p, ok);
  container.prepend(box);
  ok.focus();
  return true;
}
