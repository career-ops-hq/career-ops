// tests/batch-evaluate-gemini-blacklist.test.mjs — the Gemini batch honours the
// user's do-not-apply list (#1742), as batch-runner.sh does (#8735).
//
// It sent the model the rule to check the list but never read the list itself,
// so a listed company was evaluated, saved and checked off in pipeline.md.
//
// No Playwright and no model: a fake page and a fake reply, and one run of the
// real script in which every offer is on hold, so it never opens a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs'; // first: it moves the data root that the next two read when they load
import { PATHS, processOffer, selectOffers, summarizeBatch } from '../batch-evaluate-gemini.mjs';
import { parseBlacklist } from '../scan.mjs';

const LIST = [
  '| Company | Since | Scope | Reason |',
  '|---|---|---|---|',
  '| Kestrelwood Inc. | 2026-01-02 | company | Ghosted me twice |',
  '| pondmere.test | | domain | |',
  '| Bracket [Labs] | | | |',
  '',
].join('\n');
const blacklist = parseBlacklist(LIST);
const row = (id, company) => `- [ ] https://jobs.example.test/${id} | ${company} | Data Analyst`;

function workdir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cops-gemini-blacklist-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a listed offer is held with the reason on the list, and the others are selected', () => {
  const lines = [
    '## Pending',
    row(1, 'KESTRELWOOD, inc'),
    row(2, 'Kestrelwood Labs'),
    '- [ ] https://careers.pondmere.test/3',
    '- [ ] https://notpondmere.test/4',
    row(5, 'Bracket \\[Labs\\]'),
    '- [ ] https://jobs.example.test/6',
  ];
  const { indices, held } = selectOffers(lines, 0, blacklist);
  assert.deepEqual(indices, [2, 4, 6]);
  assert.deepEqual(held, [
    { url: 'https://jobs.example.test/1', hold: 'Kestrelwood Inc. is on your do-not-apply list (since 2026-01-02): Ghosted me twice' },
    { url: 'https://careers.pondmere.test/3', hold: 'pondmere.test is on your do-not-apply list' },
    { url: 'https://jobs.example.test/5', hold: 'Bracket [Labs] is on your do-not-apply list' },
  ]);
});

test('without a list every pending offer is selected', () => {
  const lines = ['## Pending', row(1, 'Kestrelwood Inc'), row(2, 'Alderpoint')];
  assert.deepEqual(selectOffers(lines, 0, new Map()), { indices: [1, 2], held: [] });
});

test('held offers do not use up --limit', () => {
  const lines = ['## Pending', row(1, 'Kestrelwood Inc'), row(2, 'Kestrelwood Inc'), row(3, 'Alderpoint'), row(4, 'Kestrelwood Inc'), row(5, 'Alderpoint')];
  const { indices, held } = selectOffers(lines, 1, blacklist);
  assert.deepEqual(indices, [3]);
  assert.equal(held.length, 2, 'offers after the limit are not reported');
});

