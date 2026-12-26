// tests/gemini-eval-equals-flags.test.mjs — gemini-eval reads --model, --file
// and --posting-url in both flag spellings, and refuses an empty value.
//
// The argument loop matched each flag only as its own token (`--model <id>`),
// so `--model=<id>` was skipped and the run used GEMINI_MODEL or the default
// model, `--posting-url=<url>` left the report and the tracker row without a
// URL, and `--file=<path>` was not read. A flag given an empty value was
// skipped too.
//
// A preload answers the Gemini API and records each request it was sent, so
// nothing leaves the machine and the test reads the URL (which names the model)
// and the body the SDK would have sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const JD = 'Staff Data Engineer at Northwind Freight, owns the ingestion platform.';
const POSTING = 'https://jobs.example.com/northwind/staff-data-engineer-4417';
const REPLY = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((b) => `## ${b}) Block ${b}\n\nNotes.`).join('\n\n')
  + '\n\n---SCORE_SUMMARY---\nCOMPANY: Northwind Freight\nROLE: Staff Data Engineer\nSCORE: 4.1\nARCHETYPE: Data\nLEGITIMACY: High Confidence\n---END_SUMMARY---\n';

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'co-gemini-equals-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'data', 'applications.md'), '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n');
  writeFileSync(join(dir, 'cv.md'), '# Test Candidate\n\n## Experience\n');
  writeFileSync(join(dir, 'jd.txt'), JD);
  writeFileSync(join(dir, 'gemini-fetch.mjs'), `
import { appendFileSync } from 'node:fs';
globalThis.fetch = async (url, init) => {
  appendFileSync(process.env.CAPTURE, JSON.stringify({ url: String(url), body: String(init?.body ?? '') }) + '\\n');
  if (String(url).includes(':countTokens')) return Response.json({ totalTokens: 1 });
  return Response.json({
    candidates: [{ index: 0, finishReason: 'STOP', content: { role: 'model', parts: [{ text: process.env.MODEL_REPLY }] } }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
  });
};
`);
  return dir;
}

// The child gets the sandbox as its data root and none of the developer's
// CAREER_OPS_* or GEMINI_* settings: an inherited GEMINI_MODEL would stand in
// for a --model the script failed to read.
function run(dir, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CAREER_OPS_|GEMINI_)/.test(key)));
  const capture = join(dir, 'requests.jsonl');
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(join(dir, 'gemini-fetch.mjs')).href, join(ROOT, 'gemini-eval.mjs'), ...args], {
    cwd: dir, encoding: 'utf-8', timeout: 90_000,
    env: { ...env, HOME: dir, CAREER_OPS_ROOT: dir, GEMINI_API_KEY: 'test-key-not-real', MODEL_REPLY: REPLY, CAPTURE: capture },
  });
  const requests = existsSync(capture)
    ? readFileSync(capture, 'utf-8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    : [];
  const generate = requests.find((req) => req.url.includes(':generateContent'));
  return { ...r, log: `${r.stdout}${r.stderr}`.slice(-1500), requests, generate };
}

test('--model=<id> and --file=<path> reach the request', (t) => {
  const dir = sandbox(t);
  const r = run(dir, ['--model=gemini-equals-test', `--file=${join(dir, 'jd.txt')}`, '--no-save']);
  assert.equal(r.status, 0, r.log);
  assert.ok(r.generate, `no generateContent request was made\n${r.log}`);
  assert.match(r.generate.url, /\/models\/gemini-equals-test:generateContent/, `the request went to another model\n${r.log}`);
  assert.ok(r.generate.body.includes(JD), `the --file JD never reached the request\n${r.log}`);
});

test('--posting-url=<url> lands in the saved report', (t) => {
  const dir = sandbox(t);
  const r = run(dir, [`--posting-url=${POSTING}`, `--file=${join(dir, 'jd.txt')}`]);
  const reports = readdirSync(join(dir, 'reports')).filter((f) => f.endsWith('.md') && !/-RESERVED\.md$/.test(f));
  assert.equal(reports.length, 1, `expected one report\n${r.log}`);
  const report = readFileSync(join(dir, 'reports', reports[0]), 'utf-8');
  assert.ok(report.includes(`**URL:** ${POSTING}`), `the report header has no posting URL\n${report.slice(0, 600)}`);
});

test('a repeated flag keeps its last value, as the loop it replaces did', (t) => {
  const dir = sandbox(t);
  writeFileSync(join(dir, 'first.txt'), 'First posting: Platform Engineer at Contoso.');
  const r = run(dir, ['--model=gemini-first', '--model', 'gemini-second', '--file', join(dir, 'first.txt'), '--file', join(dir, 'jd.txt'), '--no-save']);
  assert.equal(r.status, 0, r.log);
  assert.match(r.generate?.url ?? '', /\/models\/gemini-second:generateContent/, r.log);
  assert.ok(r.generate.body.includes(JD), r.log);
  assert.ok(!r.generate.body.includes('First posting'), `the first --file was read in place of the second\n${r.log}`);
});

test('control: the space spelling still reaches the request', (t) => {
  const dir = sandbox(t);
  const r = run(dir, ['--model', 'gemini-equals-test', '--file', join(dir, 'jd.txt'), '--no-save']);
  assert.equal(r.status, 0, r.log);
  assert.match(r.generate?.url ?? '', /\/models\/gemini-equals-test:generateContent/, r.log);
  assert.ok(r.generate.body.includes(JD), r.log);
});

test('an empty, blank or missing value is refused before any request', (t) => {
  const dir = sandbox(t);
  for (const args of [
    ['--model', '', 'JD text'], ['--model', '  ', 'JD text'], ['--model=', 'JD text'], ['JD text', '--model'],
    ['--posting-url=', 'JD text'], ['--posting-url', '', 'JD text'], ['--file', '--no-save'], ['--file=', 'JD text'],
    // A repeated flag: the first copy has a value, the second does not.
    ['JD text', '--model=gemini-equals-test', '--model'],
  ]) {
    const r = run(dir, ['--no-save', ...args]);
    const flag = args.find((a) => a.startsWith('--')).split('=')[0];
    assert.equal(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}\n${r.log}`);
    assert.match(r.stderr, new RegExp(`${flag} requires a value`), `${JSON.stringify(args)}\n${r.log}`);
    assert.equal(r.requests.length, 0, `${JSON.stringify(args)} reached Gemini`);
  }
});
