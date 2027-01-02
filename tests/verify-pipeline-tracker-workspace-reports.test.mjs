// tests/verify-pipeline-tracker-workspace-reports.test.mjs — verify-pipeline.mjs
// must check reports/ and jds/ in the tracker's workspace when CAREER_OPS_TRACKER
// points at a tracker in another workspace (the shape workspace-root-linked-data
// covers for the other scripts).
import { pass, fail, ROOT, NODE } from './helpers.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const HEADER = [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
  '|---|---|---|---|---|---|---|---|---|---|',
];
const TRACKER = [
  ...HEADER,
  '| 1 | 2026-01-01 | Acme | Engineer | 4.0/5 | Applied | ❌ | [12](../reports/012-acme-2026-01-01.md) | | |',
  '',
].join('\n');
const REPORT = '# Evaluation: Acme — Engineer\n\n**Score:** 4.0/5\n**URL:** https://jobs.acme.example/12\n';

function childEnv(settings) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('CAREER_OPS_')) delete env[key];
  return { ...env, ...settings };
}

console.log("\nverify-pipeline checks reports and jds in the tracker's workspace");

let box;
try {
  box = mkdtempSync(join(tmpdir(), 'vp-workspace-reports-'));
  const wsA = join(box, 'wsA');
  const wsB = join(box, 'wsB');
  mkdirSync(join(wsA, 'data'), { recursive: true });
  mkdirSync(join(wsB, 'data'), { recursive: true });
  mkdirSync(join(wsB, 'reports'), { recursive: true });
  writeFileSync(join(wsA, 'data', 'applications.md'), HEADER.join('\n') + '\n');
  writeFileSync(join(wsB, 'data', 'applications.md'), TRACKER);
  writeFileSync(join(wsB, 'reports', '012-acme-2026-01-01.md'), REPORT);

  const r = spawnSync(NODE, [join(ROOT, 'verify-pipeline.mjs'), '--no-hints'], {
    cwd: wsB,
    encoding: 'utf8',
    timeout: 120_000,
    env: childEnv({ CAREER_OPS_ROOT: wsA, CAREER_OPS_TRACKER: join(wsB, 'data', 'applications.md') }),
  });
  assert.equal(r.error, undefined, `failed to spawn verify-pipeline.mjs: ${r.error?.message}`);
  const out = `${r.stdout}${r.stderr}`;
  const jdLine = out.split('\n').find((line) => line.includes('012-acme-2026-01-01.md') && line.includes('## Job Description'));
  assert.ok(jdLine, `expected a JD-archive warning for the tracker workspace report; got:\n${out}`);
  assert.match(jdLine, /^⚠️/);
  assert.doesNotMatch(out, /No reports yet/);
  pass('verify-pipeline reads reports/ and jds/ from the tracker workspace');
} catch (err) {
  fail(`verify-pipeline tracker workspace reports — ${err.message}`);
} finally {
  if (box) rmSync(box, { recursive: true, force: true });
}
