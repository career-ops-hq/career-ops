// tests/onboarding-profile-and-tracker.test.mjs — onboarding used to leave the
// template author's archetypes in modes/_profile.md (it copied the template and
// never rewrote it) and hand-wrote a tracker header with no URL column, which
// left posting-URL dedup inactive. Step 6 now rewrites every section doctor
// checks, and Step 4 leaves the tracker to the scripts that create it with the
// shared NEW_TRACKER_CONTENT.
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
// The headings Step 6's table tells the agent to rewrite.
const step6Headings = [...step6.matchAll(/^\| `(## [^`]+)` \|/gm)].map((m) => m[1]);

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

test('Step 6 rewrites every _profile.md section doctor checks', () => {
  assert.ok(step6, 'modes/_onboarding.md has no Step 6 profile step');
  assert.deepEqual([...step6Headings].sort(), SECTIONS.map((s) => s.heading).sort());
  assert.match(step6, /node doctor\.mjs --json/);
  assert.match(step6, /unpersonalized/);
});

test('after Step 6, doctor no longer reports modes/_profile.md as unpersonalized', () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-onboarding-profile-'));
  try {
    mkdirSync(join(dir, 'config'), { recursive: true });
    writeFileSync(join(dir, 'cv.md'), '# Jane Smith\n\n## Experience\n\n### Acme — Remote\n**Data Engineer**\n2020 - 2026\n');
    writeFileSync(join(dir, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jane Smith"\n  email: "jane@example.org"\n');
    writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - "Data Engineer"\n');

    const before = doctor(dir, ['--init-templates']);
    assert.ok(before.autoCopied.includes('modes/_profile.md'), JSON.stringify(before));
    assert.ok(before.unpersonalized.some((u) => u.path === 'modes/_profile.md'), 'the copied template should be flagged');

    const profilePath = join(dir, 'modes', '_profile.md');
    const written = rewriteSections(readFileSync(profilePath, 'utf8'), step6Headings, 'Written for Jane Smith from cv.md.');
    writeFileSync(profilePath, written);

    const after = doctor(dir);
    assert.deepEqual(after.unpersonalized.filter((u) => u.path === 'modes/_profile.md'), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Step 4 does not hand-write a tracker header', () => {
  assert.ok(step4, 'modes/_onboarding.md has no Step 4');
  assert.doesNotMatch(onboarding, /^\| # \| Date \|/m);
  assert.match(step4, /merge-tracker\.mjs/);
});

test('a new tracker has a URL column', () => {
  const lines = NEW_TRACKER_CONTENT.split('\n');
  assert.notEqual(detectColumns(lines)?.url, undefined, NEW_TRACKER_CONTENT);
});
