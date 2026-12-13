// tests/onboarding-profile-and-tracker.test.mjs — onboarding used to leave the
// template author's archetypes in modes/_profile.md (it copied the template and
// never rewrote it) and hand-wrote a tracker header with no URL column, which
// left posting-URL dedup inactive. Step 6 now rewrites the sections doctor
// names, and every tracker creator (doctor --init-templates, merge-tracker.mjs,
// import-tracker.mjs, the web) writes the shared NEW_TRACKER_CONTENT.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SECTIONS, scanHeadings } from '../lib/personalization.mjs';
import { NEW_TRACKER_CONTENT } from '../tracker-utils.mjs';
import { detectColumns } from '../tracker-parse.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const onboarding = readFileSync(join(ROOT, 'modes/_onboarding.md'), 'utf8');
const step4 = onboarding.split('#### Step 4: Tracker')[1]?.split('#### Step 5')[0] ?? '';
const step6 = onboarding.split('#### Step 6: Your profile')[1]?.split('#### Step 7')[0] ?? '';
// Step 6's table: doctor's section id → the heading the agent rewrites.
const step6Table = new Map([...step6.matchAll(/^\| `(\w+)` \| `(## [^`]+)` \|/gm)].map((m) => [m[1], m[2]]));

function doctor(target, args = []) {
  const run = spawnSync(process.execPath, [join(ROOT, 'doctor.mjs'), '--json', '--target', target, ...args], {
    encoding: 'utf8',
    env: { ...process.env, CAREER_OPS_ROOT: '', CAREER_OPS_DATA_DIR: '', CAREER_OPS_PROFILE: '', CAREER_OPS_TRACKER: '' },
  });
  return JSON.parse(run.stdout);
}

// Replace the body of each named `## ` section, keeping every other byte.
function rewriteSections(text, headings, body) {
  const wanted = new Set(headings);
  const heads = scanHeadings(text).heads.filter((h) => h.level === 2 && wanted.has(h.heading));
  let out = text;
  for (const h of heads.reverse()) out = `${out.slice(0, h.bodyStart)}\n${body}\n\n${out.slice(h.end)}`;
  return out;
}

test('Step 6 maps every section id doctor reports to its heading', () => {
  assert.ok(step6, 'modes/_onboarding.md has no Step 6 profile step');
  assert.deepEqual(
    [...step6Table].sort(),
    SECTIONS.map((sec) => [sec.id, sec.heading]).sort(),
  );
  assert.match(step6, /node doctor\.mjs --json/);
});

test('Step 6 reads the profile and portals files for answers from skipped steps', () => {
  assert.match(step6, /`config\/profile\.yml`/);
  assert.match(step6, /`portals\.yml`/);
  assert.match(step6, /Read both YAML files first/);
});

test('Step 6 covers a profile redo, showing the new table before writing', () => {
  const redo = step6.split('**After a profile redo.**')[1] ?? '';
  assert.match(redo, /## Your Target Roles/);
  assert.match(redo, /show it to the user/);
  assert.match(redo, /only after they confirm/);
});

// The onboarding agent's side of Step 6: read the section ids from doctor's
// reason, map them through Step 6's table, rewrite those sections only.
function runStep6(profilePath, report) {
  const hit = report.unpersonalized.find((u) => u.path === 'modes/_profile.md');
  const ids = hit.reason.match(/\(([^)]+)\)$/)[1].split(', ');
  const headings = ids.map((id) => step6Table.get(id));
  assert.ok(headings.every(Boolean), `Step 6 has no row for one of ${ids.join(', ')}`);
  writeFileSync(profilePath, rewriteSections(readFileSync(profilePath, 'utf8'), headings, 'Written for Jane Smith from cv.md.'));
}

function onboardedRoot(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'co-onboarding-profile-'));
  try {
    mkdirSync(join(dir, 'config'), { recursive: true });
    writeFileSync(join(dir, 'cv.md'), '# Jane Smith\n\n## Experience\n\n### Acme — Remote\n**Data Engineer**\n2020 - 2026\n');
    writeFileSync(join(dir, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jane Smith"\n  email: "jane@example.org"\n');
    writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - "Data Engineer"\n');
    const init = doctor(dir, ['--init-templates']);
    assert.ok(init.autoCopied.includes('modes/_profile.md'), JSON.stringify(init));
    fn(dir, join(dir, 'modes', '_profile.md'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('after Step 6 on a fresh template, doctor no longer reports modes/_profile.md', () => {
  onboardedRoot((dir, profilePath) => {
    runStep6(profilePath, doctor(dir));
    assert.deepEqual(doctor(dir).unpersonalized.filter((u) => u.path === 'modes/_profile.md'), []);
  });
});

test('Step 6 leaves the sections the user already wrote untouched', () => {
  onboardedRoot((dir, profilePath) => {
    // The user wrote everything except the portfolio section.
    const own = SECTIONS.filter((sec) => sec.id !== 'portfolio').map((sec) => sec.heading);
    writeFileSync(profilePath, rewriteSections(readFileSync(profilePath, 'utf8'), own, 'My own words.'));
    const before = readFileSync(profilePath, 'utf8');

    const report = doctor(dir);
    assert.match(report.unpersonalized.find((u) => u.path === 'modes/_profile.md').reason, /\(portfolio\)$/);
    runStep6(profilePath, report);

    const after = readFileSync(profilePath, 'utf8');
    const kept = (text) => scanHeadings(text).heads.filter((h) => own.includes(h.heading)).map((h) => text.slice(h.start, h.end));
    assert.deepEqual(kept(after), kept(before));
    assert.deepEqual(doctor(dir).unpersonalized.filter((u) => u.path === 'modes/_profile.md'), []);
  });
});

test('Step 4 does not hand-write a tracker header', () => {
  assert.ok(step4, 'modes/_onboarding.md has no Step 4');
  assert.doesNotMatch(onboarding, /^\| # \| Date \|/m);
  assert.match(step4, /merge-tracker\.mjs/);
});

test('onboarding init creates the tracker with a URL column and keeps an existing one', () => {
  onboardedRoot((dir) => {
    const tracker = readFileSync(join(dir, 'data', 'applications.md'), 'utf8');
    assert.equal(tracker, NEW_TRACKER_CONTENT);
    writeFileSync(join(dir, 'data', 'applications.md'), `${tracker}| 1 | 2026-12-01 | Acme | Analyst | 4.0/5 | Applied | ❌ | | | |\n`);
    const again = doctor(dir, ['--init-templates']);
    assert.ok(!again.autoCopied.includes('data/applications.md'), JSON.stringify(again.autoCopied));
    assert.match(readFileSync(join(dir, 'data', 'applications.md'), 'utf8'), /\| Acme \|/);
  });
});

test('a new tracker has a URL column', () => {
  const lines = NEW_TRACKER_CONTENT.split('\n');
  assert.notEqual(detectColumns(lines)?.url, undefined, NEW_TRACKER_CONTENT);
});
