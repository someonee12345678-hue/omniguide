import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  startDeviceSignIn, pollSignIn, refreshAccessToken, tokenStore, tokenProvider, signOut, TOKEN_KEY,
} from '../src/drive_auth.js';
import { driveFiles, driveSync, loadFromDrive, remoteDaysFn, safeName, QUEUE_KEY } from '../src/drive_sync.js';
import { qrUrl, qrMatrix, driveScreenText, NOT_SET_UP_TEXT, SIGNED_IN_TEXT } from '../src/drive_view.js';
import { GOOGLE_CLIENT_ID } from '../src/config.js';

const T0 = 1_760_000_000_000;
const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); } };
};
const jsonRes = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

// A tiny in-memory Google Drive.
function fakeDrive() {
  const files = []; // {id,name,parents,mimeType,text,modifiedTime}
  let n = 0;
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET' });
    assert.ok(/^Bearer /.test((init.headers || {}).Authorization || ''), 'token sent');
    const u = new URL(url);
    if (u.pathname === '/drive/v3/files' && !init.method) {
      const qs = u.searchParams.get('q');
      let out = files.filter((f) => !f.trashed);
      const name = /name='((?:[^'\\]|\\.)*)'/.exec(qs);
      if (name) out = out.filter((f) => f.name === name[1].replace(/\\(.)/g, '$1'));
      const parent = /'([^']+)' in parents/.exec(qs);
      if (parent) out = out.filter((f) => f.parents.includes(parent[1]));
      const mime = /mimeType='([^']+)'/.exec(qs);
      if (mime) out = out.filter((f) => f.mimeType === mime[1]);
      const since = /modifiedTime > '([^']+)'/.exec(qs);
      if (since) out = out.filter((f) => f.modifiedTime > since[1]);
      out = out.sort((a, b) => (a.name < b.name ? 1 : -1));
      return jsonRes({ files: out.map((f) => ({ id: f.id, name: f.name, modifiedTime: f.modifiedTime })) });
    }
    if (u.pathname === '/drive/v3/files' && init.method === 'POST') {
      const meta = JSON.parse(init.body);
      n += 1;
      files.push({ id: `id${n}`, name: meta.name, parents: meta.parents, mimeType: meta.mimeType, text: '', modifiedTime: new Date(T0).toISOString() });
      return jsonRes({ id: `id${n}` });
    }
    if (u.pathname.startsWith('/drive/v3/files/') && u.searchParams.get('alt') === 'media') {
      const f = files.find((x) => x.id === u.pathname.split('/').pop());
      return f ? jsonRes(f.text) : jsonRes({}, 404);
    }
    if (u.pathname.startsWith('/upload/drive/v3/files')) {
      const parts = init.body.split(/--og_boundary_7f3a/);
      const meta = JSON.parse(parts[1].split('\r\n\r\n')[1].trim());
      const text = parts[2].split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '');
      const id = u.pathname.split('/')[5];
      let f = id ? files.find((x) => x.id === id) : null;
      if (!f) {
        n += 1;
        f = { id: `id${n}`, name: meta.name, parents: meta.parents, mimeType: meta.mimeType };
        files.push(f);
      }
      f.text = text;
      f.modifiedTime = new Date(T0).toISOString();
      return jsonRes({ id: f.id });
    }
    return jsonRes({}, 404);
  };
  return { files, calls, fetchFn };
}
const tokenFn = async () => 'made-up-access-token';

function formBody(init) {
  return Object.fromEntries(new URLSearchParams(init.body));
}