test('scan.mjs is not imported before the browser settings are read', () => {
  // Importing it loads the data root's .env, and a static import runs first.
  const source = readFileSync(join(ROOT, 'batch-evaluate-gemini.mjs'), 'utf-8');
  assert.doesNotMatch(source, /^import\b[^;(]*['"]\.\/scan\.mjs['"]/m);
  assert.match(source, /= snapshotBrowserProcessEnv\(\)[\s\S]*await import\('\.\/scan\.mjs'\)/);
});

// A row with only a URL names no company, so the reply is the first to name it.
async function evaluateUrlOnlyRow(t, company) {
  const work = workdir(t);
  const saved = { ...PATHS };
  Object.assign(PATHS, { reports: join(work, 'reports'), trackerAdditions: join(work, 'additions') });
  t.after(() => Object.assign(PATHS, saved));
  // Reserving a report number reads these too, wherever the shell points them.
  // With no batch state named it would also read the checkout's own.
  const inputs = { CAREER_OPS_BATCH_STATE: join(work, 'batch-state.tsv'), CAREER_OPS_FOLLOWUPS: '', CAREER_OPS_TRACKER_LOCK: '' };
  for (const [name, value] of Object.entries(inputs)) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  }
  const page = {
    url: () => 'https://jobs.example.test/7',
    route: async () => {}, goto: async () => {}, waitForTimeout: async () => {}, close: async () => {},
    evaluate: async () => 'A posting that is long enough to be read as a job description. '.repeat(5),
  };
  const reply = `Report\n\n---SCORE_SUMMARY---\nCOMPANY: ${company}\nROLE: Data Analyst\nSCORE: 4.2\nARCHETYPE: Data\nLEGITIMACY: High Confidence\n---END_SUMMARY---`;
  const line = '- [ ] https://jobs.example.test/7';
  const result = await processOffer({ newPage: async () => page }, line, 1, async () => reply, undefined, blacklist);
  const files = [PATHS.reports, PATHS.trackerAdditions].flatMap((dir) => (existsSync(dir) ? readdirSync(dir) : []));
  return { line, result, files };
}

test('a company the model names is checked before anything is saved', async (t) => {
  const messages = t.mock.method(console, 'log', () => {});
  const { line, result, files } = await evaluateUrlOnlyRow(t, 'Kestrelwood Inc');
  assert.match(messages.mock.calls.at(-1).arguments[0], /until you remove its row or make "Kestrelwood Inc" the company after the link/);
  assert.deepEqual(selectOffers([`${line} | Kestrelwood Inc`], 0, blacklist).indices, [], 'the row the message suggests is held');
  assert.deepEqual(result, { line, processed: false, outcome: 'blacklisted' });
  assert.deepEqual(files, [], 'no report, tracker row or reserved number');
});

test('a company that is not listed is still saved and checked off', async (t) => {
  const { result, files } = await evaluateUrlOnlyRow(t, 'Alderpoint');
  assert.deepEqual(result, { line: '- [x] https://jobs.example.test/7', processed: true });
  assert.equal(files.length, 2);
});

test('an offer on hold is counted apart and is not a failure', () => {
  const summary = summarizeBatch(new Map([[1, { processed: false, outcome: 'blacklisted' }]]), 1);
  assert.equal(summary.held, 1);
  assert.equal(summary.failed, 0);
  assert.equal(summary.exitCode, 0);
});

function runScript(work) {
  mkdirSync(join(work, 'data'), { recursive: true });
  const pipeline = join(work, 'data', 'pipeline.md');
  writeFileSync(join(work, 'cv.md'), '# CV\n');
  writeFileSync(pipeline, `## Pending\n\n${row(1, 'Kestrelwood Inc')}\n`);
  const env = { ...process.env, HOME: work, CAREER_OPS_ROOT: work, GEMINI_API_KEY: 'not-a-real-key' };
  for (const name of ['CAREER_OPS_BLOCKLIST', 'CAREER_OPS_BLACKLIST', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_PROFILE']) delete env[name];
  const r = spawnSync(process.execPath, [join(ROOT, 'batch-evaluate-gemini.mjs'), '--mode', 'match'], { cwd: work, env, encoding: 'utf-8', timeout: 60_000 });
  return { ...r, pipeline: readFileSync(pipeline, 'utf-8') };
}

test('a run in which every offer is listed says why and leaves pipeline.md as it was', (t) => {
  const work = workdir(t);
  mkdirSync(join(work, 'data'));
  writeFileSync(join(work, 'data', 'blacklist.md'), LIST);
  const r = runScript(work);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /On hold: https:\/\/jobs\.example\.test\/1 \(Kestrelwood Inc\. is on your do-not-apply list \(since 2026-01-02\): Ghosted me twice\)/);
  assert.match(r.stdout, /No other pending offers in pipeline\.md \(1 on hold\)/);
  assert.equal(r.pipeline, `## Pending\n\n${row(1, 'Kestrelwood Inc')}\n`);
  assert.equal(existsSync(join(work, 'reports')), false);
});

test('a list that cannot be read stops the run before anything is evaluated', (t) => {
  const work = workdir(t);
  mkdirSync(join(work, 'data', 'blacklist.md'), { recursive: true });
  const r = runScript(work);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Could not read your do-not-apply list, so nothing was evaluated/);
  assert.equal(r.pipeline, `## Pending\n\n${row(1, 'Kestrelwood Inc')}\n`);
});
