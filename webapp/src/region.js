// Region setting (Batch OG-11-03). Chooses which region's published channel lists are shown.
// URLs are never rewritten and nothing is routed elsewhere. Pure logic.

export const HOME_REGION = 'CA';

const REGION_NAMES = Object.freeze({
  CA: 'Canada',
  US: 'United States',
  GB: 'United Kingdom',
  AU: 'Australia',
  DE: 'Germany',
  FR: 'France',
  MX: 'Mexico',
  ES: 'Spain',
  IT: 'Italy',
  BR: 'Brazil',
  IN: 'India',
  KR: 'South Korea',
});

function fail(code, detail) {
  return new Error(detail === undefined ? code : `${code}: ${detail}`);
}

function nameOf(code) {
  return REGION_NAMES[code] || code;
}

// sourceConfigs: [{ name, region }] (the shape loadSource takes). Lists only regions that at least one
// configured source publishes a channel list for, Canada first, the rest in code order.
export function regionChoices(sourceConfigs, homeRegion = HOME_REGION) {
  if (!Array.isArray(sourceConfigs)) throw fail('OG_BAD_REGION', 'sourceConfigs');
  const codes = new Set();
  for (const c of sourceConfigs) {
    if (c && typeof c.region === 'string' && /^[A-Z]{2}$/.test(c.region)) codes.add(c.region);
  }
  const sorted = [...codes].sort((a, b) => {
    if (a === HOME_REGION) return -1;
    if (b === HOME_REGION) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return sorted.map((code) => ({
    code,
    label: code === homeRegion ? `${nameOf(code)} (default)` : nameOf(code),
    note: code === homeRegion ? '' : `Plays only when you're in ${nameOf(code)}`,
  }));
}

// Returns new settings with `region` set. Unknown codes throw OG_BAD_REGION.
export function applyRegion(settings, code) {
  if (typeof code !== 'string' || !/^[A-Z]{2}$/.test(code)) throw fail('OG_BAD_REGION', String(code));
  const base = settings !== null && typeof settings === 'object' ? settings : {};
  return { ...base, region: code };
}

export function regionSettingText(settings) {
  const code = settings && typeof settings.region === 'string' ? settings.region : HOME_REGION;
  return `Region: ${nameOf(code)}${code === HOME_REGION ? ' (default)' : ''}`;
}