test('og18_01_device_flow_until_approved', async () => {
  console.log('Canary check: DRIVE = ONE -> tap');
  const seen = [];
  let polls = 0;
  const fetchFn = async (url, init) => {
    seen.push(url);
    if (url.endsWith('/device/code')) {
      const b = formBody(init);
      assert.equal(b.client_id, 'made-up-client.apps.example.com');
      assert.equal(b.scope, 'https://www.googleapis.com/auth/drive.file');
      return jsonRes({ device_code: 'dev-1', user_code: 'ABCD-EFGH', verification_url: 'https://www.google.com/device', expires_in: 1800, interval: 5 });
    }
    polls += 1;
    const b = formBody(init);
    assert.equal(b.grant_type, 'urn:ietf:params:oauth:grant-type:device_code');
    assert.equal(b.device_code, 'dev-1');
    return polls < 3 ? jsonRes({ error: 'authorization_pending' }, 428)
      : jsonRes({ access_token: 'made-up-access', refresh_token: 'made-up-refresh', expires_in: 3600 });
  };
  const start = await startDeviceSignIn(fetchFn, 'made-up-client.apps.example.com');
  assert.equal(start.user_code, 'ABCD-EFGH');
  let now = T0;
  const sleeps = [];
  const clock = { nowMs: () => now, sleepMs: async (ms) => { sleeps.push(ms); now += ms; } };
  const t = await pollSignIn(fetchFn, 'made-up-client.apps.example.com', start, clock);
  assert.deepEqual(sleeps, [5000, 5000, 5000]);
  assert.equal(t.accessToken, 'made-up-access');
  assert.equal(t.refreshToken, 'made-up-refresh');
  assert.equal(t.expiresAtMs, now + 3600000);
  await assert.rejects(() => startDeviceSignIn(fetchFn, ''), /^Error: OG_DRIVE_NOT_SET_UP/);
  await assert.rejects(() => startDeviceSignIn(null, 'x'), /OG_DRIVE_BAD_ARGUMENT/);
});

test('og18_01_handles_slow_down_and_denied', async () => {
  const mk = (answers) => {
    let i = 0;
    return async () => jsonRes(answers[Math.min(i++, answers.length - 1)], 400);
  };
  let now = T0;
  const sleeps = [];
  const clock = { nowMs: () => now, sleepMs: async (ms) => { sleeps.push(ms); now += ms; } };
  const start = { device_code: 'd', expires_in: 1800, interval: 5 };
  const ok = { access_token: 'a', refresh_token: 'r', expires_in: 3600 };
  const t = await pollSignIn(mk([{ error: 'slow_down' }, { error: 'authorization_pending' }, ok]), 'cid', start, clock);
  assert.equal(t.accessToken, 'a');
  assert.deepEqual(sleeps, [5000, 10000, 10000]);
  await assert.rejects(() => pollSignIn(mk([{ error: 'access_denied' }]), 'cid', start, clock), /^Error: OG_DRIVE_DENIED/);
  await assert.rejects(() => pollSignIn(mk([{ error: 'expired_token' }]), 'cid', start, clock), /^Error: OG_DRIVE_EXPIRED/);
  await assert.rejects(() => pollSignIn(mk([{ error: 'authorization_pending' }]), 'cid', { device_code: 'd', expires_in: 20, interval: 5 }, clock), /^Error: OG_DRIVE_EXPIRED/);
  await assert.rejects(() => pollSignIn(mk([{}]), 'cid', { interval: 5 }, clock), /OG_DRIVE_BAD_ARGUMENT/);
});

test('og18_02_refreshes_before_expiry', async () => {
  const storage = memStorage();
  const store = tokenStore(storage);
  assert.equal(store.load(), null);
  store.save({ accessToken: 'old-access', refreshToken: 'made-up-refresh', expiresAtMs: T0 + 30000 });
  let now = T0;
  let refreshes = 0;
  const fetchFn = async (url, init) => {
    if (url.endsWith('/revoke')) return jsonRes({}, 200);
    refreshes += 1;
    const b = formBody(init);
    assert.equal(b.grant_type, 'refresh_token');
    assert.equal(b.refresh_token, 'made-up-refresh');
    return jsonRes({ access_token: 'new-access', expires_in: 3600 });
  };
  const tf = tokenProvider(fetchFn, 'cid', store, () => now);
  assert.equal(await tf(), 'new-access'); // only 30 s left: refreshed
  assert.equal(refreshes, 1);
  now += 1000;
  assert.equal(await tf(), 'new-access');
  assert.equal(refreshes, 1);
  assert.equal(store.load().refreshToken, 'made-up-refresh');
  const r = await refreshAccessToken(fetchFn, 'cid', 'made-up-refresh', T0);
  assert.equal(r.expiresAtMs, T0 + 3600000);
  await assert.rejects(() => refreshAccessToken(fetchFn, 'cid', '', T0), /OG_DRIVE_BAD_ARGUMENT/);
  await assert.rejects(() => refreshAccessToken(async () => jsonRes({ error: 'invalid_grant' }, 400), 'cid', 'r', T0), /OG_DRIVE_HTTP/);
  const out = await signOut(fetchFn, store);
  assert.equal(out.revoked, true);
  assert.equal(store.load(), null);
  assert.equal(storage.getItem(TOKEN_KEY), '');
  await assert.rejects(() => tokenProvider(fetchFn, 'cid', store, () => now)(), /OG_DRIVE_NOT_SIGNED_IN/);
});

