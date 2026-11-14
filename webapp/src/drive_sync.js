// Google Drive files and sync (Batch OG-18-03, OG-18-04). Pure logic: fetchFn, tokenFn, storage and time are passed in.
export const API = 'https://www.googleapis.com/drive/v3';
export const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const QUEUE_KEY = 'og:sync-queue';
export const RESUME_EVERY_MS = 30000;
export const LEDGER_EVERY_MS = 600000;
export const DAY_MS = 86400000;

const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

export function driveFiles(fetchFn, tokenFn) {
  const folderIds = new Map();

  async function call(url, init = {}) {
    const token = await tokenFn();
    const res = await fetchFn(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`OG_DRIVE_HTTP: Drive answered ${res.status}.`);
    return res;
  }

  async function find(name, parentId, extra = '') {
    const q = `name='${esc(name)}' and '${esc(parentId)}' in parents and trashed=false${extra}`;
    const res = await call(`${API}/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent('files(id,name)')}&spaces=drive`);
    const body = await res.json();
    return (body.files || [])[0] || null;
  }

  async function ensureFolder(name, parentId = 'root') {
    const cacheKey = `${parentId}/${name}`;
    if (folderIds.has(cacheKey)) return folderIds.get(cacheKey);
    let f = await find(name, parentId, ` and mimeType='${FOLDER_MIME}'`);
    if (!f) {
      const res = await call(`${API}/files?fields=id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
      });
      f = await res.json();
    }
    folderIds.set(cacheKey, f.id);
    return f.id;
  }

  async function ensureLayout() {
    const root = await ensureFolder('OmniGuide');
    const resume = await ensureFolder('Resume', root);
    const logs = await ensureFolder('Logs', root);
    return { root, resume, logs };
  }

  async function readText(name, folderId) {
    const f = await find(name, folderId);
    if (!f) return null;
    const res = await call(`${API}/files/${encodeURIComponent(f.id)}?alt=media`);
    return res.text();
  }

  async function readJson(name, folderId) {
    const text = await readText(name, folderId);
    if (text === null) return null;
    try { return JSON.parse(text); } catch (e) { throw new Error(`OG_DRIVE_BAD_FILE: ${name} is not valid JSON.`); }
  }

  async function writeText(name, folderId, text, mime = 'text/plain') {
    const boundary = 'ogboundary7f3a9c';
    const existing = await find(name, folderId);
    const meta = existing ? { name } : { name, parents: [folderId] };
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`
      + `--${boundary}\r\nContent-Type: ${mime}\r\n\r\n${text}\r\n--${boundary}--`;
    const url = existing
      ? `${UPLOAD}/files/${encodeURIComponent(existing.id)}?uploadType=multipart&fields=id`
      : `${UPLOAD}/files?uploadType=multipart&fields=id`;
    const res = await call(url, {
      method: existing ? 'PATCH' : 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
    return res.json();
  }

  async function writeJson(name, folderId, obj) {
    if (obj === undefined || typeof obj === 'function') throw new Error('OG_DRIVE_BAD_INPUT: nothing to write.');
    return writeText(name, folderId, JSON.stringify(obj), 'application/json');
  }

  // Files in a folder, optionally only those changed after sinceIso. -> [{id, name}]
  async function listFiles(folderId, sinceIso) {
    const q = `'${esc(folderId)}' in parents and trashed=false${sinceIso ? ` and modifiedTime > '${sinceIso}'` : ''}`;
    const res = await call(`${API}/files?q=${encodeURIComponent(q)}&pageSize=200&fields=${encodeURIComponent('files(id,name,modifiedTime)')}`);
    return (await res.json()).files || [];
  }

  return { ensureFolder, ensureLayout, readText, readJson, writeText, writeJson, listFiles };
}

const safeName = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_');
export const resumeFileName = (key) => `${safeName(key)}.json`;
export const dayOf = (nowMs) => new Date(nowMs).toISOString().slice(0, 10);

export function resumeRecord(playing, device, nowMs) {
  return {
    key: playing.key, kind: playing.kind, positionS: playing.positionS,
    channelKey: playing.channelKey, label: playing.label, device, watchedAt: new Date(nowMs).toISOString(),
  };
}

export function loadQueue(storage) {
  try { const q = JSON.parse(storage.getItem(QUEUE_KEY) || '[]'); return Array.isArray(q) ? q : []; } catch (e) { return []; }
}

export function newSyncState(storage) {
  return {
    playing: null, lastResumeWriteMs: 0, lastWrittenPos: null,
    favorites: { channels: [], dirty: false },
    ledger: { day: '', lines: [], dirty: false }, lastLedgerMs: 0,
    events: [], queue: storage ? loadQueue(storage) : [],
  };
}

// Newest entry per file wins; order of first arrival is kept.
function enqueue(queue, item) {
  const out = queue.map((q) => ({ ...q }));
  const i = out.findIndex((q) => q.file === item.file);
  if (i >= 0) out[i] = { ...item, failures: out[i].failures || 0 };
  else out.push({ ...item, failures: 0 });
  return out;
}

async function upload(files, layout, item) {
  if (item.file === 'Favorites.json') return files.writeJson('Favorites.json', layout.root, item.body);
  if (item.file.startsWith('Resume/')) return files.writeJson(item.file.slice(7), layout.resume, item.body);
  if (item.file.startsWith('Logs/')) return files.writeText(item.file.slice(5), layout.logs, item.body, 'application/x-ndjson');
  throw new Error('OG_DRIVE_BAD_INPUT: unknown queued file.');
}

// One sync step at time nowMs. Never changes `state`; returns the new state.
// state.events holds 'pause' | 'channel' | 'exit' (state.playing is the item to save: for 'channel' it is the item being left).
// net: { files (driveFiles or null), storage, device, online (false = offline), proxySync(resumeRecord) or null }.
export async function driveSync(state, net, nowMs) {
  if (!state || !net || typeof nowMs !== 'number') throw new Error('OG_DRIVE_BAD_INPUT: driveSync needs state, net and a time.');
  const s = {
    ...state,
    favorites: { ...state.favorites },
    ledger: { ...state.ledger, lines: [...state.ledger.lines] },
    events: [], queue: state.queue.map((q) => ({ ...q })),
  };
  const forced = state.events.length > 0;
  const exiting = state.events.includes('exit');

  const p = state.playing;
  if (p && p.positionS !== state.lastWrittenPos && (forced || nowMs - state.lastResumeWriteMs >= RESUME_EVERY_MS)) {
    s.queue = enqueue(s.queue, { file: `Resume/${resumeFileName(p.key)}`, kind: 'resume', body: resumeRecord(p, net.device, nowMs) });
    s.lastResumeWriteMs = nowMs;
    s.lastWrittenPos = p.positionS;
  }
  if (state.favorites.dirty) {
    s.queue = enqueue(s.queue, {
      file: 'Favorites.json', kind: 'favorites',
      body: { channels: [...state.favorites.channels], updatedAt: new Date(nowMs).toISOString() },
    });
    s.favorites.dirty = false;
  }
  if (state.ledger.dirty && state.ledger.lines.length > 0 && (exiting || nowMs - state.lastLedgerMs >= LEDGER_EVERY_MS)) {
    s.queue = enqueue(s.queue, {
      file: `Logs/ledger-${state.ledger.day}.jsonl`, kind: 'ledger', body: `${state.ledger.lines.join('\n')}\n`,
    });
    s.ledger.dirty = false;
    s.lastLedgerMs = nowMs;
  }

  if (net.files && net.online !== false && s.queue.length > 0) {
    let layout = null;
    const rest = [];
    for (let i = 0; i < s.queue.length; i += 1) {
      const item = s.queue[i];
      try {
        if (!layout) layout = await net.files.ensureLayout();
        await upload(net.files, layout, item);
      } catch (e) {
        item.failures = (item.failures || 0) + 1;
        if (item.failures >= 3 && item.kind === 'resume' && typeof net.proxySync === 'function') {
          try { await net.proxySync(item.body); } catch (e2) { /* proxy is only the second fallback; keep queued */ }
        }
        rest.push(item);
      }
    }
    s.queue = rest;
  }
  if (net.storage) net.storage.setItem(QUEUE_KEY, JSON.stringify(s.queue));
  return s;
}

// On start: Resume files changed in the last 24 h plus Favorites, merged with local (newest watchedAt wins).
// local: { resume: [records], favorites: {channels, updatedAt} }. -> {resume, favorites, source}
export async function driveLoad(net, nowMs, local = { resume: [], favorites: null }) {
  const merged = new Map();
  for (const r of local.resume || []) merged.set(r.key, r);
  let favorites = local.favorites || null;
  let source = 'device';
  if (net.files && net.online !== false) {
    try {
      const layout = await net.files.ensureLayout();
      const since = new Date(nowMs - DAY_MS).toISOString();
      for (const f of await net.files.listFiles(layout.resume, since)) {
        const rec = await net.files.readJson(f.name, layout.resume);
        if (!rec || typeof rec.key !== 'string') continue;
        const mine = merged.get(rec.key);
        if (!mine || Date.parse(rec.watchedAt) > Date.parse(mine.watchedAt)) merged.set(rec.key, rec);
      }
      const remoteFav = await net.files.readJson('Favorites.json', layout.root);
      if (remoteFav && (!favorites || Date.parse(remoteFav.updatedAt) > Date.parse(favorites.updatedAt || 0))) favorites = remoteFav;
      source = 'drive';
    } catch (e) { source = 'device'; }
  }
  const resume = [...merged.values()].sort((a, b) => Date.parse(b.watchedAt) - Date.parse(a.watchedAt));
  return { resume, favorites, source };
}

// For recovery (OG-6-03): returns a function giving arrays of ledger entries per day, newest first.
export function remoteDaysFn(files) {
  return async () => {
    const layout = await files.ensureLayout();
    const list = (await files.listFiles(layout.logs)).filter((f) => /^ledger-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f.name));
    list.sort((a, b) => (a.name < b.name ? 1 : -1));
    const days = [];
    for (const f of list) {
      const text = await files.readText(f.name, layout.logs);
      const entries = [];
      for (const line of (text || '').split('\n')) {
        if (!line.trim()) continue;
        try { entries.push(JSON.parse(line)); } catch (e) { /* skip a damaged line */ }
      }
      days.push(entries);
    }
    return days;
  };
}
