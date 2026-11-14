// The video screen (Batch OG-5-03). DOM code: thin and not unit-tested.
// A native <video> (HLS plays natively on webOS and Android WebView), full screen, autoplay.

import { keyToAction } from './navigation.js';
import {
  nextFallback, streamEventPayload, volumeRamp, STALL_TIMEOUT_MS, VOLUME_RAMP_DB, VOLUME_RAMP_MS,
} from './player.js';
import { attributionText } from './attribution.js';
import { decideRecovery, blackScreenSuspected } from './recovery.js';
import { playbackReducer, classifyFailure, liveEdgeTarget, fellBehindLiveEdge, warmNeighbours } from './playback_state.js';

const INFO_MS = 4000;
const RAMP_STEP_MS = 100;

// options (all optional): health, now(), getVolume(channelKey), setVolume(channelKey, v), onBack(), onExhausted().
export function startPlayer(container, plan, ledgerAppend, options = {}) {
  const doc = container.ownerDocument;
  const now = options.now || (() => Date.now());
  const log = (summary, current, event) => {
    try {
      ledgerAppend('stream_event', summary, { ...streamEventPayload(current, event), atMs: now() });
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
  const overlay = doc.createElement('div');
  overlay.style.cssText = 'position:absolute;inset:0;display:none;align-items:center;justify-content:center;flex-direction:column;color:#fff;font-size:28px;text-align:center;';
  const retryButton = doc.createElement('button');
  retryButton.textContent = 'Retry';
  retryButton.style.display = 'none';
  overlay.append(doc.createElement('div'), retryButton);
  // OG-11-02: source credit, bottom-right, for the whole time a stream plays.
  const credit = doc.createElement('div');
  credit.style.cssText = `position:absolute;right:12px;bottom:12px;padding:4px 8px;background:rgba(0,0,0,.5);color:#fff;font-size:${options.isTv === false ? 12 : 18}px;pointer-events:none;z-index:1;`;
  const refreshButton = doc.createElement('button');
  refreshButton.textContent = 'Refresh stream';
  refreshButton.style.cssText = 'margin-left:16px;';
  container.append(video, overlay, info, credit);
  let ui = { status: 'loading' };
  let jumped = false;
  let resets = {};
  let samples = [];
  let sampler = null;

  function setUi(event) {
    ui = playbackReducer(ui, event);
    const text = overlay.firstChild;
    if (ui.status === 'loading') text.textContent = 'Connecting...';
    else if (ui.status === 'buffering') text.textContent = 'Buffering...';
    else if (ui.status === 'error') text.textContent = ui.message;
    overlay.style.display = ui.status === 'playing' ? 'none' : 'flex';
    retryButton.style.display = ui.status === 'error' && ui.canRetry ? 'inline-block' : 'none';
    if (ui.status === 'error' && ui.canRetry) retryButton.focus();
  }

  function jumpToLiveEdge() {
    const r = video.seekable;
    if (!r || r.length === 0) return;
    const t = liveEdgeTarget(r.start(0), r.end(r.length - 1));
    if (t !== null) video.currentTime = t;
  }

  function warm() {
    if (!options.channels || !Number.isInteger(options.index)) return;
    warmNeighbours(options.channels, options.index, options.fetchFn || ((u) => fetch(u))).catch(() => {});
  }

  function showCredit() {
    try { credit.textContent = attributionText(current); } catch (e) { credit.textContent = ''; }
  }

  // OG-11-04: pause, remove src, load(), wait 500 ms, set the same URL, play(). A failed play() counts as an error.
  function resetPlayer() {
    clearStall();
    video.pause();
    video.removeAttribute('src');
    video.load();
    setTimeout(() => {
      if (stopped) return;
      video.src = current.url;
      video.play().catch(() => onTrouble('error'));
      armStall();
    }, 500);
  }

  function showInfo() {
    const nn = current.nowNext || {};
    let credited = '';
    try { credited = attributionText(current); } catch (e) { credited = ''; }
    info.textContent = [current.channelName, credited, nn.now && `Now: ${nn.now.title}`, nn.next && `Next: ${nn.next.title}`]
      .filter(Boolean).join('  |  ');
    info.append(refreshButton);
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
    resets = {};
    samples = [];
    showCredit();
    video.src = p.url;
    const v = options.getVolume ? options.getVolume(p.channelKey) : 1;
    video.volume = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
    video.play().catch(() => {});
    jumped = false;
    setUi({ type: 'start' });
    armStall();
    warm();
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
    const code = why === 'black_screen' ? 'black_screen' : (why === 'error' && video.error ? video.error.code : why);
    const key = `${current.source}:${current.sourceChannelId}`;
    const left = (current.fallbacks || []).length;
    if (decideRecovery(code, { resetsForThisSource: resets[key] || 0, fallbacksLeft: left }) === 'reset') {
      resets[key] = (resets[key] || 0) + 1;
      log('Stream reset after ' + why, current, 'source_reset');
      resetPlayer();
      return;
    }
    try {
      const r = nextFallback(current, current.url, health, now());
      health = r.health;
      switchTo(r.plan, `Stream switched after ${why}`, 'source_switch');
    } catch (e) {
      log('All sources failed', current, 'all_failed');
      const f = classifyFailure({ mediaErrorCode: video.error ? video.error.code : undefined, online: options.online ? options.online() : true, service: current.source });
      setUi({ type: 'error', code: video.error ? video.error.code : null, message: f.message, canRetry: true });
      if (options.onExhausted) options.onExhausted(e);
    }
  }

  video.addEventListener('error', () => onTrouble('error'));
  video.addEventListener('stalled', () => { setUi({ type: 'stalled' }); armStall(); });
  video.addEventListener('waiting', () => { setUi({ type: 'waiting' }); armStall(); });
  video.addEventListener('playing', () => { clearStall(); setUi({ type: 'playing' }); });
  refreshButton.addEventListener('click', () => { log('Stream refreshed', current, 'source_reset'); resetPlayer(); });
  // OG-11-05: a sample every 2 s while playing.
  sampler = setInterval(() => {
    if (stopped || video.paused || ui.status !== 'playing') { samples = []; return; }
    samples.push({ atMs: now(), currentTime: video.currentTime, videoWidth: video.videoWidth, readyState: video.readyState });
    samples = samples.slice(-6);
    if (blackScreenSuspected(samples)) { samples = []; onTrouble('black_screen'); }
  }, 2000);
  video.addEventListener('loadedmetadata', () => { if (!jumped) { jumped = true; jumpToLiveEdge(); } });
  video.addEventListener('timeupdate', () => {
    const r = video.seekable;
    if (r && r.length && fellBehindLiveEdge(video.currentTime, r.end(r.length - 1))) jumpToLiveEdge();
  });
  retryButton.addEventListener('click', () => { setUi({ type: 'retry' }); load(current); });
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
      clearInterval(sampler);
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
