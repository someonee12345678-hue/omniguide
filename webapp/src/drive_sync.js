// Google Drive files and sync (Batch OG-18-03, OG-18-04). Only files OmniGuide made, in a visible "OmniGuide" folder.
// Pure logic: fetch, clock, storage and the network are passed in. Errors carry a code only, never a token.

export const QUEUE_KEY = 'og:sync-queue';
export const RESUME_EVERY_MS = 30000;
export const LEDGER_EVERY_MS = 600000;
export const MAX_DRIVE_FAILS = 3;
export const RECENT_MS = 24 * 3600 * 1000;

const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

function fail(code, detail) {
  return new Error(detail === undefined ? code : `${code}: ${detail}`);
}

function q(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function needName(name) {
  if (typeof name !== 'string' || name.trim() === '' || /[\\/]/.test(name)) throw fail('OG_DRIVE_BAD_ARGUMENT', 'name');
}

// File names are made from item keys: anything outside letters, digits, dot, dash and underscore becomes "_".
export function safeName(key) {
  if (typeof key !== 'string' || key === '') throw fail('OG_DRIVE_BAD_ARGUMENT', 'key');
  return key.replace(/[^A-Za-z0-9._-]/g, '_');
}

// OG-18-03
export function driveFiles(fetchFn, tokenFn) {
  if (typeof fetchFn !== 'function' || typeof tokenFn !== 'function') throw fail('OG_DRIVE_BAD_ARGUMENT', 'fetchFn/tokenFn');
  const folderIds = new Map();

  async function call(url, init = {}) {
    const token = await tokenFn();
    const res = await fetchFn(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
    if (!res || res.ok !== true) throw fail('OG_DRIVE_HTTP', String(res && res.status));
    return res;
  }

  async function find(name, parentId, mimeType) {
    let query = `name='${q(name)}' and '${q(parentId)}' in parents and trashed=false`;
    if (mimeType) query += ` and mimeType='${mimeType}'`;
    const res = await call(`${API}?q=${encodeURIComponent(query)}&fields=${encodeURIComponent('files(id,name,modifiedTime)')}&pageSize=1`);
    const body = await res.json();
    return Array.isArray(body.files) && body.files.length > 0 ? body.files[0] : null;
  }

  async function ensureFolder(name, parentId = 'root') {
    needName(name);
    const cacheKey = `${parentId}/${name}`;
    if (folderIds.has(cacheKey)) return folderIds.get(cacheKey);
    let f = await find(name, parentId, FOLDER_MIME);
    if (!f) {
      const res = await call(`${API}?fields=id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
      });
      f = await res.json();
    }
    if (!f || typeof f.id !== 'string') throw fail('OG_DRIVE_HTTP', 'folder');
    folderIds.set(cacheKey, f.id);
    return f.id;
  }

  async function ensureLayout() {
    const root = await ensureFolder('OmniGuide');
    return { root, resume: await ensureFolder('Resume', root), logs: await ensureFolder('Logs', root) };
  }

  async function readText(name, folderId) {
    needName(name);
    const f = await find(name, folderId);
    if (!f) return null;
    const res = await call(`${API}/${encodeURIComponent(f.id)}?alt=media`);
    return res.text();
  }

  async function readJson(name, folderId) {
    const text = await readText(name, folderId);
    if (text === null) return null;
    try {
      return JSON.parse(text);
    } catch (e) {
      throw fail('OG_DRIVE_BAD_FILE', name);
    }
  }

  async function writeText(name, folderId, text, mimeType = 'application/json') {
    needName(name);
    if (typeof text !== 'string') throw fail('OG_DRIVE_BAD_ARGUMENT', 'text');
    const existing = await find(name, folderId);
    const boundary = 'og_boundary_7f3a';
    const meta = existing ? { name } : { name, parents: [folderId], mimeType };
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`
      + `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n${text}\r\n--${boundary}--`;
    const url = existing
      ? `${UPLOAD}/${encodeURIComponent(existing.id)}?uploadType=multipart&fields=id`
      : `${UPLOAD}?uploadType=multipart&fields=id`;
    await call(url, {
      method: existing ? 'PATCH' : 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
  }

  async function writeJson(name, folderId, obj) {
    if (obj === null || typeof obj !== 'object') throw fail('OG_DRIVE_BAD_ARGUMENT', 'obj');
    await writeText(name, folderId, JSON.stringify(obj));
  }

  // Files in a folder changed after `sinceIso` (all when omitted), newest name first.
  async function listFolder(folderId, sinceIso) {
    let query = `'${q(folderId)}' in parents and trashed=false`;
    if (sinceIso) query += ` and modifiedTime > '${q(sinceIso)}'`;
    const res = await call(`${API}?q=${encodeURIComponent(query)}&fields=${encodeURIComponent('files(id,name,modifiedTime)')}&pageSize=100&orderBy=name%20desc`);
    const body = await res.json();
    return Array.isArray(body.files) ? body.files : [];
  }

  return { ensureFolder, ensureLayout, readJson, writeJson, readText, writeText, listFolder };
}

function readQueue(storage) {
  try {
    const v = JSON.parse(storage.getItem(QUEUE_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}

function writeQueue(storage, queue) {
  storage.setItem(QUEUE_KEY, JSON.stringify(queue));
}

// Only our own error codes are logged; anything else (a transport message) becomes OG_DRIVE_NETWORK.
function errorCode(e) {
  const m = /^(OG_[A-Z_]+)/.exec(String(e && e.message));
  return m ? m[1] : 'OG_DRIVE_NETWORK';
}

function dayOf(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function checkNet(net) {
  if (!net || !net.files || !net.storage || typeof net.signedIn !== 'function' || typeof net.online !== 'function') {
    throw fail('OG_DRIVE_BAD_ARGUMENT', 'net');
  }
}

// OG-18-04. state: {event: 'tick'|'pause'|'channel_change'|'exit', playing, favourites, favouritesDirty, lastResume, lastLedgerMs}.
// `playing` = {key, kind, positionS, channelKey, label, device} (for channel_change: the item being left).
// net: {files, layout, storage, signedIn(), online(), proxy?: {writeResume(item) -> Promise}, todayEntries?(day) -> entries, log?(kind, payload)}.
// Returns the new state; Drive trouble never throws, it queues.
export async function driveSync(state, net, nowMs) {
  checkNet(net);
  if (!state || typeof state !== 'object') throw fail('OG_DRIVE_BAD_STATE', 'state');
  if (!Number.isFinite(nowMs)) throw fail('OG_DRIVE_BAD_STATE', 'nowMs');
  const event = state.event || 'tick';
  const next = { ...state, event: 'tick' };
  const queue = readQueue(net.storage);
  const p = state.playing;

  if (p) {
    if (typeof p.key !== 'string' || p.key === '' || !Number.isFinite(p.positionS) || p.positionS < 0) throw fail('OG_DRIVE_BAD_STATE', 'playing');
    const last = state.lastResume;
    const changed = !last || last.key !== p.key || last.positionS !== p.positionS;
    const due = event !== 'tick' || !last || nowMs - last.atMs >= RESUME_EVERY_MS;
    if (changed && due) {
      const item = {
        key: p.key, kind: String(p.kind || ''), positionS: Math.floor(p.positionS), channelKey: String(p.channelKey || ''),
        label: String(p.label || ''), device: String(p.device || ''), watchedAt: new Date(nowMs).toISOString(),
      };
      queue[`Resume/${safeName(p.key)}.json`] = { path: `Resume/${safeName(p.key)}.json`, kind: 'resume', payload: item, fails: 0 };
      next.lastResume = { key: p.key, positionS: p.positionS, atMs: nowMs };
    }
  }
  if (state.favouritesDirty && state.favourites) {
    const f = state.favourites;
    queue['Favorites.json'] = {
      path: 'Favorites.json', kind: 'favourites', fails: 0,
      payload: { channels: Array.isArray(f.channels) ? f.channels.map(String) : [], updatedAt: new Date(nowMs).toISOString() },
    };
    next.favouritesDirty = false;
  }
  const ledgerDue = event === 'exit' || !(state.lastLedgerMs >= 0) || nowMs - state.lastLedgerMs >= LEDGER_EVERY_MS;
  if (ledgerDue && typeof net.todayEntries === 'function') {
    const day = dayOf(nowMs);
    const entries = net.todayEntries(day);
    if (Array.isArray(entries) && entries.length > 0) {
      const path = `Logs/ledger-${day}.jsonl`;
      queue[path] = { path, kind: 'ledger', fails: 0, text: entries.map((e) => JSON.stringify(e)).join('\n') + '\n' };
    }
    next.lastLedgerMs = nowMs;
  }

  await flush(queue, net);
  writeQueue(net.storage, queue);
  next.queued = Object.keys(queue).length;
  return next;
}

async function flush(queue, net) {
  const log = typeof net.log === 'function' ? net.log : () => {};
  const online = net.online() === true;
  const drive = online && net.signedIn() === true;
  for (const path of Object.keys(queue)) {
    const job = queue[path];
    if (drive) {
      try {
        const layout = net.layout || await net.files.ensureLayout();
        if (job.kind === 'resume') await net.files.writeJson(path.slice('Resume/'.length), layout.resume, job.payload);
        else if (job.kind === 'favourites') await net.files.writeJson('Favorites.json', layout.root, job.payload);
        else await net.files.writeText(path.slice('Logs/'.length), layout.logs, job.text, 'application/x-ndjson');
        delete queue[path];
        log('drive_sync', { file: job.kind, ok: true });
        continue;
      } catch (e) {
        job.fails = (job.fails || 0) + 1;
        log('drive_sync', { file: job.kind, ok: false, code: errorCode(e) });
      }
    }
    // Second fallback: the owner's proxy keeps resume items when Drive isn't signed in or keeps failing.
    const driveGaveUp = !net.signedIn() || (job.fails || 0) >= MAX_DRIVE_FAILS;
    if (job.kind === 'resume' && online && driveGaveUp && net.proxy && typeof net.proxy.writeResume === 'function') {
      try {
        await net.proxy.writeResume(job.payload);
        delete queue[path];
        log('drive_sync', { file: 'resume', ok: true, via: 'proxy' });
      } catch (e) {
        log('drive_sync', { file: 'resume', ok: false, via: 'proxy' });
      }
    }
  }
}

// Start-up read: Resume files changed in the last 24 h and Favorites, merged with local (newest wins).
// -> {resume: [items newest first], favourites: {channels, updatedAt}}. The caller hands this to OG-17's resumeOffer.
export async function loadFromDrive(files, layout, local, nowMs) {
  if (!files || !layout || !Number.isFinite(nowMs)) throw fail('OG_DRIVE_BAD_ARGUMENT', 'loadFromDrive');
  const loc = local && typeof local === 'object' ? local : {};
  const byKey = new Map();
  for (const it of Array.isArray(loc.resume) ? loc.resume : []) if (it && typeof it.key === 'string') byKey.set(it.key, it);
  const since = new Date(nowMs - RECENT_MS).toISOString();
  for (const f of await files.listFolder(layout.resume, since)) {
    const it = await files.readJson(f.name, layout.resume);
    if (!it || typeof it.key !== 'string' || typeof it.watchedAt !== 'string') continue;
    const mine = byKey.get(it.key);
    if (!mine || String(mine.watchedAt) < it.watchedAt) byKey.set(it.key, it);
  }
  let fav = loc.favourites && typeof loc.favourites === 'object' ? loc.favourites : { channels: [], updatedAt: '' };
  const remote = await files.readJson('Favorites.json', layout.root);
  if (remote && Array.isArray(remote.channels) && typeof remote.updatedAt === 'string' && String(fav.updatedAt || '') < remote.updatedAt) fav = remote;
  const resume = [...byKey.values()].sort((a, b) => (a.watchedAt < b.watchedAt ? 1 : -1));
  return { resume, favourites: fav };
}

// Gives OG-6-03 recovery its remoteDaysFn: arrays of ledger entries per day, newest day first.
export function remoteDaysFn(files, layout) {
  return async function days() {
    const out = [];
    for (const f of await files.listFolder(layout.logs)) {
      if (!/^ledger-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f.name)) continue;
      const text = await files.readText(f.name, layout.logs);
      const entries = [];
      for (const line of (text || '').split('\n')) {
        if (line.trim() === '') continue;
        try { entries.push(JSON.parse(line)); } catch (e) { /* a broken line is skipped; the ledger check decides */ }
      }
      out.push(entries);
    }
    return out;
  };
}
