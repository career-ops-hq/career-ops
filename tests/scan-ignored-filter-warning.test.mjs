// tests/scan-ignored-filter-warning.test.mjs — a portals.yml block that the
// scan cannot use as written is named, and the scan goes on.
//
// `positive: Platform` instead of `positive: [Platform]`, or a list straight
// under location_filter, read as "not set": every job reached the inbox and the
// scan said nothing. `visa_filter.enabled: no` is text, so that filter stayed on.
//
// Run: node test-all.mjs --only scan-ignored-filter-warning
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, rmSync, NODE, ROOT } from './helpers.mjs';

console.log('\nportals.yml — a filter the scan cannot use is named');

const { ignoredFilterValues } = await import(pathToFileURL(join(ROOT, 'validate-portals.mjs')).href);
const { loadYaml } = await import(pathToFileURL(join(ROOT, 'lib', 'yaml-document.mjs')).href);

function check(label, ok, seen) {
  if (ok) pass(label);
  else fail(`${label}: ${JSON.stringify(seen)}`);
}

for (const [label, text, ...says] of [
  ['one title word without a list', 'title_filter:\n  positive: Platform', 'title_filter.positive', '["Platform"]'],
  ['a misspelt title list', 'title_filter:\n  positve: [Platform]', 'title_filter.positve', 'did you mean "positive"?'],
  ['a misspelt list that only starts like seniority_boost', 'title_filter:\n  seniority_boosts: [Senior]', 'title_filter.seniority_boosts', 'did you mean'],
  ['a list under title_filter', 'title_filter:\n  - Platform', 'title_filter must', 'leaves out no job'],
  ['a list under location_filter', 'location_filter:\n  - Berlin', 'location_filter must', 'leaves out no job'],
  ['strict as text', 'location_filter:\n  allow: [Berlin]\n  strict: yes', 'location_filter.strict', 'counts as false'],
  ['remote_title_fallback as text', 'location_filter:\n  allow: [Berlin]\n  remote_title_fallback: no', 'location_filter.remote_title_fallback', 'counts as true'],
  ['one workplace type without a list', 'workplace_filter:\n  allow: remote', 'workplace_filter.allow must', 'for example [remote]'],
  ['an unknown workplace type', 'workplace_filter:\n  allow: [remotee]', 'workplace_filter.allow[0]', 'remotee'],
  ['include_unknown as text', 'workplace_filter:\n  allow: [remote]\n  include_unknown: no', 'workplace_filter.include_unknown', 'counts as true'],
  ['a list under content_filter', 'content_filter:\n  - Python', 'content_filter must', 'leaves out no job'],
  ['content_filter with an enabled key it does not read', 'content_filter:\n  enabled: false\n  positive: [5]', 'content_filter.positive[0]'],
  ['title keyword rules as a list', 'content_filter:\n  by_title_keyword:\n    - Nurse', 'content_filter.by_title_keyword', 'no title keyword has a rule'],
  ['visa_filter.enabled: no', 'visa_filter:\n  enabled: no', 'visa_filter.enabled', 'leaves the filter on'],
  ['visa_filter.require_mention: yes', 'visa_filter:\n  require_mention: yes', 'visa_filter.require_mention', 'counts as false'],
  ['one word for visa_filter', 'visa_filter: off', 'visa_filter must', 'the filter is on'],
  ['a misspelt experience action', 'experience_filter:\n  years: 3\n  action: dropp', 'experience_filter.action', 'counts as label'],
  ['stretch years with a unit', 'experience_filter:\n  years: 3\n  stretch_years: 2 years', 'experience_filter.stretch_years', 'above 60 is used as it is', 'counts as 1'],
  ['a concurrency out of range', 'experience_filter:\n  years: 3\n  concurrency: 99', 'experience_filter.concurrency', 'counts as 4'],
  ['companies without the dash', 'tracked_companies:\n  name: Acme', 'tracked_companies must', 'no company is scanned'],
  ['boards without the dash', 'job_boards:\n  name: Acme', 'job_boards must', 'no board is scanned'],
  ['languages as a block', 'preferred_languages:\n  first: en', 'preferred_languages must', 'no language is preferred'],
  ['an age limit with a unit', 'max_posting_age_days: 30 days', 'max_posting_age_days must', 'there is no age limit'],
  ['an age limit with a fraction', 'max_posting_age_days: 1.5', 'max_posting_age_days must', 'there is no age limit'],
  ['one tier without a list', 'skip_tiers: senior', 'skip_tiers must', 'for example [intern, entry]', 'leaves out no job'],
  ['a tier that does not exist', 'skip_tiers: [senior, staff]', 'skip_tiers[1]', '"staff"', 'intern, entry, mid, senior'],
  ['a pay filter as one number', 'salary_filter: 120000', 'salary_filter must', 'no job is left out for its pay'],
  ['a misspelt pay setting', 'salary_filter:\n  minimum: 120000', 'salary_filter.minimum', 'expected one of min, max, currency, min_by_currency'],
  ['scan history as one number', 'scan_history: 30', 'scan_history must', 'none of them is set'],
  ['a misspelt scan history setting', 'scan_history:\n  recheck_days: 30', 'scan_history.recheck_days', 'expected one of recheck_after_days'],
  ['recheck days as a word', 'scan_history:\n  recheck_after_days: soon', 'scan_history.recheck_after_days', 'counts as not set'],
  ['dedup_include_location as text', 'scan_history:\n  dedup_include_location: yes', 'scan_history.dedup_include_location', 'counts as not set'],
  ['dedup_include_language as text', 'scan_history:\n  dedup_include_language: yes', 'scan_history.dedup_include_language', 'counts as false'],
  ['country phrases straight under the filter', 'country_eligibility_filter:\n  - us only', 'country_eligibility_filter must', 'leaves out no job'],
  ['a misspelt country list', 'country_eligibility_filter:\n  inclusve: [north america]', 'country_eligibility_filter.inclusve', 'did you mean "inclusive"?'],
]) {
  const lines = await ignoredFilterValues(loadYaml(text));
  check(`${label} is named`, lines.length === 1 && lines[0].startsWith(says[0]) && says.every((part) => lines[0].includes(part)), lines);
}

