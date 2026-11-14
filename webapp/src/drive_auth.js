// Google sign-in for TVs and limited-input devices, and token handling (Batch OG-18-01, OG-18-02).
// Pure logic: fetchFn, storage and the clock are passed in. Tokens are never logged and only ever sent to Google.
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DEVICE_CODE_URL = 'https://oauth2.googleapis.com/device/code';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const TOKEN_KEY = 'og:drive-token';
export const REFRESH_MARGIN_MS = 60000;

function form(obj) {
  return Object.keys(obj).map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(obj[k])}`).join('&');
}

async function postForm(fetchFn, url, obj) {
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form(obj),
  });
  let body = {};
  try { body = await res.json(); } catch (e) { body = {}; }
  return { ok: res.ok === true, status: res.status, body };
}

function needClientId(clientId) {
  if (typeof clientId !== 'string' || clientId.trim() === '') {
    throw new Error('OG_DRIVE_NOT_SET_UP: Google Drive sync is not set up yet (no client ID).');
  }
}

// -> {deviceCode, userCode, verificationUrl, expiresIn, interval}
export async function startDeviceSignIn(fetchFn, clientId) {
  needClientId(clientId);
  const r = await postForm(fetchFn, DEVICE_CODE_URL, { client_id: clientId, scope: DRIVE_SCOPE });
  const b = r.body;
  if (!r.ok || !b.device_code || !b.user_code) {
    throw new Error(`OG_DRIVE_AUTH_FAILED: Google did not start the sign-in (${b.error || r.status}).`);
  }
  return {
    deviceCode: b.device_code,
    userCode: b.user_code,
    verificationUrl: b.verification_url || b.verification_uri || 'https://www.google.com/device',
    expiresIn: Number(b.expires_in) || 1800,
    interval: Number(b.interval) || 5,
  };
}

// clock: { nowMs(), sleepMs(ms) -> Promise }. Returns {accessToken, refreshToken, expiresAtMs}.
export async function pollSignIn(fetchFn, clientId, flow, clock) {
  needClientId(clientId);
  if (!flow || !flow.deviceCode || !clock || typeof clock.nowMs !== 'function' || typeof clock.sleepMs !== 'function') {
    throw new Error('OG_DRIVE_BAD_INPUT: pollSignIn needs the sign-in flow and a clock.');
  }
  let intervalS = flow.interval || 5;
  const deadline = clock.nowMs() + flow.expiresIn * 1000;
  for (;;) {
    await clock.sleepMs(intervalS * 1000);
    if (clock.nowMs() > deadline) throw new Error('OG_DRIVE_EXPIRED: the sign-in code ran out; start again.');
    const r = await postForm(fetchFn, TOKEN_URL, {
      client_id: clientId,
      device_code: flow.deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    const b = r.body;
    if (r.ok && b.access_token) {
      return {
        accessToken: b.access_token,
        refreshToken: b.refresh_token || '',
        expiresAtMs: clock.nowMs() + (Number(b.expires_in) || 3600) * 1000,
      };
    }
    if (b.error === 'authorization_pending') continue;
    if (b.error === 'slow_down') { intervalS += 5; continue; }
    if (b.error === 'access_denied') throw new Error('OG_DRIVE_DENIED: sign-in was not allowed.');
    if (b.error === 'expired_token') throw new Error('OG_DRIVE_EXPIRED: the sign-in code ran out; start again.');
    throw new Error(`OG_DRIVE_AUTH_FAILED: Google refused the sign-in (${b.error || r.status}).`);
  }
}

// -> {accessToken, expiresAtMs}
export async function refreshAccessToken(fetchFn, clientId, refreshToken, nowMs) {
  needClientId(clientId);
  if (typeof refreshToken !== 'string' || refreshToken === '') {
    throw new Error('OG_DRIVE_BAD_INPUT: no refresh token; sign in again.');
  }
  const r = await postForm(fetchFn, TOKEN_URL, {
    client_id: clientId, refresh_token: refreshToken, grant_type: 'refresh_token',
  });
  if (!r.ok || !r.body.access_token) {
    throw new Error(`OG_DRIVE_AUTH_FAILED: could not refresh the sign-in (${r.body.error || r.status}).`);
  }
  return { accessToken: r.body.access_token, expiresAtMs: nowMs + (Number(r.body.expires_in) || 3600) * 1000 };
}

// storage: { getItem, setItem, removeItem? }. On the Android app this storage is the bridge to the Keystore store.
export function tokenStore(storage) {
  return {
    load() {
      try {
        const t = JSON.parse(storage.getItem(TOKEN_KEY) || 'null');
        return t && t.refreshToken ? t : null;
      } catch (e) { return null; }
    },
    save(tokens) {
      storage.setItem(TOKEN_KEY, JSON.stringify({
        accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAtMs: tokens.expiresAtMs,
      }));
    },
    clear() {
      if (typeof storage.removeItem === 'function') storage.removeItem(TOKEN_KEY);
      else storage.setItem(TOKEN_KEY, '');
    },
    // Returns an async function giving a valid access token, refreshing it first when it is about to expire.
    tokenFn(fetchFn, clientId, nowFn) {
      return async () => {
        const t = this.load();
        if (!t) throw new Error('OG_DRIVE_NOT_SIGNED_IN: sign in to Google Drive first.');
        const now = nowFn();
        if (t.accessToken && t.expiresAtMs - now > REFRESH_MARGIN_MS) return t.accessToken;
        const fresh = await refreshAccessToken(fetchFn, clientId, t.refreshToken, now);
        this.save({ accessToken: fresh.accessToken, refreshToken: t.refreshToken, expiresAtMs: fresh.expiresAtMs });
        return fresh.accessToken;
      };
    },
  };
}

// Revokes the sign-in at Google, then deletes the tokens from this device (deleted even if Google can't be reached).
export async function signOut(fetchFn, store) {
  const t = store.load();
  let revoked = false;
  if (t) {
    try {
      const r = await postForm(fetchFn, REVOKE_URL, { token: t.refreshToken || t.accessToken });
      revoked = r.ok;
    } catch (e) { revoked = false; }
  }
  store.clear();
  return { revoked };
}

// Removes any token from a value before it can reach the ledger (keys and exact token strings).
export function scrubTokens(value, secrets = []) {
  const bad = new Set(['accessToken', 'refreshToken', 'access_token', 'refresh_token', 'deviceCode', 'device_code', 'token']);
  const list = secrets.filter((s) => typeof s === 'string' && s !== '');
  const walk = (v) => {
    if (typeof v === 'string') return list.reduce((s, x) => s.split(x).join('[removed]'), v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v)) if (!bad.has(k)) out[k] = walk(v[k]);
      return out;
    }
    return v;
  };
  return walk(value);
}
