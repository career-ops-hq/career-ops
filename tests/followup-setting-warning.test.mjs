// tests/followup-setting-warning.test.mjs — a follow-up setting that cannot be
// read is named, and the default applies as before.
//
// `applied_first_days: 14 days` planned the first follow-up after 7 days, and
// `interview_followups: no` (text in YAML) left the interview rows on. Nothing
// said so, and validate-profile.mjs reported no problem.
//
// Run: node test-all.mjs --only followup-setting-warning
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, rmSync, NODE, ROOT } from './helpers.mjs';

console.log('\nprofile.yml — a follow-up setting that is not used is named');

const load = (...file) => import(pathToFileURL(join(ROOT, ...file)).href);
const { DEFAULT_CADENCE, PROFILE_CADENCE_KEYS, followupSettingProblems, validateProfile } = await load('validate-profile.mjs');
const { loadYaml } = await load('lib', 'yaml-document.mjs');

function check(label, ok, seen) {
  if (ok) pass(label);
  else fail(`${label}: ${JSON.stringify(seen)}`);
}

for (const [label, text, key, ...says] of [
  ['days with a unit', 'followup_cadence:\n  applied_first_days: 14 days', 'followup_cadence.applied_first_days', 'is "14 days"', 'default is 7'],
  ['a limit written as a word', 'followup_cadence:\n  applied_max_followups: two', 'followup_cadence.applied_max_followups', 'is "two"', 'default is 2'],
  ['half a day', 'followup_cadence:\n  responded_initial_days: 1.5', 'followup_cadence.responded_initial_days', 'is 1.5', 'default is 1'],
  ['days as a list', 'followup_cadence:\n  responded_subsequent_days: [4]', 'followup_cadence.responded_subsequent_days', 'is a list', 'default is 3'],
  ['interview_followups: no', 'followup_cadence:\n  interview_followups: no', 'followup_cadence.interview_followups', 'is "no"', 'counts as true'],
  ['a cadence without its settings', 'followup_cadence: 14', 'followup_cadence', 'is 14', 'every default applies'],
  ['a list under followup_cadence', 'followup_cadence:\n  - applied_first_days: 14', 'followup_cadence', 'is a list', 'every default applies'],
  ['follow_ups.enabled: no', 'follow_ups:\n  enabled: no', 'follow_ups.enabled', 'is "no"', 'follow-ups stay on'],
  ['follow_ups: false', 'follow_ups: false', 'follow_ups', 'is false', 'set enabled: false under it'],
]) {
  const problems = followupSettingProblems(loadYaml(text));
  check(`${label} is named`, problems.length === 1 && problems[0].key === key
    && problems[0].message.startsWith(`${key} is `) && says.every((part) => problems[0].message.includes(part)), problems);
  const { findings } = validateProfile(text, readFileSync(join(ROOT, 'config', 'profile.example.yml'), 'utf8'), 'my.yml');
  check(`${label} is an error in validate-profile`, findings.length === 1 && findings[0].level === 'error'
    && findings[0].code === 'bad-value' && findings[0].message === `my.yml: ${problems[0]?.message}`, findings);
}

