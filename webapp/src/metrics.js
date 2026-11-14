// Batch OG-8-05: four numbers from the on-device log. Nothing leaves the device.

const DAY_MS = 86400000;
const SUCCESS_WITHIN_MS = 20000;

export function summarizeStreamEvents(entries, nowMs) {
  if (!Array.isArray(entries)) throw new Error('OG_BAD_ENTRIES: entries must be an array');
  if (!Number.isFinite(nowMs)) throw new Error('OG_BAD_NOW: nowMs must be a number');
  const open = new Map(); // channelKey -> start time
  let starts = 0;
  let good = 0;
  const switches = [];
  const errors = new Map();
  const days = new Set();
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    if (e.kind === 'app_start') {
      const t = Date.parse(e.timestamp_utc);
      if (Number.isFinite(t) && nowMs - t <= 30 * DAY_MS && t <= nowMs && typeof e.timestamp_local === 'string') {
        days.add(e.timestamp_local.slice(0, 10));
      }
      continue;
    }
    const p = e.kind === 'stream_event' ? e.payload : null;
    if (!p || typeof p !== 'object' || !Number.isFinite(p.atMs)) continue;
    if (p.event === 'start') {
      starts += 1;
      open.set(p.channelKey, p.atMs);
    } else if (p.event === 'playing' && open.has(p.channelKey)) {
      const took = p.atMs - open.get(p.channelKey);
      open.delete(p.channelKey);
      if (took >= 0) {
        switches.push(took);
        if (took <= SUCCESS_WITHIN_MS) good += 1;
      }
    } else if (p.event === 'error') {
      const code = p.code === undefined ? 'unknown' : String(p.code);
      errors.set(code, (errors.get(code) || 0) + 1);
    }
  }
  const topErrors = [...errors.entries()]
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count || (a.code < b.code ? -1 : 1))
    .slice(0, 3);
  return {
    successRatePct: starts ? Math.round((good / starts) * 100) : 0,
    avgSwitchMs: switches.length ? Math.round(switches.reduce((a, b) => a + b, 0) / switches.length) : 0,
    topErrors,
    daysUsedLast30: days.size,
  };
}
