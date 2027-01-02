import { cleanFilterWords } from './filter-words.mjs';
import { loadYaml } from './yaml-document.mjs';

// The same lists Explore reads from portals.yml, plus the full sweep's
// alternative title filter. Leave search queries and other YAML arrays alone.
const FILTER_LISTS = {
  title_filter: ['positive', 'negative'],
  title_filter_full: ['positive', 'negative'],
  location_filter: ['allow', 'block', 'always_allow', 'block_hard'],
};

export function parseScanConfig(text) {
  return cleanScanConfig(loadYaml(text));
}

// Keep the original values available to ignoredFilterValues for diagnostics.
export function cleanScanConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const config = { ...raw };
  for (const [section, keys] of Object.entries(FILTER_LISTS)) {
    const block = raw[section];
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
    // Copy before replacing lists: another setting can alias the same YAML block.
    config[section] = { ...block };
    for (const key of keys) {
      const value = block[key];
      if (Array.isArray(value) || (section === 'location_filter' && typeof value === 'string')) {
        config[section][key] = cleanFilterWords(value);
      }
    }
  }
  return config;
}
