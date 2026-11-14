// Search screen (Batch OG-13-05). DOM code: thin and not unit-tested; the pure parts are exported for tests.
// TVs: on-screen keyboard (arrow keys + OK). Phones: the system keyboard.

import { search } from './search.js';

export const SEARCH_DEBOUNCE_MS = 250;
export const KEYBOARD_ROWS = Object.freeze([
  'abcdefg'.split(''), 'hijklmn'.split(''), 'opqrstu'.split(''), 'vwxyz01'.split(''), '23456789'.split(''),
  ['SPACE', 'DELETE'],
]);

// What OK on a result does: open a channel, a programme's channel, or an on-demand title.
export function resultAction(result) {
  if (!result || typeof result !== 'object') return null;
  if (result.kind === 'channel') return { type: 'open_channel', key: result.key };
  if (result.kind === 'programme') return { type: 'open_channel', key: result.key };
  if (result.kind === 'title') return { type: 'open_title', key: result.key };
  return null;
}

export function renderSearch(container, index, onAction, opts = {}) {
  const doc = container.ownerDocument;
  const tv = opts.tv === true;
  let query = '';
  let timer = null;
  container.textContent = '';
  const input = doc.createElement('input');
  input.type = 'search';
  input.setAttribute('aria-label', 'Search channels, programmes and titles');
  input.readOnly = tv;
  const list = doc.createElement('ul');
  list.setAttribute('role', 'listbox');
  container.appendChild(input);

  const show = () => {
    list.textContent = '';
    for (const r of search(index, query)) {
      const li = doc.createElement('li');
      li.tabIndex = 0;
      li.setAttribute('role', 'option');
      li.textContent = r.source ? `${r.label} - ${r.source}` : r.label;
      const go = () => { const a = resultAction(r); if (a) onAction(a); };
      li.addEventListener('click', go);
      li.addEventListener('keydown', (e) => { if (e.keyCode === 13) go(); });
      list.appendChild(li);
    }
  };
  const changed = () => {
    input.value = query;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(show, SEARCH_DEBOUNCE_MS);
  };
  input.addEventListener('input', () => { query = input.value; changed(); });

  if (tv) {
    const kb = doc.createElement('div');
    for (const row of KEYBOARD_ROWS) {
      const r = doc.createElement('div');
      for (const k of row) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.textContent = k;
        b.addEventListener('click', () => {
          if (k === 'DELETE') query = query.slice(0, -1);
          else query += k === 'SPACE' ? ' ' : k;
          changed();
        });
        r.appendChild(b);
      }
      kb.appendChild(r);
    }
    container.appendChild(kb);
    // Arrow keys move between buttons; OK presses the focused one.
    kb.addEventListener('keydown', (e) => {
      const buttons = [...kb.querySelectorAll('button')];
      const i = buttons.indexOf(doc.activeElement);
      if (i === -1) return;
      const rowEl = doc.activeElement.parentNode;
      const col = [...rowEl.children].indexOf(doc.activeElement);
      const rows = [...kb.children];
      const ri = rows.indexOf(rowEl);
      if (e.keyCode === 39 && rowEl.children[col + 1]) rowEl.children[col + 1].focus();
      else if (e.keyCode === 37 && col > 0) rowEl.children[col - 1].focus();
      else if (e.keyCode === 40 && rows[ri + 1]) (rows[ri + 1].children[Math.min(col, rows[ri + 1].children.length - 1)]).focus();
      else if (e.keyCode === 38 && ri > 0) (rows[ri - 1].children[Math.min(col, rows[ri - 1].children.length - 1)]).focus();
      else if (e.keyCode === 13) doc.activeElement.click();
    });
  }
  container.appendChild(list);
  return { destroy: () => { if (timer !== null) clearTimeout(timer); container.textContent = ''; } };
}
