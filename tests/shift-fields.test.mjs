import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {
  SHIFT_FIELDS, NOT_STATED, parseShiftFields, writeShiftFields, readShiftFields, shiftDealbreaker, gateNote,
} from '../lib/shift-fields.mjs';
import { loadMachineSummary } from '../lib/machine-summary.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

const pick = (r) => [r.shift_class, r.shift_start, r.shift_end, r.shift_weekend, r.shift_employment, r.shift_fte];

test('FT Days', () => {
  const r = parseShiftFields('Medical Laboratory Scientist\nStatus: FT Days\nPerforms testing.');
  assert.deepEqual(pick(r), ['day', null, null, 'not stated', 'FT', null]);
  assert.match(r.shift_raw, /FT Days/);
});

test('Nights 11p-7a', () => {
  const r = parseShiftFields('Schedule: Nights 11p-7a, 8 hour shifts');
  assert.deepEqual(pick(r), ['night', '23:00', '07:00', 'not stated', 'not stated', null]);
});

test('Rotating shifts', () => {
  const r = parseShiftFields('This role works rotating shifts in the blood bank.');
  assert.equal(r.shift_class, 'rotating');
});

test('7:00 AM - 3:30 PM gives a day class from the times', () => {
  const r = parseShiftFields('Hours: 7:00 AM - 3:30 PM, Monday through Friday.');
  assert.deepEqual(pick(r), ['day', '07:00', '15:30', 'not stated', 'not stated', null]);
});

test('every 3rd weekend', () => {
  const r = parseShiftFields('Day shift, every 3rd weekend required.');
  assert.equal(r.shift_class, 'day');
  assert.equal(r.shift_weekend, 'every 3rd');
  assert.equal(parseShiftFields('Works every other weekend.').shift_weekend, 'every other');
  assert.equal(parseShiftFields('Weekend rotation applies.').shift_weekend, 'required');
  assert.equal(parseShiftFields('No weekends.').shift_weekend, 'none');
});

test('per diem, PRN, PT, and FTE', () => {
  assert.equal(parseShiftFields('Position type: per diem').shift_employment, 'per diem');
  assert.equal(parseShiftFields('PRN MLS, as scheduled').shift_employment, 'per diem');
  assert.equal(parseShiftFields('Part-time, 20 hours').shift_employment, 'PT');
  const r = parseShiftFields('FT 0.9 FTE, Evenings 3p-11:30p');
  assert.deepEqual(pick(r), ['evening', '15:00', '23:30', 'not stated', 'FT', 0.9]);
});

test('text that says nothing records not stated, never a guess', () => {
  const r = parseShiftFields('We are a leading lab. Join the team for 30 days of onboarding and work days of your choosing.');
  assert.deepEqual(pick(r), ['not stated', null, null, 'not stated', 'not stated', null]);
  assert.equal(r.shift_raw, null);
  assert.deepEqual(parseShiftFields(''), NOT_STATED);
  assert.deepEqual(parseShiftFields(null), NOT_STATED);
});

test('overnight travel and overnight stays are not a night shift', () => {
  assert.equal(parseShiftFields('40-50% overnight travel. May include extended overnight stays.').shift_class, 'not stated');
  assert.equal(parseShiftFields('Overnight shift, 10p-6a').shift_class, 'night');
});

test('negation and two named shifts', () => {
  assert.equal(parseShiftFields('No nights. Days only.').shift_class, 'day');
  assert.equal(parseShiftFields('Days and evenings available.').shift_class, 'rotating');
  assert.equal(parseShiftFields('PT/OT coordination required').shift_employment, 'not stated');
});

test('1st shift dealbreaker uses the parsed class and falls back when not stated', () => {
  const rules = ['1st shift only'];
  assert.equal(shiftDealbreaker(rules, parseShiftFields('Status: FT Days')).state, 'clear');
  const hit = shiftDealbreaker(rules, parseShiftFields('Schedule: Nights 11p-7a'));
  assert.equal(hit.state, 'hit');
  assert.equal(hit.rule, '1st shift only');
  assert.match(hit.jd_line, /Nights 11p-7a/);
  assert.equal(shiftDealbreaker(rules, parseShiftFields('Rotating shifts')).state, 'hit');
  assert.equal(shiftDealbreaker(rules, parseShiftFields('Nothing here')).state, 'not_stated');
  assert.equal(shiftDealbreaker(['remote only'], parseShiftFields('Nights')).state, 'no_rule');
  assert.equal(shiftDealbreaker([], parseShiftFields('Nights')).state, 'no_rule');
});

test('Machine Summary round trip replaces earlier shift keys', () => {
  const md = '# R\n\n## Machine Summary\n\n```yaml\ncompany: "A"\nadvertised_comp: null\nscore: 4\n```\n';
  const fields = parseShiftFields('FT Days 7a-3:30p every other weekend');
  const once = writeShiftFields(md, fields);
  const twice = writeShiftFields(once, fields);
  assert.equal(once, twice);
  assert.deepEqual(readShiftFields(once), fields);
  assert.equal(readShiftFields(md), null);
  assert.equal(writeShiftFields('no fence', fields), null);
  assert.equal(SHIFT_FIELDS.length, 7);
});

test('gateNote tells the worker what the parsed class decides', () => {
  const rules = ['1st shift only'];
  assert.match(gateNote(rules, parseShiftFields('Schedule: Nights 11p-7a')), /broken.*Step 1\.6 hit/);
  assert.match(gateNote(rules, parseShiftFields('FT Days')), /is kept/);
  assert.match(gateNote(rules, parseShiftFields('nothing')), /not stated.*yourself/);
  assert.equal(gateNote([], parseShiftFields('Nights')), '');
});

test('a lower-case "Schedule: days" is a day shift', () => {
  assert.equal(parseShiftFields('Schedule: days').shift_class, 'day');
  assert.equal(parseShiftFields('Status: FT days').shift_class, 'day');
  assert.equal(parseShiftFields('Join us for 30 days of onboarding.').shift_class, 'not stated');
});

test('a colon-separated 24-hour range gives the times and a class', () => {
  const r = parseShiftFields('Hours: 07:00-15:30, Monday to Friday');
  assert.deepEqual(pick(r), ['day', '07:00', '15:30', 'not stated', 'not stated', null]);
  assert.equal(parseShiftFields('Shift: 0700-1530').shift_start, '07:00');
});

test('a negation covers every term in its list', () => {
  const r = parseShiftFields('Days only, no weekend or night shifts.');
  assert.equal(r.shift_class, 'day');
  assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'clear');
  assert.equal(parseShiftFields('No nights or evenings. Day shift.').shift_class, 'day');
  assert.equal(parseShiftFields('Days and nights').shift_class, 'rotating');
});

