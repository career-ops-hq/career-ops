// A config/profile.yml copied from the example still names the example's sample
// person. It has settings, so the empty-file check passes it, but onboarding must
// still run: otherwise a clone with a copied profile never gets the interview.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const EXAMPLE = readFileSync(join(ROOT, 'config', 'profile.example.yml'), 'utf8');
const SAMPLE_REASON = "still carries the example's sample email (copied from config/profile.example.yml)";

function fixture(t, profile) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-doctor-sample-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  for (const dir of ['config', 'modes', 'data', 'output', 'reports']) mkdirSync(join(root, dir));
  writeFileSync(join(root, 'cv.md'), '# Example Candidate\n');
  writeFileSync(join(root, 'config', 'profile.yml'), profile);
  writeFileSync(join(root, 'portals.yml'), 'tracked_companies: []\njob_boards: []\n');
  writeFileSync(join(root, 'modes', '_profile.md'), '# Backend targeting\n');
  return root;
}

function doctor(root, json = true) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CAREER_OPS_')));
  const result = spawnSync(process.execPath, [join(ROOT, 'doctor.mjs'), '--cli', 'codex', ...(json ? ['--json'] : []), '--target', root], {
    cwd: root, encoding: 'utf8', timeout: 60_000,
    env: { ...env, HOME: root, USERPROFILE: root, PLAYWRIGHT_BROWSERS_PATH: join(root, 'playwright-browsers') },
  });
  assert.equal(result.error, undefined, result.error?.message);
  return json ? JSON.parse(result.stdout) : result.stdout;
}

const sampleEntries = (state) => state.unpersonalized.filter((u) => u.reason === SAMPLE_REASON);

test('a profile copied from the example needs onboarding', (t) => {
  const root = fixture(t, EXAMPLE);
  const before = readFileSync(join(root, 'config', 'profile.yml'), 'utf8');
  const state = doctor(root);
  assert.equal(state.onboardingNeeded, true);
  assert.deepEqual(state.missing, []);
  assert.equal(sampleEntries(state).length, 1);
  assert.equal(sampleEntries(state)[0].path, 'config/profile.yml');
  assert.equal(readFileSync(join(root, 'config', 'profile.yml'), 'utf8'), before, 'doctor changed the profile');
});

test('the human-readable run warns about the sample person and says how to redo setup', (t) => {
  const root = fixture(t, EXAMPLE);
  const out = doctor(root, false);
  assert.match(out, /config\/profile\.yml still carries the example's sample email/);
  assert.match(out, /set up my profile again/);
});

test('the sample email with a different name still counts as the sample', (t) => {
  const root = fixture(t, 'candidate:\n  full_name: "Alex Doe"\n  email: "JANE@example.com"\n');
  assert.equal(doctor(root).onboardingNeeded, true);
});

test('the sample name with no email yet is left alone', (t) => {
  const root = fixture(t, 'candidate:\n  full_name: "Jane Smith"\n  email: ""\n');
  const state = doctor(root);
  assert.equal(state.onboardingNeeded, false);
  assert.deepEqual(sampleEntries(state), []);
});

test('a real person who shares the sample name is not flagged', (t) => {
  const root = fixture(t, 'candidate:\n  full_name: "Jane Smith"\n  email: "jane.smith@mail.test"\n');
  const state = doctor(root);
  assert.equal(state.onboardingNeeded, false);
  assert.deepEqual(sampleEntries(state), []);
});

test('a personalized profile is not flagged', (t) => {
  const root = fixture(t, 'candidate:\n  full_name: "Alex Doe"\n  email: "alex@mail.test"\n');
  const state = doctor(root);
  assert.equal(state.onboardingNeeded, false);
  assert.deepEqual(sampleEntries(state), []);
});

test('a profile with no candidate block is left to the other checks', (t) => {
  const root = fixture(t, 'scan:\n  extractor: cli\n');
  assert.equal(doctor(root).onboardingNeeded, false);
});
