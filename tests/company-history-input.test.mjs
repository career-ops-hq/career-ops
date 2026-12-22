// tests/company-history-input.test.mjs — `company-history --input <file>`
// reads the company name from a JSON file, so a name taken from a job posting
// never reaches a shell. Typed into a command, even inside double quotes,
// `$(...)` and backticks in the name would run.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const HOSTILE = 'Acme $(touch pwned) `touch pwned2` "Quoted" \'single\' ; Labs';

const dirs = [];
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'company-history-input-'));
  dirs.push(root);
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'applications.md'), [
    '# Applications Tracker', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    `| 1 | 2026-09-01 | ${HOSTILE} | Senior Data Engineer | 4.2/5 | Applied | ❌ | — | |`, '',
  ].join('\n'));
  return root;
}

function run(root, args) {
  const env = { ...process.env };
  // Inherited overrides would point the run at the developer's own files, and
  // environment names are case-insensitive on Windows.
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  return spawnSync(NODE, [join(ROOT, 'company-history.mjs'), ...args], { cwd: root, env, encoding: 'utf-8', timeout: 30000 });
}

function inputFile(root, content) {
  const file = join(root, 'company.json');
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}

test('--input selects the same card as --company, shell characters and all', () => {
  const root = fixture();
  const viaInput = run(root, ['--input', inputFile(root, { company: HOSTILE })]);
  assert.equal(viaInput.status, 0, describeSpawn(viaInput));
  const viaArgv = run(root, ['--company', HOSTILE]);
  assert.equal(viaArgv.status, 0, describeSpawn(viaArgv));
  const card = JSON.parse(viaInput.stdout);
  assert.equal(card.company, HOSTILE);
  assert.equal(card.responsiveness.label, 'silent-on-you');
  assert.deepEqual(card, JSON.parse(viaArgv.stdout));
  assert.equal(existsSync(join(root, 'pwned')) || existsSync(join(root, 'pwned2')), false);
});

test('--input=<file> works like --input <file>', () => {
  const root = fixture();
  const r = run(root, [`--input=${inputFile(root, { company: HOSTILE })}`]);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(JSON.parse(r.stdout).company, HOSTILE);
});

for (const [name, content] of [
  ['invalid JSON', '{"company": '],
  ['a JSON array', ['Acme']],
  ['JSON null', 'null'],
  ['no company field', { name: 'Acme' }],
  ['a non-string company', { company: 42 }],
  ['an empty company', { company: '' }],
  ['a whitespace-only company', { company: '   ' }],
]) {
  test(`--input with ${name} exits 1 and prints no card`, () => {
    const root = fixture();
    const r = run(root, ['--input', inputFile(root, content)]);
    assert.equal(r.status, 1, describeSpawn(r));
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /--input/);
  });
}

test('--input with invalid JSON does not echo the file contents', () => {
  const root = fixture();
  const r = run(root, ['--input', inputFile(root, 'secret-token-abc123 trailing text')]);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /is not valid JSON/);
  assert.doesNotMatch(r.stderr, /secret/);
});

test('--input with a missing file exits 1', () => {
  const root = fixture();
  const r = run(root, ['--input', join(root, 'absent.json')]);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /cannot read --input/);
});

test('--input together with --company is rejected', () => {
  const root = fixture();
  const r = run(root, ['--input', inputFile(root, { company: 'Acme' }), '--company', 'Acme']);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /--input and --company/);
});

test('--input with --summary --emit-signal is rejected like --company', () => {
  const root = fixture();
  const r = run(root, ['--input', inputFile(root, { company: 'Acme' }), '--summary', '--emit-signal']);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /--emit-signal requires --summary/);
});