test('a negation through "want to", "late", or a trailing "are free" is a negation', () => {
  const free = parseShiftFields('Monday - Friday (evenings and weekends are free)');
  assert.deepEqual([free.shift_class, free.shift_weekend], ['not stated', 'none']);
  assert.equal(parseShiftFields('This position is for someone who does not want to work weekends or evenings.').shift_class, 'not stated');
  assert.equal(parseShiftFields('Day shift. Benefits include no late night hours and most weekends off.').shift_class, 'day');
  assert.equal(parseShiftFields('Rotating shifts are not required.').shift_class, 'not stated');
  // A requirement stays a requirement.
  const required = parseShiftFields('You will be required to work nights and weekends.');
  assert.deepEqual([required.shift_class, required.shift_weekend], ['night', 'required']);
  assert.equal(parseShiftFields('Schedule: evenings and weekends.').shift_class, 'evening');
});

test('a trailing "are free" needs a whole word and an unqualified list', () => {
  // "off-site" is not "off".
  const offSite = parseShiftFields('Schedule: evenings and weekends are off-site.');
  assert.deepEqual([offSite.shift_class, offSite.shift_weekend], ['evening', 'required']);
  // "Most weekends are free" leaves some weekends worked.
  assert.equal(parseShiftFields('Most weekends are free. Every third weekend required.').shift_weekend, 'every 3rd');
  assert.equal(parseShiftFields('Schedule: most evenings are free; occasional evening shift.').shift_class, 'evening');
  // The quantifier covers the whole list, and "most of our" is one too.
  assert.equal(parseShiftFields('Most evenings and weekends are free. Every third weekend required.').shift_weekend, 'every 3rd');
  assert.equal(parseShiftFields('Schedule: most evenings and nights are free.').shift_class, 'rotating');
  assert.equal(parseShiftFields('Most of our weekends are free. Every third weekend required.').shift_weekend, 'every 3rd');
  // The quantifier is found however far back the list starts.
  const indent = ' '.repeat(32);
  assert.equal(parseShiftFields(`Most evenings,\n${indent}nights and\n${indent}weekends are free. Every third weekend required.`).shift_weekend, 'every 3rd');
  assert.equal(parseShiftFields(`Most\n${' '.repeat(37)}evenings and weekends are free. Every third weekend required.`).shift_weekend, 'every 3rd');
  assert.equal(parseShiftFields(`Most of\n${' '.repeat(37)}our evenings and weekends are free. Every third weekend required.`).shift_weekend, 'every 3rd');
  assert.equal(parseShiftFields(`Most\n${' '.repeat(40)}of\n${' '.repeat(40)}our weekends are free. Every third weekend required.`).shift_weekend, 'every 3rd');
  // A quantifier right after punctuation still counts.
  assert.equal(parseShiftFields('Availability:Most weekends are free. Every third weekend required.').shift_weekend, 'every 3rd');
  assert.equal(parseShiftFields('Availability:Most of our weekends are free. Every third weekend required.').shift_weekend, 'every 3rd');
  // A word that only ends in a quantifier is not one.
  assert.equal(parseShiftFields('Utmost weekends are free.').shift_weekend, 'none');
  // A named shift before the list is still worked.
  const day = parseShiftFields('Schedule: day shift, evenings and weekends are free.');
  assert.deepEqual([day.shift_class, day.shift_weekend], ['day', 'none']);
  assert.equal(parseShiftFields('Schedule: evening shift, weekends are free.').shift_class, 'evening');
});

test('a long list before "weekends are free" is read in linear time', () => {
  // Growth, not a wall-clock limit, as tests/himalayas-posting measures it: ten times the list
  // may take about ten times as long, while a look-behind over the list took about a hundred
  // and seconds at 12,800 members. A slow runner alone does not fail it.
  const timeRun = (text) => {
    const started = performance.now();
    parseShiftFields(text);
    return performance.now() - started;
  };
  for (const tail of ['weekends are free.', 'weekends.']) {
    timeRun('weekends and '.repeat(128) + tail);
    const small = Math.max(timeRun('weekends and '.repeat(1280) + tail), 1);
    const large = timeRun('weekends and '.repeat(12800) + tail);
    assert.ok(large < 1000 || large / small < 40,
      `"${tail}" scaled superlinearly: ${Math.round(small)} ms for 1,280 members, ${Math.round(large)} ms for 12,800`);
  }
  assert.equal(parseShiftFields('weekends and '.repeat(50) + 'weekends are free.').shift_weekend, 'none');
});

test('a negated rotation is not a rotation', () => {
  assert.equal(parseShiftFields('No rotating shifts. Day shift only.').shift_class, 'day');
  assert.equal(parseShiftFields('Rotating shifts, nights included.').shift_class, 'rotating');
});

test('an FTE with no leading zero reads the same as one with it', () => {
  assert.equal(parseShiftFields('.9 FTE').shift_fte, 0.9);
  assert.equal(parseShiftFields('0.9 FTE').shift_fte, 0.9);
  assert.equal(parseShiftFields('FTE: .5').shift_fte, 0.5);
  assert.equal(parseShiftFields('9 FTE').shift_fte, null);
});

test('an empty Machine Summary fence takes the fields inside it', () => {
  const md = '# R\n\n## Machine Summary\n\n```yaml\n\n```\n';
  const fields = parseShiftFields('Day shift');
  const out = writeShiftFields(md, fields);
  assert.match(out, /```yaml\n[^`]*shift_class: "day"[^`]*\n```/);
  assert.deepEqual(readShiftFields(out), fields);
});

test('a fence that closes on the next line stays closed', () => {
  const fields = parseShiftFields('Day shift');
  for (const nl of ['\n', '\r\n']) {
    const md = '# R\n\n## Machine Summary\n\n```yaml\n```\n'.replace(/\n/g, nl);
    const out = writeShiftFields(md, fields);
    assert.ok(out.endsWith(`shift_raw: "Day shift"${nl}\`\`\`${nl}`), JSON.stringify(out.slice(-40)));
    assert.deepEqual(readShiftFields(out), fields);
    assert.deepEqual(readShiftFields(writeShiftFields(out, fields)), fields, 'a second write reads back');
  }
});

test('an indented mapping takes the fields at its own indent', () => {
  const md = '# R\n\n## Machine Summary\n\n  ```yaml\n  company: "Acme"\n  advertised_comp: null\n  ```\n';
  const fields = parseShiftFields('Day shift');
  const out = writeShiftFields(md, fields);
  assert.match(out, /\n  advertised_comp: null\n  shift_class: "day"\n/);
  assert.deepEqual(readShiftFields(out), fields);
});

