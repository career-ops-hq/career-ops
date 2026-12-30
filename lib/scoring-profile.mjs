/**
 * scoring-profile.mjs — per-user scoring weights and scoring rules.
 *
 * build-features.mjs, rescore.mjs and shortlist.mjs read them from
 * config/profile.yml `scoring:`. The code names no employer, role family or
 * pay figure: with no `scoring:` block only the posted pay against
 * `compensation:` moves a score. A non-numeric or unknown weight is
 * ignored; a rule that is not a valid regular expression is an error, because
 * dropping it would silently change every score.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadYaml } from './yaml-document.mjs';
import { getDataRoot, getProfilePath } from '../path-resolver.mjs';

export const DEFAULT_WEIGHTS = Object.freeze({
  base_start: 2.5,
  apply_bar: 4.0,
  archetype: Object.freeze({ strong: 0.0, qualified: 0.0, excluded: 0.0, none: 0.0 }),
  seniority: Object.freeze({ seniorOrLead: 0.0, belowFloorGrind: 0.0, unknown: 0.0 }),
  comp: Object.freeze({ aboveTarget: 0.2, meetsFloor: 0.0, belowFloor: -0.5, unknown: 0.0, noTarget: 0.0 }),
  companyType: Object.freeze({}),
  preferred_employer: 0.0,
  icVsMgmt: Object.freeze({ icTechnical: 0.0, ic: 0.0, mixed: 0.0, management: 0.0, unknown: 0.0 }),
  docked_role: 0.0,
});

// profile.yml key (snake_case, as users write it) -> internal key
const GROUP_KEYS = {
  seniority: { senior_or_lead: 'seniorOrLead', below_floor_grind: 'belowFloorGrind' },
  comp: { above_target: 'aboveTarget', meets_floor: 'meetsFloor', below_floor: 'belowFloor', no_target: 'noTarget' },
  ic_vs_mgmt: { _group: 'icVsMgmt', ic_technical: 'icTechnical' },
  archetype: {},
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const finite = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v));

function overlayGroup(base, over, keyMap) {
  const out = { ...base };
  if (!isObj(over)) return out;
  for (const [k, v] of Object.entries(over)) {
    const key = keyMap[k] ?? k;
    if (key === '_group') continue;
    if (key in base && finite(v)) out[key] = Number(v);
  }
  return out;
}

/** Merge a profile's `scoring:` block over DEFAULT_WEIGHTS. */
export function resolveWeights(scoring) {
  const s = isObj(scoring) ? scoring : {};
  const w = { ...DEFAULT_WEIGHTS };
  for (const key of ['base_start', 'apply_bar', 'preferred_employer', 'docked_role']) {
    if (finite(s[key])) w[key] = Number(s[key]);
  }
  for (const [yamlKey, map] of Object.entries(GROUP_KEYS)) {
    const internal = map._group ?? yamlKey;
    w[internal] = overlayGroup(DEFAULT_WEIGHTS[internal], s[yamlKey], map);
  }
  // Company types are the user's own labels (scoring.rules.company_type), so any key counts.
  w.companyType = Object.fromEntries(Object.entries(isObj(s.company_type) ? s.company_type : {})
    .filter(([, v]) => finite(v)).map(([k, v]) => [k, Number(v)]));
  return w;
}

const NO_MATCH = Object.freeze({ test: () => false });

function compile(value, where) {
  if (value == null || value === '') return NO_MATCH;
  try {
    return new RegExp(String(value), 'i');
  } catch (err) {
    throw new Error(`config/profile.yml scoring.rules.${where}: ${err.message}`);
  }
}

/**
 * Compile `scoring.rules`. Every value is a case-insensitive regular
 * expression; an absent rule matches nothing.
 */
export function resolveRules(scoring) {
  const r = isObj(scoring) && isObj(scoring.rules) ? scoring.rules : {};
  const list = (v) => (Array.isArray(v) ? v.filter(isObj) : []);
  const keys = ['archetype_target', 'archetype_excluded', 'archetype_weak', 'senior_title', 'below_floor_title',
    'below_floor_signal', 'ic_technical_title', 'preferred_employer', 'docked_role'];
  return {
    ...Object.fromEntries(keys.map((k) => [k, compile(r[k], k)])),
    companyType: list(r.company_type).map((e, i) => ({ type: String(e.type ?? 'other'), re: compile(e.match, `company_type[${i}]`) })),
    excludedRole: list(r.excluded_role).map((e, i) => ({
      company: compile(e.company, `excluded_role[${i}].company`),
      role: compile(e.role, `excluded_role[${i}].role`),
      archetype: compile(e.archetype, `excluded_role[${i}].archetype`),
    })),
  };
}

/** The first `company_type` rule that matches, else "other". */
export function companyTypeOf(company, rules) {
  return rules.companyType.find(({ re }) => re.test(company || ''))?.type ?? 'other';
}

// Only a missing profile means "no settings". An unreadable or malformed one
// throws: falling back to the neutral defaults would silently rescore every role.
function readDoc(root) {
  let text;
  try {
    text = readFileSync(getProfilePath(root), 'utf-8');
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
  const doc = loadYaml(text);
  return isObj(doc) ? doc : {};
}

export function readScoringWeights(root) {
  return resolveWeights(readDoc(root).scoring);
}

const companyKey = (name) => String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

// Enabled portals.yml tracked_companies names. A missing or unreadable
// portals.yml adds no names; the scan reports a broken one.
function trackedCompanyKeys(root = getDataRoot()) {
  let doc;
  try {
    doc = loadYaml(readFileSync(process.env.CAREER_OPS_PORTALS || join(root, 'portals.yml'), 'utf-8'));
  } catch {
    return new Set();
  }
  const list = isObj(doc) && Array.isArray(doc.tracked_companies) ? doc.tracked_companies : [];
  return new Set(list.filter((e) => isObj(e) && e.enabled !== false && typeof e.name === 'string')
    .map((e) => companyKey(e.name)).filter(Boolean));
}

/**
 * `scoring.rules`. With `scoring.prefer_tracked_companies: true`, a saved company
 * (portals.yml tracked_companies) also counts as a preferred employer: the saved
 * list ranks roles without limiting which employers a scan finds. Opt-in, since
 * a portals.yml copied from the template already lists companies.
 */
export function readScoringRules(root) {
  const { scoring } = readDoc(root);
  const rules = resolveRules(scoring);
  if (scoring?.prefer_tracked_companies !== true) return rules;
  const tracked = trackedCompanyKeys(root);
  if (!tracked.size) return rules;
  const profileRule = rules.preferred_employer;
  return {
    ...rules,
    preferred_employer: { test: (company) => profileRule.test(company) || tracked.has(companyKey(company)) },
  };
}

