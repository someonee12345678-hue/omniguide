import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  startDeviceSignIn, pollSignIn, refreshAccessToken, tokenStore, signOut, scrubTokens, TOKEN_KEY,
} from '../src/drive_auth.js';
import {
  driveFiles, driveSync, driveLoad, newSyncState, remoteDaysFn, loadQueue, QUEUE_KEY,
} from '../src/drive_sync.js';
import { signInUrl, qrMatrix, qrSvg, NOT_SET_UP_MESSAGE, renderDriveSettings } from '../src/drive_view.js';
import { GOOGLE_CLIENT_ID } from '../src/config.js';

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const fakeClock = (start = 1_000_000) => {
  const c = { t: start, nowMs: () => c.t, sleepMs: async (ms) => { c.t += ms; } };
  return c;
};
const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
};
const form = (body) => Object.fromEntries(new URLSearchParams(body));
const FLOW = { device_code: 'made-up-device-code', user_code: 'ABCD-EFGH', verification_url: 'https://www.google.com/device', expires_in: 1800, interval: 5 };

test('og18_01_device_flow_until_approved', async () => {
  console.log('Canary check: DRIVE = ONE -> tap');
  const calls = [];
  let polls = 0;
  const fetchFn = async (url, init) => {
    calls.push({ url, body: form(init.body) });
    if (url.endsWith('/device/code')) return json(200, FLOW);
    polls += 1;
    if (polls < 3) return json(428, { error: 'authorization_pending' });
    return json(200, { access_token: 'made-up-access', refresh_token: 'made-up-refresh', expires_in: 3600 });
  };
  const flow = await startDeviceSignIn(fetchFn, 'made-up-client.example.com');
  assert.equal(flow.userCode, 'ABCD-EFGH');
  assert.equal(calls[0].body.scope, 'https://www.googleapis.com/auth/drive.file');
  assert.equal(calls[0].body.client_id, 'made-up-client.example.com');
  const clock = fakeClock();
  const tokens = await pollSignIn(fetchFn, 'made-up-client.example.com', flow, clock);
  assert.equal(tokens.accessToken, 'made-up-access');
  assert.equal(tokens.refreshToken, 'made-up-refresh');
  assert.equal(tokens.expiresAtMs, clock.t + 3600 * 1000);
  assert.equal(calls[1].body.grant_type, 'urn:ietf:params:oauth:grant-type:device_code');
  assert.equal(clock.t, 1_000_000 + 3 * 5000);
  await assert.rejects(() => startDeviceSignIn(fetchFn, ''), /^Error: OG_DRIVE_NOT_SET_UP/);
  await assert.rejects(() => pollSignIn(fetchFn, '', flow, clock), /^Error: OG_DRIVE_NOT_SET_UP/);
});

test('og18_01_handles_slow_down_and_denied', async () => {
  const seq = [{ error: 'slow_down' }, { error: 'authorization_pending' }, { access_token: 'a', refresh_token: 'r', expires_in: 10 }];
  const clock = fakeClock();
  const stamps = [];
  const f1 = async () => { stamps.push(clock.t); const b = seq.shift(); return json(b.error ? 400 : 200, b); };
  const flow = { deviceCode: 'd', interval: 5, expiresIn: 1800 };
  await pollSignIn(f1, 'cid', flow, clock);
  assert.equal(stamps[1] - stamps[0], 10000); // 5 s + 5 s after slow_down
  const f2 = async () => json(403, { error: 'access_denied' });
  await assert.rejects(() => pollSignIn(f2, 'cid', flow, fakeClock()), /^Error: OG_DRIVE_DENIED/);
  const f3 = async () => json(400, { error: 'expired_token' });
  await assert.rejects(() => pollSignIn(f3, 'cid', flow, fakeClock()), /^Error: OG_DRIVE_EXPIRED/);
  const f4 = async () => json(428, { error: 'authorization_pending' });
  await assert.rejects(() => pollSignIn(f4, 'cid', { deviceCode: 'd', interval: 5, expiresIn: 20 }, fakeClock()), /^Error: OG_DRIVE_EXPIRED/);
  await assert.rejects(() => pollSignIn(f4, 'cid', null, fakeClock()), /^Error: OG_DRIVE_BAD_INPUT/);
});

