import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../cv-sync-check.mjs', import.meta.url));
const profile = 'candidate:\n  email: private@example.test\ncompensation:\n  target_range: USD 7000–8000/month\n  currency: USD\n';
const brief = [
  '# My brief',
  '## Identity',
  'Private identity notes',
  '## Comp Strategy',
  '| Target | Requirement |',
  '|--------|-------------|',
  '| USD 5000–6000/month | International remote |',
  '| BRL 12000/month | Domestic CLT |',
  '## Location Scoring',
  'Private location notes',
].join('\r\n');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'brief-comp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'config'));
  mkdirSync(join(root, 'modes'));
  const profilePath = join(root, 'config', 'profile.yml');
  const briefPath = join(root, 'modes', '_brief.md');
  writeFileSync(profilePath, profile);
  writeFileSync(briefPath, brief);
  function run(profileOverride) {
    const env = { ...process.env, CAREER_OPS_ROOT: root };
    delete env.CAREER_OPS_PROFILE;
    if (profileOverride) env.CAREER_OPS_PROFILE = profileOverride;
    const result = spawnSync(process.execPath, [cli, '--review-brief-comp'], { env, encoding: 'utf8' });
    assert.ifError(result.error);
    return result;
  }
  return { root, profilePath, briefPath, run };
}

test('shows original market rows beside the source for an existing brief', t => {
  const { run, profilePath, briefPath } = fixture(t);
  const { status, stdout, stderr } = run();
  assert.equal(status, 0, stderr);
  assert.match(stdout, /target_range: USD 7000–8000\/month/);
  assert.match(stdout, /_brief\.md:4/);
  assert.match(stdout, /USD 5000–6000\/month \| International remote/);
  assert.match(stdout, /BRL 12000\/month \| Domestic CLT/);
  assert.doesNotMatch(stdout, /Private identity|Private location|private@example|All checks passed/);
  assert.equal(readFileSync(profilePath, 'utf8'), profile);
  assert.equal(readFileSync(briefPath, 'utf8'), brief);
});

test('stops at an indented heading after a compensation section with closing hashes', t => {
  const { run, briefPath } = fixture(t);
  writeFileSync(briefPath, brief.replace('## Comp Strategy', '## Comp Strategy ##')
    .replace('## Location Scoring', '  ## Location Scoring'));
  const { status, stdout, stderr } = run();
  assert.equal(status, 0, stderr);
  assert.match(stdout, /Domestic CLT/);
  assert.doesNotMatch(stdout, /Location Scoring|Private location/);
});

test('withholds the excerpt when a setext heading could start another section', t => {
  const { run, briefPath } = fixture(t);
  for (const underline of ['----------------', '===']) {
    writeFileSync(briefPath, brief.replace('## Location Scoring', '\r\nLocation Scoring\r\n' + underline));
    const { status, stdout, stderr } = run();
    assert.equal(status, 1);
    assert.equal(stdout, '');
    assert.match(stderr, /Review the brief manually/);
  }
});

test('honors the selected profile and keeps reading the brief from the data root', t => {
  const { root, run } = fixture(t);
  const selected = join(root, 'alternate.yml');
  writeFileSync(selected, 'compensation:\n  minimum: 6000\n  currency: EUR\n');
  const { status, stdout, stderr } = run(selected);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /alternate.yml/);
  assert.match(stdout, /currency: EUR/);
  assert.doesNotMatch(stdout, /USD 7000/);
  assert.match(stdout, /Domestic CLT/);
});

test('requests manual review when the section has a custom name or appears twice', t => {
  const { run, briefPath } = fixture(t);
  for (const body of [
    brief.replace('Comp Strategy', 'Salary'),
    brief + '\n## Comp Strategy\nOther range',
    brief + '\n## Comp Strategy ##\nOther range',
  ]) {
    writeFileSync(briefPath, body);
    const { status, stdout, stderr } = run();
    assert.equal(status, 1);
    assert.match(stderr, /Review the brief manually/);
    assert.equal(stdout, '');
  }
});

test('identifies the missing brief independently of profile parsing', t => {
  const { run, briefPath } = fixture(t);
  rmSync(briefPath);
  const { status, stderr } = run();
  assert.equal(status, 1);
  assert.match(stderr, /_brief\.md/);
  assert.doesNotMatch(stderr, /YAML|profile.yml/);
  mkdirSync(briefPath);
  const unreadable = run();
  assert.equal(unreadable.status, 1);
  assert.match(unreadable.stderr, /_brief\.md/);
  assert.doesNotMatch(unreadable.stderr, /YAML|profile.yml/);
});

test('reports missing compensation and malformed YAML as unavailable', t => {
  const { run, profilePath } = fixture(t);
  for (const content of ['candidate: {}\n', 'invalid: [']) {
    writeFileSync(profilePath, content);
    const { status, stdout, stderr } = run();
    assert.equal(status, 1);
    assert.match(stderr, /profile\.yml/);
    assert.equal(stdout, '');
  }
});
