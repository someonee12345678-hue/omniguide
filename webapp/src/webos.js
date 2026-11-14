// LG webOS helpers (Batch OG-7). The bridge is injected: on the TV it wraps
// window.PalmServiceBridge; in tests it is a fake.

// The ID is checked on the Owner's TV during the hardware test.
export const LG_CHANNELS_APP_ID = 'com.webos.app.lgchannels';

function fail(code, detail) {
  return new Error(detail ? `${code}: ${detail}` : code);
}

// OG-7-01
export function isWebOs(env) {
  return !!env && env.PalmServiceBridge !== undefined && env.PalmServiceBridge !== null;
}

export function lunaCall(bridge, uri, params, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    if (typeof uri !== 'string' || !uri.startsWith('luna://')) {
      reject(fail('OG_BAD_LUNA', 'uri must start with luna://'));
      return;
    }
    if (!bridge || typeof bridge.call !== 'function') {
      reject(fail('OG_BAD_LUNA', 'bridge needs a call function'));
      return;
    }
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(fail('OG_LUNA_TIMEOUT'));
    }, timeoutMs);
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn(value);
    };
    try {
      bridge.call(uri, JSON.stringify(params === undefined ? {} : params), (response) => {
        let parsed = response;
        if (typeof response === 'string') {
          try {
            parsed = JSON.parse(response);
          } catch {
            finish(reject, fail('OG_LUNA_FAILED', 'answer was not JSON'));
            return;
          }
        }
        if (!parsed || typeof parsed !== 'object' || parsed.returnValue === false) {
          finish(reject, fail('OG_LUNA_FAILED', (parsed && (parsed.errorText || parsed.errorMessage)) || 'no answer'));
          return;
        }
        finish(resolve, parsed);
      });
    } catch (e) {
      finish(reject, fail('OG_LUNA_FAILED', e && e.message ? e.message : String(e)));
    }
  });
}

// OG-7-02
export async function openLgChannels(bridge, channelHint) {
  try {
    await lunaCall(bridge, 'luna://com.webos.applicationManager/launch', {
      id: LG_CHANNELS_APP_ID, params: { channelHint },
    });
    return { opened: true, reason: 'launched' };
  } catch (e) {
    return { opened: false, reason: e && e.message ? e.message : String(e) };
  }
}

// OG-7-03
export async function nativeTvPlaying(queryFn) {
  try {
    const answer = await queryFn();
    if (!answer || typeof answer !== 'object') return { known: false, playing: false };
    return { known: true, playing: answer.playing === true };
  } catch {
    return { known: false, playing: false };
  }
}

// OG-7-04
const HOUR_MS = 60 * 60 * 1000;
const FULL_GAP_MS = 20 * HOUR_MS;

function validTime(v) {
  return Number.isInteger(v) && v >= 0;
}

function localHour(nowMs, timeZone) {
  let text;
  try {
    text = new Intl.DateTimeFormat('en-CA', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(nowMs));
  } catch {
    throw fail('OG_BAD_TIME', 'unknown time zone');
  }
  return Number(text) % 24;
}

export function guideRefreshPlan(nowMs, lastFullMs, lastHourlyMs, timeZone = 'America/Vancouver') {
  if (!validTime(nowMs)) throw fail('OG_BAD_TIME', 'nowMs must be a whole number of milliseconds');
  for (const v of [lastFullMs, lastHourlyMs]) {
    if (v !== null && v !== undefined && !validTime(v)) throw fail('OG_BAD_TIME', 'last refresh times must be whole numbers or empty');
  }
  const hour = localHour(nowMs, timeZone);
  const neverFull = lastFullMs === null || lastFullMs === undefined;
  if (hour >= 3 && hour < 5 && (neverFull || nowMs - lastFullMs > FULL_GAP_MS)) return 'full7day';
  const stamps = [lastFullMs, lastHourlyMs].filter((v) => v !== null && v !== undefined);
  const newest = stamps.length ? Math.max(...stamps) : null;
  if (newest === null || nowMs - newest > HOUR_MS) return 'hourly';
  return 'none';
}