const example = readFileSync(join(ROOT, 'config', 'profile.example.yml'), 'utf8');
const shown = example.match(/^# followup_cadence:\n(#  .*\n)+/m)?.[0].replace(/^# /gm, '');
check('the example shows the cadence block', shown?.includes('applied_first_days: 7'), shown);
for (const [label, text] of [
  ['the shipped example', example],
  ['the cadence block the example shows', shown],
  ['an empty profile', ''],
  ['numbers as text', 'followup_cadence:\n  applied_first_days: "14"\n  applied_subsequent_days: 0'],
  ['blocks and settings left blank', 'follow_ups:\nfollowup_cadence:\n  applied_first_days:\n  interview_followups:'],
  ['a wrong cadence while follow-ups are off', 'follow_ups:\n  enabled: false\nfollowup_cadence:\n  applied_first_days: 14 days'],
]) {
  const problems = followupSettingProblems(loadYaml(text));
  check(`${label} gives no warning`, problems.length === 0, problems);
}

const tmp = mkdtempSync(join(tmpdir(), 'followup-setting-'));
try {
  let runs = 0;
  const makeRoot = (profile, portals = '') => {
    const root = join(tmp, `run${++runs}`);
    for (const dir of ['config', 'data']) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, 'config', 'profile.yml'), profile);
    writeFileSync(join(root, 'portals.yml'), portals);
    writeFileSync(join(root, 'data', 'applications.md'), [
      '# Applications Tracker', '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|------|---------|------|-------|--------|-----|--------|-------|',
      '| 1 | 2026-01-01 | Acme | Engineer | 4.2/5 | Applied | — | — | Applied 2026-01-01 |',
      '| 2 | 2026-01-01 | Globex | Engineer | 4.2/5 | Interview | — | — | |',
      '| 3 | 2026-01-01 | Initech | Engineer | 4.2/5 | Evaluated | — | — | |', '',
    ].join('\n'));
    return root;
  };
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const run = (root, ...args) => {
    const result = spawnSync(NODE, [join(ROOT, args[0]), ...args.slice(1)], {
      cwd: root, encoding: 'utf8', timeout: 60_000, env: { ...env, CAREER_OPS_ROOT: root },
    });
    let json = null;
    try { json = JSON.parse(result.stdout); } catch { /* not a JSON run */ }
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, json, warnings: result.stderr.split('\n').filter((line) => line.includes('⚠️')) };
  };

  // The check and the reader agree on every value.
  const values = [0, 3, '3', ' +03 ', '', ' ', '3 days', '1.5', 1.5, -1, true, false, [3], {}, 9007199254740992];
  const { loadProfileCadence, warnFollowupSettings } = await load('followup-cadence.mjs');
  const file = join(tmp, 'agree.yml');
  const differ = [];
  for (const value of values) {
    for (const [key, name] of Object.entries({ ...PROFILE_CADENCE_KEYS, interview_followups: 'interview_followups' })) {
      const profile = { followup_cadence: { [key]: value } };
      writeFileSync(file, JSON.stringify(profile));
      if ((name in loadProfileCadence(file)) === (followupSettingProblems(profile).length > 0)) differ.push([key, value]);
    }
  }
  check('a value is named exactly when the reader does not use it', differ.length === 0, differ);

  const WRONG = 'followup_cadence:\n  applied_first_days: 14 days\n  interview_followups: no\n';
  // dedup-tracker.mjs can seed several rows in one run.
  const printed = [];
  const realWarn = console.warn;
  console.warn = (line) => printed.push(line);
  try {
    writeFileSync(file, WRONG);
    for (let i = 0; i < 3; i++) warnFollowupSettings(file);
  } finally {
    console.warn = realWarn;
  }
  check('each setting is named once per run', printed.length === 2, printed);

  const wrong = run(makeRoot(WRONG), 'followup-cadence.mjs');
  check('followup-cadence.mjs names both settings and uses the defaults', wrong.status === 0
    && wrong.json?.cadenceConfig.applied_first === DEFAULT_CADENCE.applied_first && wrong.json.cadenceConfig.interview_followups === true
    && wrong.warnings.length === 2 && wrong.warnings.every((line) => line.includes('profile.yml: followup_cadence.')), wrong);

  const flag = run(makeRoot(WRONG), 'followup-cadence.mjs', '--applied-days', '10');
  check('with --applied-days the warning does not say that the default applies', flag.json?.cadenceConfig.applied_first === 10
    && flag.warnings[0]?.endsWith('As written it is not used. The default is 7.'), flag);

  const good = run(makeRoot('followup_cadence:\n  applied_first_days: 14\n  interview_followups: false\n'), 'followup-cadence.mjs');
  check('followup-cadence.mjs uses good settings and warns about nothing', good.status === 0 && good.stderr === ''
    && good.json?.cadenceConfig.applied_first === 14 && good.json.cadenceConfig.interview_followups === false, good);

  const on = run(makeRoot('follow_ups:\n  enabled: no\n'), 'followup-cadence.mjs', '--summary');
  check('followup-cadence.mjs --summary says why follow-ups are still on', on.status === 0
    && on.warnings.length === 1 && on.warnings[0].includes('follow_ups.enabled is "no"'), on);

  for (const [label, start] of [
    ['a cadence', 'followup_cadence:'],
    ['a cadence after a byte order mark', '\uFEFFfollowup_cadence:'],
    ['a quoted cadence', '"followup_cadence":'],
    ['an indented cadence', '  followup_cadence:'],
  ]) {
    const broken = run(makeRoot(`${start} [\n`), 'followup-cadence.mjs');
    check(`${label} in a profile that does not parse is reported`, broken.status === 0 && broken.json !== null
      && broken.warnings.length === 1 && broken.warnings[0].includes('could not be read'), broken);
  }
  const other = run(makeRoot('# followup_cadence: see the example\n  # follow_ups: too\nnarrative: see follow_ups\ncv: [\n'), 'followup-cadence.mjs');
  check('a broken profile without these settings is not reported here', other.status === 0 && other.stderr === '', other);

  // The date is saved, so the commands that save it say so too, once.
  const marked = makeRoot(WRONG);
  const applied = run(marked, 'set-status.mjs', '3', 'Applied');
  check('set-status.mjs seeds the follow-up and names each setting once', applied.status === 0
    && readFileSync(join(marked, 'data', 'follow-ups.md'), 'utf8').includes('- next #3 ') && applied.warnings.length === 2, applied);
  const backfill = run(makeRoot(WRONG), 'followup-seed.mjs', '--backfill', '--json');
  check('followup-seed.mjs --backfill keeps its JSON and names each setting once', backfill.status === 0
    && backfill.json?.seeded[0]?.nextDate === '2026-01-08' && backfill.warnings.length === 2, backfill);

  const verify = run(makeRoot(WRONG), 'verify-pipeline.mjs');
  check('a script that only imports the module says nothing about it', [0, 1].includes(verify.status)
    && verify.stdout.includes('Pipeline Health:') && !verify.stderr.includes('followup_cadence'), verify);

  const prune = run(makeRoot('', 'portal_prune_quiet_days: 90 days\nportal_health_threshold: 4\ntracked_companies: []\n'), 'stats.mjs', '--prune');
  check('stats.mjs --prune names the wait it cannot read', prune.status === 0 && prune.json?.portalRecommendations.quietDays === 30
    && prune.json.portalRecommendations.failureThreshold === 4 && prune.warnings.length === 1
    && prune.warnings[0].includes('portal_prune_quiet_days is "90 days"') && prune.warnings[0].includes('counts as 30'), prune);
  const pruneOk = run(makeRoot('', 'portal_prune_quiet_days: 90\ntracked_companies: []\n'), 'stats.mjs', '--prune');
  check('stats.mjs --prune warns about nothing with a good wait', pruneOk.json?.portalRecommendations.quietDays === 90 && pruneOk.stderr === '', pruneOk);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
