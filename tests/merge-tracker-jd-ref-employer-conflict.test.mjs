// A shared pasted-JD reference names the same posting, but not when the two
// reports declare different employer requisitions on the same ATS board —
// even across company names and with no same-company or same-report row.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeTracker } from '../merge-tracker.mjs';
import { writeEvaluationArtifacts } from '../persist-evaluation-report.mjs';

const JD_REF = 'local:jds/2026-10-01_exampleco_product-lead_0123456789abcdef.md';
const AGG = 'https://himalayas.app/companies/exampleco/jobs/product-lead-123456';
const FIRST = 'https://jobs.ashbyhq.com/exampleco/11111111-1111-4111-8111-111111111111';
const SECOND = 'https://jobs.ashbyhq.com/exampleco/22222222-2222-4222-8222-222222222222';
const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |';
const SEP = '|---|---|---|---|---|---|---|---|---|---|';
const REPORT = (score, url, official) => `# Evaluation: ExampleCo\n\n**Score:** ${score}/5 | **URL:** ${url} | **PDF:** not generated\n${official ? `**Official employer posting:** ${official}\n` : ''}\n## A. Summary\nA fictional evaluation.\n`;

test('a shared JD reference does not merge two different declared employer postings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jd-ref-employer-'));
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'reports'));
    mkdirSync(join(root, 'batch'));
    // An empty batch-state fixture inside root: the merge must read this, not
    // the checkout's batch/batch-state.tsv where a failed or unfinished report
    // in the developer's own data could refuse the fixture addition.
    const batchStateFile = join(root, 'batch', 'batch-state.tsv');
    writeFileSync(batchStateFile, '');
    const tracker = join(root, 'data', 'applications.md');
    writeFileSync(join(root, 'reports', '101-exampleco.md'), REPORT('3.7', AGG, FIRST));
    writeFileSync(tracker, [
      HEADER, SEP,
      `| 101 | 2026-10-01 | ExampleCo | Product Lead | 3.7/5 | Evaluated | ❌ | [101](../reports/101-exampleco.md) | Dealbreaker: "No on-site" vs "On site."; JD: ${JD_REF} | ${AGG} |`,
      '',
    ].join('\n'));
    assert.deepEqual(writeEvaluationArtifacts(root, {
      markdown: REPORT('4.0', SECOND, ''), num: '102', today: '2026-10-01',
      company: 'OtherCo', role: 'Product Lead', score: '4.0/5',
      url: SECOND, notes: `Dealbreaker: "No on-site" vs "On site."; JD: ${JD_REF}`, reportFile: '102-otherco-2026-10-01.md',
    }), { ok: true });
    await mergeTracker({ appsFile: tracker, dataRoot: root, batchStateFile, logger: { log() {}, warn() {}, error() {} } });
    const rows = readFileSync(tracker, 'utf8').split('\n').filter(line => /^\|\s*\d+\s*\|/.test(line));
    assert.equal(rows.length, 2, rows.join('\n'));
    assert.ok(rows.some(row => row.includes('3.7/5') && row.includes('ExampleCo')), 'the original row is intact');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
