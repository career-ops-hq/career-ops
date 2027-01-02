// tests/plugin-registry-pr-audit-scope.test.mjs — a registry PR deep-audits
// only the entry it adds or changes, and the whole registry is audited on main
// on a schedule (#10674).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'validate-plugin-registry.mjs');
const SHA = 'a'.repeat(40);

function makeTempRegistry(files) {
  const dir = mkdtempSync(join(tmpdir(), 'co-reg-only-'));
  const regDir = join(dir, 'plugins-registry');
  mkdirSync(regDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(regDir, name), JSON.stringify(content, null, 2));
  }
  return dir;
}

const VALID_ENTRY = {
  name: 'career-ops-plugin-commute',
  id: 'commute',
  repo: 'https://github.com/example/career-ops-plugin-commute',
  author: 'someone',
  hooks: ['ingest'],
  description: 'a valid registry entry',
  requiredEnv: [],
  allowedHosts: [],
  license: 'MIT',
  version: '0.1.0',
  sha: SHA,
};

test('--only needs a non-empty id list', () => {
  const dir = makeTempRegistry({});
  try {
    for (const args of [['--only'], ['--only', '--deep'], ['--only='], ['--only=,']]) {
      const res = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', timeout: 30_000 });
      assert.equal(res.status, 1, `expected exit 1 for ${JSON.stringify(args)}, got ${res.status}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--deep --only skips entries the PR did not change without touching the network', () => {
  const dir = makeTempRegistry({ 'commute.json': VALID_ENTRY });
  try {
    const res = spawnSync(process.execPath, [SCRIPT, '--deep', '--only=none'], { cwd: dir, encoding: 'utf8', timeout: 30_000 });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /deep audit skipped \(not changed by this PR\)/);
    assert.match(res.stdout, /\(deep: 0 changed entries cloned \+ audited\)/);
    assert.match(res.stdout, /plugin registry is valid/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the PR workflow audits only the changed entry, and a scheduled job audits all', () => {
  const wf = load(readFileSync(join(ROOT, '.github/workflows/plugin-registry-validate.yml'), 'utf8'));
  const runs = wf.jobs.validate.steps.filter(s => typeof s.run === 'string').map(s => s.run);
  const deepStep = runs.find(r => r.includes('--deep'));
  assert.ok(deepStep, 'expected a --deep step');
  assert.match(deepStep, /git diff --name-only[^\n]*plugins-registry\/\*\.json/);
  assert.match(deepStep, /--deep --only/);
  // Legacy single-file additions and bumps must take the full-audit fallback too.
  assert.doesNotMatch(deepStep, /--diff-filter=D[^\n]*plugins-registry\.json/);
  assert.match(deepStep, /if git diff --name-only "origin\/\$BASE_REF"\.\.\.HEAD -- plugins-registry\.json \| grep -q \.; then/);
  for (const line of deepStep.split('\n')) {
    if (/^(node|npm|npx|bash|sh|python3?)\b/.test(line.trim())) {
      assert.match(line.trim(), /^node base\/validate-plugin-registry\.mjs(\s|$)/, 'only the base validator runs');
    }
  }
  const audit = load(readFileSync(join(ROOT, '.github/workflows/plugin-registry-audit.yml'), 'utf8'));
  const triggers = Object.keys(audit.on || audit[true] || {});
  assert.ok(triggers.includes('schedule'), 'the full audit must run on a schedule');
  assert.equal(audit.jobs.audit.if, "github.repository == 'career-ops-hq/career-ops'");
  const auditRuns = audit.jobs.audit.steps.filter(s => typeof s.run === 'string').map(s => s.run.trim());
  assert.ok(auditRuns.includes('node validate-plugin-registry.mjs --deep'), 'the scheduled audit checks every entry');
});
