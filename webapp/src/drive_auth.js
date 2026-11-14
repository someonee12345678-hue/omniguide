// Google sign-in for TVs and limited-input devices (Batch OG-18-01, OG-18-02).
// Pure logic: fetch and clock are passed in. Tokens are never logged, never put in the ledger and only ever sent to Google.

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DEVICE_CODE_URL = 'https://oauth2.googleapis.com/device/code';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const TOKEN_KEY = 'og:drive-token';
export const REFRESH_MARGIN_MS = 60000;

function fail(code, detail) {
  return new Error(detail === undefined ? code : `${code}: ${detail}`);
}

function form(fields) {
  return new URLSearchParams(fields).toString();
}

async function postForm(fetchFn, url, fields) {
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form(fields),
  });
  let body = null;
  try {
    body = await res.json();
  } catch (e) {
    body = null;
  }
  return { ok: res.ok === true, status: res.status, body };
}

function needFetch(fetchFn) {
  if (typeof fetchFn !== 'function') throw fail('OG_DRIVE_BAD_ARGUMENT', 'fetchFn');
}

function needClientId(clientId) {
  if (typeof clientId !== 'string' || clientId.trim() === '') throw fail('OG_DRIVE_NOT_SET_UP', 'no client id');
}

// OG-18-01: -> {device_code, user_code, verification_url, expires_in, interval}
export async function startDeviceSignIn(fetchFn, clientId) {
  needFetch(fetchFn);
  needClientId(clientId);
  const r = await postForm(fetchFn, DEVICE_CODE_URL, { client_id: clientId, scope: DRIVE_SCOPE });
  const b = r.body;
  if (!r.ok || !b || typeof b.device_code !== 'string' || typeof b.user_code !== 'string' || typeof b.verification_url !== 'string') {
    throw fail('OG_DRIVE_HTTP', `device code ${r.status}`);
  }
  return {
    device_code: b.device_code,
    user_code: b.user_code,
    verification_url: b.verification_url,
    expires_in: Number.isFinite(b.expires_in) ? b.expires_in : 1800,
    interval: Number.isFinite(b.interval) && b.interval > 0 ? b.interval : 5,
  };
}

// clock = {nowMs(), sleepMs(ms) -> Promise}. -> {accessToken, refreshToken, expiresAtMs}
export async function pollSignIn(fetchFn, clientId, start, clock) {
  needFetch(fetchFn);
  needClientId(clientId);
  if (!start || typeof start.device_code !== 'string') throw fail('OG_DRIVE_BAD_ARGUMENT', 'start');
  if (!clock || typeof clock.nowMs !== 'function' || typeof clock.sleepMs !== 'function') throw fail('OG_DRIVE_BAD_ARGUMENT', 'clock');
  const deadline = clock.nowMs() + (Number.isFinite(start.expires_in) ? start.expires_in : 1800) * 1000;
  let intervalMs = (Number.isFinite(start.interval) && start.interval > 0 ? start.interval : 5) * 1000;
  for (;;) {
    await clock.sleepMs(intervalMs);
    if (clock.nowMs() > deadline) throw fail('OG_DRIVE_EXPIRED', 'code timed out');
    const r = await postForm(fetchFn, TOKEN_URL, {
      client_id: clientId,
      device_code: start.device_code,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    const b = r.body || {};
    if (typeof b.access_token === 'string') {
      return {
        accessToken: b.access_token,
        refreshToken: typeof b.refresh_token === 'string' ? b.refresh_token : '',
        expiresAtMs: clock.nowMs() + (Number.isFinite(b.expires_in) ? b.expires_in : 3600) * 1000,
      };
    }
    if (b.error === 'authorization_pending') continue;
    if (b.error === 'slow_down') { intervalMs += 5000; continue; }
    if (b.error === 'access_denied') throw fail('OG_DRIVE_DENIED', 'sign-in was declined');
    if (b.error === 'expired_token') throw fail('OG_DRIVE_EXPIRED', 'code timed out');
    throw fail('OG_DRIVE_HTTP', `token ${r.status}`);
  }
}

// OG-18-02
export async function refreshAccessToken(fetchFn, clientId, refreshToken, nowMs = Date.now()) {
  needFetch(fetchFn);
  needClientId(clientId);
  if (typeof refreshToken !== 'string' || refreshToken === '') throw fail('OG_DRIVE_BAD_ARGUMENT', 'refresh token');
  const r = await postForm(fetchFn, TOKEN_URL, { client_id: clientId, refresh_token: refreshToken, grant_type: 'refresh_token' });
  if (!r.ok || !r.body || typeof r.body.access_token !== 'string') throw fail('OG_DRIVE_HTTP', `refresh ${r.status}`);
  return {
    accessToken: r.body.access_token,
    expiresAtMs: nowMs + (Number.isFinite(r.body.expires_in) ? r.body.expires_in : 3600) * 1000,
  };
}

// Storage is the browser storage on webOS/browser; in the Android app the caller passes the bridge to the encrypted store.
export function tokenStore(storage) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    throw fail('OG_DRIVE_BAD_ARGUMENT', 'storage');
  }
  return {
    load() {
      try {
        const v = JSON.parse(storage.getItem(TOKEN_KEY) || 'null');
        return v && typeof v.accessToken === 'string' ? v : null;
      } catch (e) {
        return null;
      }
    },
    save(tokens) {
      if (!tokens || typeof tokens.accessToken !== 'string') throw fail('OG_DRIVE_BAD_ARGUMENT', 'tokens');
      storage.setItem(TOKEN_KEY, JSON.stringify({
        accessToken: tokens.accessToken,
        refreshToken: typeof tokens.refreshToken === 'string' ? tokens.refreshToken : '',
        expiresAtMs: Number.isFinite(tokens.expiresAtMs) ? tokens.expiresAtMs : 0,
      }));
    },
    clear() {
      storage.setItem(TOKEN_KEY, '');
    },
  };
}

// Returns tokenFn(): the current access token, refreshed when it is within 60 s of running out.
export function tokenProvider(fetchFn, clientId, store, nowFn = Date.now) {
  return async function tokenFn() {
    const t = store.load();
    if (!t) throw fail('OG_DRIVE_NOT_SIGNED_IN', 'no tokens');
    if (t.expiresAtMs - nowFn() > REFRESH_MARGIN_MS) return t.accessToken;
    if (!t.refreshToken) throw fail('OG_DRIVE_NOT_SIGNED_IN', 'token expired');
    const fresh = await refreshAccessToken(fetchFn, clientId, t.refreshToken, nowFn());
    store.save({ ...t, accessToken: fresh.accessToken, expiresAtMs: fresh.expiresAtMs });
    return fresh.accessToken;
  };
}

// Revokes at Google, then deletes the saved tokens (they are deleted even when Google can't be reached).
export async function signOut(fetchFn, store) {
  needFetch(fetchFn);
  const t = store.load();
  let revoked = false;
  if (t) {
    try {
      const r = await postForm(fetchFn, REVOKE_URL, { token: t.refreshToken || t.accessToken });
      revoked = r.ok;
    } catch (e) {
      revoked = false;
    }
  }
  store.clear();
  return { revoked };
}
