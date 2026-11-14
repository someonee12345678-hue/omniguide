// Self-test screen (Batch OG-7-05). Touches the DOM, so it is not unit-tested.
// Reached with Back from the grid's settings row; Back returns to the grid.
import { fpsFromFrames, testChecklist } from './selftest.js';

export function renderSelfTest(container, { channels, tryStream, appendLedger, onBack, nowMs = () => Date.now() }) {
  const doc = container.ownerDocument;
  const view = doc.defaultView;
  container.textContent = '';
  const title = doc.createElement('h1');
  title.textContent = 'Self-test';
  const out = doc.createElement('pre');
  const list = doc.createElement('div');
  list.style.height = '300px';
  list.style.overflow = 'hidden';
  container.append(title, list, out);
  const results = {};
  const show = () => {
    out.textContent = testChecklist(results).map((t) => `${t.status.toUpperCase()}  ${t.name}  ${t.detail}`).join('\n');
  };
  show();

  const onKey = (e) => {
    if (e.keyCode === 461 || e.keyCode === 8 || e.keyCode === 27) {
      view.removeEventListener('keydown', onKey);
      if (onBack) onBack();
    }
  };
  view.addEventListener('keydown', onKey);

  // Scroll test: move 100 demo channels past the screen and time the frames.
  const frames = [];
  const rows = channels.slice(0, 100);
  list.textContent = '';
  rows.forEach((c) => {
    const d = doc.createElement('div');
    d.textContent = c.name;
    list.appendChild(d);
  });
  let step = 0;
  const tick = (t) => {
    frames.push(t);
    list.scrollTop = step * 3;
    step += 1;
    if (frames.length < 120) {
      view.requestAnimationFrame(tick);
      return;
    }
    try {
      const r = fpsFromFrames(frames);
      results.scroll = { status: r.ok ? 'pass' : 'fail', detail: `${r.fps} fps` };
    } catch (e) {
      results.scroll = { status: 'fail', detail: e.message };
    }
    show();
    finish();
  };

  const finish = async () => {
    const seen = new Set();
    let tried = 0;
    let good = 0;
    for (const c of channels) {
      if (seen.has(c.source) || !tryStream) continue;
      seen.add(c.source);
      tried += 1;
      try {
        if (await tryStream(c)) good += 1;
      } catch {
        // a failed stream is simply not counted
      }
    }
    if (tried) results.playback = { status: good === tried ? 'pass' : 'fail', detail: `${good} of ${tried} sources played` };
    show();
    if (appendLedger) {
      const checklist = testChecklist(results);
      await appendLedger({
        kind: 'stream_event',
        summary: 'Self-test',
        keywords: ['selftest'],
        payload: { selftest: checklist.map((t) => `${t.name}:${t.status}`) },
        nowMs: nowMs(),
      });
    }
  };
  view.requestAnimationFrame(tick);
}