test('a multi-line advertised_comp keeps its continuation lines', () => {
  const md = '# R\n\n## Machine Summary\n\n```yaml\ncompany: Acme\nadvertised_comp: >-\n  $100K to\n  $120K\ncomp_source: none\n```\n';
  const fields = parseShiftFields('Day shift');
  const out = writeShiftFields(md, fields);
  assert.equal(loadMachineSummary(out)?.advertised_comp, '$100K to $120K');
  assert.match(out, /\ncomp_source: none\nshift_class: "day"\n/);
  assert.deepEqual(readShiftFields(out), fields);
});

test('a document marker does not set the indent of an indented mapping', () => {
  const md = '# R\n\n## Machine Summary\n\n```yaml\n---\n  company: "Acme"\n```\n';
  const fields = parseShiftFields('Day shift');
  const out = writeShiftFields(md, fields);
  assert.match(out, /\n  shift_class: "day"\n/);
  assert.deepEqual(readShiftFields(out), fields);
});

test('a rule is judged by the classes it forbids', () => {
  const evening = parseShiftFields('Evening shift');
  assert.equal(shiftDealbreaker(['no nights'], evening).state, 'clear');
  assert.equal(shiftDealbreaker(['no nights'], parseShiftFields('Overnight shift, 10p-6a')).state, 'hit');
  assert.equal(shiftDealbreaker(['no evenings'], evening).state, 'hit');
  assert.equal(shiftDealbreaker(['no rotating shifts'], parseShiftFields('Rotating shifts')).state, 'hit');
  assert.equal(shiftDealbreaker(['no rotating shifts'], evening).state, 'clear');
  assert.equal(shiftDealbreaker(['no nights'], parseShiftFields('Rotating shifts')).state, 'not_stated');
  assert.equal(shiftDealbreaker(['1st shift only'], evening).state, 'hit');
  assert.equal(gateNote(['no nights'], evening).includes('is kept'), true);
});

test('an evening or night word outside a schedule is not a shift', () => {
  assert.equal(parseShiftFields('Day shift. Evening classes are reimbursed.').shift_class, 'day');
  assert.equal(parseShiftFields('Day shift. Nights out with the team are on us.').shift_class, 'day');
  assert.equal(parseShiftFields('Days and evenings available.').shift_class, 'rotating');
  assert.equal(parseShiftFields('Evenings 3p-11:30p').shift_class, 'evening');
  assert.equal(parseShiftFields('Nights and weekends required').shift_class, 'night');
});

test('a time range outside a schedule is not a shift', () => {
  assert.deepEqual(pick(parseShiftFields('Contact the recruiter from 9am-5pm')), ['not stated', null, null, 'not stated', 'not stated', null]);
  assert.equal(parseShiftFields('Call our office, open 9am-5pm').shift_class, 'not stated');
  assert.equal(parseShiftFields('Work hours: 9am-5pm').shift_class, 'day');
  assert.equal(parseShiftFields('Contact us anytime. Shift: 7a-3:30p').shift_start, '07:00');
});

test('"no weekends off" is not "no weekends"', () => {
  assert.equal(parseShiftFields('No weekends off; weekend shifts required').shift_weekend, 'required');
  assert.equal(parseShiftFields('No weekends.').shift_weekend, 'none');
  assert.equal(parseShiftFields('Weekends off').shift_weekend, 'none');
});

test('PT as an occupation is not part-time', () => {
  assert.equal(parseShiftFields('Physical Therapist (PT), full-time').shift_employment, 'FT');
  assert.equal(parseShiftFields('Physical Therapist (PT)').shift_employment, 'not stated');
  assert.equal(parseShiftFields('Physical Therapist (PT), part-time').shift_employment, 'PT');
  assert.equal(parseShiftFields('Status: PT').shift_employment, 'PT');
});

test('a choice between shifts is not a rotation', () => {
  assert.equal(parseShiftFields('Choose either a day shift or a night shift').shift_class, 'not stated');
  assert.equal(shiftDealbreaker(['1st shift only'], parseShiftFields('Choose either a day shift or a night shift')).state, 'not_stated');
  assert.equal(parseShiftFields('Day shift and night shift, rotating').shift_class, 'rotating');
});

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'shift-fields.mjs');
function runGate({ profile, jd, args = [], env = {} }) {
  const root = mkdtempSync(join(tmpdir(), 'shift-gate-'));
  try {
    mkdirSync(join(root, 'config'));
    if (profile !== undefined) writeFileSync(join(root, 'config', 'profile.yml'), profile);
    mkdirSync(join(root, 'jds'));
    writeFileSync(join(root, 'jds', 'jd.md'), jd);
    const childEnv = { ...process.env };
    for (const k of Object.keys(childEnv)) if (k.toUpperCase().startsWith('CAREER_OPS_')) delete childEnv[k];
    return spawnSync(process.execPath, [CLI, '--gate', '--jd', ...args], {
      cwd: tmpdir(), encoding: 'utf8',
      env: { ...childEnv, CAREER_OPS_ROOT: root, ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, typeof v === 'function' ? v(root) : v])) },
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const PROFILE = 'dealbreakers:\n  - 1st shift only\n';

test('the gate CLI reads a relative --jd from the data root', () => {
  const r = runGate({ profile: PROFILE, jd: 'Schedule: Nights 11p-7a', args: ['jds/jd.md'] });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /broken/);
});

test('the gate CLI honors CAREER_OPS_PROFILE', () => {
  const r = runGate({
    jd: 'Schedule: Nights 11p-7a', args: ['jds/jd.md'],
    env: { CAREER_OPS_PROFILE: (root) => { writeFileSync(join(root, 'other.yml'), PROFILE); return join(root, 'other.yml'); } },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /broken/);
});

test('the gate CLI reports an unreadable profile and exits non-zero; an absent profile is no rule', () => {
  const bad = runGate({ profile: 'dealbreakers: [\n', jd: 'Nights', args: ['jds/jd.md'] });
  assert.ok(exitedNonZero(bad), describeSpawn(bad, 'an unreadable profile must fail the gate'));
  assert.match(bad.stderr, /profile/i);
  const absent = runGate({ jd: 'Nights', args: ['jds/jd.md'] });
  assert.equal(absent.status, 0, absent.stderr);
  assert.equal(absent.stdout, '');
});

test('the gate CLI strips CRLF front matter before parsing', () => {
  const r = runGate({ profile: PROFILE, jd: '---\r\nsearch_query: "night shift"\r\n---\r\nDay shift\r\n', args: ['jds/jd.md'] });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /is kept/);
});