test('og18_02_refreshes_before_expiry', async () => {
  const storage = memStorage();
  const store = tokenStore(storage);
  assert.equal(store.load(), null);
  store.save({ accessToken: 'old-access', refreshToken: 'made-up-refresh', expiresAtMs: 1_000_000 + 30_000 });
  let refreshes = 0;
  const fetchFn = async (url, init) => {
    refreshes += 1;
    assert.equal(form(init.body).refresh_token, 'made-up-refresh');
    return json(200, { access_token: 'new-access', expires_in: 3600 });
  };
  let now = 1_000_000;
  const tokenFn = store.tokenFn(fetchFn, 'cid', () => now);
  assert.equal(await tokenFn(), 'new-access'); // within 60 s of expiry -> refreshed
  assert.equal(refreshes, 1);
  now += 60_000;
  assert.equal(await tokenFn(), 'new-access'); // still fresh -> no new call
  assert.equal(refreshes, 1);
  assert.equal(store.load().refreshToken, 'made-up-refresh');
  assert.deepEqual(await refreshAccessToken(fetchFn, 'cid', 'made-up-refresh', 5), { accessToken: 'new-access', expiresAtMs: 5 + 3600000 });
  await assert.rejects(() => refreshAccessToken(fetchFn, 'cid', '', 0), /^Error: OG_DRIVE_BAD_INPUT/);
  const bad = async () => json(400, { error: 'invalid_grant' });
  await assert.rejects(() => refreshAccessToken(bad, 'cid', 'x', 0), /^Error: OG_DRIVE_AUTH_FAILED/);
  const empty = tokenStore(memStorage());
  await assert.rejects(() => empty.tokenFn(fetchFn, 'cid', () => 0)(), /^Error: OG_DRIVE_NOT_SIGNED_IN/);
});

test('og18_02_tokens_never_in_ledger_payloads', async () => {
  const dirty = { kind: 'drive', info: { accessToken: 'made-up-access', refresh_token: 'made-up-refresh', note: 'used made-up-access today', n: [1, { deviceCode: 'x' }] } };
  const clean = scrubTokens(dirty, ['made-up-access', 'made-up-refresh']);
  const text = JSON.stringify(clean);
  assert.ok(!text.includes('made-up-access') && !text.includes('made-up-refresh') && !text.includes('deviceCode'));
  assert.equal(clean.info.note, 'used [removed] today');
  // a sync run puts no token into the queue, and tokens only go to Google hosts
  const storage = memStorage();
  const store = tokenStore(storage);
  store.save({ accessToken: 'made-up-access', refreshToken: 'made-up-refresh', expiresAtMs: 9e12 });
  const urls = [];
  const drive = fakeDrive();
  const fetchFn = async (url, init) => { urls.push(url); return drive.fetch(url, init); };
  const files = driveFiles(fetchFn, store.tokenFn(fetchFn, 'cid', () => 0));
  const st = newSyncState(storage);
  st.playing = { key: 'ex-1', kind: 'channel', positionS: 5, channelKey: 'c1', label: 'Example News 24' };
  st.events = ['exit'];
  const out = await driveSync(st, { files, storage, device: 'tv-1', online: true }, 2_000_000);
  assert.ok(!JSON.stringify(out.queue).includes('made-up-access'));
  assert.ok(!(storage.getItem(QUEUE_KEY) || '').includes('made-up'));
  assert.ok(urls.length > 0 && urls.every((u) => /^https:\/\/www\.googleapis\.com\//.test(u)));
  // sign-out revokes at Google and deletes the tokens
  const seen = [];
  const res = await signOut(async (url, init) => { seen.push([url, form(init.body)]); return json(200, {}); }, store);
  assert.equal(res.revoked, true);
  assert.equal(seen[0][0], 'https://oauth2.googleapis.com/revoke');
  assert.equal(seen[0][1].token, 'made-up-refresh');
  assert.equal(store.load(), null);
  assert.ok(storage.getItem(TOKEN_KEY) === null);
  const failing = tokenStore(memStorage());
  failing.save({ accessToken: 'a', refreshToken: 'r', expiresAtMs: 1 });
  const r2 = await signOut(async () => { throw new Error('offline'); }, failing);
  assert.equal(r2.revoked, false);
  assert.equal(failing.load(), null);
});

// ---- an in-memory Drive for the tests ----
function fakeDrive() {
  const files = []; // {id, name, parent, mime, text}
  const stats = { creates: 0, updates: 0 };
  let n = 0;
  const drive = {
    files, stats,
    async fetch(url, init = {}) {
      const u = new URL(url);
      const method = init.method || 'GET';
      if (drive.failing) return json(503, {});
      if (u.pathname === '/drive/v3/files' && method === 'GET') {
        const q = u.searchParams.get('q');
        const name = /name='((?:[^'\\]|\\.)*)'/.exec(q);
        const parent = /'([^']+)' in parents/.exec(q)[1];
        const mime = /mimeType='([^']+)'/.exec(q);
        const since = /modifiedTime > '([^']+)'/.exec(q);
        const list = files.filter((f) => f.parent === parent
          && (!name || f.name === name[1].replace(/\\(.)/g, '$1'))
          && (!mime || f.mime === mime[1])
          && (!since || f.modified > Date.parse(since[1])));
        return json(200, { files: list.map((f) => ({ id: f.id, name: f.name })) });
      }
      if (u.pathname === '/drive/v3/files' && method === 'POST') {
        const b = JSON.parse(init.body);
        n += 1; stats.creates += 1;
        const f = { id: `id${n}`, name: b.name, parent: b.parents[0], mime: b.mimeType, text: '', modified: drive.now || 0 };
        files.push(f);
        return json(200, { id: f.id });
      }
      if (u.pathname.startsWith('/drive/v3/files/') && method === 'GET') {
        const f = files.find((x) => x.id === u.pathname.split('/').pop());
        return { ok: true, status: 200, text: async () => f.text, json: async () => JSON.parse(f.text) };
      }
      if (u.pathname.startsWith('/upload/drive/v3/files')) {
        const parts = init.body.split(/--ogboundary7f3a9c/).filter((p) => p.trim() && p.trim() !== '--');
        const meta = JSON.parse(parts[0].split('\r\n\r\n')[1]);
        const text = parts[1].split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '');
        if (method === 'POST') {
          n += 1; stats.creates += 1;
          files.push({ id: `id${n}`, name: meta.name, parent: meta.parents[0], mime: 'file', text, modified: drive.now || 0 });
          return json(200, { id: `id${n}` });
        }
        const f = files.find((x) => x.id === u.pathname.split('/').pop());
        f.text = text; f.modified = drive.now || 0; stats.updates += 1;
        return json(200, { id: f.id });
      }
      return json(404, {});
    },
  };
  return drive;
}
const authed = (drive) => driveFiles((url, init) => {
  assert.ok(/^Bearer /.test(init.headers.Authorization));
  return drive.fetch(url, init);
}, async () => 'made-up-access');

