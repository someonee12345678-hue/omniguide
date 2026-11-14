// "US channels" heading and the US settings on screen (Batch OG-16-04, OG-16-05). DOM code: thin and not unit-tested.
import { PROXY_BADGE, PROXY_OFFLINE_MESSAGE } from './georoute.js';

// options: sections (from splitSections), proxyOnline (true/false/undefined), onPick(channel).
export function renderUsSection(container, options) {
  const doc = container.ownerDocument;
  container.textContent = '';
  if (!options.sections || options.sections.showUs !== true) return;
  const heading = doc.createElement('h2');
  heading.textContent = options.sections.usHeading;
  container.append(heading);
  if (options.proxyOnline === false) {
    const note = doc.createElement('div');
    note.textContent = PROXY_OFFLINE_MESSAGE;
    container.append(note);
  }
  for (const ch of options.sections.us) {
    const card = doc.createElement('button');
    card.textContent = `${ch.name} (US)`;
    const badge = doc.createElement('span');
    badge.textContent = options.proxyOnline === false ? '' : ` ${PROXY_BADGE}`;
    card.append(badge);
    card.addEventListener('click', () => { if (options.onPick) options.onPick(ch); });
    container.append(card);
  }
}

// options: settings, onChange(newSettings), onTest() -> Promise<{ok, message}>, onBack().
export function renderUsSettings(container, options) {
  const doc = container.ownerDocument;
  let settings = { ...options.settings };
  container.textContent = '';
  const toggle = doc.createElement('button');
  const showToggle = () => { toggle.textContent = `Enable US Content Access: ${settings.usAccess ? 'On' : 'Off'}`; };
  showToggle();
  toggle.addEventListener('click', () => {
    settings = { ...settings, usAccess: !settings.usAccess };
    showToggle();
    if (options.onChange) options.onChange(settings);
  });
  const address = doc.createElement('input');
  address.placeholder = 'Proxy address (https://...)';
  address.value = settings.proxyBase || '';
  const key = doc.createElement('input');
  key.type = 'password';
  key.placeholder = 'Proxy key';
  key.value = settings.proxyKey || '';
  const save = () => {
    settings = { ...settings, proxyBase: address.value.trim(), proxyKey: key.value.trim() };
    if (options.onChange) options.onChange(settings);
  };
  address.addEventListener('change', save);
  key.addEventListener('change', save);
  const result = doc.createElement('div');
  const test = doc.createElement('button');
  test.textContent = 'Test US proxy';
  test.addEventListener('click', async () => {
    save();
    result.textContent = 'Testing...';
    const answer = await options.onTest();
    result.textContent = answer.ok ? 'US proxy is working' : answer.message;
  });
  const back = doc.createElement('button');
  back.textContent = 'Back';
  back.addEventListener('click', () => { if (options.onBack) options.onBack(); });
  container.append(toggle, address, key, test, result, back);
}