test('og18_02_tokens_never_in_ledger_payloads', async () => {
  const drive = fakeDrive();
  const files = driveFiles(drive.fetchFn, tokenFn);
  const layout = await files.ensureLayout();
  const logged = [];
  const broken = async () => jsonRes({}, 500);
  const net = {
    files: driveFiles(broken, tokenFn), layout, storage: memStorage(), signedIn: () => true, online: () => true,
    log: (kind, payload) => logged.push({ kind, payload }),
  };
  await driveSync({ event: 'pause', playing: { key: 'k1', kind: 'channel', positionS: 5 } }, net, T0);
  net.files = files;
  await driveSync({ event: 'pause', playing: { key: 'k1', kind: 'channel', positionS: 6 } }, net, T0 + 1000);
  assert.ok(logged.length >= 2);
  const text = JSON.stringify(logged);
  assert.ok(!text.includes('made-up-access-token'));
  assert.ok(!/Bearer|refresh|access_token/i.test(text));
  const failing = driveFiles(async () => { throw new Error('made-up-access-token leaked?'); }, tokenFn);
  await assert.rejects(() => failing.ensureFolder('OmniGuide'), /leaked/); // transport errors pass through; driveSync keeps only the code
  const logged2 = [];
  await driveSync({ event: 'pause', playing: { key: 'k2', kind: 'channel', positionS: 1 } },
    { ...net, files: failing, storage: memStorage(), log: (k, p) => logged2.push(p) }, T0);
  assert.ok(!JSON.stringify(logged2).includes('made-up-access-token'));
});

test('og18_03_creates_folders_once', async () => {
  const drive = fakeDrive();
  const a = driveFiles(drive.fetchFn, tokenFn);
  const first = await a.ensureLayout();
  const again = await a.ensureLayout();
  assert.deepEqual(first, again);
  const b = driveFiles(drive.fetchFn, tokenFn); // a new session finds the same folders
  assert.deepEqual(await b.ensureLayout(), first);
  const folders = drive.files.filter((f) => f.mimeType === 'application/vnd.google-apps.folder');
  assert.deepEqual(folders.map((f) => f.name).sort(), ['Logs', 'OmniGuide', 'Resume']);
  assert.equal(drive.files.find((f) => f.name === 'Resume').parents[0], first.root);
  await assert.rejects(() => a.ensureFolder(''), /OG_DRIVE_BAD_ARGUMENT/);
  await assert.rejects(() => a.ensureFolder('a/b'), /OG_DRIVE_BAD_ARGUMENT/);
  assert.throws(() => driveFiles(null, tokenFn), /OG_DRIVE_BAD_ARGUMENT/);
  assert.equal(safeName('epg:example news/1'), 'epg_example_news_1');
});

test('og18_03_write_then_read_round_trip', async () => {
  const drive = fakeDrive();
  const files = driveFiles(drive.fetchFn, tokenFn);
  const { resume } = await files.ensureLayout();
  assert.equal(await files.readJson('k.json', resume), null);
  await files.writeJson('k.json', resume, { key: 'k', positionS: 10 });
  assert.deepEqual(await files.readJson('k.json', resume), { key: 'k', positionS: 10 });
  await files.writeJson('k.json', resume, { key: 'k', positionS: 20 }); // update, not a second file
  assert.deepEqual(await files.readJson('k.json', resume), { key: 'k', positionS: 20 });
  assert.equal(drive.files.filter((f) => f.name === 'k.json').length, 1);
  await assert.rejects(() => files.writeJson('k.json', resume, 'text'), /OG_DRIVE_BAD_ARGUMENT/);
  await assert.rejects(() => driveFiles(async () => jsonRes({}, 401), tokenFn).readJson('k.json', resume), /^Error: OG_DRIVE_HTTP: 401/);
  drive.files.find((f) => f.name === 'k.json').text = '{not json';
  await assert.rejects(() => files.readJson('k.json', resume), /OG_DRIVE_BAD_FILE/);
});

