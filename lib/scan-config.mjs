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
  const config = loadYaml(text);
  for (const [section, keys] of Object.entries(FILTER_LISTS)) {
    const block = config?.[section];
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
    // Copy before replacing lists: another setting can alias the same YAML block.
    config[section] = { ...block };
    for (const key of keys) {
      if (Array.isArray(block[key])) config[section][key] = cleanFilterWords(block[key]);
    }
  }
  return config;
}
