// Run: node --test tests/gemini-pipeline-eval-report.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildReport, collectPendingJobs, evalArgs, runReport } from '../scripts/gemini-pipeline-eval-report.mjs';

const PIPELINE = `# Pipeline

## Pending

- [ ] https://acme.example/jobs/1 | Acme | AI Engineer | Bengaluru
- [x] https://acme.example/jobs/2 | Done Co | Old Role
- [ ] local:jds/localco.md | LocalCo | ML Engineer
- [ ] https://acme.example/jobs/3 | Gone Co | Closed Role
- [ ] https://acme.example/jobs/1 | Acme | Duplicate row

## Processed

- [ ] https://acme.example/jobs/9 | Processed Co | Role
`;

const EVAL_OK = `---SCORE_SUMMARY---
COMPANY: Acme
ROLE: AI Engineer
SCORE: 4.2/5
ARCHETYPE: Applied AI
LEGITIMACY: High Confidence
---END_SUMMARY---
body`;

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-report-'));
  fs.mkdirSync(path.join(root, 'jds'));
  fs.writeFileSync(path.join(root, 'jds', 'localco.md'), 'Local JD text');
  fs.writeFileSync(path.join(root, 'pipeline.md'), PIPELINE);
  return root;
}

/** Split a Markdown table row on pipes that are not escaped by an odd run of backslashes. */
function splitRow(row) {
  const inner = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let cur = '';
  let backslashes = 0;
  for (const ch of inner) {
    if (ch === '|' && backslashes % 2 === 0) {
      cells.push(cur.trim());
      cur = '';
      backslashes = 0;
      continue;
    }
    cur += ch;
    backslashes = ch === '\\' ? backslashes + 1 : 0;
  }
  cells.push(cur.trim());
  return cells;
}

test('collectPendingJobs keeps unchecked pending postings once and skips processed rows', () => {
  const jobs = collectPendingJobs(PIPELINE);
  assert.deepEqual(jobs.map((j) => j.ref), [
    'https://acme.example/jobs/1',
    'local:jds/localco.md',
    'https://acme.example/jobs/3',
  ]);
  assert.equal(jobs[0].company, 'Acme');
  assert.equal(jobs[1].localRef, 'local:jds/localco.md');
});

test('a read-only run evaluates, records closed postings and failures without inventing scores', async () => {
  const root = workspace();
  const pipelineBefore = fs.readFileSync(path.join(root, 'pipeline.md'), 'utf8');
  const calls = { fetch: 0, eval: 0 };
  const outPath = path.join(root, 'out', 'report.md');
  const { results, report } = await runReport({
    dataRoot: root,
    pipelinePath: path.join(root, 'pipeline.md'),
    outPath,
    now: new Date('2026-12-31T12:00:00Z'),
    io: {
      fetchJd: async (url) => {
        calls.fetch++;
        if (url.endsWith('/3')) return { status: 3, stdout: 'CLOSED_POSTING canApply=false', stderr: '' };
        if (url.endsWith('/1')) return { status: 0, stdout: 'Acme JD text', stderr: '' };
        return { status: 1, stdout: '', stderr: 'miss' };
      },
      evalGemini: async (file, url) => {
        calls.eval++;
        assert.equal(fs.readFileSync(file, 'utf8').includes('JD text'), true);
        if (url.endsWith('/1')) return { status: 0, stdout: EVAL_OK, stderr: '' };
        return { status: 1, stdout: '', stderr: 'quota exceeded' };
      },
    },
  });
  assert.equal(fs.existsSync(outPath), true);
  assert.equal(fs.readFileSync(path.join(root, 'pipeline.md'), 'utf8'), pipelineBefore, 'pipeline.md is untouched');
  assert.deepEqual(results.map((r) => r.status), ['evaluated', 'failed', 'closed']);
  assert.equal(results[0].score, '4.2');
  assert.equal(results[1].error.includes('gemini-eval failed after 3 attempts'), true);
  assert.equal(results[2].status, 'closed');
  assert.match(report, /\| 1 \| Acme \| AI Engineer \| https:\/\/acme\.example\/jobs\/1 \| evaluated \| 4\.2\/5 \|/);
  assert.match(report, /closed/);
  assert.equal(calls.fetch, 2, 'one fetch each for the web posting and the closed posting');
  assert.equal(calls.eval, 1 + 3, 'local eval retried up to 3 times after a failure');
});

test('a report is never overwritten', async () => {
  const root = workspace();
  const outPath = path.join(root, 'report.md');
  fs.writeFileSync(outPath, 'existing');
  await assert.rejects(
    () => runReport({
      dataRoot: root,
      pipelinePath: path.join(root, 'pipeline.md'),
      outPath,
      io: { fetchJd: async () => ({ status: 1, stdout: '', stderr: '' }), evalGemini: async () => ({ status: 1, stdout: '', stderr: '' }) },
    }),
    /refusing to overwrite existing report/,
  );
  assert.equal(fs.readFileSync(outPath, 'utf8'), 'existing');
});

test('buildReport does not invent a score for a failure', () => {
  const report = buildReport([
    { job: { company: 'A', role: 'R', ref: 'https://x.example/1' }, status: 'failed', stage: 'jd', error: 'fetch failed' },
  ], new Date('2026-12-31T00:00:00Z'));
  assert.match(report, /\| failed \| — \| fetch failed \|/);
  assert.equal(report.includes('/5 |'), false);
});

test('table cells escape backslashes before pipes and keep the column count', () => {
  const report = buildReport([
    {
      job: { company: 'Acme \\| Corp', role: 'Trailing \\', ref: 'https://x.example/1' },
      status: 'failed',
      stage: 'jd',
      error: 'line one\nline two',
    },
  ], new Date('2026-12-31T00:00:00Z'));
  const row = report.split('\n').find((l) => l.startsWith('| 1 |'));
  const cells = splitRow(row);
  assert.equal(cells.length, 7, 'row keeps all seven table columns');
  assert.equal(cells[1], `Acme ${'\\'.repeat(3)}| Corp`);
  assert.equal(cells[2], `Trailing ${'\\'.repeat(2)}`);
  assert.equal(cells[6], 'line one line two');
});

test('eval arguments pass --posting-url only for http(s) postings', () => {
  const local = evalArgs('/tmp/jd.txt', 'local:jds/localco.md', 'gemini-x');
  assert.equal(local.includes('--posting-url'), false);
  assert.equal(local.includes('local:jds/localco.md'), false);
  assert.deepEqual(local.slice(-2), ['--model', 'gemini-x']);
  const web = evalArgs('/tmp/jd.txt', 'https://acme.example/jobs/1', null);
  assert.equal(web[web.indexOf('--posting-url') + 1], 'https://acme.example/jobs/1');
});