test('dotted a.m. and p.m. times parse', () => {
  assert.deepEqual(pick(parseShiftFields('Hours: 7 a.m. - 3:30 p.m. Mon-Fri')).slice(0, 3), ['day', '07:00', '15:30']);
  assert.deepEqual(pick(parseShiftFields('Shift: 11 p.m. to 7 a.m.')).slice(0, 3), ['night', '23:00', '07:00']);
  assert.equal(parseShiftFields('Hours: 7am-3pm').shift_start, '07:00');
});

test('time ranges are chosen in source order across 12- and 24-hour forms', () => {
  const r = parseShiftFields('Work hours: 0700-1100 and 12pm-3pm');
  assert.deepEqual([r.shift_class, r.shift_start, r.shift_end], ['day', '07:00', '11:00']);
  assert.equal(parseShiftFields('Work hours: 12pm-3pm and 0700-1100').shift_start, '12:00');
});

test('"Hours:" with a recruiter or contact sentence is not work hours', () => {
  assert.equal(parseShiftFields('Hours: 07:00-15:30').shift_start, '07:00');
  assert.equal(parseShiftFields('Contact the recruiter. Hours: 9am-5pm').shift_start, '09:00');
  assert.equal(parseShiftFields('Contact the recruiter, hours: 9am-5pm').shift_start, null);
});

test('the gate CLI reports a missing JD and exits non-zero', () => {
  const r = runGate({ profile: PROFILE, jd: 'Nights', args: ['data/absent-jd.md'] });
  assert.ok(exitedNonZero(r), describeSpawn(r, 'a missing JD must fail the gate'));
  assert.match(r.stderr, /absent-jd\.md/);
  assert.doesNotMatch(r.stderr, /at .*\.mjs:\d+/);
});

test('a dotted time range stays inside its own sentence', () => {
  const r = parseShiftFields('The cafeteria is open 3 p.m.-11 p.m. Work hours: 7 a.m.-3 p.m.');
  assert.deepEqual([r.shift_class, r.shift_start, r.shift_end], ['day', '07:00', '15:00']);
  assert.equal(parseShiftFields('The cafeteria is open 3 p.m.-11 p.m. Visit us.').shift_start, null);
});

test('the report Machine Summary is read and written, not one the archived JD carries', () => {
  const jd = '## Job Description\n\nPosting text.\n\n## Machine Summary\n\n```yaml\ncompany: "Posting"\n```\n';
  const md = `# R\n\n${jd}\n## Machine Summary\n\n\`\`\`yaml\ncompany: "Real"\n\`\`\`\n`;
  const fields = parseShiftFields('FT Days 7a-3:30p every other weekend');
  const out = writeShiftFields(md, fields);
  assert.ok(out.startsWith(`# R\n\n${jd}\n## Machine Summary`), 'the JD block is untouched');
  assert.deepEqual(readShiftFields(out), fields);
  assert.match(out.slice(out.lastIndexOf('## Machine Summary')), /shift_class/);
});

test('bare evening and night in a non-schedule sentence do not cue each other', () => {
  const r = parseShiftFields('We value evening classes and night school experience.');
  assert.equal(r.shift_class, 'not stated');
  assert.equal(parseShiftFields('Hours: evenings and nights').shift_class, 'rotating');
});

test('a 12-hour time with minutes past 59 is not a time', () => {
  const bad = parseShiftFields('Hours: 7:75am-3pm');
  assert.equal(bad.shift_start, null);
  assert.equal(parseShiftFields('Hours: 7:30am-3pm').shift_start, '07:30');
  assert.equal(parseShiftFields('Hours: 13pm-3pm').shift_start, null);
});

test('shift_raw keeps the matched schedule when its line is long', () => {
  const r = parseShiftFields(`${'Intro words. '.repeat(40)}Night shift required.`);
  assert.equal(r.shift_class, 'night');
  assert.match(r.shift_raw, /Night shift required/);
  assert.ok(r.shift_raw.length <= 200);
});

test('a CRLF report keeps its shift fields readable and writable', () => {
  const md = '# R\r\n\r\n## Machine Summary\r\n\r\n```yaml\r\nscore: 4\r\nadvertised_comp: x\r\n```\r\n';
  const fields = parseShiftFields('Status: FT Days');
  const out = writeShiftFields(md, fields);
  assert.notEqual(out, null);
  assert.deepEqual(readShiftFields(out), fields);
  assert.equal(/[^\r]\n/.test(out), false);
});

test('shift_class choices and recruiter contact hours from review', () => {
  assert.equal(parseShiftFields('Day shift or night shift available').shift_class, 'not stated');
  assert.equal(parseShiftFields('Day shift and night shift available').shift_class, 'rotating');
  assert.equal(parseShiftFields('Contact the recruiter about the shift from 9am-5pm').shift_class, 'not stated');
  assert.equal(parseShiftFields('Shift: 7a-3:30p, on-call every other weekend').shift_class, 'day');
});

test('shift context outside contact text and an unrelated "or" are kept', () => {
  const info = parseShiftFields('Information about the shift: 7am-3pm');
  assert.equal(info.shift_start, '07:00');
  assert.equal(info.shift_end, '15:00');
  assert.equal(parseShiftFields('Day shift and night shift, certification or equivalent required').shift_class, 'rotating');
  assert.equal(parseShiftFields('Day shift or night shift available').shift_class, 'not stated');
  assert.equal(parseShiftFields('Contact the recruiter about the shift from 9am-5pm').shift_start, null);
});

