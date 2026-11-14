// Batch OG-8: player states, failure classes, live edge and warm-up. Pure logic: no DOM.

function fail(code, text) {
  return new Error(`${code}: ${text}`);
}

export const PLAYBACK_STATES = Object.freeze(['loading', 'playing', 'buffering', 'error']);
export const PLAYBACK_EVENTS = Object.freeze(['start', 'playing', 'waiting', 'stalled', 'error', 'retry', 'fallback']);
const GENERIC_MESSAGE = 'Playback failed. Please try again.';

// OG-8-01
export function playbackReducer(state, event) {
  if (event === null || typeof event !== 'object' || !PLAYBACK_EVENTS.includes(event.type)) {
    throw fail('OG_BAD_EVENT', 'unknown playback event');
  }
  const status = state && PLAYBACK_STATES.includes(state.status) ? state.status : 'loading';
  switch (event.type) {
    case 'start':
    case 'retry':
    case 'fallback':
      return { status: 'loading' };
    case 'playing':
      return { status: 'playing' };
    case 'waiting':
    case 'stalled':
      return status === 'playing' || status === 'buffering' ? { status: 'buffering' } : { status };
    default: // error
      return {
        status: 'error',
        code: event.code === undefined ? null : event.code,
        message: typeof event.message === 'string' && event.message ? event.message : GENERIC_MESSAGE,
        canRetry: event.canRetry === undefined ? true : Boolean(event.canRetry),
      };
  }
}

export const SOURCE_RETRY_MS = 5000;

// OG-8-02 (addendum 6): what kind of failure this is, the words to show and what to do next.
// `service` (optional) is the service label that names the source in the message.
// `retriesDone` (optional) is how many times the same source was already retried.
export function classifyFailure({
  mediaErrorCode, online = true, probeOk = true, proxyUsed = false, proxyHealthy = true, service = 'This source', retriesDone = 0,
} = {}) {
  if (proxyUsed && (proxyHealthy === false)) {
    return { kind: 'PROXY_DOWN', message: 'Your US proxy is offline.', icon: 'proxy', action: 'show_error', retryAfterMs: null };
  }
  if (online === false || probeOk === false) {
    return { kind: 'NETWORK', message: 'Network issue: check your Wi-Fi.', icon: 'wifi_slash', action: 'wait_online', retryAfterMs: null };
  }
  if (mediaErrorCode === 3 || mediaErrorCode === 4) {
    return { kind: 'FORMAT', message: 'This format won\'t play on this device. Switching source...', icon: 'film_strip', action: 'fallback_queue', retryAfterMs: null };
  }
  const retried = Number.isInteger(retriesDone) && retriesDone >= 1;
  return {
    kind: 'SOURCE_UNAVAILABLE',
    message: `${service} isn't responding. Trying again in 5 seconds...`,
    icon: 'broken_link',
    action: retried ? 'fallback_queue' : 'retry_same_source',
    retryAfterMs: retried ? null : SOURCE_RETRY_MS,
  };
}

// OG-8-03
export function liveEdgeTarget(seekableStart, seekableEnd, holdBackS = 3) {
  if (!Number.isFinite(seekableStart) || !Number.isFinite(seekableEnd) || seekableEnd <= seekableStart) return null;
  const hold = Number.isFinite(holdBackS) && holdBackS >= 0 ? holdBackS : 3;
  return Math.max(seekableStart, seekableEnd - hold);
}

export const LIVE_BEHIND_LIMIT_S = 30;
export function fellBehindLiveEdge(currentTime, seekableEnd) {
  return Number.isFinite(currentTime) && Number.isFinite(seekableEnd) && seekableEnd - currentTime > LIVE_BEHIND_LIMIT_S;
}

// OG-8-04: warm the playlist of the previous and next channel (text only, at most once per 60 s each).
const warmedAt = new Map();
export const WARM_INTERVAL_MS = 60000;

export function bestUrl(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.streamUrl === 'string') return entry.streamUrl;
  if (typeof entry.url === 'string') return entry.url;
  if (Array.isArray(entry.sources) && entry.sources.length && typeof entry.sources[0].streamUrl === 'string') return entry.sources[0].streamUrl;
  return null;
}

export async function warmNeighbours(channelList, index, fetchFn, nowMs = Date.now(), memory = warmedAt) {
  if (!Array.isArray(channelList)) throw fail('OG_BAD_CHANNELS', 'channelList must be an array');
  if (!Number.isInteger(index) || index < 0 || index >= channelList.length) throw fail('OG_BAD_INDEX', 'index is outside the channel list');
  if (typeof fetchFn !== 'function') throw fail('OG_BAD_FETCH', 'fetchFn must be a function');
  const n = channelList.length;
  const wanted = [];
  for (const i of [(index - 1 + n) % n, (index + 1) % n]) {
    const url = i === index ? null : bestUrl(channelList[i]);
    if (url && !wanted.includes(url)) wanted.push(url);
  }
  const warmed = [];
  for (const url of wanted.slice(0, 2)) {
    const last = memory.get(url);
    if (last !== undefined && nowMs - last < WARM_INTERVAL_MS) continue;
    memory.set(url, nowMs);
    try {
      const r = await fetchFn(url);
      if (r && r.ok === false) continue;
      warmed.push(url);
    } catch (e) {
      // a failed warm-up is ignored
    }
  }
  return warmed;
}
