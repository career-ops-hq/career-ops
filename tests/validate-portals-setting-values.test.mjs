// tests/validate-portals-setting-values.test.mjs — validate-portals looks at
// the values of max_posting_age_days, skip_tiers, salary_filter, scan_history
// and country_eligibility_filter.
//
// It knew the names, so they were no typing errors, but not their values:
// `max_posting_age_days: 30 days`, `skip_tiers: senior` or `salary_filter:
// 120000` gave "0 errors, 0 warnings" while the scan read each as not set.
//
// Run: node test-all.mjs --only validate-portals-setting-values
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, rmSync, run, runRejects, formatRunFailure, NODE, ROOT } from './helpers.mjs';

console.log('\nvalidate-portals — values of the age, tier, pay, history and country settings');

const { validatePortalsConfig } = await import(pathToFileURL(join(ROOT, 'validate-portals.mjs')).href);
const { loadYaml } = await import(pathToFileURL(join(ROOT, 'lib', 'yaml-document.mjs')).href);
const scanCode = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);

function check(label, ok, seen) {
  if (ok) pass(label);
  else fail(`${label}: ${JSON.stringify(seen)}`);
}

const paths = async (config) => (await validatePortalsConfig(config)).errors.map(({ path }) => path).sort().join();

for (const [label, text, expected] of [
  ['an age limit with a unit', 'max_posting_age_days: 30 days', 'max_posting_age_days'],
  ['an age limit that is no number', 'max_posting_age_days: [a, b]', 'max_posting_age_days'],
  ['one tier without a list', 'skip_tiers: senior', 'skip_tiers'],
  ['a tier that does not exist, and one that is no text', 'skip_tiers: [intern, staff, 3]', 'skip_tiers[1],skip_tiers[2]'],
  ['a pay filter as one number', 'salary_filter: 120000', 'salary_filter'],
  ['a pay filter as a list', 'salary_filter:\n  - min: 120000', 'salary_filter'],
  ['misspelt pay settings', 'salary_filter:\n  minimum: 120000\n  curency: USD', 'salary_filter.curency,salary_filter.minimum'],
  ['scan history as one number', 'scan_history: 30', 'scan_history'],
  ['recheck days below 0, and both switches as text', 'scan_history:\n  recheck_after_days: -1\n  dedup_include_location: "true"\n  dedup_include_language: on',
    'scan_history.dedup_include_language,scan_history.dedup_include_location,scan_history.recheck_after_days'],
  ['a misspelt scan history setting', 'scan_history:\n  recheck_after_day: 30', 'scan_history.recheck_after_day'],
  ['country phrases straight under the filter', 'country_eligibility_filter: us only', 'country_eligibility_filter'],
  ['a misspelt country list, and a phrase that is no text', 'country_eligibility_filter:\n  exclusionery: [us only]\n  inclusive: [5]',
    'country_eligibility_filter.exclusionery,country_eligibility_filter.inclusive[0]'],
  ['a tier list of its own that one company cannot use', 'tracked_companies:\n  - name: Acme\n    skip_tiers: senior\n  - name: Bolt\n    skip_tiers: [staff]\n  - name: Core\n    skip_tiers:',
    'tracked_companies[0].skip_tiers,tracked_companies[1].skip_tiers[0],tracked_companies[2].skip_tiers'],
]) {
  const seen = await paths(loadYaml(text));
  check(`${label} is an error`, seen === expected, seen);
}

for (const [label, text] of [
  ['a whole number of days', 'max_posting_age_days: 45'],
  ['an age limit of 0', 'max_posting_age_days: 0'],
  ['an age limit below 0, which turns it off', 'max_posting_age_days: -1'],
  ['an age limit below 0 with a fraction, which is off too', 'max_posting_age_days: -0.5'],
  ['an age limit in quotes', 'max_posting_age_days: "30"'],
  ['tiers in any case', 'skip_tiers: [intern, Entry, MID, senior]'],
  ['an empty tier list', 'skip_tiers: []'],
  ['a pay filter with a floor', 'salary_filter:\n  min: 100000\n  max: 0\n  currency: "USD"'],
  ['a pay filter with amounts in quotes', 'salary_filter:\n  min: "100000"\n  max: "150000"\n  currency: usd'],
  ['a pay floor for each currency', 'salary_filter:\n  min_by_currency:\n    USD: 100000\n    EUR: 80000'],
  ['a scan history with all three settings', 'scan_history:\n  recheck_after_days: 0\n  dedup_include_location: false\n  dedup_include_language: true'],
  ['country phrases in lists, or one without a list', 'country_eligibility_filter:\n  exclusionary: us only\n  inclusive: [north america, canada eligible]'],
  ['these settings left blank', 'max_posting_age_days:\nskip_tiers:\nsalary_filter:\nscan_history:\ncountry_eligibility_filter:'],
  ['these settings set to false or 0, which is off for the scan too', 'max_posting_age_days: false\nskip_tiers: false\nsalary_filter: 0\nscan_history: false\ncountry_eligibility_filter: 0'],
  ['a scan history with blank values', 'scan_history:\n  recheck_after_days:\n  dedup_include_location:'],
  ['a tier list of its own on a company', 'tracked_companies:\n  - name: Acme\n    skip_tiers: [intern]\n  - name: Bolt\n    skip_tiers: []'],
  ['a company that is switched off', 'tracked_companies:\n  - name: Acme\n    enabled: false\n    skip_tiers: senior'],
]) {
  const seen = await paths(loadYaml(text));
  check(`${label} is accepted`, seen === '', seen);
}

