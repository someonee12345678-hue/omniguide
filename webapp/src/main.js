// OmniGuide shared app entry point. Batches OG-1 onward add the ledger, channels,
// guide, player and remote-control navigation as modules in this folder.
import { validateSourceChannel } from './channels.js';
import { renderGrid } from './grid_view.js';
import { dedupeChannels, filterForRegion } from './channels.js';
import { createLedgerStore, recover } from './state.js';

export const APP_VERSION = '0.1.0';

// Made-up demo channels (OG-4-05) until real sources are wired in.
export const DEMO_CHANNELS = Object.freeze([
  { source: 'samsung', sourceChannelId: 'demo-1', name: 'Example News 24', number: 101, logoUrl: 'https://example.com/logo1.png', groups: ['Demo'], streamUrl: 'https://example.com/demo1.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Morning Report' },
  { source: 'samsung', sourceChannelId: 'demo-2', name: 'Example World News', number: 102, logoUrl: 'https://example.com/logo2.png', groups: ['Demo'], streamUrl: 'https://example.com/demo2.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Evening Bulletin' },
  { source: 'samsung', sourceChannelId: 'demo-3', name: 'Example Sports One', number: 103, logoUrl: 'https://example.com/logo3.png', groups: ['Demo'], streamUrl: 'https://example.com/demo3.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Match Highlights' },
  { source: 'samsung', sourceChannelId: 'demo-4', name: 'Example Sports Two', number: 104, logoUrl: 'https://example.com/logo4.png', groups: ['Demo'], streamUrl: 'https://example.com/demo4.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Live Game' },
  { source: 'samsung', sourceChannelId: 'demo-5', name: 'Example Movies Plus', number: 105, logoUrl: 'https://example.com/logo5.png', groups: ['Demo'], streamUrl: 'https://example.com/demo5.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Feature Film' },
  { source: 'samsung', sourceChannelId: 'demo-6', name: 'Example Classic Films', number: 106, logoUrl: 'https://example.com/logo6.png', groups: ['Demo'], streamUrl: 'https://example.com/demo6.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Black and White Night' },
  { source: 'samsung', sourceChannelId: 'demo-7', name: 'Example Kids Zone', number: 107, logoUrl: 'https://example.com/logo7.png', groups: ['Demo'], streamUrl: 'https://example.com/demo7.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Story Time' },
  { source: 'samsung', sourceChannelId: 'demo-8', name: 'Example Cartoon Time', number: 108, logoUrl: 'https://example.com/logo8.png', groups: ['Demo'], streamUrl: 'https://example.com/demo8.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Funny Cartoons' },
  { source: 'samsung', sourceChannelId: 'demo-9', name: 'Example Music Hits', number: 109, logoUrl: 'https://example.com/logo9.png', groups: ['Demo'], streamUrl: 'https://example.com/demo9.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Top Ten' },
  { source: 'samsung', sourceChannelId: 'demo-10', name: 'Example Cooking Today', number: 110, logoUrl: 'https://example.com/logo10.png', groups: ['Demo'], streamUrl: 'https://example.com/demo10.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Easy Dinners' },
  { source: 'samsung', sourceChannelId: 'demo-11', name: 'Example Nature Wild', number: 111, logoUrl: 'https://example.com/logo11.png', groups: ['Demo'], streamUrl: 'https://example.com/demo11.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'River Life' },
  { source: 'samsung', sourceChannelId: 'demo-12', name: 'Example Science Hour', number: 112, logoUrl: 'https://example.com/logo12.png', groups: ['Demo'], streamUrl: 'https://example.com/demo12.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Space Facts' },
  { source: 'samsung', sourceChannelId: 'demo-13', name: 'Example Comedy Club', number: 113, logoUrl: 'https://example.com/logo13.png', groups: ['Demo'], streamUrl: 'https://example.com/demo13.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Stand-up Hour' },
  { source: 'samsung', sourceChannelId: 'demo-14', name: 'Example Drama Max', number: 114, logoUrl: 'https://example.com/logo14.png', groups: ['Demo'], streamUrl: 'https://example.com/demo14.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Family Drama' },
  { source: 'samsung', sourceChannelId: 'demo-15', name: 'Example Travel World', number: 115, logoUrl: 'https://example.com/logo15.png', groups: ['Demo'], streamUrl: 'https://example.com/demo15.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'City Tours' },
  { source: 'samsung', sourceChannelId: 'demo-16', name: 'Example Weather Now', number: 116, logoUrl: 'https://example.com/logo16.png', groups: ['Demo'], streamUrl: 'https://example.com/demo16.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Forecast' },
  { source: 'samsung', sourceChannelId: 'demo-17', name: 'Example Local Daily', number: 117, logoUrl: 'https://example.com/logo17.png', groups: ['Demo'], streamUrl: 'https://example.com/demo17.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Town Hall' },
  { source: 'samsung', sourceChannelId: 'demo-18', name: 'Example Game Show', number: 118, logoUrl: 'https://example.com/logo18.png', groups: ['Demo'], streamUrl: 'https://example.com/demo18.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Quiz Night' },
  { source: 'samsung', sourceChannelId: 'demo-19', name: 'Example Retro TV', number: 119, logoUrl: 'https://example.com/logo19.png', groups: ['Demo'], streamUrl: 'https://example.com/demo19.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Old Favourites' },
  { source: 'samsung', sourceChannelId: 'demo-20', name: 'Example Docu Plus', number: 120, logoUrl: 'https://example.com/logo20.png', groups: ['Demo'], streamUrl: 'https://example.com/demo20.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'History Mystery' },
  { source: 'samsung', sourceChannelId: 'demo-21', name: 'Example Home Style', number: 121, logoUrl: 'https://example.com/logo21.png', groups: ['Demo'], streamUrl: 'https://example.com/demo21.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Garden Fix' },
  { source: 'samsung', sourceChannelId: 'demo-22', name: 'Example Health Talk', number: 122, logoUrl: 'https://example.com/logo22.png', groups: ['Demo'], streamUrl: 'https://example.com/demo22.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Wellness Tips' },
  { source: 'samsung', sourceChannelId: 'demo-23', name: 'Example Auto Show', number: 123, logoUrl: 'https://example.com/logo23.png', groups: ['Demo'], streamUrl: 'https://example.com/demo23.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Car Talk' },
  { source: 'samsung', sourceChannelId: 'demo-24', name: 'Example Fashion One', number: 124, logoUrl: 'https://example.com/logo24.png', groups: ['Demo'], streamUrl: 'https://example.com/demo24.m3u8', region: 'CA', quality: 'hd', drm: false, epgId: '', nowTitle: 'Style Week' },
].map(validateSourceChannel));

// OG-6-05: the order the app starts in.
export function startupSteps() {
  return ['recover', 'load_sources', 'dedupe', 'region_filter', 'show_grid', 'app_start'];
}

export async function start({ storage, nowMs = Date.now(), render, remoteDaysFn, sources = DEMO_CHANNELS, region = 'CA' }) {
  const store = createLedgerStore(storage, 'app');
  const { state } = await recover(store, remoteDaysFn, nowMs);
  const records = sources;
  const groups = dedupeChannels(records);
  const shown = [];
  for (const g of groups) {
    const { kept } = filterForRegion(g.sources, region);
    if (kept.length) shown.push({ key: g.key, record: kept[0] });
  }
  const found = shown.findIndex((g) => g.key === state.lastChannelKey);
  render(shown.map((g) => g.record), found >= 0 ? found : 0, state);
  await store.append({ kind: 'app_start', summary: 'App started', keywords: ['startup'], nowMs });
  return { state, shown: shown.length };
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('app');
  if (root) {
    root.style.padding = '0';
    let storage = { getItem: () => null, setItem: () => {} };
    try {
      if (typeof localStorage !== 'undefined') storage = localStorage;
    } catch {
      // storage blocked: run without saving
    }
    start({ storage, render: (channels, focus) => renderGrid(root, channels, focus, () => {}) });
  }
}
