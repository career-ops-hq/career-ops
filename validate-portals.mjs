#!/usr/bin/env node

/**
 * validate-portals.mjs — schema/shape validator for portals.yml.
 *
 * Usage:
 *   node validate-portals.mjs
 *   node validate-portals.mjs --file templates/portals.example.yml
 *   node validate-portals.mjs --self-test
 *   node validate-portals.mjs --help
 */

import { buildWorkplacePolicy } from './providers/_country.mjs';
import { parseEmploymentTypeFilterConfig } from './providers/_employment-type.mjs';
import { parseStaffingAgencyFilterConfig } from './lib/staffing-agency-filter.mjs';
import { normalizeWorkplaceType } from './providers/_workplace-type.mjs';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { join, dirname, resolve } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath, pathToFileURL } from 'url';
import { loadYaml } from './lib/yaml-document.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { barePrefixDomainKeywords, compileContentTraits } from './title-keywords.mjs';
import { nearestKey } from './validate-profile.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PROVIDERS_DIR = join(ROOT, 'providers');
// providers/ ships with the checkout, but portals.yml is user data: it lives in
// the data root, where scan.mjs reads it. A bare 'portals.yml' resolved against
// the cwd instead, so `npm run validate:portals` (npm always runs it from the
// checkout) could not find an external data root's file, and a run from any
// other directory validated whatever copy sat there.
const DEFAULT_PORTALS_PATH = process.env.CAREER_OPS_PORTALS || join(getCareerOpsRoot(), 'portals.yml');