for (const [label, text] of [
  ['the shipped example', readFileSync(join(ROOT, 'templates', 'portals.example.yml'), 'utf8')],
  ['an empty file', ''],
  ['one place without a list, which the scan accepts', 'location_filter:\n  allow: Berlin'],
  ['one content word without a list, which the scan accepts', 'content_filter:\n  positive: Python'],
  ['blocks left blank', 'title_filter:\nlocation_filter:\nvisa_filter:\ntracked_companies:\njob_boards:'],
  ['values left blank', 'title_filter:\n  positive:\nexperience_filter:\n  years:\n  action:\nvisa_filter:\n  enabled:\nworkplace_filter:\n  allow:'],
  ['values set to empty text', 'title_filter:\n  positive: ""\nlocation_filter:\n  allow: ""\nworkplace_filter:\n  allow: ""'],
  ['a content rule left blank, which lifts the check for that keyword', 'title_filter:\n  positive: [Nurse]\ncontent_filter:\n  positive: [python]\n  by_title_keyword:\n    Nurse:'],
  ['blocks set to false', 'title_filter: false\nvisa_filter: false'],
  ['a filter that is switched off', 'visa_filter:\n  enabled: false\n  require_mention: yes\nexperience_filter:\n  enabled: false\n  action: dropp'],
  ['what the scan says itself', 'title_filter:\n  seniority_boost: [5]\nexperience_filter:\n  enabled: no\n  years: 3 years\ntracked_companies:\n  - name: Acme\n    enabled: no'],
  ['a block scan.mjs does not read', 'title_filter_full: Platform\ndomain_filter: health'],
  ['a content rule for a keyword only one company uses', 'content_filter:\n  by_title_keyword:\n    Nurse:\n      positive: [care]'],
  ['an age limit of 0, which turns it off', 'max_posting_age_days: 0'],
  ['an age limit below 0, whole or not, which turns it off', 'max_posting_age_days: -0.5'],
  ['an age limit in quotes, which the scan accepts', 'max_posting_age_days: "30"'],
  ['tiers in capitals', 'skip_tiers: [Intern, ENTRY]'],
  ['an empty tier list', 'skip_tiers: []'],
  ['a pay filter with a floor', 'salary_filter:\n  min: 100000\n  max: 0\n  currency: USD'],
  ['a pay floor for each currency', 'salary_filter:\n  min_by_currency:\n    USD: 100000\n    EUR: "80000"'],
  ['pay amounts the scan warns about itself', 'salary_filter:\n  min: 120k\n  currency: dollars'],
  ['a scan history with all three settings', 'scan_history:\n  recheck_after_days: 30\n  dedup_include_location: true\n  dedup_include_language: false'],
  ['one country phrase without a list, which the scan accepts', 'country_eligibility_filter:\n  exclusionary: us only'],
  ['these settings left blank', 'max_posting_age_days:\nskip_tiers:\nsalary_filter:\nscan_history:\n  recheck_after_days:\ncountry_eligibility_filter:'],
  ['these settings set to false', 'max_posting_age_days: false\nskip_tiers: false\nsalary_filter: false\nscan_history: false\ncountry_eligibility_filter: false'],
]) {
  const lines = await ignoredFilterValues(loadYaml(text));
  check(`${label} gives no warning`, lines.length === 0, lines);
}