test('og18_03_creates_folders_once', async () => {
  const drive = fakeDrive();
  const files = authed(drive);
  const a = await files.ensureLayout();
  assert.equal(drive.stats.creates, 3);
  const b = await files.ensureLayout();
  assert.deepEqual(a, b);
  assert.equal(drive.stats.creates, 3);
  const again = authed(drive); // a new session finds the folders in Drive instead of making more
  assert.deepEqual(await again.ensureLayout(), a);
  assert.equal(drive.stats.creates, 3);
  assert.deepEqual(drive.files.map((f) => f.name), ['OmniGuide', 'Resume', 'Logs']);
  const broken = driveFiles(async () => json(401, {}), async () => 'x');
  await assert.rejects(() => broken.ensureLayout(), /^Error: OG_DRIVE_HTTP/);
});

test('og18_03_write_then_read_round_trip', async () => {
  const drive = fakeDrive();
  const files = authed(drive);
  const { root, resume } = await files.ensureLayout();
  assert.equal(await files.readJson('Favorites.json', root), null);
  await files.writeJson('Favorites.json', root, { channels: ['a', 'b'], updatedAt: '2026-11-14T00:00:00.000Z' });
  await files.writeJson('Favorites.json', root, { channels: ['a', 'b', 'c'], updatedAt: '2026-11-14T01:00:00.000Z' });
  assert.deepEqual((await files.readJson('Favorites.json', root)).channels, ['a', 'b', 'c']);
  assert.equal(drive.files.filter((f) => f.name === 'Favorites.json').length, 1);
  assert.equal(drive.stats.updates, 1);
  await files.writeJson("it's.json", resume, { ok: true });
  assert.deepEqual(await files.readJson("it's.json", resume), { ok: true });
  await assert.rejects(() => files.writeJson('x.json', root, undefined), /^Error: OG_DRIVE_BAD_INPUT/);
  drive.files.find((f) => f.name === 'Favorites.json').text = 'not json';
  await assert.rejects(() => files.readJson('Favorites.json', root), /^Error: OG_DRIVE_BAD_FILE/);
});

const playing = (pos) => ({ key: 'movie-1', kind: 'vod', positionS: pos, channelKey: 'c1', label: 'Example Movie' });