function hasText(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function hasValue(value) {
  if (Array.isArray(value)) return value.some(hasValue);
  return hasText(value) || typeof value === 'number' || typeof value === 'boolean';
}

// amazon.jobs facets filter only as `key[]=`, which the provider emits for a
// YAML array (or a key already ending in `[]`); a scalar facet is ignored.
const AMAZON_FACETS = new Set([
  'normalized_country_code', 'normalized_state_name', 'normalized_city_name', 'normalized_location',
  'location', 'category', 'business_category', 'job_function_id', 'schedule_type_id',
  'employee_class', 'is_manager', 'is_intern',
]);
// Never narrow: request shaping, facet-count requests, and loc_query, which
// leaves the hit count unchanged.
const AMAZON_NON_FILTERS = new Set(['sort', 'result_limit', 'offset', 'facets', 'loc_query']);

// Providers that narrow a large board with a block named after themselves and
// silently treat a missing or unusable block as `{}`. Each predicate reports
// whether the block carries a filter the provider actually sends; without one
// the scan reads the whole board (amazon.jobs: 100k+ postings) while the entry
// reads as coverage. Hand-kept: there is no provider metadata to derive this from.
// A warning, not an error: the entry still scans, just too broadly.
const PROVIDER_BLOCK_FILTERS = {
  amazon: (block) => Object.entries(block).some(([key, value]) => {
    if (key.endsWith('[]')) return hasValue(value);
    if (AMAZON_NON_FILTERS.has(key)) return false;
    if (AMAZON_FACETS.has(key)) return Array.isArray(value) && value.some(hasValue);
    return hasValue(value);
  }),
  ibm: (block) => hasText(block.country)
    || (Array.isArray(block.categories) && block.categories.some(hasText)),
  // lang and urlPrefix only shape the request; country 'global' is the default.
  phenom: (block) => (hasText(block.country) && block.country !== 'global')
    || (isObject(block.selectedFields) && Object.values(block.selectedFields).some(hasValue)),
};

function add(list, path, message) {
  list.push({ path, message });
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeName(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function validateUrl(value, path, errors) {
  if (value === undefined || value === null || value === '') return;
  if (typeof value !== 'string') {
    add(errors, path, 'must be a string URL');
    return;
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    add(errors, path, `invalid URL: ${value}`);
    return;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    add(errors, path, `unsupported URL protocol: ${parsed.protocol}`);
  }
}

// buildTitleFilter reads only an array as a keyword list and drops anything else,
// so a bare string leaves the filter matching every title. validateKeywordList
// accepts one (location_filter and content_filter do wrap it), so the title
// filter's own lists are checked here. A warning, not an error: title_filter has
// always been lenient about this and a hard failure would break configs that
// currently load.
function warnBareStringKeywords(block, path, warnings) {
  for (const key of ['positive', 'negative']) {
    if (typeof block[key] === 'string') {
      add(warnings, `${path}.${key}`, `a bare string is ignored by the title filter, so this list does nothing; write it as a list: [${JSON.stringify(block[key])}]`);
    }
  }
}

function validateKeywordList(value, path, errors) {
  if (value === undefined || value === null) return;
  const arr = Array.isArray(value) ? value : [value];
  for (const [idx, item] of arr.entries()) {
    if (typeof item !== 'string') {
      add(errors, `${path}[${idx}]`, 'keyword must be a string');
      continue;
    }
    if (item.trim() === '') {
      add(errors, `${path}[${idx}]`, 'keyword must not be empty');
    }
  }
}

// Blank is not set, for scan.mjs too: `recheck_after_days:` with nothing
// after it reads as absent.
function isSet(value) {
  return value !== undefined && value !== null && value !== '';
}

// The four tiers classify-tier.mjs gives a title.
const SENIORITY_TIERS = ['intern', 'entry', 'mid', 'senior'];

// skip_tiers, at the top level or on one entry. scan.mjs reads only a list, and
// in it only these four names, in any case: any other entry matches no job.
function validateSkipTiers(value, path, errors) {
  if (!Array.isArray(value)) {
    add(errors, path, `skip_tiers must be a list of ${SENIORITY_TIERS.join(', ')}`);
    return;
  }
  for (const [idx, tier] of value.entries()) {
    if (typeof tier !== 'string' || !SENIORITY_TIERS.includes(tier.toLowerCase())) {
      add(errors, `${path}[${idx}]`, `unknown tier ${JSON.stringify(tier)} — must be one of: ${SENIORITY_TIERS.join(', ')}`);
    }
  }
}

// The checks buildSalaryFilter (scan.mjs) makes before it warns and reads the
// block as not set. With a min_by_currency map it reads nothing else.
function validateSalaryAmounts(block, errors) {
  const floors = block.min_by_currency;
  if (isObject(floors)) {
    for (const [currency, floor] of Object.entries(floors)) {
      const blank = floor == null || (typeof floor === 'string' && floor.trim() === '');
      if (blank || !Number.isFinite(Number(floor)) || Number(floor) < 0) {
        add(errors, `salary_filter.min_by_currency.${currency}`, 'must be a non-negative number');
      }
    }
    return;
  }
  if (floors != null) {
    add(errors, 'salary_filter.min_by_currency', 'must be a map of currency to floor, for example USD: 100000');
  }
  const currency = block.currency || '';
  if (typeof currency !== 'string' || (currency.trim() !== '' && !/^[A-Z]{3}$/.test(currency.trim().toUpperCase()))) {
    add(errors, 'salary_filter.currency', 'must be one three-letter currency code such as USD');
  }
  const min = Number(block.min ?? 0);
  const max = Number(block.max ?? 0);
  for (const [key, amount] of [['min', min], ['max', max]]) {
    if (!Number.isFinite(amount) || amount < 0) add(errors, `salary_filter.${key}`, 'must be a non-negative number');
  }
  if (max > 0 && min > max) add(errors, 'salary_filter.min', 'cannot exceed salary_filter.max');
}

// content_filter `min_match` (#6020): an integer from 1 to the number of
// distinct positive traits, counted the way scan.mjs counts them (" | "
// alternatives are one trait, case-insensitive duplicates are one trait).
// scan.mjs refuses to start on the same shapes, so this only reports them
// earlier.
function validateContentMinMatch(rule, path, errors) {
  if (rule.min_match === undefined) return;
  const traits = compileContentTraits(rule.positive).length;
  const minMatch = rule.min_match;
  if (traits === 0) {
    add(errors, `${path}.min_match`, `needs a non-empty ${path}.positive list`);
  } else if (!Number.isInteger(minMatch) || minMatch < 1 || minMatch > traits) {
    add(errors, `${path}.min_match`, `must be an integer from 1 to ${traits} (the number of distinct ${path}.positive entries)`);
  }
}

function validateParser(parser, path, errors) {
  if (parser === undefined || parser === null) return;
  if (!isObject(parser)) {
    add(errors, path, 'parser must be an object');
    return;
  }
  if (typeof parser.command !== 'string' || parser.command.trim() === '') {
    add(errors, `${path}.command`, 'parser.command must be a non-empty string');
  }
  if (parser.script !== undefined && (typeof parser.script !== 'string' || parser.script.trim() === '')) {
    add(errors, `${path}.script`, 'parser.script must be a non-empty string when set');
  }
  if (parser.args !== undefined && !Array.isArray(parser.args)) {
    add(errors, `${path}.args`, 'parser.args must be an array when set');
  }
  if (parser.timeout_ms !== undefined && (!Number.isFinite(Number(parser.timeout_ms)) || Number(parser.timeout_ms) <= 0)) {
    add(errors, `${path}.timeout_ms`, 'parser.timeout_ms must be a positive number when set');
  }
  if (parser.max_buffer_bytes !== undefined && (!Number.isFinite(Number(parser.max_buffer_bytes)) || Number(parser.max_buffer_bytes) <= 0)) {
    add(errors, `${path}.max_buffer_bytes`, 'parser.max_buffer_bytes must be a positive number when set');
  }
}

async function loadProviderIds() {
  const ids = new Set();
  if (existsSync(PROVIDERS_DIR)) {
    const files = readdirSync(PROVIDERS_DIR)
      .filter(f => f.endsWith('.mjs') && !f.startsWith('_'))
      .sort();
    for (const file of files) {
      const mod = await import(pathToFileURL(join(PROVIDERS_DIR, file)).href);
      if (mod.default?.id) ids.add(mod.default.id);
    }
  }

  // scan.mjs accepts explicit provider-plugin ids even when a plugin is
  // disabled or missing credentials (the runtime installs an actionable
  // inactive-provider stub). Keep validation aligned with that contract.
  try {
    const { discoverPlugins, pluginRoots, resolveSuccessorIds } = await import('./plugins/_engine.mjs');
    const dataRoot = getCareerOpsRoot();
    const manifests = discoverPlugins(pluginRoots(ROOT, dataRoot), resolveSuccessorIds(ROOT, dataRoot));
    for (const manifest of manifests) {
      if (manifest.hooks.includes('provider')) ids.add(manifest.id);
    }
  } catch (err) {
    // A stripped-down checkout may not include plugin infrastructure. Core
    // provider validation should continue to work in that environment.
    if (err?.code !== 'ERR_MODULE_NOT_FOUND') throw err;
  }
  return ids;
}

const TITLE_FILTER_FIELDS = ['positive', 'negative', 'seniority_boost'];
// #3438. field_filters blocks are compiled by buildTitleFilter(), which reads
// positive and negative and nothing else — seniority_boost is a title-level
// concept with no consumer here. A block containing only seniority_boost would
// otherwise validate clean and compile to an empty positive list, which reads
// as "no positive constraint" and matches every posting: the pass-all
// whitelist this validation exists to catch.
const FIELD_FILTER_FIELDS = ['positive', 'negative'];

// Settings a scan actually reads. A key outside this list is left alone: people
// keep private notes in the same file, and those must not fail a scan. A key
// one or two edits from a real setting is different. `tracked_companys` is not
// `tracked_companies`, so the company list is read as missing, the scan reports
// zero companies, and the process exits 0.
export const PORTAL_TOP_LEVEL_KEYS = [
  'title_filter',
  'title_filter_full',
  'title_filter_overrides',
  'search_queries',
  'tracked_companies',
  'job_boards',
  'scan_history',
  'preferred_languages',
  'interamt_searches',
  'topdev_searches',
  'seek_searches',
  'hn_hiring',
  'dayforce_boards',
  'location_filter',
  'country_eligibility_filter',
  'salary_filter',
  'employment_type_filter',
  'staffing_agency_filter',
  'workplace_filter',
  'experience_filter',
  'portal_prune_quiet_days',
  'max_posting_age_days',
  'posting_date_filter',
  'candidate_eligibility_filter',
  'trust_filter',
  'content_filter',
  'visa_filter',
  'skip_tiers',
  'domain_filter',
  'field_filters',
  'company_aliases',
  'portal_health_threshold',
  'portal_health_stale_days',
  'host_pacing',
  'rate_limit_retry',
  'index',
  'index_per_company',
];

export function portalTopLevelTypos(config) {
  if (!isObject(config)) return [];
  const known = new Set(PORTAL_TOP_LEVEL_KEYS);
  const found = [];
  for (const key of Object.keys(config)) {
    if (known.has(key)) continue;
    const suggestion = nearestKey(key, PORTAL_TOP_LEVEL_KEYS, 2);
    if (!suggestion) continue;
    found.push({ key, suggestion });
  }
  return found;
}

function unknownFieldMessage(key, allowed) {
  const suggestion = nearestKey(key, allowed, 2);
  if (suggestion) return `unknown key "${key}" — did you mean "${suggestion}"?`;
  return `unknown key "${key}" — expected one of ${allowed.join(', ')}`;
}

function rejectUnknownFields(block, path, allowed, errors) {
  for (const key of Object.keys(block)) {
    if (allowed.includes(key)) continue;
    add(errors, `${path}.${key}`, unknownFieldMessage(key, allowed));
  }
}

export async function validatePortalsConfig(config, { providerIds = new Set() } = {}) {
  const errors = [];
  const warnings = [];

  if (!isObject(config)) {
    add(errors, '<root>', 'portals config must be a YAML object');
    return { errors, warnings };
  }

  for (const typo of portalTopLevelTypos(config)) {
    add(
      errors,
      typo.key,
      `unknown top-level key "${typo.key}" — did you mean "${typo.suggestion}"? The misspelled key is ignored, so the setting never applies`,
    );
  }

  if (config.title_filter !== undefined) {
    if (!isObject(config.title_filter)) {
      add(errors, 'title_filter', 'title_filter must be an object');
    } else {
      rejectUnknownFields(config.title_filter, 'title_filter', TITLE_FILTER_FIELDS, errors);
      warnBareStringKeywords(config.title_filter, 'title_filter', warnings);
      validateKeywordList(config.title_filter.positive, 'title_filter.positive', errors);
      validateKeywordList(config.title_filter.negative, 'title_filter.negative', errors);
      validateKeywordList(config.title_filter.seniority_boost, 'title_filter.seniority_boost', errors);
    }
  }

  // Optional per-scanner override consumed only by scan-ats-full.mjs. Same
  // shape as title_filter, so it gets the same structural checks — an
  // unvalidated key would let a typo ("positve") silently resolve to a
  // profile with no positive keywords, which matches every posting.
  if (config.title_filter_full !== undefined) {
    if (!isObject(config.title_filter_full)) {
      add(errors, 'title_filter_full', 'title_filter_full must be an object');
    } else {
      // A misspelled field is the dangerous case, not a missing one:
      // `positve:` leaves `positive` undefined, buildTitleFilter treats an
      // empty positive list as "no positive constraint", and the sweep then
      // matches every title on every board — the exact outcome this key
      // exists to prevent. An unknown field is therefore an error, while
      // `positive: []` stays valid as a deliberate choice.
      rejectUnknownFields(config.title_filter_full, 'title_filter_full', TITLE_FILTER_FIELDS, errors);
      warnBareStringKeywords(config.title_filter_full, 'title_filter_full', warnings);
      validateKeywordList(config.title_filter_full.positive, 'title_filter_full.positive', errors);
      validateKeywordList(config.title_filter_full.negative, 'title_filter_full.negative', errors);
      validateKeywordList(config.title_filter_full.seniority_boost, 'title_filter_full.seniority_boost', errors);
    }
  }

  // Consumed only by scan-ats-full.mjs's board gate (#3105). A bare list, not
  // an object like the filters around it: the gate has one dimension. A
  // negative domain term would have to mean "this employer is NOT in my
  // industry because of one posting", which no single posting can establish,
  // and the threshold is fixed at one by measurement rather than configurable.
  //
  // Validated even though its failure direction is the safe one. A malformed
  // domain_filter leaves the gate OFF, which is exactly today's behaviour — but
  // the user is then sweeping unguarded while believing the opposite, and the
  // scanner cannot warn them, because an absent domain_filter is a legitimate
  // configuration it has to stay silent about. That silence is what makes this
  // the only place the typo can surface.
  if (config.domain_filter !== undefined) {
    if (!Array.isArray(config.domain_filter)) {
      add(errors, 'domain_filter', 'domain_filter must be a list of keywords');
    } else {
      validateKeywordList(config.domain_filter, 'domain_filter', errors);
      // A bare `word:` or `stem:` is nonblank, so the check above passes it,
      // but it compiles to a term that never matches: the gate stays on and
      // drops every complete board. Checked per AND-group term too, since
      // `solana + word:` can never match either.
      for (const idx of barePrefixDomainKeywords(config.domain_filter)) {
        add(errors, `domain_filter[${idx}]`, 'a word:/stem: prefix needs a term after it');
      }
    }
  }

  // The languages a posting is wanted in, best first. scan.mjs skips an entry
  // it cannot read and falls back to the default version, so the typo surfaces
  // here and in the warning scan.mjs prints from ignoredFilterValues().
  if (config.preferred_languages !== undefined) {
    const list = config.preferred_languages;
    if (!Array.isArray(list) && typeof list !== 'string') {
      add(errors, 'preferred_languages', 'preferred_languages must be a list of language codes (e.g. [en])');
    } else {
      (Array.isArray(list) ? list : [list]).forEach((entry, idx) => {
        if (typeof entry !== 'string' || !entry.trim()) {
          add(errors, `preferred_languages[${idx}]`, 'each preferred language must be a non-empty language code');
        }
      });
    }
  }

  // #3438. Per-field whitelists a target can gate on instead of title. Each
  // block has the same shape as title_filter and is compiled by the same
  // buildTitleFilter(), so it gets the same structural checks for the same
  // reason: a misspelled `positve:` leaves positive empty, and an empty
  // positive list means "no positive constraint" — the whitelist would match
  // everything while looking configured.
  if (config.field_filters !== undefined) {
    if (!isObject(config.field_filters)) {
      add(errors, 'field_filters', 'field_filters must be an object keyed by field name');
    } else {
      for (const [field, block] of Object.entries(config.field_filters)) {
        if (field === 'title') {
          // title routes to the top-level title_filter by definition. A block
          // here would be silently ignored, so say so rather than ignore it.
          add(errors, 'field_filters.title', 'field_filters.title is not read - filter_on: title uses the top-level title_filter');
          continue;
        }
        if (!isObject(block)) {
          add(errors, `field_filters.${field}`, `field_filters.${field} must be an object`);
          continue;
        }
        rejectUnknownFields(block, `field_filters.${field}`, FIELD_FILTER_FIELDS, errors);
        // Stricter than title_filter on purpose: a bare-string list is dropped
        // by buildTitleFilter, and a block with no keyword at all matches every
        // posting. title_filter keeps that leniency for existing configs;
        // field_filters is new and has none to preserve. scan.mjs applies the
        // same rules at startup.
        let keywordCount = 0;
        let malformedList = false;
        for (const key of FIELD_FILTER_FIELDS) {
          const list = block[key];
          if (list === undefined || list === null) continue;
          if (!Array.isArray(list)) {
            add(errors, `field_filters.${field}.${key}`, 'must be a list of strings - a bare string is ignored');
            malformedList = true;
            continue;
          }
          validateKeywordList(list, `field_filters.${field}.${key}`, errors);
          keywordCount += list.length;
        }
        if (keywordCount === 0 && !malformedList) {
          add(errors, `field_filters.${field}`, 'no keyword in positive or negative - it would match every posting');
        }
      }
    }
  }

  if (config.location_filter !== undefined) {
    if (!isObject(config.location_filter)) {
      add(errors, 'location_filter', 'location_filter must be an object');
    } else {
      if (config.location_filter.workplace_policy !== undefined) {
        const policy = config.location_filter.workplace_policy;
        if (!isObject(policy)) add(errors, 'location_filter.workplace_policy', 'must be an object');
        else {
          for (const key of ['onsite_locations', 'onsite_countries', 'remote_countries', 'remote_regions']) {
            validateKeywordList(policy[key], 'location_filter.workplace_policy.' + key, errors);
          }
          try { buildWorkplacePolicy(policy); } catch (error) { add(errors, 'location_filter.workplace_policy', error.message); }
        }
      }
      validateKeywordList(config.location_filter.always_allow, 'location_filter.always_allow', errors);
      validateKeywordList(config.location_filter.allow, 'location_filter.allow', errors);
      validateKeywordList(config.location_filter.block, 'location_filter.block', errors);
      validateKeywordList(config.location_filter.block_hard, 'location_filter.block_hard', errors);
      if (config.location_filter.strict !== undefined && typeof config.location_filter.strict !== 'boolean') {
        add(errors, 'location_filter.strict', 'must be a boolean when set');
      }
      if (config.location_filter.remote_title_fallback !== undefined && typeof config.location_filter.remote_title_fallback !== 'boolean') {
        add(errors, 'location_filter.remote_title_fallback', 'must be a boolean when set');
      }
    }
  }

  if (config.content_filter !== undefined) {
    if (!isObject(config.content_filter)) {
      add(errors, 'content_filter', 'content_filter must be an object');
    } else {
      validateKeywordList(config.content_filter.positive, 'content_filter.positive', errors);
      validateKeywordList(config.content_filter.negative, 'content_filter.negative', errors);
      validateContentMinMatch(config.content_filter, 'content_filter', errors);
      const rescue = config.content_filter.rescue_title_misses;
      if (rescue !== undefined && typeof rescue !== 'boolean') {
        add(errors, 'content_filter.rescue_title_misses', 'must be a boolean when set');
      } else if (rescue === true && compileContentTraits(config.content_filter.positive).length === 0) {
        add(errors, 'content_filter.rescue_title_misses', 'needs a non-empty content_filter.positive list: a title miss is kept only on a positive match');
      }
      if (config.content_filter.by_title_keyword !== undefined) {
        if (!isObject(config.content_filter.by_title_keyword)) {
          add(errors, 'content_filter.by_title_keyword', 'by_title_keyword must be an object keyed by title_filter.positive (or title_filter_full.positive) keyword');
        } else {
          // scan-ats-full matches titles against title_filter_full when it is
          // set and scopes by_title_keyword by that match, so a key that only
          // exists there is live config for the sweep, not dead config.
          const titlePositive = new Set(
            [config.title_filter?.positive, config.title_filter_full?.positive]
              .flatMap(list => (Array.isArray(list) ? list : []))
              .filter(k => typeof k === 'string')
              .map(k => k.trim().toLowerCase())
          );
          for (const [kw, rule] of Object.entries(config.content_filter.by_title_keyword)) {
            const path = `content_filter.by_title_keyword.${kw}`;
            if (!titlePositive.has(kw.trim().toLowerCase())) {
              add(warnings, path, `"${kw}" does not match any title_filter.positive or title_filter_full.positive keyword and will never apply`);
            }
            if (!isObject(rule)) {
              add(errors, path, 'must be an object with positive/negative keyword lists');
              continue;
            }
            validateKeywordList(rule.positive, `${path}.positive`, errors);
            validateKeywordList(rule.negative, `${path}.negative`, errors);
            validateContentMinMatch(rule, path, errors);
          }
        }
      }
    }
  }

  if (config.visa_filter !== undefined) {
    if (!isObject(config.visa_filter)) {
      add(errors, 'visa_filter', 'visa_filter must be an object');
    } else {
      if (config.visa_filter.enabled !== undefined && typeof config.visa_filter.enabled !== 'boolean') {
        add(errors, 'visa_filter.enabled', 'must be a boolean when set');
      }
      if (config.visa_filter.require_mention !== undefined && typeof config.visa_filter.require_mention !== 'boolean') {
        add(errors, 'visa_filter.require_mention', 'must be a boolean when set');
      }
      validateKeywordList(config.visa_filter.positive, 'visa_filter.positive', errors);
      validateKeywordList(config.visa_filter.negative, 'visa_filter.negative', errors);
      validateKeywordList(config.visa_filter.location_pass, 'visa_filter.location_pass', errors);
    }
  }

  // One parser for scan.mjs and this check, so a block one accepts the other
  // cannot reject (providers/_employment-type.mjs).
  if (config.employment_type_filter !== undefined) {
    try {
      parseEmploymentTypeFilterConfig(config.employment_type_filter);
    } catch (err) {
      add(errors, 'employment_type_filter', err.message);
    }
  }

  // #8148. The same parser scan.mjs uses for the user's staffing-agency list.
  if (config.staffing_agency_filter !== undefined) {
    try {
      parseStaffingAgencyFilterConfig(config.staffing_agency_filter);
    } catch (err) {
      add(errors, 'staffing_agency_filter', err.message);
    }
  }

  if (config.experience_filter !== undefined) {
    const ef = config.experience_filter;
    if (!isObject(ef)) {
      add(errors, 'experience_filter', 'experience_filter must be an object');
    } else {
      if (ef.enabled !== undefined && typeof ef.enabled !== 'boolean') {
        add(errors, 'experience_filter.enabled', 'must be a boolean when set');
      }
      for (const key of ['years', 'stretch_years']) {
        if (ef[key] !== undefined && (typeof ef[key] !== 'number' || !Number.isFinite(ef[key]) || ef[key] < 0 || ef[key] > 60)) {
          add(errors, `experience_filter.${key}`, 'must be a number from 0 to 60 when set');
        }
      }
      if (ef.action !== undefined && ef.action !== 'drop' && ef.action !== 'label') {
        add(errors, 'experience_filter.action', 'must be "drop" or "label" when set');
      }
      if (ef.concurrency !== undefined && (!Number.isInteger(ef.concurrency) || ef.concurrency < 1 || ef.concurrency > 16)) {
        add(errors, 'experience_filter.concurrency', 'must be an integer from 1 to 16 when set');
      }
    }
  }

  if (config.workplace_filter !== undefined) {
    if (!isObject(config.workplace_filter)) {
      add(errors, 'workplace_filter', 'workplace_filter must be an object');
    } else {
      const wf = config.workplace_filter;
      rejectUnknownFields(wf, 'workplace_filter', ['allow', 'include_unknown'], errors);
      if (wf.include_unknown !== undefined && typeof wf.include_unknown !== 'boolean') {
        add(errors, 'workplace_filter.include_unknown', 'must be a boolean when set');
      }
      if (wf.allow !== undefined) {
        if (!Array.isArray(wf.allow)) {
          add(errors, 'workplace_filter.allow', 'workplace_filter.allow must be an array');
        } else {
          for (let i = 0; i < wf.allow.length; i++) {
            const v = wf.allow[i];
            const norm = typeof v === 'string' ? normalizeWorkplaceType(v) : undefined;
            if (!norm) {
              add(errors, `workplace_filter.allow[${i}]`, `invalid workplace type "${v}" — must be one of: remote, hybrid, onsite`);
            }
          }
        }
      }
    }
  }

  // The settings below are read leniently by scan.mjs: a value it cannot use
  // counts as not set, and the scan goes on. Each check is the opposite of the
  // scan's own test, so what is reported here is what the scan throws away.
  // Blank, false and 0 are off for the scan, and a way to write "off": none is
  // reported, here or by ignoredFilterValues.

  // buildPostingAgeFilter: Number(value), used when that is a whole number.
  // 0 or less, whole or not, is the documented way to turn the limit off.
  const maxAge = Number(config.max_posting_age_days);
  if (config.max_posting_age_days && !(maxAge <= 0 || Number.isInteger(maxAge))) {
    add(errors, 'max_posting_age_days', 'max_posting_age_days must be a whole number of days, for example 45');
  }

  if (config.skip_tiers) validateSkipTiers(config.skip_tiers, 'skip_tiers', errors);

  if (config.salary_filter) {
    if (!isObject(config.salary_filter)) {
      add(errors, 'salary_filter', 'salary_filter must be an object');
    } else {
      rejectUnknownFields(config.salary_filter, 'salary_filter', ['min', 'max', 'currency', 'min_by_currency'], errors);
      validateSalaryAmounts(config.salary_filter, errors);
    }
  }

  if (config.scan_history) {
    const history = config.scan_history;
    if (!isObject(history)) {
      add(errors, 'scan_history', 'scan_history must be an object');
    } else {
      rejectUnknownFields(history, 'scan_history', ['recheck_after_days', 'dedup_include_location', 'dedup_include_language'], errors);
      // scanHistoryPolicy: what parseInt reads, kept when it is 0 or more.
      const days = Number.parseInt(history.recheck_after_days, 10);
      if (isSet(history.recheck_after_days) && !(Number.isFinite(days) && days >= 0)) {
        add(errors, 'scan_history.recheck_after_days', 'must be a whole number of days, 0 or more');
      }
      for (const key of ['dedup_include_location', 'dedup_include_language']) {
        if (isSet(history[key]) && typeof history[key] !== 'boolean') {
          add(errors, `scan_history.${key}`, 'must be a boolean when set');
        }
      }
    }
  }

  if (config.country_eligibility_filter) {
    const eligibility = config.country_eligibility_filter;
    if (!isObject(eligibility)) {
      add(errors, 'country_eligibility_filter', 'country_eligibility_filter must be an object');
    } else {
      rejectUnknownFields(eligibility, 'country_eligibility_filter', ['exclusionary', 'inclusive'], errors);
      validateKeywordList(eligibility.exclusionary, 'country_eligibility_filter.exclusionary', errors);
      validateKeywordList(eligibility.inclusive, 'country_eligibility_filter.inclusive', errors);
    }
  }

  if (config.posting_date_filter !== undefined) {
    const filter = config.posting_date_filter;
    if (!isObject(filter)) {
      add(errors, 'posting_date_filter', 'posting_date_filter must be an object');
    } else {
      rejectUnknownFields(filter, 'posting_date_filter', ['enabled', 'max_age_hours'], errors);
      if (filter.enabled !== undefined && typeof filter.enabled !== 'boolean') {
        add(errors, 'posting_date_filter.enabled', 'must be a boolean when set');
      }
      if (filter.enabled !== false && (!Number.isInteger(filter.max_age_hours) || filter.max_age_hours <= 0)) {
        add(errors, 'posting_date_filter.max_age_hours', 'must be a positive integer when the filter is enabled');
      }
    }
  }

  if (config.candidate_eligibility_filter !== undefined) {
    const filter = config.candidate_eligibility_filter;
    if (!isObject(filter)) {
      add(errors, 'candidate_eligibility_filter', 'candidate_eligibility_filter must be an object');
    } else {
      rejectUnknownFields(filter, 'candidate_eligibility_filter', ['enabled', 'degree', 'graduation_year', 'full_time_experience_years'], errors);
      if (filter.enabled !== undefined && typeof filter.enabled !== 'boolean') {
        add(errors, 'candidate_eligibility_filter.enabled', 'must be a boolean when set');
      }
      if (filter.enabled !== false) {
        if (!hasText(filter.degree)) add(errors, 'candidate_eligibility_filter.degree', 'must be a non-empty string');
        if (!Number.isInteger(filter.graduation_year) || filter.graduation_year < 1950 || filter.graduation_year > 2100) {
          add(errors, 'candidate_eligibility_filter.graduation_year', 'must be an integer from 1950 to 2100');
        }
        if (filter.full_time_experience_years !== 0) {
          add(errors, 'candidate_eligibility_filter.full_time_experience_years', 'must be 0 for a fresher-only eligibility gate');
        }
      }
    }
  }

  if (config.search_queries !== undefined && !Array.isArray(config.search_queries)) {
    add(errors, 'search_queries', 'search_queries must be an array when set');
  }

  // tracked_companies and job_boards share one entry schema (name / careers_url /
  // api / provider / parser) and one dedup namespace downstream, so validate them
  // in a single pass. seenEnabledNames spans both lists: a board and a company
  // that share a name would still collide in the scanner's reporting.
  const seenEnabledNames = new Map();
  const validateEntryList = (list, key, noun) => {
    if (list === undefined) return;
    if (!Array.isArray(list)) {
      add(errors, key, `${key} must be an array when set`);
      return;
    }
    for (const [idx, entry] of list.entries()) {
      const base = `${key}[${idx}]`;
      if (!isObject(entry)) {
        add(errors, base, `${noun} entry must be an object`);
        continue;
      }
      // Every consumer reads only a boolean `false` as "off". js-yaml follows
      // YAML 1.2, where `no`, `off` and a quoted "false" are strings, so such an
      // entry is scanned while looking disabled. Flagged here, because the
      // scanners cannot tell a typo from a deliberate non-boolean.
      if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') {
        add(errors, `${base}.enabled`, `enabled must be true or false, got ${JSON.stringify(entry.enabled)} - only a boolean false turns this ${noun} off, so it is still scanned`);
      }
      if (entry.enabled === false) continue;

      if (typeof entry.name !== 'string' || entry.name.trim() === '') {
        add(errors, `${base}.name`, `enabled ${noun} must have a non-empty string name`);
      } else {
        const normalized = normalizeName(entry.name);
        if (seenEnabledNames.has(normalized)) {
          add(warnings, `${base}.name`, `duplicate enabled ${noun} name also seen at ${seenEnabledNames.get(normalized)}`);
        } else {
          seenEnabledNames.set(normalized, `${base}.name`);
        }
      }

      validateUrl(entry.careers_url, `${base}.careers_url`, errors);
      validateUrl(entry.api, `${base}.api`, errors);

      if (entry.provider !== undefined) {
        if (typeof entry.provider !== 'string' || entry.provider.trim() === '') {
          add(errors, `${base}.provider`, 'provider must be a non-empty string when set');
        } else if (!providerIds.has(entry.provider)) {
          add(errors, `${base}.provider`, `unknown provider "${entry.provider}"`);
        }
      }

      const blockFilters = typeof entry.provider === 'string' && Object.hasOwn(PROVIDER_BLOCK_FILTERS, entry.provider)
        ? PROVIDER_BLOCK_FILTERS[entry.provider]
        : null;
      // An absent block is not flagged: a global sweep is a valid choice.
      if (blockFilters && entry[entry.provider] !== undefined) {
        const block = entry[entry.provider];
        if (!isObject(block) || !blockFilters(block)) {
          add(
            warnings,
            `${base}.${entry.provider}`,
            `${entry.provider} block sets no filter, so the scan reads the provider's entire board — add a location or keyword filter`
          );
        }
      }

      // #3438. Which field this target's whitelist reads. scan.mjs exits on a
      // name with no field_filters block; this catches the shape earlier and
      // checks the cross-reference here too, where the whole config is in hand.
      if (entry.filter_on !== undefined) {
        const declared = Array.isArray(entry.filter_on) ? entry.filter_on : [entry.filter_on];
        if (declared.length === 0) {
          add(errors, `${base}.filter_on`, 'filter_on must not be an empty list - omit the key to gate on title');
        }
        for (const field of declared) {
          if (typeof field !== 'string' || field.trim() === '') {
            add(errors, `${base}.filter_on`, 'filter_on must be a non-empty string or a list of them');
            continue;
          }
          const name = field.trim();
          // Own keys only: `filter_on: __proto__` must not find Object.prototype.
          const block = isObject(config.field_filters) && Object.hasOwn(config.field_filters, name)
            ? config.field_filters[name]
            : undefined;
          if (name !== 'title' && !isObject(block)) {
            add(errors, `${base}.filter_on`, `filter_on "${name}" has no field_filters.${name} block`);
          }
        }
      }

      // #5778. An entry's own skip_tiers replaces the top-level list. scan.mjs
      // exits on one it cannot read, a blank one included, when it scans the entry.
      if (entry.skip_tiers !== undefined) validateSkipTiers(entry.skip_tiers, `${base}.skip_tiers`, errors);

      // #7244. Per-entry title_filter replaces top-level title_filter for this entry.
      if (entry.title_filter !== undefined) {
        if (!isObject(entry.title_filter)) {
          add(errors, `${base}.title_filter`, 'title_filter must be an object');
        } else {
          rejectUnknownFields(entry.title_filter, `${base}.title_filter`, TITLE_FILTER_FIELDS, errors);
          warnBareStringKeywords(entry.title_filter, `${base}.title_filter`, warnings);
          validateKeywordList(entry.title_filter.positive, `${base}.title_filter.positive`, errors);
          validateKeywordList(entry.title_filter.negative, `${base}.title_filter.negative`, errors);
          validateKeywordList(entry.title_filter.seniority_boost, `${base}.title_filter.seniority_boost`, errors);
        }
      }

      validateParser(entry.parser, `${base}.parser`, errors);
    }
  };

  validateEntryList(config.tracked_companies, 'tracked_companies', 'company');
  validateEntryList(config.job_boards, 'job_boards', 'job board');

  return { errors, warnings };
}

// The settings scan.mjs reads leniently: a value it cannot use counts as "not
// set", and the scan goes on. The blocks it refuses to start on
// (employment_type_filter, staffing_agency_filter, field_filters) are not here.
const LENIENT_SCAN_BLOCKS = [
  'title_filter', 'location_filter', 'workplace_filter', 'content_filter',
  'visa_filter', 'experience_filter', 'preferred_languages',
  'max_posting_age_days', 'skip_tiers', 'salary_filter', 'scan_history',
  'country_eligibility_filter', 'posting_date_filter', 'candidate_eligibility_filter',
];
// The two that `enabled: false` turns off. The others do not read `enabled`.
const SWITCHABLE_BLOCKS = new Set(['visa_filter', 'experience_filter', 'posting_date_filter', 'candidate_eligibility_filter']);

// What the scan does with the value instead, where that can be said.
const SCAN_EFFECTS = {
  title_filter: 'Put the words in lists under positive and negative. As written it leaves out no job.',
  location_filter: 'Put the places in lists such as allow and block. As written it leaves out no job.',
  'location_filter.strict': 'Write true or false. As written it counts as false, so strict leaves out no job.',
  'location_filter.remote_title_fallback': 'Write true or false. As written it counts as true, so a remote title can keep a job whose place is not under allow.',
  workplace_filter: 'Put the types in a list under allow. As written it leaves out no job.',
  'workplace_filter.allow': 'Write it as a list, for example [remote]. As written the filter leaves out no job.',
  'workplace_filter.include_unknown': 'Write true or false. As written it counts as true, so this filter keeps jobs that name no workplace type.',
  content_filter: 'Put the words in lists under positive and negative. As written it leaves out no job.',
  'content_filter.by_title_keyword': 'As written no title keyword has a rule of its own.',
  visa_filter: 'As written the filter is on with its default words, and can leave out jobs. To turn it off, set enabled: false under it.',
  'visa_filter.enabled': 'Write true or false. Any other value, no and off included, leaves the filter on, so it can leave out jobs.',
  'visa_filter.require_mention': 'Write true or false. As written it counts as false.',
  'experience_filter.action': 'As written it counts as label, so no job is left out.',
  'experience_filter.stretch_years': 'Write it without a unit or quotes. A number above 60 is used as it is, any other value counts as 1.',
  'experience_filter.concurrency': 'As written it counts as 4.',
  preferred_languages: 'As written no language is preferred.',
  max_posting_age_days: 'As written there is no age limit, so no job is left out for its age.',
  skip_tiers: 'Write it as a list, for example [intern, entry]. As written this list leaves out no job.',
  salary_filter: 'Put the amounts under it, for example min: 100000. As written no job is left out for its pay.',
  scan_history: 'Put the settings under it, for example recheck_after_days: 30. As written none of them is set.',
  'scan_history.recheck_after_days': 'As written it counts as not set, so a posting the scan has seen is not offered again.',
  'scan_history.dedup_include_location': 'Write true or false. As written it counts as not set.',
  'scan_history.dedup_include_language': 'Write true or false. As written it counts as false.',
  country_eligibility_filter: 'Put the phrases in lists under exclusionary and inclusive. As written it leaves out no job.',
  posting_date_filter: 'As written there is no rolling posting-date window, so no job is left out for its exact age.',
  'posting_date_filter.max_age_hours': 'Write a positive whole number of hours; missing or unclear posting dates are rejected when enabled.',
  candidate_eligibility_filter: 'As written no candidate degree, graduation-batch or full-time experience gate is configured.',
  'candidate_eligibility_filter.degree': 'Write the exact degree and specialization that the employer must explicitly accept.',
  'candidate_eligibility_filter.graduation_year': 'Write the graduating batch year that the employer must explicitly accept.',
  'candidate_eligibility_filter.full_time_experience_years': 'The strict fresher gate requires this value to be 0.',
  tracked_companies: 'Start each company with a dash: "- name: ...". As written no company is scanned.',
  job_boards: 'Start each board with a dash: "- name: ...". As written no board is scanned.',
};

// scan.mjs or lib/scan-settings.mjs already says these.
const SAID_ELSEWHERE = /^(experience_filter(\.enabled|\.years)?$|title_filter\.seniority_boost(\[|$)|salary_filter\.(min|max|currency|min_by_currency)(\.|$))/;

// A blank value is not set, for the scan too: `years:` means the profile's, and
// a blank by_title_keyword rule checks nothing. Three levels reach those rules.
function withoutBlanks(block, levels = 3) {
  if (!isObject(block) || levels === 0) return block;
  return Object.fromEntries(Object.entries(block)
    .filter(([, value]) => value !== null && value !== '')
    .map(([key, value]) => [key, withoutBlanks(value, levels - 1)]));
}

/**
 * What validatePortalsConfig finds in the blocks scan.mjs reads leniently, one
 * line each, with SCAN_EFFECTS where it has an entry. For a warning, never an
 * exit: these configs have always loaded.
 *
 * Silent for a block or value that is blank, for a block that is switched off,
 * for SAID_ELSEWHERE, and for the single entries of the two lists.
 *
 * @param {unknown} config - parsed portals.yml
 * @returns {Promise<string[]>}
 */
export async function ignoredFilterValues(config) {
  if (!isObject(config)) return [];
  const read = {};
  for (const key of LENIENT_SCAN_BLOCKS) {
    if (!config[key] || (SWITCHABLE_BLOCKS.has(key) && config[key].enabled === false)) continue;
    read[key] = withoutBlanks(config[key]);
  }
  for (const key of ['tracked_companies', 'job_boards']) {
    if (config[key] && !Array.isArray(config[key])) read[key] = config[key];
  }
  let found;
  try {
    found = await validatePortalsConfig(read);
  } catch (err) {
    return [`the filters could not be checked: ${err.message}`];
  }
  const { errors, warnings } = found;
  // The other warnings are about lists that work but match nothing.
  const bareStrings = warnings.filter(({ path }) => path.startsWith('title_filter.'));
  return [...errors, ...bareStrings]
    .filter(({ path }) => !SAID_ELSEWHERE.test(path))
    .map(({ path, message }) => {
      const what = message.startsWith(path) ? message : `${path}: ${message}`;
      return Object.hasOwn(SCAN_EFFECTS, path) ? `${what}. ${SCAN_EFFECTS[path]}` : what;
    });
}

function formatIssue(issue) {
  return `${issue.path}: ${issue.message}`;
}

async function validateFile(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`file not found: ${filePath}`);
  }
  const providerIds = await loadProviderIds();
  const parsed = loadYaml(readFileSync(filePath, 'utf-8'));
  return validatePortalsConfig(parsed, { providerIds });
}

async function runSelfTest() {
  const tmp = mkdtempSync(join(tmpdir(), 'career-ops-validate-portals-self-test-'));
  try {
    const file = join(tmp, 'bad.yml');
    writeFileSync(file, `
title_filter:
  positive: ["AI", ""]
tracked_companies:
  - name: "Acme"
    provider: "not-real"
    careers_url: "https://jobs.lever.co/acme"
`, 'utf-8');
    const result = await validateFile(file);
    if (result.errors.length !== 2) {
      throw new Error(`expected 2 errors, got ${result.errors.length}`);
    }
    console.log('validate-portals self-test OK');

    const typoFile = join(tmp, 'typo.yml');
    writeFileSync(typoFile, 'tracked_companys:\n  - name: "Example Co"\n    careers_url: "https://boards.example.com/example"\n', 'utf-8');
    const typo = await validateFile(typoFile);
    const typoPaths = typo.errors.map((e) => e.path);
    if (!typoPaths.includes('tracked_companys')) {
      throw new Error(`expected tracked_companys to be rejected, got ${JSON.stringify(typo.errors)}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const KNOWN_FLAGS = ['--file', '--self-test', '--help', '-h'];
const VALUE_FLAGS = ['--file'];

const USAGE = `Usage:
  node validate-portals.mjs                                    # validate portals.yml in the data root
  node validate-portals.mjs --file templates/portals.example.yml  # validate a specific portals file
  node validate-portals.mjs --self-test                        # run the built-in fixture checks
  node validate-portals.mjs --help                             # print this usage block and exit`;

async function main() {
  const args = process.argv.slice(2);
  // Before any file is read: an unrecognized flag exits 1, --help/-h prints
  // USAGE and exits 0. Neither used to be checked at all (#4601) — only
  // --self-test and --file were read, so `--fiel templates/portals.example.yml`
  // validated the data root's own portals.yml and exited 0 with its counts.
  // The path on the first output line was the only hint that the file the
  // caller named was never opened.
  // requireOperand: without it, `--file --self-test` reads --self-test as the
  // file path (flagValue() returns args[idx + 1] unconditionally, with no check
  // that it is not itself another flag), and a bare trailing --file reaches
  // resolve('') — the current directory. Same shape, same fix as the sibling
  // verify-portals.mjs (#4250/#4254).
  validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });

  if (args.includes('--self-test')) {
    await runSelfTest();
    return;
  }

  // An explicit but empty `--file=` must reach the usage error below. Passing
  // '' to resolve() would return the CURRENT DIRECTORY, and the script would
  // then try to validate a directory and report a filesystem error instead.
  const fileFlag = hasFlag(args, '--file') ? (flagValue(args, '--file') ?? '') : undefined;
  const filePath = fileFlag === undefined ? resolve(DEFAULT_PORTALS_PATH) : (fileFlag ? resolve(fileFlag) : '');
  if (!filePath) {
    console.error('Usage: node validate-portals.mjs [--file portals.yml] [--self-test]');
    process.exit(1);
  }

  let result;
  try {
    result = await validateFile(filePath);
  } catch (err) {
    console.error(`validate-portals failed: ${err.message}`);
    process.exit(1);
  }

  console.log(`validate-portals: ${filePath}`);
  for (const warning of result.warnings) console.log(`warning: ${formatIssue(warning)}`);
  for (const error of result.errors) console.log(`error: ${formatIssue(error)}`);
  console.log(`${result.errors.length} errors, ${result.warnings.length} warnings`);

  if (result.errors.length > 0) process.exit(1);
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`validate-portals failed: ${err.message}`);
    process.exit(1);
  });
}