const odd = await ignoredFilterValues(loadYaml('workplace_filter:\n  allow: [{toString: x}]'));
check('a value the check itself fails on is a warning, not a crash', odd.length === 1 && odd[0].startsWith('the filters could not be checked'), odd);

// "Counts as" is what the scan's own filters do with the value.
const scanCode = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
const { resolveExperienceFilter } = await import(pathToFileURL(join(ROOT, 'jd-years.mjs')).href);
const keepsBerlin = (more) => scanCode.buildLocationFilter({ allow: ['Berlin'], ...more });
check('strict as text keeps a job without a location', keepsBerlin({ strict: 'yes' })('', '', 'Engineer') === true
  && keepsBerlin({ strict: true })('', '', 'Engineer') === false);
check('remote_title_fallback as text keeps a remote title', keepsBerlin({ remote_title_fallback: 'no' })('Paris', '', 'Engineer (Remote)') === true
  && keepsBerlin({ remote_title_fallback: false })('Paris', '', 'Engineer (Remote)') === false);
check('include_unknown as text keeps a job without a type', scanCode.buildWorkplaceFilter({ allow: ['remote'], include_unknown: 'no' })('') === true
  && scanCode.buildWorkplaceFilter({ allow: ['remote'], include_unknown: false })('') === false);
check('title keyword rules as a list leave the rule for every title', scanCode.buildContentFilter({ positive: ['python'], by_title_keyword: ['Nurse'] })('No such word', ['Nurse']) === false
  && scanCode.buildContentFilter({ positive: ['python'], by_title_keyword: { Nurse: {} } })('No such word', ['Nurse']) === true);
check('languages as a block prefer none', scanCode.resolvePreferredLanguages({ preferred_languages: { first: 'en' } }).length === 0);
const defaults = resolveExperienceFilter({ years: 3, stretch_years: '2 years', concurrency: 99 });
const stretch = (value) => resolveExperienceFilter({ years: 3, stretch_years: value }).stretchYears;
check('stretch years below 0 count as 1, above 60 as they are', stretch(-1) === 1 && stretch(99) === 99);
check('stretch years with a unit count as 1, and a concurrency out of range as 4', defaults.stretchYears === 1 && defaults.concurrency === 4, defaults);
const dated = (value) => scanCode.buildPostingAgeFilter(value).cutoff !== null;
check('an age limit with a unit or a fraction sets no limit', !dated('30 days') && !dated(1.5) && dated('30') && dated(30));
const lowPay = { min: 1, max: 2, currency: 'USD' };
check('a pay filter as one number keeps a job below it', scanCode.buildSalaryFilter(120000)(lowPay) === true
  && scanCode.buildSalaryFilter({ minimum: 120000 })(lowPay) === true
  && scanCode.buildSalaryFilter({ min: 120000 })(lowPay) === false);
