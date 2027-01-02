// tests/reapply-window-warning.test.mjs — a wrong or missing re_apply_windows
// field is named, in the scan and in validate-profile.
//
// loadReApplyWindows() dropped an entry with one wrong field and said nothing.
// `same_role_days: 90 days`, or one role written without a list, switched the
// window off, and the role the user had applied for came back into the inbox.
//
// Run: node test-all.mjs --only reapply-window-warning
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, rmSync, NODE, ROOT } from './helpers.mjs';

console.log('\nre_apply_windows — a wrong or missing field is named');

const { buildCooldownFilter, loadReApplyWindows } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
const { EXAMPLE_PATH, validateProfile } = await import(pathToFileURL(join(ROOT, 'validate-profile.mjs')).href);
const EXAMPLE = readFileSync(EXAMPLE_PATH, 'utf8');
const tmp = mkdtempSync(join(tmpdir(), 'reapply-window-'));
const profile = join(tmp, 'profile.yml');

function check(label, ok, seen) {
  if (ok) pass(label);
  else fail(`${label}: ${JSON.stringify(seen)}`);
}

/** The windows a scan would use, and the warnings it would print. */
function load(text) {
  writeFileSync(profile, text);
  const warnings = [];
  const original = console.warn;
  console.warn = (line) => warnings.push(String(line));
  try {
    return { windows: loadReApplyWindows(profile), warnings };
  } finally {
    console.warn = original;
  }
}
const errorKeys = (text) => validateProfile(text, EXAMPLE, 'config/profile.yml')
  .findings.filter((f) => f.level === 'error').map((f) => f.key);

const FIELDS = { last_apply_date: '"2026-06-01"', same_role_days: '180', applied_to: '["Data Engineer"]' };
/** One window for Acme; a field set to null is left out. */
const acme = (changes = {}) => `re_apply_windows:\n  Acme:\n${Object.entries({ ...FIELDS, ...changes })
  .filter(([, value]) => value !== null).map(([key, value]) => `    ${key}: ${value}\n`).join('')}`;