function netFor(drive, extra = {}) {
  const files = driveFiles(drive.fetchFn, tokenFn);
  return { files, storage: memStorage(), signedIn: () => true, online: () => true, ...extra };
}

test('og18_04_writes_every_30s_and_on_exit', async () => {
  const drive = fakeDrive();
  const net = netFor(drive, {
    todayEntries: () => [{ entry_id: 'E1', kind: 'app_start' }],
  });
  const item = (positionS) => ({ key: 'epg:example_news_24', kind: 'channel', positionS, channelKey: 'epg:example_news_24', label: 'Example News 24', device: 'tv' });
  let s = { playing: item(10), favourites: { channels: ['a'] }, favouritesDirty: true };
  s = await driveSync(s, net, T0);
  const resumeFile = () => drive.files.find((f) => f.name === 'epg_example_news_24.json');
  assert.equal(JSON.parse(resumeFile().text).positionS, 10);
  assert.equal(JSON.parse(resumeFile().text).watchedAt, new Date(T0).toISOString());
  assert.deepEqual(JSON.parse(drive.files.find((f) => f.name === 'Favorites.json').text).channels, ['a']);
  assert.ok(drive.files.find((f) => f.name.startsWith('ledger-')).text.includes('app_start'));
  // 10 s later: nothing new is written
  s = { ...s, playing: item(20) };
  s = await driveSync(s, net, T0 + 10000);
  assert.equal(JSON.parse(resumeFile().text).positionS, 10);
  // 30 s later: written
  s = { ...s, playing: item(40) };
  s = await driveSync(s, net, T0 + 30000);
  assert.equal(JSON.parse(resumeFile().text).positionS, 40);
  // same position at the next 30 s: not rewritten
  const before = drive.calls.length;
  s = await driveSync(s, net, T0 + 61000);
  assert.equal(drive.calls.length, before);
  // pause writes at once; exit writes the ledger day file at once
  s = await driveSync({ ...s, playing: item(55), event: 'pause' }, net, T0 + 62000);
  assert.equal(JSON.parse(resumeFile().text).positionS, 55);
  await driveSync({ ...s, playing: item(70), event: 'exit' }, net, T0 + 63000);
  assert.equal(JSON.parse(resumeFile().text).positionS, 70);
  assert.equal(s.queued, 0);
  await assert.rejects(() => driveSync({ playing: { key: '', positionS: 1 } }, net, T0), /OG_DRIVE_BAD_STATE/);
  await assert.rejects(() => driveSync({ playing: { key: 'k', positionS: -5 } }, net, T0), /OG_DRIVE_BAD_STATE/);
  await assert.rejects(() => driveSync(null, net, T0), /OG_DRIVE_BAD_STATE/);
  await assert.rejects(() => driveSync({}, {}, T0), /OG_DRIVE_BAD_ARGUMENT/);
});

test('og18_04_queues_offline_and_flushes', async () => {
  const drive = fakeDrive();
  let online = false;
  const proxied = [];
  const net = netFor(drive, { online: () => online, proxy: { writeResume: async (item) => { proxied.push(item); } } });
  const item = (positionS) => ({ key: 'k1', kind: 'channel', positionS, channelKey: 'c', label: 'L', device: 'phone' });
  let s = await driveSync({ event: 'pause', playing: item(5) }, net, T0);
  s = await driveSync({ ...s, event: 'pause', playing: item(9) }, net, T0 + 1000);
  assert.equal(s.queued, 1); // newest per file wins
  assert.equal(JSON.parse(net.storage.getItem(QUEUE_KEY))['Resume/k1.json'].payload.positionS, 9);
  assert.equal(drive.files.length, 0);
  online = true;
  s = await driveSync({ ...s, playing: null }, net, T0 + 2000);
  assert.equal(s.queued, 0);
  assert.equal(JSON.parse(drive.files.find((f) => f.name === 'k1.json').text).positionS, 9);
  assert.equal(proxied.length, 0);
  // Drive failing 3 times -> the proxy keeps the resume item
  const bad = netFor(drive, { storage: memStorage(), proxy: { writeResume: async (it) => { proxied.push(it); } } });
  bad.files = driveFiles(async () => jsonRes({}, 500), tokenFn);
  let t = await driveSync({ event: 'pause', playing: item(11) }, bad, T0);
  t = await driveSync({ ...t, playing: null }, bad, T0 + 1);
  assert.equal(proxied.length, 0);
  t = await driveSync({ ...t, playing: null }, bad, T0 + 2);
  assert.equal(proxied.length, 1);
  assert.equal(proxied[0].positionS, 11);
  assert.equal(t.queued, 0);
  // not signed in: proxy straight away; with no proxy the change just waits
  const out = netFor(drive, { storage: memStorage(), signedIn: () => false, proxy: { writeResume: async (it) => { proxied.push(it); } } });
  await driveSync({ event: 'pause', playing: item(12) }, out, T0);
  assert.equal(proxied.length, 2);
  const lone = netFor(drive, { storage: memStorage(), signedIn: () => false });
  assert.equal((await driveSync({ event: 'pause', playing: item(13) }, lone, T0)).queued, 1);
});