const recheck = (value) => scanCode.scanHistoryPolicy({ scan_history: value }).recheckAfterDays;
check('scan history as one number, or recheck days as a word, set no recheck', recheck(30) === null
  && recheck({ recheck_after_days: 'soon' }) === null && recheck({ recheck_after_days: 30 }) === 30);
const byPlace = (value, more) => scanCode.resolveDedupIncludeLocation({ scan_history: { dedup_include_location: value }, ...more });
check('dedup_include_location as text counts as not set', byPlace('yes') === false
  && byPlace('yes', { location_filter: { workplace_policy: {} } }) === true && byPlace(true) === true);
check('dedup_include_language as text counts as false', scanCode.resolveDedupIncludeLanguage({ scan_history: { dedup_include_language: 'yes' } }) === false);
const usOnly = (value) => scanCode.buildCountryEligibilityFilter(value, 'Canada')('US only');
check('country phrases straight under the filter leave out no job', usOnly(['us only']) === true
  && usOnly({ inclusve: ['us only'] }) === true && usOnly({ exclusionary: ['us only'] }) === false);

// The real command, against a made-up board.
const tmp = mkdtempSync(join(tmpdir(), 'ignored-filter-'));
try {
  const jobs = ['Platform Engineer', 'Office Nurse', 'Data Engineer'].map((title, i) => {
    const id = `0000000${i}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
    const descriptionPlain = i === 2 ? 'We are unable to sponsor visas.' : 'You will build things.';
    return { id, isListed: true, title, location: 'Denver, CO', descriptionPlain, jobUrl: `https://jobs.ashbyhq.com/acmefictional/${id}` };
  });
  const stub = join(tmp, 'board.mjs');
  writeFileSync(stub, `globalThis.fetch = async (input) => String(input?.url ?? input).includes('acmefictional')
    ? new Response(${JSON.stringify(JSON.stringify({ jobs }))}, { headers: { 'content-type': 'application/json' } })
    : new Response('{}', { status: 404 });\n`);
  const COMPANY = 'tracked_companies:\n  - name: Acme\n    careers_url: https://jobs.ashbyhq.com/acmefictional\n';
  let runs = 0;
  const scan = (portals, ...args) => {
    const root = join(tmp, `run${++runs}`);
    for (const dir of ['config', 'data']) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, 'cv.md'), '# Jo\n');
    writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: Jo\n');
    writeFileSync(join(root, 'data', 'pipeline.md'), '# Pipeline\n\n## Pending\n\n## Processed\n');
    writeFileSync(join(root, 'portals.yml'), `index: off\n${portals}`);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
    const result = spawnSync(NODE, ['--import', pathToFileURL(stub).href, join(ROOT, 'scan.mjs'), '--json', ...args], {
      cwd: root, encoding: 'utf8', timeout: 60_000, env: { ...env, CAREER_OPS_ROOT: root, CAREER_OPS_HOST_PACING: '0' },
    });
    let receipt = null;
    try { receipt = JSON.parse(result.stdout); } catch { /* reported by the check */ }
    const saved = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
    return {
      status: result.status, stderr: result.stderr, json: receipt !== null,
      titles: jobs.map(({ title }) => title).filter((title) => saved.includes(title)).join(),
      warnings: result.stderr.split('\n').filter((line) => line.includes('portals.yml: ')),
    };
  };

  const numeric = scan(`${COMPANY}title_filter:\n  positive: [7]\nvisa_filter:\n  enabled: false\n`);
  check('cleaning title filters keeps the warning about a non-string entry', numeric.status === 0
    && numeric.titles === 'Platform Engineer,Office Nurse,Data Engineer'
    && numeric.warnings.some((line) => line.includes('title_filter.positive[0]')), numeric);

  const good = scan(`${COMPANY}title_filter:\n  positive: [Platform]\nvisa_filter:\n  enabled: false\n`);
  check('scan.mjs applies a good filter and warns about nothing', good.status === 0 && good.json
    && good.titles === 'Platform Engineer' && good.warnings.length === 0, good);

  const wrong = scan(`${COMPANY}title_filter:\n  positive: Platform\nvisa_filter:\n  enabled: no\n`);
  check('scan.mjs names both filters, reads them as before and finishes', wrong.status === 0 && wrong.json
    && wrong.titles === 'Platform Engineer,Office Nurse' && wrong.warnings.length === 2
    && wrong.warnings.some((line) => line.includes('title_filter.positive'))
    && wrong.warnings.some((line) => line.includes('visa_filter.enabled') && line.includes('leaves the filter on')), wrong);

  const own = scan(`${COMPANY}    title_filter:\n      positive: Platform\n`);
  check('scan.mjs names the company whose own title_filter it cannot use', own.status === 0 && own.json
    && own.warnings.length === 1 && own.warnings[0].includes(': Acme: title_filter.positive'), own);

  const years = scan(`${COMPANY}experience_filter:\n  years: 3 years\n`);
  const about = years.stderr.split('\n').filter((line) => line.includes('experience_filter'));
  check('scan.mjs says once that years with a unit turn the filter off', years.status === 0 && years.json
    && about.length === 1 && about[0].includes('experience_filter.years must be a number') && about[0].includes('the filter is off'), years);

  const NO_VISA = 'visa_filter:\n  enabled: false\n';
  const five = scan(`${COMPANY}${NO_VISA}max_posting_age_days: 30 days\nskip_tiers: mid\nsalary_filter: 120000\nscan_history: 30\ncountry_eligibility_filter:\n  - us only\n`);
  check('scan.mjs names five settings it cannot use, reads them as before and finishes', five.status === 0 && five.json
    && five.titles === 'Platform Engineer,Office Nurse,Data Engineer' && five.warnings.length === 5
    && ['max_posting_age_days', 'skip_tiers', 'salary_filter', 'scan_history', 'country_eligibility_filter']
      .every((name) => five.warnings.filter((line) => line.includes(`portals.yml: ${name} must`)).length === 1), five);
  const tier = scan(`${COMPANY}${NO_VISA}skip_tiers: [mid]\n`);
  check('a tier list written right leaves those jobs out, without a warning', tier.status === 0 && tier.json
    && tier.titles === '' && tier.warnings.length === 0, tier);
  const noTier = scan(`${COMPANY}${NO_VISA}skip_tiers: [staff]\n`);
  check('a tier that does not exist is named and leaves out no job', noTier.status === 0 && noTier.json
    && noTier.titles === 'Platform Engineer,Office Nurse,Data Engineer'
    && noTier.warnings.length === 1 && noTier.warnings[0].includes('skip_tiers[0]: unknown tier "staff"'), noTier);
  // The company's own list is the one place scan.mjs names the tiers itself.
  const ownTier = scan(`${COMPANY}    skip_tiers: [staff]\n`);
  check('the tiers named are the ones scan.mjs reads', ownTier.status === 1
    && ownTier.stderr.includes('skip_tiers must be a list of intern, entry, mid, senior'), ownTier);

  const block = COMPANY.replace('  - name', '  name').replace('    careers_url', '  careers_url');
  const noDash = scan(block);
  check('scan.mjs names a company list without dashes', noDash.status === 0 && noDash.json && noDash.titles === ''
    && noDash.warnings.length === 1 && noDash.warnings[0].includes('no company is scanned'), noDash);
  const oneCompany = scan(block, '--company', 'Acme');
  check('and says so before --company finds no such company', oneCompany.status === 1
    && oneCompany.warnings.length === 1 && oneCompany.stderr.indexOf('no company is scanned') < oneCompany.stderr.indexOf('no tracked company matches'), oneCompany);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
