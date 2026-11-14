// The "Resume where you left off" banner (Batch OG-17-05). Pure helpers are exported; only showResumeBanner touches the page.

export const DISMISSED_KEY = 'og:resume-dismissed';
const DEVICE_NAMES = { phone: 'phone', tv: 'TV', browser: 'browser' };

// Clock time like "7:42 PM" in the viewer's own time zone.
export function clockText(ms) {
  const d = new Date(ms);
  const h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
}

// "Resume <label> — watched on your <device> at <time>"; a live channel reads "Back to <label> — ...".
export function bannerText(item, timeText = clockText(item && item.watchedAtMs)) {
  if (!item || typeof item.label !== 'string') throw new Error('OG_RESUME_BAD_ARGUMENT: item');
  const lead = item.kind === 'channel' ? 'Back to' : 'Resume';
  return `${lead} ${item.label} — watched on your ${DEVICE_NAMES[item.device] || item.device} at ${timeText}`;
}

function readDismissed(storage) {
  try {
    const parsed = JSON.parse(storage.getItem(DISMISSED_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

// A dismissed offer is remembered by key and the time it was watched; watching it again later makes a new offer.
export function dismissOffer(storage, item) {
  const all = readDismissed(storage);
  all[item.key] = item.watchedAtMs;
  storage.setItem(DISMISSED_KEY, JSON.stringify(all));
}

export function isDismissed(storage, item) {
  const at = readDismissed(storage)[item.key];
  return Number.isFinite(at) && at >= item.watchedAtMs;
}

// The offer to show, or null when there is none or it was dismissed.
export function offerToShow(offer, storage) {
  return offer && !isDismissed(storage, offer) ? offer : null;
}

// options: {storage, onResume(item), timeText?}. OK (or a click) on Resume resumes: at positionS for on-demand, or tunes the channel (the caller decides).
export function showResumeBanner(container, offer, options) {
  const item = offerToShow(offer, options.storage);
  if (!item) return null;
  const banner = document.createElement('div');
  banner.className = 'resume-banner';
  banner.setAttribute('role', 'dialog');
  const text = document.createElement('p');
  text.textContent = bannerText(item, options.timeText);
  const close = () => banner.remove();
  const resume = document.createElement('button');
  resume.type = 'button';
  resume.textContent = 'Resume';
  resume.addEventListener('click', () => {
    dismissOffer(options.storage, item);
    close();
    options.onResume(item);
  });
  const later = document.createElement('button');
  later.type = 'button';
  later.textContent = 'Not now';
  later.addEventListener('click', () => {
    dismissOffer(options.storage, item);
    close();
  });
  banner.append(text, resume, later);
  container.prepend(banner);
  resume.focus();
  return banner;
}