try {
  const W = 're_apply_windows';
  for (const [label, text, key, says] of [
    ['days with a unit', acme({ same_role_days: '90 days' }), `${W}.Acme.same_role_days`, 'is "90 days"'],
    ['days in quotes', acme({ same_role_days: '"90"' }), `${W}.Acme.same_role_days`, 'is "90"'],
    ['days below zero', acme({ same_role_days: '-1' }), `${W}.Acme.same_role_days`, 'is -1'],
    ['more days than a date can hold', acme({ same_role_days: '99999999' }), `${W}.Acme.same_role_days`, 'is 99999999'],
    ['an end after the year 9999', acme({ same_role_days: '9999999' }), `${W}.Acme.same_role_days`, 'is 9999999'],
    ['days left blank', acme({ same_role_days: '' }), `${W}.Acme.same_role_days`, 'is null'],
    ['one role without a list', acme({ applied_to: 'Data Engineer' }), `${W}.Acme.applied_to`, 'is "Data Engineer"'],
    ['a role that is a number', acme({ applied_to: '["Data Engineer", 5]' }), `${W}.Acme.applied_to`, 'not text'],
    ['a list that holds itself', acme({ applied_to: '&a [*a]' }), `${W}.Acme.applied_to`, 'not text'],
    ['a date in another order', acme({ last_apply_date: '06/01/2026' }), `${W}.Acme.last_apply_date`, 'is "06/01/2026"'],
    ['a month that does not exist', acme({ last_apply_date: '2026-13-01' }), `${W}.Acme.last_apply_date`, 'is "2026-13-01"'],
    ['no date', acme({ last_apply_date: null }), `${W}.Acme.last_apply_date`, 'is missing'],
    ['a bucket that is a list', acme({ cross_role_bucket: '[data]' }), `${W}.Acme.cross_role_bucket`, 'is a list'],
    ['a number instead of a block', `${W}:\n  Acme: 90\n`, `${W}.Acme`, 'must be a mapping'],
    ['a list of companies', `${W}:\n  - company: Acme\n    same_role_days: 90\n`, W, 'must be a mapping'],
  ]) {
    const { windows, warnings } = load(text);
    check(`scan: ${label} is named and left out`, Object.keys(windows).length === 0 && warnings.length === 1
      && warnings[0].includes(profile) && warnings[0].includes(`${key} `) && warnings[0].includes(says), { windows, warnings });
    check(`validate-profile: ${label} is an error`, errorKeys(text).join() === key, errorKeys(text));
  }

  // Incomplete, not unreadable: named, and used as it is written.
  for (const [label, text, key, says] of [
    ['no days', acme({ same_role_days: null }), `${W}.Acme.same_role_days`, 'is missing'],
    ['no role and no bucket', acme({ applied_to: null }), `${W}.Acme`, 'names no role'],
    ['only blank roles', acme({ applied_to: '["", " "]' }), `${W}.Acme`, 'names no role'],
    ['a bucket that names no role', acme({ applied_to: null, cross_role_bucket: 'All_Roles' }), `${W}.Acme`, 'names no role'],
  ]) {
    const { windows, warnings } = load(text);
    check(`scan: ${label} is named`, Object.keys(windows).join() === 'Acme' && warnings.length === 1
      && warnings[0].includes(`${key} `) && warnings[0].includes(says), { windows, warnings });
    check(`validate-profile: ${label} is an error`, errorKeys(text).join() === key, errorKeys(text));
  }
  const later = load(acme({ last_apply_date: '2026-09-01', same_role_days: null }));
  check('a later last_apply_date without days still holds the role back until then',
    buildCooldownFilter(later.windows, '2026-06-15')({ company: 'Acme', title: 'Data Engineer' }).skip === true, later);

  for (const [label, text, count] of [
    ['a correct window', acme(), 1],
    ['a date without quotes', acme({ last_apply_date: '2026-06-01' }), 1],
    ['zero days, switched off on purpose', acme({ same_role_days: '0' }), 1],
    ['zero days and no role', acme({ same_role_days: '0', applied_to: '[]' }), 1],
    ['the largest number of days', acme({ same_role_days: '365000' }), 1],
    ['a bucket and no roles', acme({ applied_to: null, cross_role_bucket: '"all_EM_roles"' }), 1],
    ['an empty section', `${W}:\n`, 0],
    ['an empty list', `${W}: []\n`, 0],
    ['no section', 'candidate:\n  full_name: Jo\n', 0],
  ]) {
    const { windows, warnings } = load(text);
    check(`${label} gives no warning`, Object.keys(windows).length === count && warnings.length === 0 && errorKeys(text).length === 0,
      { windows, warnings, errors: errorKeys(text) });
  }

  const both = load(`${acme({ same_role_days: '90 days', applied_to: 'Data Engineer' })}  Globex:\n    last_apply_date: "2026-06-01"\n    same_role_days: 180\n    applied_to: ["Analyst"]\n`);
  check('every wrong field of a window is named, and the next window still works', both.warnings.length === 2
    && Object.keys(both.windows).join() === 'Globex'
    && buildCooldownFilter(both.windows, '2026-06-15')({ company: 'Globex', title: 'Analyst' }).skip === true, both);

  const broken = load(`${acme()}   bad: [x\n`);
  check('a profile that does not parse says that no window is applied', Object.keys(broken.windows).length === 0
    && broken.warnings.length === 1 && broken.warnings[0].includes('no re-apply window is applied'), broken);
  const unrelated = load(`# ${W}:\ncandidate:\n   bad: [x\n`);
  check('a profile that does not parse and sets no window is not reported here', unrelated.warnings.length === 0, unrelated);

  // The real command: the scan names the window, goes on, and keeps stdout one JSON document.
  const jobs = ['Platform Engineer', 'Data Engineer'].map((title, i) => {
    const id = `0000000${i}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
    return { id, isListed: true, title, location: 'Denver, CO', jobUrl: `https://jobs.ashbyhq.com/acmefictional/${id}` };
  });
  const stub = join(tmp, 'board.mjs');
  writeFileSync(stub, `globalThis.fetch = async (input) => String(input?.url ?? input).includes('acmefictional')
    ? new Response(${JSON.stringify(JSON.stringify({ jobs }))}, { headers: { 'content-type': 'application/json' } })
    : new Response('{}', { status: 404 });\n`);
  const today = new Date().toISOString().slice(0, 10);
  const scan = (name, days) => {
    const root = join(tmp, name);
    for (const dir of ['config', 'data']) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, 'cv.md'), '# Jo\n');
    writeFileSync(join(root, 'data', 'pipeline.md'), '# Pipeline\n\n## Pending\n\n## Processed\n');
    writeFileSync(join(root, 'portals.yml'), 'index: off\ntracked_companies:\n  - name: Acme\n    careers_url: https://jobs.ashbyhq.com/acmefictional\n');
    writeFileSync(join(root, 'config', 'profile.yml'), acme({ last_apply_date: `"${today}"`, same_role_days: days }));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
    const result = spawnSync(NODE, ['--import', pathToFileURL(stub).href, join(ROOT, 'scan.mjs'), '--json'], {
      cwd: root, encoding: 'utf8', timeout: 60_000, env: { ...env, CAREER_OPS_ROOT: root, CAREER_OPS_HOST_PACING: '0' },
    });
    let receipt = null;
    try { receipt = JSON.parse(result.stdout); } catch { /* reported by the check */ }
    return { status: result.status, stderr: result.stderr, receipt, saved: readFileSync(join(root, 'data', 'pipeline.md'), 'utf8') };
  };
  const good = scan('good', '90');
  check('scan.mjs holds the role back and warns about nothing', good.status === 0 && good.receipt !== null
    && good.saved.includes('Platform Engineer') && !good.saved.includes('Data Engineer') && !good.stderr.includes(W), good);
  const wrong = scan('wrong', '90 days');
  check('scan.mjs names the window that is off and still finishes', wrong.status === 0 && wrong.receipt !== null
    && wrong.saved.includes('Platform Engineer') && wrong.stderr.includes(`${W}.Acme.same_role_days is "90 days"`), wrong);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
