// The video screen (Batch OG-5-03). DOM code: thin and not unit-tested.
// A native <video> (HLS plays natively on webOS and Android WebView), full screen, autoplay.

import { keyToAction } from './navigation.js';
import {
  nextFallback, streamEventPayload, volumeRamp, STALL_TIMEOUT_MS, VOLUME_RAMP_DB, VOLUME_RAMP_MS,
} from './player.js';

const INFO_MS = 4000;
const RAMP_STEP_MS = 100;

// options (all optional): health, now(), getVolume(channelKey), setVolume(channelKey, v), onBack(), onExhausted().
export function startPlayer(container, plan, ledgerAppend, options = {}) {
  const doc = container.ownerDocument;
  const now = options.now || (() => Date.now());
  const log = (summary, current, event) => {
    try {
      ledgerAppend('stream_event', summary, streamEventPayload(current, event));
    } catch (e) { /* the log must never stop the picture */ }
  };
  let health = options.health || {};
  let current = plan;
  let stallTimer = null;
  let infoTimer = null;
  let rampTimers = [];
  let stopped = false;

  container.textContent = '';
  container.tabIndex = 0;
  const video = doc.createElement('video');
  video.autoplay = true;
  video.playsInline = true;
  video.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;background:#000;object-fit:contain;';
  const info = doc.createElement('div');
  info.style.cssText = 'position:absolute;left:0;right:0;bottom:0;padding:16px 24px;background:rgba(0,0,0,.6);color:#fff;display:none;';
  container.append(video, info);

  function showInfo() {
    const nn = current.nowNext || {};
    info.textContent = [current.channelName, nn.now && `Now: ${nn.now.title}`, nn.next && `Next: ${nn.next.title}`]
      .filter(Boolean).join('  |  ');
    info.style.display = 'block';
    clearTimeout(infoTimer);
    infoTimer = setTimeout(() => { info.style.display = 'none'; }, INFO_MS);
  }

  function clearStall() {
    clearTimeout(stallTimer);
    stallTimer = null;
  }

  function armStall() {
    clearStall();
    stallTimer = setTimeout(() => onTrouble('stall'), STALL_TIMEOUT_MS);
  }

  function load(p) {
    current = p;
    video.src = p.url;
    const v = options.getVolume ? options.getVolume(p.channelKey) : 1;
    video.volume = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
    video.play().catch(() => {});
    armStall();
  }

  // Ramp the sound down 6 dB over 2 seconds, then switch.
  function switchTo(p, summary, event) {
    rampTimers.forEach(clearTimeout);
    rampTimers = [];
    clearStall();
    const steps = volumeRamp(video.volume, VOLUME_RAMP_DB, VOLUME_RAMP_MS, RAMP_STEP_MS);
    for (const s of steps) rampTimers.push(setTimeout(() => { if (!stopped) video.volume = s.volume; }, s.atMs));
    rampTimers.push(setTimeout(() => {
      if (stopped) return;
      load(p);
      log(summary, p, event);
      showInfo();
    }, VOLUME_RAMP_MS));
  }

  function onTrouble(why) {
    if (stopped) return;
    clearStall();
    try {
      const r = nextFallback(current, current.url, health, now());
      health = r.health;
      switchTo(r.plan, `Stream switched after ${why}`, 'source_switch');
    } catch (e) {
      log('All sources failed', current, 'all_failed');
      if (options.onExhausted) options.onExhausted(e);
    }
  }

  video.addEventListener('error', () => onTrouble('error'));
  video.addEventListener('stalled', armStall);
  video.addEventListener('waiting', armStall);
  video.addEventListener('playing', clearStall);
  video.addEventListener('volumechange', () => {
    if (options.setVolume && rampTimers.length === 0) options.setVolume(current.channelKey, video.volume);
  });

  function onKey(ev) {
    const a = keyToAction(ev.keyCode, ev.key);
    if (a === 'ok') showInfo();
    else if (a === 'back' && options.onBack) options.onBack();
    else if (a === 'play') video.play().catch(() => {});
    else if (a === 'pause') video.pause();
    else if (a === 'playpause') (video.paused ? video.play().catch(() => {}) : video.pause());
  }
  container.addEventListener('keydown', onKey);

  load(plan);
  log('Stream started', plan, 'start');
  showInfo();

  return {
    // A channel change: ramp down, then start the new plan.
    change(newPlan) { switchTo(newPlan, 'Channel changed', 'channel_change'); },
    stop() {
      if (stopped) return;
      stopped = true;
      clearStall();
      clearTimeout(infoTimer);
      rampTimers.forEach(clearTimeout);
      container.removeEventListener('keydown', onKey);
      video.pause();
      video.removeAttribute('src');
      video.load();
      log('Stream stopped', current, 'stop');
    },
  };
}
