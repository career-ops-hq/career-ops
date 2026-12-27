/**
 * pipeline-refilter.mjs — replay today's portals.yml filters over a pending
 * pipeline.md row (#9103).
 *
 * scan.mjs filters a posting once, when it is found. A row that reached
 * Pending stays there after the user tightens a filter, and can still reach
 * scoring. `reconcile-pipeline.mjs --refilter` asks this module which pending
 * rows the current rules would now reject.
 *
 * Only the checks a pending row carries data for are replayed, each with the
 * scanner's own matcher and in the scanner's order:
 *
 *   1. data/blacklist.md (findBlacklistEntry)
 *   2. title_filter, or the own title_filter of the tracked_companies or
 *      job_boards entry that may have found the row
 *      (buildTitleGate). A "rescue" verdict keeps the row: the description
 *      that content_filter would judge is not in pipeline.md. When in doubt
 *      (entries that share a name, a `/` that may have been a `|`), the row
 *      is kept unless every reading rejects it.
 *   3. location_filter keyword tiers (buildLocationFilter), with the same
 *      `/`-or-`|` readings as the title. A row without a location cell is
 *      kept, since there is nothing to judge, and workplace_policy is not
 *      replayed: it reads posting fields a row lacks. The work mode the scan
 *      recorded in scan-history (work_mode) is passed on, so a remote row
 *      admitted on a bare "United States" location stays admitted. An iCIMS
 *      row stores the country's name, so it is judged with and without the ISO
 *      code of that name: a row admitted by `allow: [DE]` stays admitted.
 *
 * Filters that need the JD, the posting date or provider fields (content,
 * salary, visa, skip_tiers, field_filters) are not replayed.
 */

import { readFileSync } from 'fs';
import { forEachScanHistoryLine, parseScanHistoryLine } from './scan-history-columns.mjs';
import { canonicalJobKey } from '../url-key.mjs';
import { loadYaml } from './yaml-document.mjs';
import {
  PORTALS_PATH, SCAN_HISTORY_PATH, localJdPostingUrl, buildTitleFilter, buildTitleGate, buildContentFilterOrExit, buildLocationFilter,
  entryTitleFilterConfig, normalizeFilterOn, loadBlacklist, findBlacklistEntry, unescapeMarkdownField,
} from '../scan.mjs';
import { normalizeCompany } from '../tracker-utils.mjs';
import icims from '../providers/icims.mjs';

// scan.mjs writes a `|` in a cell as `/`, which cannot be undone, so each `/`
// in a stored title or location may have been either. Past this many slashes
// (2^n readings) the text is treated as too ambiguous to judge.
const MAX_AMBIGUOUS_SLASHES = 8;

/** @param {string|null} url */
function isIcimsUrl(url) {
  try { return new URL(url || '').hostname.endsWith('.icims.com'); } catch { return false; }
}

/**
 * Every spelling the scanner may have filtered before it wrote `text`: each
 * `/` either was a `/` or was a `|`. The stored text is always the first.
 * @param {string} text
 * @returns {string[]|null} The readings, or null when there are too many to try.
 */
export function slashReadings(text) {
  const [first, ...rest] = text.split('/');
  if (rest.length > MAX_AMBIGUOUS_SLASHES) return null;
  let readings = [first];
  for (const part of rest) readings = readings.flatMap(r => [`${r}/${part}`, `${r}|${part}`]);
  return readings;
}

/**
 * @param {object} config - Parsed portals.yml.
 * @param {Map} [blacklist] - loadBlacklist() output.
 * @param {{workModes?: Map<string, string>, resolveLocalRef?: (ref: string) => string|null}} [options]
 *   work_mode per canonicalJobKey(url), from scan-history (loadWorkModes); a
 *   `local:jds/` row is looked up under the posting url its JD file records.
 * @returns {(posting: {url: string, company: string, role: string, location: string}) => string|null}
 *   The reason the current rules reject the posting, or null when it still passes.
 */
