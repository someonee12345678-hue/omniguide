// PIN pad and parental settings (Batch OG-9-05). DOM code: thin and not unit-tested.
import { checkPin, hashPin, changePin, pinAttemptReducer, INITIAL_PIN_STATE, LEVEL_WORDS, loadSettings, saveSettings } from './parental.js';

// Shows the pad; digits by number keys (48-57), arrow keys + OK, or touch. onResult(true|false) when finished.
export function showPinPad(container, { storage, nowMs = () => Date.now(), onResult }) {
  const doc = container.ownerDocument;
  let settings = loadSettings(storage);
  let state = { ...INITIAL_PIN_STATE, unlockedUntilMs: settings.unlockedUntilMs || 0 };
  let entered = '';
  container.textContent = '';
  const msg = doc.createElement('div');
  const dots = doc.createElement('div');
  const pad = doc.createElement('div');
  pad.style.cssText = 'display:grid;grid-template-columns:repeat(3,80px);gap:8px;';
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Del', '0', 'OK'];
  const render = () => { dots.textContent = '*'.repeat(entered.length) || '----'; };
  async function submit() {
    const t = nowMs();
    if (t < state.lockedUntilMs) { msg.textContent = 'Too many tries. Wait a few minutes.'; return; }
    let ok = false;
    try { ok = Boolean(settings.pin) && await checkPin(entered, settings.pin); } catch (e) { ok = false; }
    state = pinAttemptReducer(state, { ok, nowMs: t });
    entered = '';
    render();
    if (ok) {
      settings = { ...settings, unlockedUntilMs: state.unlockedUntilMs };
      saveSettings(storage, settings);
      cleanup();
      if (onResult) onResult(true);
    } else {
      msg.textContent = t < state.lockedUntilMs ? 'Too many tries. Wait a few minutes.' : 'Wrong PIN.';
    }
  }
  function press(k) {
    if (k === 'OK') submit();
    else if (k === 'Del') { entered = entered.slice(0, -1); render(); } else if (entered.length < 8) { entered += k; render(); }
  }
  for (const k of keys) {
    const b = doc.createElement('button');
    b.textContent = k;
    b.addEventListener('click', () => press(k));
    pad.append(b);
  }
  container.append(msg, dots, pad);
  const view = doc.defaultView;
  const onKey = (e) => {
    if (e.keyCode >= 48 && e.keyCode <= 57) press(String(e.keyCode - 48));
    else if (e.keyCode === 461 || e.keyCode === 8 || e.keyCode === 27) { cleanup(); if (onResult) onResult(false); }
  };
  function cleanup() { view.removeEventListener('keydown', onKey); }
  view.addEventListener('keydown', onKey);
  render();
  pad.firstChild.focus();
}

// Settings: on/off, maximum rating in words, block unrated, change PIN (old PIN needed).
export function renderParentalSettings(container, { storage, onBack }) {
  const doc = container.ownerDocument;
  let settings = loadSettings(storage);
  container.textContent = '';
  const title = doc.createElement('h1');
  title.textContent = 'Parental controls';
  const mk = (tag, text) => { const e = doc.createElement(tag); if (text) e.textContent = text; return e; };
  const on = mk('button');
  const max = mk('button');
  const unrated = mk('button');
  const pinBtn = mk('button', 'Change PIN');
  const note = mk('div');
  const save = () => { saveSettings(storage, settings); on.textContent = `Controls: ${settings.enabled ? 'On' : 'Off'}`; max.textContent = `Maximum rating: ${LEVEL_WORDS[settings.maxLevel]}`; unrated.textContent = `Block unrated: ${settings.blockUnrated ? 'Yes' : 'No'}`; };
  on.addEventListener('click', () => {
    if (!settings.enabled && !settings.pin) { note.textContent = 'Set a PIN first (Change PIN).'; return; }
    settings = { ...settings, enabled: !settings.enabled }; save();
  });
  max.addEventListener('click', () => { settings = { ...settings, maxLevel: (settings.maxLevel + 1) % LEVEL_WORDS.length }; save(); });
  unrated.addEventListener('click', () => { settings = { ...settings, blockUnrated: !settings.blockUnrated }; save(); });
  pinBtn.addEventListener('click', async () => {
    const view = doc.defaultView;
    try {
      if (settings.pin) {
        const oldPin = view.prompt('Old PIN');
        const next = view.prompt('New PIN (4 to 8 digits)');
        settings = { ...settings, pin: await changePin(oldPin || '', next || '', settings.pin) };
      } else {
        settings = { ...settings, pin: await hashPin(view.prompt('New PIN (4 to 8 digits)') || '') };
      }
      note.textContent = 'PIN saved.';
      save();
    } catch (e) { note.textContent = 'PIN not changed.'; }
  });
  container.append(title, on, max, unrated, pinBtn, note);
  save();
  const view = doc.defaultView;
  const onKey = (e) => { if (e.keyCode === 461 || e.keyCode === 8 || e.keyCode === 27) { view.removeEventListener('keydown', onKey); if (onBack) onBack(); } };
  view.addEventListener('keydown', onKey);
  on.focus();
}