test('og18_04_writes_every_30s_and_on_exit', async () => {
  const drive = fakeDrive();
  const storage = memStorage();
  const net = { files: authed(drive), storage, device: 'phone-1', online: true };
  const resumeFile = () => drive.files.find((f) => f.name === 'movie-1.json');
  let s = newSyncState(storage);
  s.playing = playing(10);
  s = await driveSync(s, net, 1_000_000);                 // first position is written
  assert.equal(JSON.parse(resumeFile().text).positionS, 10);
  assert.equal(JSON.parse(resumeFile().text).device, 'phone-1');
  assert.equal(JSON.parse(resumeFile().text).watchedAt, new Date(1_000_000).toISOString());
  s.playing = playing(20);
  s = await driveSync(s, net, 1_010_000);                 // only 10 s later: nothing
  assert.equal(JSON.parse(resumeFile().text).positionS, 10);
  s = await driveSync(s, net, 1_030_000);                 // 30 s later: written
  assert.equal(JSON.parse(resumeFile().text).positionS, 20);
  const updates = drive.stats.updates;
  s = await driveSync(s, net, 1_060_000);                 // 30 s later but position did not change: nothing
  assert.equal(drive.stats.updates, updates);
  s.playing = playing(25);
  s.events = ['pause'];
  s = await driveSync(s, net, 1_062_000);                 // pause writes at once
  assert.equal(JSON.parse(resumeFile().text).positionS, 25);
  s.playing = playing(31);
  s.events = ['exit'];
  s.favorites = { channels: ['c1', 'c2'], dirty: true };
  s.ledger = { day: '2026-11-14', lines: ['{"a":1}', '{"a":2}'], dirty: true };
  const before = JSON.stringify(s);
  const out = await driveSync(s, net, 1_064_000);         // exit writes resume, favourites and the ledger day
  assert.equal(JSON.stringify(s), before);                // input left alone
  assert.equal(JSON.parse(resumeFile().text).positionS, 31);
  assert.deepEqual(JSON.parse(drive.files.find((f) => f.name === 'Favorites.json').text).channels, ['c1', 'c2']);
  assert.equal(drive.files.find((f) => f.name === 'ledger-2026-11-14.jsonl').text, '{"a":1}\n{"a":2}\n');
  assert.deepEqual(out.queue, []);
  assert.deepEqual(out.events, []);
  await assert.rejects(() => driveSync(null, net, 1), /^Error: OG_DRIVE_BAD_INPUT/);
  // the ledger day file otherwise waits 10 minutes
  let t = newSyncState(storage);
  t.ledger = { day: '2026-11-14', lines: ['{"b":1}'], dirty: true };
  t.lastLedgerMs = 5_000_000;
  t = await driveSync(t, net, 5_300_000);
  assert.equal(drive.files.filter((f) => f.name === 'ledger-2026-11-14.jsonl')[0].text, '{"a":1}\n{"a":2}\n');
  t = await driveSync(t, net, 5_600_000);
  assert.equal(drive.files.filter((f) => f.name === 'ledger-2026-11-14.jsonl')[0].text, '{"b":1}\n');
});

test('og18_04_queues_offline_and_flushes', async () => {
  const drive = fakeDrive();
  const storage = memStorage();
  const proxied = [];
  const net = { files: authed(drive), storage, device: 'tv-1', online: false, proxySync: async (rec) => { proxied.push(rec.key); } };
  let s = newSyncState(storage);
  s.playing = playing(10);
  s.events = ['pause'];
  s = await driveSync(s, net, 1_000_000);
  s.playing = playing(40);
  s.events = ['pause'];
  s = await driveSync(s, net, 1_100_000);                 // newest per file wins
  assert.equal(s.queue.length, 1);
  assert.equal(s.queue[0].body.positionS, 40);
  assert.equal(drive.files.length, 0);
  assert.equal(JSON.parse(storage.getItem(QUEUE_KEY)).length, 1);
  assert.equal(loadQueue(storage)[0].file, 'Resume/movie-1.json');
  const restarted = newSyncState(storage);                // a restart keeps the queue
  assert.equal(restarted.queue.length, 1);
  // Drive errors three times -> proxy is used for the resume item, and it stays queued
  net.online = true;
  drive.failing = true;
  s = await driveSync(s, net, 1_200_000);
  s = await driveSync(s, net, 1_210_000);
  assert.deepEqual(proxied, []);
  s = await driveSync(s, net, 1_220_000);
  assert.deepEqual(proxied, ['movie-1']);
  assert.equal(s.queue.length, 1);
  // Drive back: the queue uploads and empties
  drive.failing = false;
  s = await driveSync(s, net, 1_300_000);
  assert.deepEqual(s.queue, []);
  assert.equal(JSON.parse(drive.files.find((f) => f.name === 'movie-1.json').text).positionS, 40);
  assert.equal(JSON.parse(storage.getItem(QUEUE_KEY)).length, 0);
});

