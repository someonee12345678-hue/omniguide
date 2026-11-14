// The TV guide screen (Batch OG-5-04). DOM code: thin and not unit-tested.
// rows come from guideWindow: [{epgId, name?, programmes: [{title, startMs, stopMs, leftPct, widthPct}]}].
// focus is {row, col}. onAction('play', {row, programme}) when OK is pressed on a programme playing now.

import { keyToAction } from './navigation.js';
import { nowLinePct } from './player.js';

const NAME_COL_PX = 160;
const ROW_PX = 56;

// opts (optional): {startMs, hours, nowMs}. The "now" line is drawn only when they are given and now is inside the window.
export function renderGuide(container, rows, focus, onAction, opts = {}) {
  const doc = container.ownerDocument;
  let row = Math.min(Math.max(focus && Number.isInteger(focus.row) ? focus.row : 0, 0), Math.max(0, rows.length - 1));
  let col = Math.max(0, focus && Number.isInteger(focus.col) ? focus.col : 0);
  const nowMs = () => (typeof opts.nowMs === 'function' ? opts.nowMs() : opts.nowMs);

  container.textContent = '';
  container.tabIndex = 0;
  container.setAttribute('role', 'grid');
  container.style.cssText = 'position:relative;overflow:hidden;background:#101826;color:#fff;';
  const cells = [];

  rows.forEach((r, ri) => {
    const line = doc.createElement('div');
    line.style.cssText = `position:relative;height:${ROW_PX}px;border-bottom:1px solid #26334d;`;
    const name = doc.createElement('div');
    name.textContent = r.name || r.epgId;
    name.style.cssText = `position:absolute;left:0;top:0;bottom:0;width:${NAME_COL_PX}px;padding:8px;box-sizing:border-box;background:#18223a;font-weight:bold;overflow:hidden;`;
    const track = doc.createElement('div');
    track.style.cssText = `position:absolute;left:${NAME_COL_PX}px;right:0;top:0;bottom:0;`;
    cells[ri] = r.programmes.map((p) => {
      const block = doc.createElement('div');
      block.textContent = p.title;
      block.setAttribute('role', 'gridcell');
      block.style.cssText = `position:absolute;top:4px;bottom:4px;left:${p.leftPct}%;width:${p.widthPct}%;box-sizing:border-box;padding:4px 8px;background:#1c2740;border-radius:6px;overflow:hidden;white-space:nowrap;cursor:pointer;outline:0 solid transparent;`;
      block.addEventListener('click', () => { row = ri; col = cells[ri].indexOf(block); paint(); activate(); });
      track.appendChild(block);
      return block;
    });
    line.append(name, track);
    container.appendChild(line);
  });

  const lineEl = doc.createElement('div');
  lineEl.style.cssText = `position:absolute;top:0;bottom:0;width:2px;background:#ff4d4d;display:none;left:${NAME_COL_PX}px;`;
  container.appendChild(lineEl);

  function paintNowLine() {
    const pct = typeof opts.startMs === 'number' ? nowLinePct(opts.startMs, opts.hours, nowMs()) : null;
    if (pct === null) { lineEl.style.display = 'none'; return; }
    const track = container.clientWidth - NAME_COL_PX;
    lineEl.style.left = `${NAME_COL_PX + (track * pct) / 100}px`;
    lineEl.style.display = 'block';
  }

  function paint() {
    cells.forEach((list, ri) => list.forEach((b, ci) => {
      b.style.outline = ri === row && ci === col ? '3px solid #ffd24d' : '0 solid transparent';
    }));
    paintNowLine();
  }

  function programmeAt(r, c) {
    return rows[r] && rows[r].programmes[c] ? rows[r].programmes[c] : null;
  }

  // Moving up or down lands on the programme in the new channel that overlaps the current one the most (by start time).
  function nearest(r, from) {
    const list = rows[r].programmes;
    if (list.length === 0) return 0;
    let best = 0;
    for (let i = 0; i < list.length; i += 1) {
      if (Math.abs(list[i].leftPct - from) < Math.abs(list[best].leftPct - from)) best = i;
    }
    return best;
  }

  function activate() {
    const p = programmeAt(row, col);
    const t = nowMs();
    if (p && typeof t === 'number' && p.startMs <= t && t < p.stopMs && onAction) onAction('play', { row, programme: p });
  }

  container.addEventListener('keydown', (ev) => {
    const a = keyToAction(ev.keyCode, ev.key);
    if (!a) return;
    const here = programmeAt(row, col);
    const from = here ? here.leftPct : 0;
    if (a === 'left' && col > 0) col -= 1;
    else if (a === 'right' && rows[row] && col < rows[row].programmes.length - 1) col += 1;
    else if (a === 'up' && row > 0) { row -= 1; col = nearest(row, from); }
    else if (a === 'down' && row < rows.length - 1) { row += 1; col = nearest(row, from); }
    else if (a === 'ok') { activate(); return; }
    else if (a === 'back') { if (onAction) onAction('back', {}); return; }
    else return;
    ev.preventDefault();
    paint();
  });

  paint();
  return { repaint: paint };
}