const NO_HOURS = [
  'Contact the recruiter from 9am-5pm',
  'Contact the recruiter about the shift from 9am-5pm',
  'Contact the recruiter about the shift 9am-5pm',
  'Contact the recruiter about the shift: 9am-5pm',
  'Contact the recruiter to discuss the shift from 9am-5pm',
  'Contact the recruiter, hours: 9am-5pm',
  'To discuss the shift, call the recruiter 9am-5pm',
  'If this shift interests you, call 9am-5pm',
  'Email us for questions on your schedule, 09:00-17:00',
  'Phone us 9am-5pm about the schedule',
  'Call our office, open 9am-5pm',
  'Application hours: 9am-5pm',
  'The contact for this shift is available 9am-5pm',
  'Applications for this shift are 9am-5pm',
  'Applications for this shift are accepted from 9am-5pm.',
  'Applicants for this shift are seen 9am-5pm.',
  'Apply Monday 9am-5pm',
  'Apply between 3pm-11pm for this shift.',
  'To apply for this shift, visit us 3pm-11pm.',
  // Unclear whether the range is the shift or the window, so it stays empty.
  'Apply for the shift, 7am-3pm',
  'No shifts run 3pm-11pm, apply online.',
  'No shifts run from 3pm-11pm.',
  'No 3pm-11pm shift, apply online.',
  'The shift is not 3pm-11pm, apply online.',
  'Contact us (7am-3pm), apply online.',
];
const HOURS = [
  ['Shift: 7a-3:30p, on-call every other weekend', 'day', '07:00', '15:30'],
  ['Information about the shift: 7am-3pm', 'day', '07:00', '15:00'],
  ['Shift 7a-3:30p, contact the recruiter to apply', 'day', '07:00', '15:30'],
  ['Contact us anytime. Shift: 7a-3:30p', 'day', '07:00', '15:30'],
  ['Contact the recruiter. Hours: 9am-5pm', 'day', '09:00', '17:00'],
  ['Contact the recruiter, shift: 7am-3pm', 'day', '07:00', '15:00'],
  ['Apply now - Shift: 7a-3:30p', 'day', '07:00', '15:30'],
  ['Apply for the 7am-3pm shift.', 'day', '07:00', '15:00'],
  ['Application deadline Friday. Shift: 7am-3pm', 'day', '07:00', '15:00'],
  ['Schedule: Mon-Fri 7am-3pm, answering email', 'day', '07:00', '15:00'],
  ['On-call shift 3pm-11pm', 'evening', '15:00', '23:00'],
  ['Call center shift 3pm-11pm', 'evening', '15:00', '23:00'],
  ['On-call shift 3pm-11pm, apply today', 'evening', '15:00', '23:00'],
  ['Shift is 7am-3pm, apply online.', 'day', '07:00', '15:00'],
  ['Shift is (7am-3pm), apply online.', 'day', '07:00', '15:00'],
  ['Your shift is from 7am-3pm, call with any problem.', 'day', '07:00', '15:00'],
  ['The weekday shift runs 7am-3pm, apply online.', 'day', '07:00', '15:00'],
  ['No weekend shifts 7am-3pm', 'day', '07:00', '15:00'],
  ['No rotating shift, 7am-3pm schedule', 'day', '07:00', '15:00'],
  ['Work hours: 9am-5pm', 'day', '09:00', '17:00'],
  ['Hours: 07:00-15:30', 'day', '07:00', '15:30'],
];
test('a contact or application window is not shift hours', () => {
  for (const jd of NO_HOURS) {
    const r = parseShiftFields(jd);
    assert.deepEqual([r.shift_class, r.shift_start, r.shift_end], ['not stated', null, null], jd);
    assert.notEqual(shiftDealbreaker(['1st shift only'], r).state, 'hit', jd);
  }
});
test('stated shift hours are kept next to contact or application wording', () => {
  for (const [jd, cls, start, end] of HOURS) {
    const r = parseShiftFields(jd);
    assert.deepEqual([r.shift_class, r.shift_start, r.shift_end], [cls, start, end], jd);
  }
});
test('an "or" makes a shift choice only between the shifts', () => {
  for (const [jd, cls] of [
    ['Day shift or night shift available', 'not stated'],
    ['Choose either a day shift or a night shift', 'not stated'],
    ['Day shift and night shift required, full-time or part-time', 'rotating'],
    ['Day shift, full-time or part-time, and night shift are required', 'rotating'],
    ['Day shift (full-time or part-time) and night shift are required', 'rotating'],
    ['Choose day shift full-time or part-time night shift.', 'not stated'],
    ['Choose night shift full-time or part-time days.', 'not stated'],
    ['Choose day shift or evening shift, and night shift is also available.', 'not stated'],
    ['Day shift and night shift, certification or equivalent required', 'rotating'],
  ]) assert.equal(parseShiftFields(jd).shift_class, cls, jd);
});

// Expected state for a posting of each class, in the order evening, night, rotating.
// h hit, c clear, u not_stated (the LLM read decides), - no_rule.
const RULES = [
  // First shift only
  ['1st shift only', 'hhh'],
  ['first shift only', 'hhh'],
  ['First-shift only.', 'hhh'],
  ['only 1st shift', 'hhh'],
  ['must be 1st shift', 'hhh'],
  ['must be a day shift', 'hhh'],
  ['must be 1st shift only', 'hhh'],
  ['1st shift required', 'hhh'],
  ['days only', 'hhh'],
  ['Day shift only', 'hhh'],
  ['day shift only, no weekends', 'hhh'],
  ['1st shift only; no nights', 'hhh'],
  ['no nights, days only', 'hhh'],
  ['1st shift only, evenings are ok', 'chu'],
  // One forbidden class
  ['no nights', 'chu'],
  ['No night shift.', 'chu'],
  ['no overnights', 'chu'],
  ['no overnight shifts', 'chu'],
  ['never nights', 'chu'],
  ['no night work', 'chu'],
  ['no 3rd shift', 'chu'],
  ['no evenings', 'hcu'],
  ['no evening hours', 'hcu'],
  ['no second shift', 'hcu'],
  ['no rotating shifts', 'cch'],
  ['no rotating schedules', 'cch'],
  // Lists
  ['no weekend or night shifts', 'chu'],
  ['no nights or weekends', 'chu'],
  ['no nights/weekends/holidays', 'chu'],
  ['no nights & weekends', 'chu'],
  ['no holidays, on-call, or nights', 'chu'],
  ['no evenings or nights', 'hhu'],
  ['no evening, night, or rotating shifts', 'hhh'],
  ['no evenings nor nights', 'hhu'],
  ['no evenings and no nights', 'hhu'],
  ['no evenings, and no nights', 'hhu'],
  ['no nights, no evenings', 'hhu'],
  ['no evenings, and never nights', 'hhu'],
  ['no nights. No rotating shifts.', 'chh'],
  ['no nights\nno evenings', 'hhu'],
  // A clause that permits a class does not forbid it
  ['no weekend or night shifts; evenings are acceptable', 'chu'],
  ['evenings are acceptable; no weekend or night shifts', 'chu'],
  ['no nights but evenings are fine', 'chu'],
  ['no nights, but evenings are fine', 'chu'],
  ['no nights, evenings ok', 'chu'],
  ['no nights (evenings ok)', 'chu'],
  ['no nights - evenings ok', 'chu'],
  ['no evenings, nights are fine', 'hcu'],
  ['no nights; either days or evenings are acceptable', 'chu'],
  ['no nights; weekends are fine', 'chu'],
  // Negated or reversed wording
  ['no first shift', '---'],
  ['not first shift', '---'],
  ['no first shift only', '---'],
  ['not days only', '---'],
  ['no day shift; no nights', '---'],
  ['no problem with nights', '---'],
  ['no nights are fine', '---'],
  ['no nights or evenings are fine', '---'],
  ['nights are not acceptable', '---'],
  ['no evenings; nights are not ok', '---'],
  // Exceptions and conditions
  ['no nights except weekends', '---'],
  ['no weekends except nights', '---'],
  ['no nights, except evenings', '---'],
  ['no nights; except on weekends', '---'],
  ['no nights unless rotating', '---'],
  ['1st shift only unless remote', '---'],
  ['1st shift only, except weekends', '---'],
  ['no weekend nights', '---'],
  ['no rotating nights', '---'],
  ['no mandatory nights', '---'],
  ['no more than 2 nights a week', '---'],
  // Choices, preferences and contradictions
  ['either no nights or no evenings', '---'],
  ['no nights or no evenings', '---'],
  ['no nights or days only', '---'],
  ['either nights or evenings', '---'],
  ['days or evenings ok', '---'],
  ['prefer first shift', '---'],
  ['prefer no nights', '---'],
  ['prefer nights', '---'],
  ['no nights; nights are ok', '---'],
  ['1st shift only, no evenings; evenings are ok', '---'],
  ['no nights but evenings', '---'],
  ['no nights; evenings', '---'],
  ['no nights, evenings are ok, rotating', '---'],
  ['1st shift only, evenings', '---'],
  ['no weekends, nights, evenings are fine', '---'],
  ['no weekends, nights, days only', '---'],
  // No shift rule, or wording outside the grammar
  ['1st shift', '---'],
  ['evenings ok', '---'],
  ['remote only', '---'],
  ['no weekends', '---'],
  ['no travel', '---'],
  ['no nights at the Riverton site', '---'],
  ['no first-shift managers', '---'],
  ['no nightclubs', '---'],
  ['No overnight travel', '---'],
  ['no', '---'],
  ['', '---'],
];
const STATE = { h: 'hit', c: 'clear', u: 'not_stated', '-': 'no_rule' };

