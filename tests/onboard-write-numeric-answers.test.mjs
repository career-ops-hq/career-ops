// tests/onboard-write-numeric-answers.test.mjs — onboard-write.mjs reads a
// free-text answer given as a JSON number as its text, and refuses any other
// non-text value with the field named.
//
// It read those answers only when they were strings. "minimum": 85000 crashed
// with "compensation.minimum?.trim is not a function" and wrote nothing,
// "target_range": 120000 was reported as a missing answer, and
// "phone": 5551234567 was written to the profile as "".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as yaml from 'js-yaml';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'onboard-write.mjs');

const ANSWERS = {
  candidate: { full_name: 'Avery Quinn', email: ['avery.quinn', 'example.test'].join('@'), location: 'Denver, CO' },
  target_roles: ['Data Analyst'],
  compensation: { target_range: '$95K-120K', currency: 'USD', minimum: '$85K' },
  location: { country: 'United States', city: 'Denver', timezone: 'America/Denver' },
  spend_tier: 'economy',
  portals: { positive: ['Data Analyst'] },
};

// One answers object with `patch` merged into its sections.
function answers(patch) {
  const out = structuredClone(ANSWERS);
  for (const [section, fields] of Object.entries(patch)) {
    out[section] = Array.isArray(fields) ? fields : { ...out[section], ...fields };
  }
  return out;
}

function run(answersObject) {
  const dir = mkdtempSync(join(tmpdir(), 'onboard-write-numeric-'));
  mkdirSync(join(dir, 'config'));
  const file = join(dir, 'answers.json');
  writeFileSync(file, JSON.stringify(answersObject));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const res = spawnSync(process.execPath, [SCRIPT, '--answers', file, '--target', dir], { encoding: 'utf8', env });
  return { dir, res };
}

function profileOf(answersObject) {
  const { dir, res } = run(answersObject);
  try {
    assert.equal(res.status, 0, describeSpawn(res));
    return yaml.load(readFileSync(join(dir, 'config', 'profile.yml'), 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a numeric compensation answer is written as its text', () => {
  const profile = profileOf(answers({ compensation: { target_range: 120000, minimum: 85000 } }));
  assert.equal(profile.compensation.target_range, '120000');
  assert.equal(profile.compensation.minimum, '85000');
});

test('a numeric phone number is kept, not written blank', () => {
  const profile = profileOf(answers({ candidate: { phone: 5551234567 } }));
  assert.equal(profile.candidate.phone, '5551234567');
});

test('a numeric proof-point metric or archetype level is written as its text', () => {
  const profile = profileOf(answers({
    narrative: { proof_points: [{ name: 'Churn model', hero_metric: 40 }] },
    archetypes: [{ name: 'Analytics Engineer', level: 3 }],
  }));
  assert.equal(profile.narrative.proof_points[0].hero_metric, '40');
  assert.equal(profile.target_roles.archetypes[0].level, '3');
});

test('any other non-text answer is refused with the field named, and nothing is written', () => {
  for (const [patch, field] of [
    [{ location: { visa_status: false } }, 'location.visa_status'],
    [{ compensation: { minimum: { amount: 85000 } } }, 'compensation.minimum'],
    [{ candidate: { github: ['avery-quinn'] } }, 'candidate.github'],
    [{ compensation: { target_range: true } }, 'compensation.target_range'],
  ]) {
    const { dir, res } = run(answers(patch));
    try {
      assert.equal(res.status, 1, `${field}\n${describeSpawn(res)}`);
      assert.ok(res.stderr.includes(`onboard-write: ${field} must be text`), `${field}\n${describeSpawn(res)}`);
      assert.doesNotMatch(res.stderr, /is not a function/, field);
      assert.equal(existsSync(join(dir, 'config', 'profile.yml')), false, field);
      assert.equal(existsSync(join(dir, 'portals.yml')), false, field);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('control: text answers are written as before, and an absent or null one stays blank', () => {
  const profile = profileOf(answers({ candidate: { phone: null } }));
  assert.equal(profile.compensation.target_range, '$95K-120K');
  assert.equal(profile.compensation.minimum, '$85K');
  assert.equal(profile.location.city, 'Denver');
  assert.equal(profile.candidate.phone, '');
  assert.equal(profile.location.visa_status, '');

  const { dir, res } = run(answers({ compensation: { target_range: '  ' } }));
  try {
    assert.equal(res.status, 1, describeSpawn(res));
    assert.match(res.stderr, /missing answer: compensation\.target_range/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
