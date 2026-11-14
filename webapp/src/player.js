// Playback plans, fallbacks, volume ramp, now line and casting rules (Batch OG-5, with the OmniGuide addendum).
// Pure logic: no DOM, no network, no globals. Checks never change their input.

import { pickBestSource } from './channels.js';

export const STALL_TIMEOUT_MS = 15000; // a stream that stalls this long moves to the next source
export const VOLUME_RAMP_DB = 6; // channel change or source switch: drop 6 dB ...
export const VOLUME_RAMP_MS = 2000; // ... over 2 seconds before switching

function fail(code, detail) {
  return new Error(detail === undefined ? code : `${code}: ${detail}`);
}

const MIME_HLS = 'application/x-mpegURL';
const MIME_DASH = 'application/dash+xml';
const MIME_MP4 = 'video/mp4';

// The mime for a stream URL, by the end of its path (query and fragment ignored). Unknown endings count as HLS.
function mimeFor(url) {
  const path = String(url).split(/[?#]/)[0].toLowerCase();
  if (path.endsWith('.mpd')) return MIME_DASH;
  if (path.endsWith('.mp4')) return MIME_MP4;
  return MIME_HLS;
}

function planItem(s) {
  return {
    url: s.streamUrl,
    source: s.source,
    sourceChannelId: s.sourceChannelId,
    mime: mimeFor(s.streamUrl),
  };
}

// OG-5-01
export function playbackPlan(channelEntry, health, canPlay, env = {}) {
  if (channelEntry === null || typeof channelEntry !== 'object' || !Array.isArray(channelEntry.sources)
    || channelEntry.sources.length === 0) {
    throw fail('OG_NO_PLAYABLE_FORMAT', 'channel has no sources');
  }
  if (typeof canPlay !== 'function') throw fail('OG_NO_PLAYABLE_FORMAT', 'canPlay must be a function');
  const isWebOs = !!(env && env.isWebOs === true);
  const skipped = [];
  const playable = [];
  for (const s of channelEntry.sources) {
    if (!s || typeof s.streamUrl !== 'string' || s.drm === true) continue;
    if (canPlay(mimeFor(s.streamUrl)) === true) playable.push(s);
    else skipped.push({ source: s.source, sourceChannelId: s.sourceChannelId, reason: 'FORMAT' });
  }
  if (playable.length === 0) {
    if (isWebOs && channelEntry.sources.some((s) => s && s.source === 'lg')) {
      return { kind: 'launch_lg_channels', channelKey: channelEntry.key };
    }
    throw fail('OG_NO_PLAYABLE_FORMAT', 'no source this device can play');
  }
  const rest = [...playable];
  const ordered = [];
  while (rest.length > 0) {
    const best = pickBestSource(rest, health);
    ordered.push(best);
    rest.splice(rest.indexOf(best), 1);
  }
  const [first, ...others] = ordered.map(planItem);
  return {
    ...first,
    channelKey: channelEntry.key,
    channelName: channelEntry.name,
    fallbacks: others,
    skipped,
  };
}

// OG-5-02
export function nextFallback(plan, failedUrl, health, nowMs) {
  if (plan === null || typeof plan !== 'object' || typeof plan.url !== 'string' || !Array.isArray(plan.fallbacks)) {
    throw fail('OG_BAD_PLAN', 'plan');
  }
  const all = [plan, ...plan.fallbacks];
  const failed = all.find((p) => p.url === failedUrl);
  if (!failed) throw fail('OG_BAD_PLAN', 'failedUrl is not part of the plan');
  const old = health && typeof health === 'object' ? health : {};
  const key = `${failed.source}:${failed.sourceChannelId}`;
  const before = old[key] && Number.isFinite(old[key].failures) ? old[key].failures : 0;
  const newHealth = { ...old, [key]: { failures: before + 1, lastFailureMs: nowMs } };
  const remaining = plan.fallbacks.filter((p) => p.url !== failedUrl);
  if (failedUrl !== plan.url) {
    // A fallback failed while the plan was still on its first source: keep the plan, drop that fallback.
    return { plan: { ...plan, fallbacks: remaining }, health: newHealth };
  }
  if (remaining.length === 0) throw fail('OG_ALL_SOURCES_FAILED', 'no source is left');
  const [first, ...others] = remaining;
  return { plan: { ...plan, ...first, fallbacks: others }, health: newHealth };
}

// OG-5-03: what goes into the log for a stream event. Source and channel key only, never a URL or query string.
export function streamEventPayload(plan, event) {
  if (plan === null || typeof plan !== 'object') throw fail('OG_BAD_PLAN', 'plan');
  return { event: String(event), source: plan.source, channelKey: plan.channelKey };
}

// OG-5-03 (addendum): volume steps for a drop of dropDb over durationMs.
export function volumeRamp(startVolume, dropDb, durationMs, stepMs) {
  const num = (n) => typeof n === 'number' && Number.isFinite(n);
  if (!num(startVolume) || startVolume < 0 || startVolume > 1) throw fail('OG_BAD_VOLUME', 'startVolume must be 0 to 1');
  if (!num(dropDb) || dropDb < 0) throw fail('OG_BAD_VOLUME', 'dropDb');
  if (!num(durationMs) || durationMs <= 0) throw fail('OG_BAD_VOLUME', 'durationMs');
  if (!num(stepMs) || stepMs <= 0 || stepMs > durationMs) throw fail('OG_BAD_VOLUME', 'stepMs');
  const round3 = (v) => Math.round(v * 1000) / 1000;
  const out = [];
  for (let t = 0; t < durationMs; t += stepMs) {
    out.push({ atMs: t, volume: round3(startVolume * 10 ** ((-dropDb * (t / durationMs)) / 20)) });
  }
  out.push({ atMs: durationMs, volume: round3(startVolume * 10 ** (-dropDb / 20)) });
  return out;
}

// OG-5-04: where the vertical "now" line sits in the guide window (0 to 100), or null when now is outside it.
export function nowLinePct(startMs, hours, nowMs) {
  const num = (n) => typeof n === 'number' && Number.isFinite(n);
  if (!num(startMs) || !num(nowMs)) throw fail('OG_BAD_WINDOW', 'times must be numbers');
  if (!num(hours) || hours < 1 || hours > 6) throw fail('OG_BAD_WINDOW', 'hours must be 1 to 6');
  const span = hours * 3600000;
  if (nowMs < startMs || nowMs > startMs + span) return null;
  return Math.round(((nowMs - startMs) / span) * 10000) / 100;
}

// OG-5-05
export function castAvailability(env) {
  if (env === null || typeof env !== 'object' || Array.isArray(env)) throw fail('OG_BAD_ENV', 'env');
  for (const k of ['isAndroidApp', 'isFireTv', 'isWebOs', 'hasCastBridge']) {
    if (typeof env[k] !== 'boolean') throw fail('OG_BAD_ENV', k);
  }
  if (env.isWebOs) return { chromecast: false, reason: 'TV_IS_THE_SCREEN' };
  if (env.isFireTv) return { chromecast: false, reason: 'FIRE_TV_NOT_SUPPORTED' };
  if (!env.isAndroidApp) return { chromecast: false, reason: 'NOT_ANDROID_APP' };
  if (!env.hasCastBridge) return { chromecast: false, reason: 'NO_CAST_BRIDGE' };
  return { chromecast: true, reason: 'OK' };
}

// OG-5-05 (addendum): while casting, the phone or TV stops its own sound.
export function localAudioWhenCasting(castActive) {
  if (typeof castActive !== 'boolean') throw fail('OG_BAD_ENV', 'castActive must be true or false');
  return castActive ? { muted: true, paused: true } : { muted: false, paused: false };
}
