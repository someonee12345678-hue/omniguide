// Player recovery (Batch OG-11-04, OG-11-05, OG-11-06). Pure logic: no DOM, no network, no globals.

import { pickBestSource } from './channels.js';
import { sourceLabel } from './attribution.js';

function fail(code, detail) {
  return new Error(detail === undefined ? code : `${code}: ${detail}`);
}

export const BLACK_SCREEN_MS = 8000;
export const MIN_SAMPLES = 4;
export const CYCLE_WAIT_MS = 30000;

// OG-11-04. errorCode: media error code (2 network, 3 decode, 4 format) or 'black_screen'.
export function decideRecovery(errorCode, history) {
  if (history === null || typeof history !== 'object') throw fail('OG_BAD_HISTORY', 'history');
  const resets = Number.isFinite(history.resetsForThisSource) ? history.resetsForThisSource : 0;
  const left = Number.isFinite(history.fallbacksLeft) ? history.fallbacksLeft : 0;
  const resettable = errorCode === 3 || errorCode === 'black_screen';
  if (resettable && resets < 1) return 'reset';
  return left > 0 ? 'fallback' : 'give_up';
}

// OG-11-05. samples: [{atMs, currentTime, videoWidth, readyState}] taken every 2 s while playing.
export function blackScreenSuspected(samples) {
  if (!Array.isArray(samples) || samples.length < MIN_SAMPLES) return false;
  const s = samples.filter((x) => x && Number.isFinite(x.atMs)).sort((a, b) => a.atMs - b.atMs);
  if (s.length < MIN_SAMPLES) return false;
  const last = s[s.length - 1];
  const window = s.filter((x) => last.atMs - x.atMs <= BLACK_SCREEN_MS);
  if (window.length < MIN_SAMPLES || last.atMs - window[0].atMs < BLACK_SCREEN_MS) return false;
  const first = window[0];
  const noPicture = window.every((x) => x.videoWidth === 0) && last.currentTime > first.currentTime;
  const frozen = window.every((x) => x.readyState >= 3) && last.currentTime <= first.currentTime;
  return noPicture || frozen;
}

// OG-11-06: every playable source for the channel: the session-locked one first, then pickBestSource order.
export function fallbackQueue(channelEntry, health, sessionLock) {
  if (channelEntry === null || typeof channelEntry !== 'object' || !Array.isArray(channelEntry.sources)) {
    throw fail('OG_NO_PLAYABLE_SOURCE', 'channel');
  }
  const rest = channelEntry.sources.filter((s) => s && s.drm !== true);
  if (rest.length === 0) throw fail('OG_NO_PLAYABLE_SOURCE', 'no playable source');
  const ordered = [];
  while (rest.length > 0) {
    const best = pickBestSource(rest, health);
    ordered.push(best);
    rest.splice(rest.indexOf(best), 1);
  }
  const lockKey = sessionLock && typeof sessionLock === 'object' ? sessionLock[channelEntry.key] : sessionLock;
  if (typeof lockKey === 'string') {
    const i = ordered.findIndex((s) => `${s.source}:${s.sourceChannelId}` === lockKey || s.source === lockKey);
    if (i > 0) ordered.unshift(ordered.splice(i, 1)[0]);
  }
  return ordered;
}

// Moves on from a failed source. Returns the next source, or {wait: ms} after a full pass (once), or null.
// state: {failed: [keys], cycled: bool}. Returns {next, state, waitMs}.
export function nextInQueue(queue, failedSource, state) {
  if (!Array.isArray(queue) || queue.length === 0) throw fail('OG_NO_PLAYABLE_SOURCE', 'queue');
  const keyOf = (s) => `${s.source}:${s.sourceChannelId}`;
  const failedKey = typeof failedSource === 'string' ? failedSource : keyOf(failedSource || {});
  if (!queue.some((s) => keyOf(s) === failedKey)) throw fail('OG_BAD_PLAN', 'failed source is not in the queue');
  const st = state && typeof state === 'object' ? state : { failed: [], cycled: false };
  const failed = st.failed.includes(failedKey) ? [...st.failed] : [...st.failed, failedKey];
  const untried = queue.find((s) => !failed.includes(keyOf(s)));
  if (untried) return { next: untried, state: { failed, cycled: st.cycled }, waitMs: 0 };
  if (!st.cycled) return { next: queue[0], state: { failed: [], cycled: true }, waitMs: CYCLE_WAIT_MS };
  return { next: null, state: { failed, cycled: true }, waitMs: 0 };
}

// "Trying <service> (3 of 5)..."
export function tryingText(queue, source) {
  const i = queue.findIndex((s) => s.source === source.source && s.sourceChannelId === source.sourceChannelId);
  if (i === -1) throw fail('OG_BAD_PLAN', 'source is not in the queue');
  return `Trying ${sourceLabel(source.source)} (${i + 1} of ${queue.length})...`;
}

export function lockSource(sessionLock, channelKey, source) {
  return { ...(sessionLock || {}), [channelKey]: `${source.source}:${source.sourceChannelId}` };
}
