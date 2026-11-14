// Universal search over channels, now/next programmes and on-demand titles (Batch OG-13-04).
// Pure logic. The index is built once; search() never changes it.

export const MAX_RESULTS = 50;

function fold(text) {
  return String(text === undefined || text === null ? '' : text)
    .toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function words(text) {
  const f = fold(text);
  return f === '' ? [] : f.split(' ');
}

function sourceOf(channel) {
  const s = channel && Array.isArray(channel.sources) && channel.sources[0];
  return s && typeof s.source === 'string' ? s.source : '';
}

// channels: OG-2-03 groups. programmes: parsed XMLTV programmes ({epgId, startMs, stopMs, title}).
// titles: on-demand items ({id, title, source}), OG-14. Only now and next programmes are indexed.
export function buildSearchIndex(channels, programmes = [], titles = [], nowMs = Date.now()) {
  const entries = [];
  const byEpg = new Map();
  for (const c of Array.isArray(channels) ? channels : []) {
    if (!c || typeof c.name !== 'string' || c.name.trim() === '') continue;
    entries.push({ kind: 'channel', rank: 0, key: c.key, label: c.name, source: sourceOf(c), words: words(c.name) });
    for (const s of Array.isArray(c.sources) ? c.sources : []) {
      if (s && typeof s.epgId === 'string' && s.epgId !== '' && !byEpg.has(s.epgId)) byEpg.set(s.epgId, c);
    }
  }
  const perChannel = new Map();
  for (const p of Array.isArray(programmes) ? programmes : []) {
    if (!p || typeof p.title !== 'string' || p.title.trim() === '' || !(p.stopMs > nowMs)) continue;
    const c = byEpg.get(p.epgId);
    if (!c) continue;
    if (!perChannel.has(c.key)) perChannel.set(c.key, []);
    perChannel.get(c.key).push(p);
  }
  for (const [key, list] of perChannel) {
    list.sort((a, b) => a.startMs - b.startMs);
    for (const p of list.slice(0, 2)) {
      const c = byEpg.get(p.epgId);
      const airing = p.startMs <= nowMs;
      entries.push({
        kind: 'programme', rank: airing ? 1 : 2, key, label: p.title, source: sourceOf(c), words: words(p.title),
      });
    }
  }
  for (const t of Array.isArray(titles) ? titles : []) {
    if (!t || typeof t.title !== 'string' || t.title.trim() === '') continue;
    entries.push({
      kind: 'title', rank: 3, key: t.id !== undefined ? String(t.id) : fold(t.title), label: t.title,
      source: typeof t.source === 'string' ? t.source : '', words: words(t.title),
    });
  }
  return Object.freeze({ entries });
}

export function search(index, query) {
  if (!index || !Array.isArray(index.entries)) return [];
  const q = words(query);
  if (q.length === 0) return [];
  const hits = [];
  index.entries.forEach((e, order) => {
    if (q.every((w) => e.words.some((ew) => ew.startsWith(w)))) hits.push({ e, order });
  });
  hits.sort((a, b) => (a.e.rank - b.e.rank) || (a.order - b.order));
  return hits.slice(0, MAX_RESULTS).map(({ e }) => ({ kind: e.kind, key: e.key, label: e.label, source: e.source }));
}
