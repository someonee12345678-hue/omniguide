// OmniGuide shared app entry point. Batches OG-1 onward add the ledger, channels,
// guide, player and remote-control navigation as modules in this folder.
export const APP_VERSION = '0.1.0';

if (typeof document !== 'undefined') {
  const root = document.getElementById('app');
  if (root) root.textContent = `OmniGuide ${APP_VERSION} — setting up`;
}