test('a rule is read whole, clause by clause, and an unclear rule decides nothing', () => {
  for (const [rule, want] of RULES) {
    ['evening', 'night', 'rotating'].forEach((cls, i) => {
      const got = shiftDealbreaker([rule], { shift_class: cls, shift_raw: 'x' });
      assert.equal(got.state, STATE[want[i]], `${JSON.stringify(rule)} against ${cls}`);
      if (want[i] !== '-') assert.equal(got.rule, rule);
    });
    const other = want === '---' ? ['no_rule', 'no_rule'] : ['clear', 'not_stated'];
    ['day', 'not stated'].forEach((cls, i) => {
      assert.equal(shiftDealbreaker([rule], { shift_class: cls }).state, other[i], `${JSON.stringify(rule)} against ${cls}`);
    });
  }
});

test('an unclear rule neither hides nor joins a clear one', () => {
  const night = { shift_class: 'night', shift_raw: 'Night shift' };
  assert.deepEqual(shiftDealbreaker(['no evenings unless paid', 'no nights'], night), { state: 'hit', rule: 'no nights', jd_line: 'Night shift' });
  assert.equal(shiftDealbreaker(['no nights unless paid', 'no evenings'], night).state, 'clear');
  assert.equal(shiftDealbreaker([null, 3, { rule: 'no nights' }], night).state, 'no_rule');
  assert.equal(gateNote(['no nights except weekends'], night), '');
});

test('a choice between time ranges leaves the class unstated', () => {
  const r = parseShiftFields('Shift is (3pm-11pm or 7am-3pm), apply online.');
  assert.equal(r.shift_class, 'not stated');
  assert.equal(shiftDealbreaker(['first shift only'], r).state, 'not_stated');
  assert.equal(parseShiftFields('Shift is (7am-3pm), apply online.').shift_class, 'day');
});

test('a choice between time ranges stores no hours, a single range keeps them', () => {
  const choice = parseShiftFields('Shift is (3pm-11pm or 7am-3pm), apply online.');
  assert.equal(choice.shift_start, null);
  assert.equal(choice.shift_end, null);
  const single = parseShiftFields('Shift is (7am-3pm), apply online.');
  assert.equal(single.shift_start, '07:00');
  assert.equal(single.shift_end, '15:00');
});

test('minutes after a dot ("8.30am", "4.30pm") are read as a time', () => {
  assert.deepEqual(pick(parseShiftFields('Standard working hours - 8.30am to 5.00pm Monday to Friday')).slice(0, 3), ['day', '08:30', '17:00']);
  assert.deepEqual(pick(parseShiftFields('Shift: 10.30pm - 7am')).slice(0, 3), ['night', '22:30', '07:00']);
  // The weekday range comes first; the Saturday one is not the shift.
  const r = parseShiftFields('Hours: Mon to Fri: 8am to 4.30pm - Sat: 8am to 12pm');
  assert.deepEqual([r.shift_start, r.shift_end], ['08:00', '16:30']);
  // A price in pence is not a time.
  assert.equal(parseShiftFields('Pay: 9.50p-10.50p per hour, Monday to Friday').shift_start, null);
});

test('many time ranges or bare shift words are read in linear time', () => {
  // A posting is untrusted text. Growth, not a wall-clock limit, as tests/himalayas-posting
  // measures it: ten times the input may take about ten times as long, while rescanning the text
  // for every match's sentence took about a hundred, and one to eight seconds at 8,000 repeats.
  // A slow runner alone does not fail it.
  const shapes = {
    'one sentence of ranges': (n) => '9am-5pm, '.repeat(n),
    'many short sentences': (n) => 'Shift 9am-5pm. '.repeat(n),
    'bare nights': (n) => 'nights '.repeat(n),
    'a long list': (n) => 'evenings and nights '.repeat(n) + 'shift.',
  };
  const timeRun = (text) => {
    const started = performance.now();
    parseShiftFields(text);
    return performance.now() - started;
  };
  for (const [name, shape] of Object.entries(shapes)) {
    timeRun(shape(80));
    const small = Math.max(timeRun(shape(800)), 1);
    const large = timeRun(shape(8000));
    assert.ok(large < 1000 || large / small < 40,
      `${name} scaled superlinearly: ${Math.round(small)} ms for 800, ${Math.round(large)} ms for 8,000`);
  }
  assert.equal(parseShiftFields('Shift 9am-5pm. '.repeat(50)).shift_start, '09:00');
});

