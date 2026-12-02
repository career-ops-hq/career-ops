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

test('"no first shift" is not a first-shift-only rule', () => {
  assert.equal(shiftDealbreaker(['no first shift'], { shift_class: 'night', shift_raw: 'x' }).state, 'no_rule');
  assert.equal(shiftDealbreaker(['no first shift'], { shift_class: 'day', shift_raw: 'x' }).state, 'no_rule');
  assert.equal(shiftDealbreaker(['first shift only'], { shift_class: 'night', shift_raw: 'x' }).state, 'hit');
});

test('a coordinated prohibition bans the night class', () => {
  const night = { shift_class: 'night', shift_raw: 'Night shift' };
  assert.equal(shiftDealbreaker(['no weekend or night shifts'], night).state, 'hit');
  assert.equal(shiftDealbreaker(['no nights'], night).state, 'hit');
  assert.equal(shiftDealbreaker(['no weekend or night shifts'], { shift_class: 'day', shift_raw: 'x' }).state, 'clear');
});
