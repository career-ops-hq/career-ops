// Run: node --test tests/gemini-pipeline-eval-report.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';
import {
  backtickFence, buildReport, classifyFailure, collectPendingJobs, evalArgs, evaluateJob, failureLine, parseLimit, resolveReportDestination, runReport,
} from '../scripts/gemini-pipeline-eval-report.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/gemini-pipeline-eval-report.mjs', import.meta.url));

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

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-report-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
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

test('a read-only run evaluates, records closed postings and failures without inventing scores', async (t) => {
  const root = workspace(t);
  const pipelineBefore = fs.readFileSync(path.join(root, 'pipeline.md'), 'utf8');
  const calls = { fetch: 0, eval: 0 };
  const sleeps = [];
  const outPath = path.join(root, 'out', 'report.md');
  const { results, report } = await runReport({
    dataRoot: root,
    pipelinePath: path.join(root, 'pipeline.md'),
    outPath,
    now: new Date('2026-12-31T12:00:00Z'),
    io: {
      sleep: async (ms) => { sleeps.push(ms); },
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
  assert.deepEqual(sleeps, [60000, 60000], 'each rate-limited retry waits for the per-minute window');
});

test('a report is never overwritten', async (t) => {
  const root = workspace(t);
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

test('an unreadable local JD becomes a failed row instead of aborting the report', async (t) => {
  const root = workspace(t);
  fs.rmSync(path.join(root, 'jds', 'localco.md'));
  fs.mkdirSync(path.join(root, 'jds', 'localco.md')); // a directory, not a readable JD
  const outPath = path.join(root, 'out', 'report.md');
  const { results } = await runReport({
    dataRoot: root,
    pipelinePath: path.join(root, 'pipeline.md'),
    outPath,
    limit: 2,
    io: {
      fetchJd: async () => ({ status: 0, stdout: 'Acme JD text', stderr: '' }),
      evalGemini: async () => ({ status: 0, stdout: EVAL_OK, stderr: '' }),
    },
  });
  assert.equal(fs.existsSync(outPath), true);
  assert.equal(results[0].status, 'evaluated');
  assert.equal(results[1].status, 'failed');
  assert.match(results[1].error, /local JD unreadable: local:jds\/localco\.md/);
});

test('rate-limited retries wait, and a permanent failure stops after one attempt', async (t) => {
  const root = workspace(t);
  const sleeps = [];
  const io = {
    dataRoot: root,
    sleep: async (ms) => { sleeps.push(ms); },
    makeTempDir: () => fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-report-jd-')),
    fetchJd: async () => ({ status: 0, stdout: 'JD text', stderr: '' }),
  };
  const rate = await evaluateJob({ ref: 'https://acme.example/jobs/1', localRef: null }, {
    ...io,
    evalGemini: async () => ({ status: 1, stdout: '', stderr: 'Gemini API error: 429 Too Many Requests' }),
  });
  assert.equal(rate.status, 'failed');
  assert.deepEqual(sleeps, [60000, 60000]);

  let calls = 0;
  const permanent = await evaluateJob({ ref: 'https://acme.example/jobs/1', localRef: null }, {
    ...io,
    sleep: async () => { throw new Error('must not wait on a permanent failure'); },
    evalGemini: async () => { calls++; return { status: 1, stdout: '', stderr: 'GEMINI_API_KEY not found.' }; },
  });
  assert.equal(calls, 1);
  assert.match(permanent.error, /gemini-eval failed after 1 attempt: GEMINI_API_KEY not found/);
  assert.equal(classifyFailure('miss'), 'transient');
});

test('eval failure text prefers the API error line over an earlier warning', async (t) => {
  const root = workspace(t);
  const io = {
    dataRoot: root,
    sleep: async () => {},
    makeTempDir: () => fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-report-jd-')),
    fetchJd: async () => ({ status: 0, stdout: 'JD text', stderr: '' }),
    evalGemini: async () => ({
      status: 1,
      stdout: '',
      stderr: '⚠️   modes/_profile.md not found at: /tmp/modes/_profile.md\n❌  Gemini API error: 429 Too Many Requests\n    You may have hit the free-tier rate limit.',
    }),
  };
  const res = await evaluateJob({ ref: 'https://acme.example/jobs/1', localRef: null }, io);
  assert.equal(res.status, 'failed');
  assert.match(res.error, /gemini-eval failed after 3 attempts: ❌  Gemini API error: 429 Too Many Requests/);
  assert.equal(res.error.includes('_profile.md not found'), false);
  assert.equal(failureLine('', 'gemini-eval exited 1'), 'gemini-eval exited 1');
});

test('report destinations under data/ or reports/ are rejected before any evaluation', async (t) => {
  const root = workspace(t);
  fs.mkdirSync(path.join(root, 'data'));
  fs.mkdirSync(path.join(root, 'reports'));
  let calls = 0;
  const io = {
    fetchJd: async () => { calls++; return { status: 0, stdout: 'JD text', stderr: '' }; },
    evalGemini: async () => { calls++; return { status: 0, stdout: EVAL_OK, stderr: '' }; },
  };
  for (const rel of ['data/new-report.md', 'reports/new-report.md']) {
    const outPath = path.join(root, rel);
    await assert.rejects(
      () => runReport({ dataRoot: root, pipelinePath: path.join(root, 'pipeline.md'), outPath, io }),
      /refusing to write a report under protected (data|reports)\/ directory/,
    );
    assert.equal(fs.existsSync(outPath), false);
  }
  const link = path.join(root, 'data-link');
  fs.symlinkSync(path.join(root, 'data'), link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(
    () => runReport({
      dataRoot: root,
      pipelinePath: path.join(root, 'pipeline.md'),
      outPath: path.join(link, 'nested', 'report.md'),
      io,
    }),
    /refusing to write a report under protected data\/ directory/,
  );
  assert.equal(calls, 0, 'no evaluation starts for a rejected destination');
});

test('the default destination is under the data root, and a protected default fails early naming --out', (t) => {
  const root = workspace(t);
  const now = new Date('2026-12-31T12:00:00Z');
  assert.equal(
    resolveReportDestination({ dataRoot: root, out: null, now }),
    path.resolve(root, 'output', 'gemini-pipeline-eval-20261231T120000Z.md'),
  );
  assert.equal(
    resolveReportDestination({ dataRoot: root, out: 'custom/report.md', now }),
    path.resolve('custom/report.md'),
  );
  const checkoutDataRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
  assert.throws(
    () => resolveReportDestination({ dataRoot: checkoutDataRoot, out: null, now }),
    /refusing to write a report under protected data\/ directory: .*pass --out <file>/,
  );
});

test('--limit accepts only a nonnegative integer', () => {
  assert.equal(parseLimit(null), null);
  assert.equal(parseLimit('3'), 3);
  assert.equal(parseLimit('0'), 0);
  assert.throws(() => parseLimit('nonsense'), /--limit must be a nonnegative integer/);
  assert.throws(() => parseLimit('-1'), /--limit must be a nonnegative integer/);
  assert.throws(() => parseLimit(''), /--limit must be a nonnegative integer/);
});

function runCli(t, args, root = workspace(t)) {
  const env = { ...process.env, CAREER_OPS_ROOT: root };
  delete env.CAREER_OPS_DATA_DIR;
  delete env.CAREER_OPS_PIPELINE;
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: 'utf8', env });
}

test('CLI rejects unknown flags, missing values, and positionals before evaluation', (t) => {
  const cases = [
    [['--limt', '1'], /unrecognized flag\(s\): --limt/],
    [['--out'], /--out requires a value/],
    [['--limit'], /--limit requires a value/],
    [['--model'], /--model requires a value/],
    [['stray'], /unexpected argument\(s\): stray/],
    [['--help', '--bogus'], /unrecognized flag\(s\): --bogus/],
  ];
  for (const [args, pattern] of cases) {
    const result = runCli(t, args);
    assert.ok(exitedNonZero(result), describeSpawn(result, `${args.join(' ')} must fail`));
    assert.match(result.stderr, pattern);
    assert.doesNotMatch(result.stdout, /Report written:/);
  }
});

test('CLI accepts valid flags and writes a zero-job report', (t) => {
  const root = workspace(t);
  const outPath = path.join(root, 'custom', 'report.md');
  const result = runCli(t, ['--limit=0', '--out', outPath], root);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(outPath), true);
  assert.match(fs.readFileSync(outPath, 'utf8'), /Pending jobs: 0/);
});

/** Lines as they read outside fenced code blocks; `open` is the fence still open at the end. */
function outsideFenceLines(markdown) {
  const outside = [];
  let open = 0;
  for (const line of markdown.split('\n')) {
    const fence = line.match(/^(`{3,})(.*)$/);
    if (!open) {
      if (fence) {
        open = fence[1].length;
        continue;
      }
      outside.push(line);
    } else if (fence && fence[1].length >= open && fence[2].trim() === '') {
      open = 0;
    }
  }
  return { outside, open };
}

test('evaluation fences outlast backtick runs in the evaluation body', () => {
  const fenced = 'intro\n```yaml\ncompany: Acme\n```\n---SCORE_SUMMARY---\nSCORE: 4.2/5\n---END_SUMMARY---';
  assert.equal(backtickFence(fenced), '````');
  assert.equal(backtickFence('no backticks here'), '```');
  assert.equal(backtickFence('a ````` run'), '``````');
  const report = buildReport([
    {
      job: { company: 'Acme', role: 'AI Engineer', ref: 'https://acme.example/jobs/1' },
      status: 'evaluated', score: '4.2', archetype: 'Applied AI', legitimacy: 'High Confidence', report: fenced,
    },
    {
      job: { company: 'Beta', role: 'ML Engineer', ref: 'https://beta.example/jobs/2' },
      status: 'evaluated', score: '3.1', archetype: 'Applied AI', legitimacy: 'High Confidence', report: 'plain body',
    },
  ], new Date('2026-12-31T00:00:00Z'));
  assert.equal(report.includes('````text\n' + fenced + '\n````'), true);
  const { outside, open } = outsideFenceLines(report);
  assert.equal(open, 0, 'no fence is left open at the end of the report');
  assert.deepEqual(outside.filter((l) => l.startsWith('### ')), [
    '### Acme — AI Engineer (4.2/5)',
    '### Beta — ML Engineer (3.1/5)',
  ], 'both evaluation headings stay outside fences');
});
