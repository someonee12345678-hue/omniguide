// Dark and high-contrast themes (Batch OG-12-04). Pure logic: the view applies the variables to :root.

export const THEMES = Object.freeze(['dark', 'high-contrast']);
export const THEME_KEY = 'og:theme';

const VARS = Object.freeze({
  dark: Object.freeze({
    '--og-bg': '#101826',
    '--og-card-bg': '#1c2740',
    '--og-text': '#ffffff',
    '--og-text-scale': '1',
    '--og-focus-color': '#ffd54a',
    '--og-focus-width': '4px',
    '--og-overlay-alpha': '0.85',
  }),
  'high-contrast': Object.freeze({
    '--og-bg': '#000000',
    '--og-card-bg': '#000000',
    '--og-text': '#ffffff',
    '--og-text-scale': '1.25',
    '--og-focus-color': '#ffff00',
    '--og-focus-width': '6px',
    '--og-overlay-alpha': '1',
  }),
});

export function themeVars(name) {
  if (typeof name !== 'string' || !THEMES.includes(name)) throw new Error(`OG_BAD_THEME: ${String(name)}`);
  return { ...VARS[name] };
}

export function loadTheme(storage) {
  try {
    const v = storage.getItem(THEME_KEY);
    return THEMES.includes(v) ? v : 'dark';
  } catch (e) {
    return 'dark';
  }
}

export function saveTheme(storage, name) {
  themeVars(name); // refuses unknown names
  storage.setItem(THEME_KEY, name);
}