// The same values through the scan's own functions: what validate-portals
// reports is what the scan reads as not set, and nothing else.
const ODD = [45, 0, -1, 1.5, 0.5, '30', '30 days', ' 7 ', 'soon', 'us only', ['us only'], '', null, true, false, [30], [1, 2], {}, { days: 30 }, 1e21, -0.5, '-0.5', '-2', -Infinity, '1e2', '0x10', Infinity, NaN];
const flagged = async (config, path) => (await validatePortalsConfig(config)).errors.some((error) => error.path === path);
const apart = [];
for (const value of ODD) {
  // 0 or less, false and blank are the ways to write "no age limit".
  const off = !value || Number(value) <= 0;
  const noLimit = scanCode.buildPostingAgeFilter(value).cutoff === null;
  if (await flagged({ max_posting_age_days: value }, 'max_posting_age_days') !== (noLimit && !off)) apart.push({ max_posting_age_days: value });
  const blank = value === null || value === '';
  const noRecheck = scanCode.scanHistoryPolicy({ scan_history: { recheck_after_days: value } }).recheckAfterDays === null;
  if (await flagged({ scan_history: { recheck_after_days: value } }, 'scan_history.recheck_after_days') !== (noRecheck && !blank)) apart.push({ recheck_after_days: value });
  // Text and numbers read like a missing switch: on with a workplace_policy, off without.
  const policy = { location_filter: { workplace_policy: {} } };
  const byPlace = (more) => scanCode.resolveDedupIncludeLocation({ scan_history: { dedup_include_location: value }, ...more });
  const likeMissing = byPlace(policy) === true && byPlace({}) === false;
  if (await flagged({ scan_history: { dedup_include_location: value } }, 'scan_history.dedup_include_location') !== (likeMissing && !blank)) apart.push({ dedup_include_location: value });
  const unread = !value || typeof value !== 'object' || Array.isArray(value);
  const keepsAll = scanCode.buildCountryEligibilityFilter(value || null, 'Canada')('US only') === true;
  if (await flagged({ country_eligibility_filter: value }, 'country_eligibility_filter') && !(unread && keepsAll)) apart.push({ country_eligibility_filter: value });
  if (await flagged({ salary_filter: value }, 'salary_filter') && scanCode.buildSalaryFilter(value)({ min: 1, max: 2 }) !== true) apart.push({ salary_filter: value });
}
check('what validate-portals reports for the other settings is what the scan reads as not set', apart.length === 0, apart);

// The pay amounts: validate-portals reports one exactly when buildSalaryFilter
// warns that it reads the block, or one floor, as not set.
const warns = (block) => {
  const said = [];
  const original = console.error;
  console.error = (...args) => said.push(args.join(' '));
  try { scanCode.buildSalaryFilter(block); } finally { console.error = original; }
  return said.some((line) => /salary filter disabled|ignored/.test(line));
};
const disagree = [];
for (const block of [
  { min: 100000 }, { min: '100000', max: '0' }, { max: 150000, currency: 'EUR' }, { min: 0, max: 0 },
  { min: null, max: null, currency: null }, { min: '', currency: '' }, { currency: 'XXX' }, { currency: ' usd ' },
  { min: '120k' }, { max: 'none' }, { min: -1 }, { max: -5 }, { min: [1, 2] }, { min: {} }, { min: true },
  { min: 200000, max: 100000 }, { min: 200000, max: 0 }, { min: 5, max: 5 },
  { currency: 'USD, EUR' }, { currency: 'US Dollar' }, { currency: 5 }, { currency: ['USD'] }, { currency: 'us' },
  { min_by_currency: { USD: 100000, EUR: '80000' } }, { min_by_currency: { NIS: 5 } }, { min_by_currency: {} },
  { min_by_currency: { USD: '100k' } }, { min_by_currency: { USD: -1 } }, { min_by_currency: { USD: null } },
  { min_by_currency: { USD: ' ' } }, { min_by_currency: { USD: 100000, EUR: 'many' } },
  { min_by_currency: [100000] }, { min_by_currency: 100000 }, { min_by_currency: 'USD' },
  { min_by_currency: null, min: 100000 }, { min_by_currency: 100000, min: '120k' },
  { min_by_currency: { USD: 100000 }, min: '120k', currency: 'dollars' },
]) {
  const reported = (await paths({ salary_filter: block })) !== '';
  if (reported !== warns(block)) disagree.push({ block, reported });
}
check('validate-portals reports a pay amount exactly when the scan warns about it', disagree.length === 0, disagree);

// The command itself.
const tmp = mkdtempSync(join(tmpdir(), 'portals-setting-values-'));
try {
  const wrong = join(tmp, 'wrong.yml');
  writeFileSync(wrong, 'max_posting_age_days: 30 days\nskip_tiers: senior\nsalary_filter: 120000\n');
  check('validate-portals exits 1 and names each setting', runRejects(NODE, ['validate-portals.mjs', '--file', wrong], {
    stdout: /error: max_posting_age_days: [^]*error: skip_tiers: [^]*error: salary_filter: [^]*\n3 errors, 0 warnings/,
  }), formatRunFailure());
  const right = join(tmp, 'right.yml');
  writeFileSync(right, 'max_posting_age_days: 30\nskip_tiers: [senior]\nsalary_filter:\n  min: 120000\n');
  const said = run(NODE, ['validate-portals.mjs', '--file', right]);
  check('and accepts the same settings written right', said !== null && said.includes('0 errors, 0 warnings'), said);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