test('a sentence cut to its reach keeps its contact wording and whole words', () => {
  // Contact wording far back in the sentence still marks a range as a contact window.
  const contact = parseShiftFields('Contact the recruiter ' + 'about this role '.repeat(25) + ', hours: 3pm-11pm');
  assert.deepEqual([contact.shift_start, contact.shift_class], [null, 'not stated']);
  assert.equal(parseShiftFields('Call ' + 'x'.repeat(400) + ' Shift: 7am-3pm').shift_start, null);
  // The cut falls between words, so the end of "holidays" is not the word "days".
  assert.equal(parseShiftFields('holidays' + ' '.repeat(296) + '9am-5pm').shift_start, null);
  // Without contact wording the range is still read.
  assert.equal(parseShiftFields('Shift: 7am-3pm. ' + 'Contact the recruiter about this role.').shift_start, '07:00');
  // A clause the cut leaves whole, after its comma or dash, is still a shift statement.
  assert.equal(parseShiftFields('Contact us, ' + ' '.repeat(310) + 'Shift: 7am-3pm').shift_start, '07:00');
  assert.equal(parseShiftFields('Contact us - ' + ' '.repeat(310) + 'Shift: 7am-3pm').shift_start, '07:00');
  // A cue whole inside the reach stays, even after punctuation with no blank.
  assert.equal(parseShiftFields('x'.repeat(305) + ',hours:9am-5pm').shift_start, '09:00');
  // Contact wording counts for a range whose sentence runs past a line break.
  const split = parseShiftFields('Start 9am-5pm, 3pm-\n11pm contact recruiter, hours:');
  assert.deepEqual([split.shift_class, split.shift_start], ['not stated', null]);
});

test('replacing a multi-line shift value removes its continuation lines', () => {
  const md = '## Machine Summary\n\n```yaml\nscore: 4\nshift_class: night\nshift_raw: |\n  Night shift.\n\n  Again.\nrisk: low\n```\n';
  const out = writeShiftFields(md, parseShiftFields('Day shift'));
  assert.doesNotMatch(out, /Night shift|Again/);
  assert.match(out, /score: 4\nrisk: low\n/);
});

test('a rule with a weekend part is not reported as fully kept', () => {
  const note = gateNote(['no nights or weekends'], parseShiftFields('Day shift'));
  assert.doesNotMatch(note, /is kept/);
  assert.match(note, /other parts .* Step 1\.6/);
  assert.match(gateNote(['no nights'], parseShiftFields('Day shift')), /is kept/);
});

