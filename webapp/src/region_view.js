// Region setting on the settings screen (Batch OG-11-03). DOM code: thin and not unit-tested.
import { regionChoices, applyRegion, regionSettingText } from './region.js';

// options: sourceConfigs, settings, onChange(newSettings), onBack().
export function renderRegionSettings(container, options) {
  const doc = container.ownerDocument;
  let settings = options.settings || {};
  container.textContent = '';
  const heading = doc.createElement('div');
  heading.textContent = regionSettingText(settings);
  container.append(heading);
  for (const c of regionChoices(options.sourceConfigs || [])) {
    const b = doc.createElement('button');
    b.textContent = c.note ? `${c.label} - ${c.note}` : c.label;
    b.addEventListener('click', () => {
      settings = applyRegion(settings, c.code);
      heading.textContent = regionSettingText(settings);
      if (options.onChange) options.onChange(settings);
    });
    container.append(b);
  }
  const back = doc.createElement('button');
  back.textContent = 'Back';
  back.addEventListener('click', () => { if (options.onBack) options.onBack(); });
  container.append(back);
}