test('og18_04_start_merges_newest_and_recovery_reads_logs', async () => {
  const drive = fakeDrive();
  const files = authed(drive);
  const layout = await files.ensureLayout();
  const now = Date.parse('2026-11-14T12:00:00Z');
  drive.now = now - 3600_000;
  await files.writeJson('movie-1.json', layout.resume, { key: 'movie-1', watchedAt: '2026-11-14T11:00:00.000Z', positionS: 500 });
  await files.writeJson('show-2.json', layout.resume, { key: 'show-2', watchedAt: '2026-11-14T10:00:00.000Z', positionS: 70 });
  drive.now = now - 3 * 86400_000;
  await files.writeJson('old-3.json', layout.resume, { key: 'old-3', watchedAt: '2026-11-11T10:00:00.000Z', positionS: 1 });
  await files.writeJson('Favorites.json', layout.root, { channels: ['r1'], updatedAt: '2026-11-14T09:00:00.000Z' });
  const local = {
    resume: [{ key: 'movie-1', watchedAt: '2026-11-14T11:30:00.000Z', positionS: 600 }, { key: 'show-2', watchedAt: '2026-11-14T09:00:00.000Z', positionS: 5 }],
    favorites: { channels: ['l1'], updatedAt: '2026-11-14T08:00:00.000Z' },
  };
  const got = await driveLoad({ files, online: true }, now, local);
  assert.equal(got.source, 'drive');
  assert.deepEqual(got.resume.map((r) => [r.key, r.positionS]), [['movie-1', 600], ['show-2', 70]]);
  assert.deepEqual(got.favorites.channels, ['r1']);
  const off = await driveLoad({ files, online: false }, now, local);
  assert.equal(off.source, 'device');
  assert.equal(off.resume.length, 2);
  await files.writeText('ledger-2026-11-13.jsonl', layout.logs, '{"n":1}\n{"n":2}\n');
  await files.writeText('ledger-2026-11-14.jsonl', layout.logs, '{"n":3}\nbroken\n');
  const days = await remoteDaysFn(files)();
  assert.deepEqual(days, [[{ n: 3 }], [{ n: 1 }, { n: 2 }]]);
});

test('og18_05_qr_url_contains_user_code', () => {
  const url = signInUrl('ABCD-EFGH');
  assert.equal(url, 'https://www.google.com/device?user_code=ABCD-EFGH');
  const m = qrMatrix(url);
  assert.equal(m.length, 29); // version 3
  assert.ok(m.every((row) => row.length === 29));
  for (const [x, y] of [[0, 0], [22, 0], [0, 22]]) { // finder squares: dark corner, light ring, dark centre
    assert.equal(m[y][x], 1); assert.equal(m[y + 1][x + 1], 0); assert.equal(m[y + 3][x + 3], 1);
  }
  const svg = qrSvg(url);
  assert.ok(svg.startsWith('<svg') && svg.includes('viewBox="0 0 37 37"'));
  assert.equal(JSON.stringify(qrMatrix(url)), JSON.stringify(m));
  assert.throws(() => qrMatrix(''), /^Error: OG_QR_BAD_INPUT/);
  assert.throws(() => qrMatrix('x'.repeat(200)), /^Error: OG_QR_TOO_LONG/);
});

test('og18_05_not_set_up_message', () => {
  assert.equal(GOOGLE_CLIENT_ID, '');
  assert.ok(NOT_SET_UP_MESSAGE.includes("isn't set up yet"));
  const made = [];
  const doc = { createElement: (tag) => { const el = { tag, textContent: '', append: (x) => made.push(x), addEventListener() {} }; el.ownerDocument = doc; return el; } };
  const container = { ownerDocument: doc, textContent: 'old', append: (el) => made.push(el) };
  renderDriveSettings(container, { clientId: '', signedIn: false });
  assert.ok(made.some((el) => el.textContent === NOT_SET_UP_MESSAGE));
  assert.ok(!made.some((el) => el.tag === 'button'));
  made.length = 0;
  renderDriveSettings(container, { clientId: 'made-up-client', signedIn: false });
  assert.ok(made.some((el) => el.tag === 'button' && el.textContent === 'Sign in with Google'));
});