export function buildPendingRefilter(config, blacklist = new Map(), { workModes = new Map(), resolveLocalRef = localJdPostingUrl } = {}) {
  const contentFilter = buildContentFilterOrExit(config?.content_filter);
  const globalGate = buildTitleGate(config?.title_filter, contentFilter, buildTitleFilter(config?.title_filter));

  // A row records the employer name, so it maps to tracked_companies entries
  // by name. A job_boards entry lists many employers, and a local parser
  // (providers/local-parser.mjs) may name an employer other than its entry,
  // so any row may have come from one of those too. A row that names no
  // tracked company may also have come from the global rule. Several entries
  // may share a name (validate-portals only warns), and a row does not say
  // which one found it, so each of them is kept.
  const entries = new Map();
  const parserEntries = [];
  for (const entry of Array.isArray(config?.tracked_companies) ? config.tracked_companies : []) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.parser?.command) parserEntries.push(entry);
    if (typeof entry.name !== 'string') continue;
    const key = normalizeCompany(entry.name);
    if (!key) continue;
    if (!entries.has(key)) entries.set(key, []);
    entries.get(key).push(entry);
  }
  const entryGates = new Map();
  // One title gate per entry; null when the entry never title-filters.
  const entryGate = (entry) => {
    // An entry gated on other fields only was never title-filtered (#3438).
    if (!normalizeFilterOn(entry.filter_on).includes('title')) return null;
    const own = entry.title_filter;
    if (!own || typeof own !== 'object' || Array.isArray(own)) return globalGate;
    if (!entryGates.has(entry)) {
      const raw = entryTitleFilterConfig(own, config.title_filter);
      entryGates.set(entry, buildTitleGate(raw, contentFilter, buildTitleFilter(raw)));
    }
    return entryGates.get(entry);
  };
  const boards = (Array.isArray(config?.job_boards) ? config.job_boards : []).filter(b => b && typeof b === 'object');
  const gatesFor = (company) => {
    const named = entries.get(normalizeCompany(company || ''));
    const sources = new Set([...(named || []), ...parserEntries, ...boards]);
    const gates = [...sources].map(entryGate);
    return named ? gates : [globalGate, ...gates];
  };
  // A title is rejected only when every entry that could have found the row
  // rejects every reading of it.
  const titleRejected = (company, role) => {
    const titles = slashReadings(role);
    if (!titles) return false;
    return gatesFor(company).every(gate => gate !== null && titles.every(title => gate(title) === 'reject'));
  };

  let locationFilter = () => true;
  if (config?.location_filter && typeof config.location_filter === 'object') {
    const { workplace_policy: _ignored, ...tiers } = config.location_filter;
    const tierFilter = buildLocationFilter(tiers);
    // Kept when any reading of the stored location passes.
    locationFilter = (location, url, role) => {
      const readings = slashReadings(location);
      const postingUrl = canonicalJobKey(url) ? url : resolveLocalRef(url);
      const mode = workModes.get(canonicalJobKey(url) || canonicalJobKey(postingUrl || '') || url);
      const offer = mode ? { workplaceType: mode } : {};
      // The row does not say whether the scan had a country code (a detail page) or
      // only this text (a list card), so it is kept when either reading passes.
      const offersFor = (reading) => (isIcimsUrl(postingUrl)
        ? [offer, { ...offer, locationCountryCodes: icims.locationCountryCodes(reading) }] : [offer]);
      return !readings || readings.some(reading => offersFor(reading).some(o => tierFilter(reading, url, role, o)));
    };
  }

  return (posting) => {
    // scan.mjs escapes `\`, `[` and `]` when it writes a row; match the
    // text it filtered, not the escaped cell.
    const { url } = posting;
    const [company, role, location] = [posting.company, posting.role, posting.location].map(unescapeMarkdownField);
    const listed = findBlacklistEntry(blacklist, company, url);
    if (listed) return `blacklist${listed.reason ? `: ${listed.reason}` : ''}`;
    if (role && titleRejected(company, role)) return 'title_filter';
    if (location && !locationFilter(location, url, role)) return 'location_filter';
    return null;
  };
}

/**
 * Loads portals.yml and data/blacklist.md from the data root.
 * Throws when portals.yml is missing: there are no rules to replay.
 */
export function loadPendingRefilter(portalsPath = PORTALS_PATH, historyPath = SCAN_HISTORY_PATH) {
  const config = loadYaml(readFileSync(portalsPath, 'utf-8')) || {};
  return buildPendingRefilter(config, loadBlacklist(), { workModes: loadWorkModes(historyPath) });
}

/**
 * work_mode per posting from scan-history.tsv, keyed by canonicalJobKey(url);
 * the latest non-empty value wins. Empty when the file is missing.
 */
export function loadWorkModes(historyPath = SCAN_HISTORY_PATH) {
  const modes = new Map();
  forEachScanHistoryLine(historyPath, (line) => {
    const { url, work_mode: mode } = parseScanHistoryLine(line);
    if (url && mode) modes.set(canonicalJobKey(url) || url, mode);
  });
  return modes;
}
