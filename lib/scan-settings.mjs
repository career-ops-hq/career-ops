// @ts-check
// lib/scan-settings.mjs — which portals.yml keys each scan path reads.
//
// The scan paths share one portals.yml but not one reader: scan.mjs walks the
// companies a user tracks, scan-ats-full.mjs sweeps whole ATS boards, and
// scan-dayforce.mjs walks the Dayforce boards it is given. A key that one path
// never reads used to fail silently — the user sets it, that path behaves as if
// the key were absent, and nothing in the run says so (#8786). The same file
// therefore gave different results depending on which path ran.
//
// This module is the one list all three paths read, so the startup warning and
// the machine-readable receipt cannot disagree about what a run ignored. It
// says what each path reads; it does not judge whether that is right. Applying
// a key on a path that reads it today is a behaviour change and belongs to the
// scan-settings decision on #8786, not here.

/**
 * The portals.yml keys each path reads, as `path` → key names. A key listed
 * here decides which postings the run keeps, so a path that does not read it
 * cannot honour it. Anything absent from every list (for example
 * `tracked_companies`, which only scan.mjs has a corpus for) is not a shared
 * setting and is never reported.
 *
 * @type {Record<string, readonly string[]>}
 */
const APPLIED = {
  'scan.mjs': [
    'content_filter',
    'country_eligibility_filter',
    'employment_type_filter',
    'experience_filter',
    'field_filters',
    'location_filter',
    'max_posting_age_days',
    'preferred_languages',
    'salary_filter',
    'skip_tiers',
    'staffing_agency_filter',
    'title_filter',
    'trust_filter',
    'visa_filter',
    'workplace_filter',
  ],
  'scan-ats-full.mjs': [
    'content_filter',
    'domain_filter',
    'employment_type_filter',
    'location_filter',
    'title_filter',
    'title_filter_full',
    'title_filter_overrides',
  ],
  'scan-dayforce.mjs': [
    'content_filter',
    'country_eligibility_filter',
    'location_filter',
    'title_filter',
    'visa_filter',
  ],
};

/**
 * Keys under a title_filter block that no path reads. validate-portals.mjs
 * accepts `seniority_boost` and modes/scan.md documents it as "priority, not
 * mandatory", so a user can set one and see nothing change anywhere.
 *
 * @type {readonly [string, string][]}
 */
const UNREAD_SUBKEYS = [
  ['title_filter', 'seniority_boost'],
  ['title_filter_full', 'seniority_boost'],
];

/**
 * Settings no scan SCRIPT reads but the AI agent's scan mode does, and where.
 * "No scan path reads it" was false for these (#10409): a user who trusted the
 * warning and deleted the setting lost something `/career-ops scan` applies.
 *
 * @type {Record<string, string>}
 */
const MODE_APPLIED = {
  // Step 6 reads `title_filter`, not `title_filter_full`, which is a
  // scan-ats-full.mjs-only override: claiming the mode applies the latter would
  // reassure a user about a setting nothing reads.
  'title_filter.seniority_boost': 'the /career-ops scan mode (modes/scan.md step 6)',
};

// `search_queries` is also mode-only, but the shipped
// templates/portals.example.yml sets it, so reporting it would put a warning on
// every clean install. modes/scan.md says instead that the scripts do not read
// it.

/** Every key any path reads, so a path is only ever reported for a shared key. */
const SHARED_KEYS = [...new Set(Object.values(APPLIED).flat())].sort();

/**
 * Whether a config value would do something if it were read. A key that is
 * absent, null, false, an empty string, list or mapping, or a zero (how
 * `max_posting_age_days: 0` turns the age filter off) is not worth a warning.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function hasValue(value) {
  if (value === null || value === undefined || value === false) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

/**
 * Whether a key is switched on. visa_filter is the one block that is active
 * while empty: scan.mjs treats any visa_filter that is not `enabled: false` as
 * on and fills in its default vocabulary (`visa_filter: {}` and
 * `{ enabled: true }` both work out of the box), so an empty mapping must be
 * reported and an explicit `enabled: false` must not.
 *
 * @param {string} key
 * @param {unknown} value
 * @returns {boolean}
 */
function isSet(key, value) {
  if (key === 'visa_filter' && value && typeof value === 'object' && !Array.isArray(value)) {
    return /** @type {any} */ (value).enabled !== false;
  }
  return hasValue(value);
}

/**
 * The portals.yml settings a scan path does not read but another path does,
 * sorted, with `title_filter.seniority_boost` style sub-keys for the ones no
 * path reads. Empty when the config holds nothing this path ignores.
 *
 * @param {any} config - the parsed portals.yml
 * @param {string} path - the script name, e.g. 'scan-ats-full.mjs'
 * @returns {string[]}
 */
export function ignoredSettings(config, path) {
  const applied = new Set(APPLIED[path] ?? []);
  // scan-ats-full.mjs reads `title_filter_full ?? title_filter`
  // (resolveTitleFilterConfig), so a title_filter_full that is present replaces
  // title_filter there and the latter is not applied.
  if (path === 'scan-ats-full.mjs' && config?.title_filter_full != null) applied.delete('title_filter');
  /** @type {string[]} */
  const ignored = [];
  for (const key of SHARED_KEYS) {
    if (applied.has(key)) continue;
    if (!isSet(key, config?.[key])) continue;
    ignored.push(key);
  }
  // A sub-key is only worth its own line when its parent is not already
  // reported: naming both would say the same thing twice.
  for (const [parent, child] of UNREAD_SUBKEYS) {
    if (ignored.includes(parent)) continue;
    if (!hasValue(config?.[parent]?.[child])) continue;
    ignored.push(`${parent}.${child}`);
  }
  return ignored.sort();
}

/**
 * Say, once per key, what this run is ignoring. Warnings never fail a run.
 *
 * @param {string[]} settings - from ignoredSettings()
 * @param {string} path - the script name the user ran
 * @param {(line: string) => void} [warn]
 */
export function warnIgnoredSettings(settings, path, warn = (line) => console.error(line)) {
  for (const key of settings) {
    // No scan SCRIPT reads these. Saying "no scan path reads it" was wrong for
    // the ones the agent's scan mode applies (#10409).
    if (MODE_APPLIED[key]) {
      warn(`⚠️  portals.yml sets ${key}; ${path} does not read it, so this run ignores it. ${MODE_APPLIED[key]} does read it, so it still applies when you run the mode.`);
      continue;
    }
    if (UNREAD_SUBKEYS.some(([parent, child]) => key === `${parent}.${child}`)) {
      warn(`⚠️  portals.yml sets ${key}; no scan path reads it, so it changes nothing.`);
      continue;
    }
    warn(`⚠️  portals.yml sets ${key}; ${path} does not read it, so this run ignores it. Another scan path applies it, so the same portals.yml can give different results depending on which one you run.`);
  }
}