test('og18_04_start_merge_and_logs_for_recovery', async () => {
  const drive = fakeDrive();
  const files = driveFiles(drive.fetchFn, tokenFn);
  const layout = await files.ensureLayout();
  await files.writeJson('a.json', layout.resume, { key: 'a', positionS: 50, watchedAt: '2026-11-14T10:00:00.000Z' });
  await files.writeJson('b.json', layout.resume, { key: 'b', positionS: 5, watchedAt: '2026-11-14T09:00:00.000Z' });
  await files.writeJson('Favorites.json', layout.root, { channels: ['x', 'y'], updatedAt: '2026-11-14T10:00:00.000Z' });
  const local = { resume: [{ key: 'a', positionS: 10, watchedAt: '2026-11-14T11:00:00.000Z' }], favourites: { channels: ['x'], updatedAt: '2026-11-14T08:00:00.000Z' } };
  const r = await loadFromDrive(files, layout, local, T0);
  assert.deepEqual(r.resume.map((x) => [x.key, x.positionS]), [['a', 10], ['b', 5]]);
  assert.deepEqual(r.favourites.channels, ['x', 'y']);
  await files.writeText('ledger-2026-11-13.jsonl', layout.logs, '{"entry_id":"E1"}\n{"entry_id":"E2"}\n', 'application/x-ndjson');
  await files.writeText('notes.txt', layout.logs, 'ignore me');
  const days = await remoteDaysFn(files, layout)();
  assert.deepEqual(days.map((d) => d.map((e) => e.entry_id)), [['E1', 'E2']]);
  await assert.rejects(() => loadFromDrive(null, layout, local, T0), /OG_DRIVE_BAD_ARGUMENT/);
});

test('og18_05_qr_url_contains_user_code', () => {
  assert.equal(qrUrl('ABCD-EFGH'), 'https://www.google.com/device?user_code=ABCD-EFGH');
  assert.throws(() => qrUrl('bad code&x=1'), /OG_DRIVE_BAD_ARGUMENT/);
  assert.throws(() => qrUrl(''), /OG_DRIVE_BAD_ARGUMENT/);
  const m = qrMatrix(qrUrl('ABCD-EFGH'));
  assert.equal(m.length, 29); // version 3
  assert.ok(m.every((row) => row.length === 29));
  // finder pattern corners are dark, timing pattern alternates
  assert.equal(m[0][0], true);
  assert.equal(m[3][3], true);
  assert.equal(m[6][8], true);
  assert.equal(m[6][9], false);
  assert.throws(() => qrMatrix(''), /OG_QR_BAD_TEXT/);
  assert.throws(() => qrMatrix('x'.repeat(200)), /OG_QR_TOO_LONG/);
});

test('og18_05_not_set_up_message', () => {
  assert.equal(GOOGLE_CLIENT_ID, '');
  assert.equal(driveScreenText(GOOGLE_CLIENT_ID, false), NOT_SET_UP_TEXT);
  assert.match(NOT_SET_UP_TEXT, /isn't set up yet/);
  assert.equal(driveScreenText('made-up-client', true), SIGNED_IN_TEXT);
  assert.equal(driveScreenText('made-up-client', false), 'Sync with Google Drive');
  assert.equal(driveScreenText(undefined, true), NOT_SET_UP_TEXT);
});