test('a comment after a replaced value stays, and a # line inside a multi-line value goes with it', () => {
  const md = '# R\n\n## Machine Summary\n\n```yaml\ncompany: "Acme"\nshift_class: day\n  # checked by hand\nshift_raw: "Days\n  # 7a-3p"\nshift_weekend: none\n  # ask the recruiter\nshift_employment: |\n  # part of the value\nscore: 4\n```\n';
  const fields = parseShiftFields('Night shift');
  const out = writeShiftFields(md, fields);
  assert.match(out, /\n# checked by hand\n/);
  assert.match(out, /\n# ask the recruiter\n/);
  assert.doesNotMatch(out, /7a-3p|part of the value/);
  assert.equal(loadMachineSummary(out)?.score, 4);
  assert.deepEqual(readShiftFields(out), fields);
});

test('a sequence written at its key\'s indent is removed with the replaced key', () => {
  for (const pad of ['', '  ']) {
    const body = ['company: "Acme"', 'shift_weekend:', '- every other', '# note', '- required', 'shift_employment: # note', '- FT', 'risk:', '- low', 'score: 4'];
    const md = `# R\n\n## Machine Summary\n\n\`\`\`yaml\n${body.map((l) => pad + l).join('\n')}\n\`\`\`\n`;
    const fields = parseShiftFields('Night shift');
    const out = writeShiftFields(md, fields);
    assert.doesNotMatch(out, /- (every other|required|FT)\n/);
    assert.deepEqual(readShiftFields(out), fields);
    assert.deepEqual(loadMachineSummary(out)?.risk, ['low']);
    assert.equal(loadMachineSummary(out)?.score, 4);
  }
});

test('a shift named as past experience is not the offered shift', () => {
  for (const extra of ['Prior night shift experience preferred.', 'Night or evening experience is a plus.', '1+ years experience working night shift.', 'Rotating shifts experience preferred.']) {
    const r = parseShiftFields(`Schedule: Day shift.\n${extra}`);
    assert.equal(r.shift_class, 'day', extra);
    assert.equal(gateNote(['1st shift only'], r).includes('is broken'), false, extra);
  }
  assert.equal(parseShiftFields('Schedule: Night shift\nExperience: 2 years').shift_class, 'night');
  assert.equal(parseShiftFields('Night shift. Experience preferred.').shift_class, 'night');
});

test('a shift named as experience to be gained is the offered shift', () => {
  for (const [text, cls] of [
    ['You will gain experience working night shift.', 'night'],
    ['You will gain valuable night shift experience.', 'night'],
    ['Build experience with rotating shifts.', 'rotating'],
  ]) {
    assert.equal(parseShiftFields(text).shift_class, cls, text);
  }
});

// Every known sentence about gaining or asking for shift experience, and the class it states.
const EXPERIENCE_SENTENCES = [
  // A negated gain offers nothing.
  ['You will not have to gain night shift experience on the job.', 'not stated'],
  ["You won't gain experience working night shift.", 'not stated'],
  ['Day shift. You will not have to gain night shift experience on the job.', 'day'],
  ['Day shift. You will not gain office experience nor gain night shift experience on the job.', 'day'],
  ['Day shift. You will not gain office experience or gain night shift experience on the job.', 'day'],
  // "but" ends the negation, and "not gain only/just" is not one.
  ['You will not gain office experience but will gain night shift experience on the job.', 'night'],
  ['You will not gain only night shift experience but also advanced laboratory skills.', 'night'],
  ['You will not gain just night shift experience but also advanced laboratory skills.', 'night'],
  // Plain offers.
  ['You will gain experience working night shift.', 'night'],
  ['You will gain valuable night shift experience.', 'night'],
  ['Build experience with rotating shifts.', 'rotating'],
  ['You will gain up to two years of night shift experience.', 'night'],
  ['You will gain the required night shift experience.', 'night'],
  ['You will have to gain night shift experience on the job.', 'night'],
  ['You will need to gain night shift experience on the job.', 'night'],
  ['You will have to gain rotating shift experience on the job.', 'rotating'],
  ['No prior experience is needed, you will gain night shift experience on the job.', 'night'],
  // Experience asked of the applicant.
  ['Day shift. You must first gain night shift experience before applying.', 'day'],
  ['Day shift. You must gain night shift experience to apply.', 'day'],
  ['Day shift. Candidates must obtain the required night shift experience before applying.', 'day'],
  ['Day shift. You must acquire the required night shift experience before applying.', 'day'],
  ['Day shift. Applicants need to first obtain night shift experience.', 'day'],
  ['Day shift. You need to gain night shift experience on the job before applying.', 'day'],
  ['Day shift. You must have night shift experience on the job.', 'day'],
  ['To get hired you need night shift experience.', 'not stated'],
  ['Must have gained night shift experience.', 'not stated'],
  ['To get this job, night shift experience is required.', 'not stated'],
];

test('each known experience sentence states its shift class', () => {
  const got = EXPERIENCE_SENTENCES.map(([text]) => [text, parseShiftFields(text).shift_class]);
  assert.deepEqual(got, EXPERIENCE_SENTENCES);
});

test('a time range named as past experience is not the offered schedule', () => {
  for (const text of ['Prior experience working 11pm-7am shifts.', 'Prior experience working 2300-0700 shifts.', '11pm-7am shift experience preferred.']) {
    const r = parseShiftFields(`Status: Full-time.\n${text}`);
    assert.equal(r.shift_start, null, text);
    assert.equal(r.shift_class, 'not stated', text);
  }
  const r = parseShiftFields('You will gain experience working 11pm-7am shifts.');
  assert.deepEqual([r.shift_start, r.shift_end, r.shift_class], ['23:00', '07:00', 'night']);
});

test('a comment after a replaced multiline quoted value is kept', () => {
  for (const q of ['"', "'"]) {
    const md = `## Machine Summary\n\n\`\`\`yaml\nshift_raw: ${q}Night\n  # not a comment\n  shift${q}\n  # ask the recruiter\nscore: 4\n\`\`\`\n`;
    const out = writeShiftFields(md, parseShiftFields('Night shift.'));
    assert.match(out, /^# ask the recruiter$/m, q);
    assert.doesNotMatch(out, /not a comment/, q);
    assert.equal(loadMachineSummary(out)?.score, 4, q);
  }
});

test('every shift synonym counts as part of a list of past experience', () => {
  const r = parseShiftFields('Prior day shift and overnight shift experience preferred.');
  assert.equal(r.shift_class, parseShiftFields('').shift_class);
});

test('a long wording of experience to be gained keeps the offered shift', () => {
  assert.equal(parseShiftFields('You will gain up to two years of night shift experience.').shift_class, 'night');
});

test('a qualification after "get hired" is not the offered shift', () => {
  const none = parseShiftFields('').shift_class;
  for (const text of ['To get hired you need night shift experience.', 'Must have gained night shift experience.']) {
    assert.equal(parseShiftFields(text).shift_class, none, text);
  }
});

test('a kept comment does not become part of the block value before it', () => {
  for (const q of ['"', "'"]) {
    const md = `## Machine Summary\n\n\`\`\`yaml\nadvertised_comp: |\n  $100K\nshift_raw: ${q}Night\n  shift${q}\n  # ask the recruiter\nscore: 4\n\`\`\`\n`;
    const out = writeShiftFields(md, parseShiftFields('Night shift.'));
    assert.equal(loadMachineSummary(out)?.advertised_comp.trim(), '$100K', q);
    assert.match(out, /^# ask the recruiter$/m, q);
  }
});

test('a comment left of the block value content is kept', () => {
  const md = '## Machine Summary\n\n```yaml\nshift_raw: |\n    Night shift\n    # part of the value\n  # ask the recruiter\nscore: 4\n```\n';
  const out = writeShiftFields(md, parseShiftFields('Night shift.'));
  assert.match(out, /^# ask the recruiter$/m);
  assert.doesNotMatch(out, /part of the value/);
});

test('"the required experience" to be gained is the offered shift', () => {
  assert.equal(parseShiftFields('You will gain the required night shift experience.').shift_class, 'night');
  assert.equal(parseShiftFields('To get this job, night shift experience is required.').shift_class, parseShiftFields('').shift_class);
});

test('experience the applicant must gain first is not the offered shift', () => {
  for (const text of [
    'Candidates must obtain the required night shift experience before applying.',
    'You must acquire the required night shift experience before applying.',
    'You must gain night shift experience to apply.',
    'Applicants need to first obtain night shift experience.',
  ]) {
    assert.equal(parseShiftFields(`Schedule: Day shift.\n${text}`).shift_class, 'day', text);
  }
  assert.equal(parseShiftFields('You will gain the required night shift experience.').shift_class, 'night');
});

test('a block header indentation digit decides which # lines are content', () => {
  for (const header of ['|2', '>2-']) {
    const md = `## Machine Summary\n\n\`\`\`yaml\nshift_raw: ${header}\n    Night shift\n  # part of the value\n# ask the recruiter\nscore: 4\n\`\`\`\n`;
    const out = writeShiftFields(md, parseShiftFields('Night shift.'));
    assert.doesNotMatch(out, /part of the value/, header);
    assert.match(out, /^# ask the recruiter$/m, header);
  }
});

test('a shift experience stated as gained on the job is the offered shift', () => {
  for (const [text, cls] of [
    ['You will have to gain night shift experience on the job.', 'night'],
    ['You will need to gain night shift experience on the job.', 'night'],
    ['You will have to gain rotating shift experience on the job.', 'rotating'],
  ]) {
    assert.equal(parseShiftFields(text).shift_class, cls, text);
  }
  for (const text of [
    'You must first gain night shift experience before applying.',
    'You need to gain night shift experience on the job before applying.',
    'You must have night shift experience on the job.',
  ]) {
    assert.equal(parseShiftFields(`Schedule: Day shift.\n${text}`).shift_class, 'day', text);
  }
});

for (const [name, body] of [
  ['a flow-style summary', '{score: 4, company: "Acme"}\n'],
  ['an anchored list on shift_raw', 'score: 4\nshift_notes: x\nshift_raw: &a\n- one\n- two\nrisk: low\n'],
  ['an anchor on shift_raw used elsewhere', 'score: 4\nshift_raw: &a Night\nnote: *a\n'],
]) {
  test(`${name} is left unwritten, not made unreadable`, () => {
    const md = `## Machine Summary\n\n\`\`\`yaml\n${body}\`\`\`\n`;
    assert.equal(loadMachineSummary(md)?.score, 4);
    assert.equal(writeShiftFields(md, parseShiftFields('Night shift.')), null);
  });
}

test('a summary with deeply repeated aliases is checked without walking every reference', () => {
  let body = 'score: 4\na0: &a0 [x, x]\n';
  for (let i = 1; i <= 40; i++) body += `a${i}: &a${i} [*a${i - 1}, *a${i - 1}]\n`;
  assert.notEqual(writeShiftFields(`## Machine Summary\n\n\`\`\`yaml\n${body}\`\`\`\n`, parseShiftFields('Night shift.')), null);
});

test('flexible shifts alone do not read as rotating', () => {
  assert.equal(parseShiftFields('Flexible shifts available.').shift_class, 'not stated');
  assert.equal(parseShiftFields('Day shift position with flexible shifts.').shift_class, 'day');
  assert.equal(parseShiftFields('Rotating shifts.').shift_class, 'rotating');
});
