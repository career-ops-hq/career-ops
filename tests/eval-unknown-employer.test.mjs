// A posting from an agency often names no employer. The evaluators' SCORE_SUMMARY block
// asks for one, and a small local model fills in the candidate's last employer from the CV.
// The tracker then took every such posting for an application to that employer: two with the
// same title became one row, with the first score and report link gone. A model that answers
// "Unknown", as gemini-eval's prompt asks, had the same result, since merge-tracker knows an
// undisclosed employer only as "?".
// Run: node --test tests/eval-unknown-employer.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { ROOT, NODE } from './helpers.mjs';
import { markUndisclosedEmployer, namesCompany } from '../lib/tracker-addition.mjs';

const CV = '# Test Candidate\n\n## Experience\n\n### Acme Systems\nBackend Engineer\n';
const reply = (company, score = '4.2', line = `COMPANY: ${company}`) => `${['A) Role', 'B) Match', 'C) Level', 'D) Comp', 'E) Plan', 'F) Interview', 'G) Legitimacy']
  .map((name) => `## ${name}\nNotes.\n`).join('\n')}
---SCORE_SUMMARY---
${line}
ROLE: Backend Engineer
SCORE: ${score}
ARCHETYPE: Platform
LEGITIMACY: Proceed with Caution
---END_SUMMARY---
`;

test('a company of the CV that the posting does not name is taken out of the block', () => {
  const posting = 'Our client needs a backend engineer. All systems are in the cloud.';
  for (const [line, left] of [
    ['COMPANY: Acme Systems', 'COMPANY: ?'], ['**COMPANY:** Acme Systems Ltd.', '**COMPANY:** ?'],
    ['- **COMPANY**: **ACME Systems**', '- **COMPANY**: **?**'], ['COMPANY: Acme Systems\r', 'COMPANY: ?\r'],
    ['** COMPANY:** Acme Systems', '** COMPANY:** ?'], ['+ __ Company __ : __Acme Systems__ ', '+ __ Company __ : __?__ '],
    ['COMPANY:\nCOMPANY: Acme Systems', 'COMPANY:\nCOMPANY: ?'],
  ]) {
    const { text, removed } = markUndisclosedEmployer(reply('', '4.2', line), posting, CV);
    assert.equal(text, reply('', '4.2', left), line);
    assert.match(removed, /^acme systems(?: Ltd\.)?$/i, line);
  }
});

test('any other company is left alone', () => {
  for (const [name, company, posting] of [
    ['the posting names it, and the candidate worked there before', 'Acme Systems', 'Acme Systems needs a backend engineer.'],
    ['without its corporate form', 'Acme Systems Inc.', 'About Acme Systems: we build tools.'],
    ['only its URL names it', 'Acme Systems', 'https://jobs.example.com/acme-systems/42\nWe need a backend engineer.'],
    ['only its URL names it, with the corporate form', 'Acme Systems Inc.', 'https://acmesystemsinc.example/jobs/42\nWe need a backend engineer.'],
    ['only its URL names it, with an escaped space', 'Acme Systems', 'https://jobs.example.com/Acme%20Systems/42\nWe need a backend engineer.'],
    ['it is not in the CV', 'Globex', 'Our client needs a backend engineer.'],
    ['no company', '', 'Our client needs a backend engineer.'],
  ]) assert.deepEqual(markUndisclosedEmployer(reply(company), posting, CV), { text: reply(company), removed: '' }, name);
  // Outside the block it is the report's own text.
  const report = 'COMPANY: Acme Systems\n';
  assert.equal(markUndisclosedEmployer(report, 'Our client.', CV).text, report);
});

test('a name counts only as words of its own', () => {
  for (const [text, company, named] of [
    ['We make metal parts.', 'Meta', false], ['Meta\u2019s team is hiring.', 'Meta', true], ['We make metal parts.', '-', false],
    ['CAFE\u0301 NORD is hiring.', 'Caf\u00e9 Nord', true], ['https://acmelabs.example.com/42', 'Acme Labs', true],
    ['https://metalinc.example/42', 'Meta Inc.', false], ['https://jobs.example/Caf%C3%A9-Nord/42', 'Caf\u00e9 Nord', true],
    ['https://jobs.example/Caf%E9-Nord/42', 'Caf\u00e9 Nord', true], ['https://orsted.example/42', '\u00d8rsted', true], ['Gro\u00dfmann sucht', 'GROSSMANN', true],
    ['https://jobs.example/acme-labs/42?q=100%&ref=%E9%', 'Acme Labs', true], ['Up 100% at Acme Labs', 'Acme Labs', true],
    ['\u6211\u4eec\u662f\u5b57\u8282\u8df3\u52a8\u516c\u53f8', '\u5b57\u8282\u8df3\u52a8', true],
  ]) assert.equal(namesCompany(text, company), named, `${company} / ${text}`);
});

test('a company the model gives as undisclosed becomes "?"', () => {
  const posting = 'Our client needs a backend engineer.';
  for (const company of ['Unknown', 'unknown', '(Unknown)', 'Unknown company', 'Confidential', 'Not specified', 'N/A']) {
    assert.deepEqual(markUndisclosedEmployer(reply(company), posting, CV), { text: reply('?'), removed: '' }, company);
  }
  assert.equal(markUndisclosedEmployer(reply('', '4.2', '** COMPANY:** Unknown'), posting, CV).text, reply('', '4.2', '** COMPANY:** ?'));
  // The parser reads no field from a line with a line separator in it, so the next one counts.
  const two = reply('', '4.2', 'COMPANY: Unknown\u2028 company\nCOMPANY: Globex');
  assert.equal(markUndisclosedEmployer(two, posting, CV).text, two);
  for (const company of ['Unknown Worlds', 'Confidential Records', 'Unknown\u516c\u53f8', '?']) assert.equal(markUndisclosedEmployer(reply(company), posting, CV).text, reply(company), company);
});

const STREAMS = {
  'openai-eval.mjs': (content) => `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
  'ollama-eval.mjs': (content) => `${JSON.stringify({ message: { content } })}\n${JSON.stringify({ done: true, done_reason: 'stop' })}\n`,
  'gemini-eval.mjs': (content) => JSON.stringify({ candidates: [{ content: { parts: [{ text: content }] }, finishReason: 'STOP' }] }),
};

/** Evaluate postings with one script against canned replies, merge, and read the tracker rows back. */
function evaluate(script, runs) {
  const dir = mkdtempSync(join(tmpdir(), 'co-employer-'));
  try {
    for (const sub of ['config', 'data', 'modes']) mkdirSync(join(dir, sub));
    writeFileSync(join(dir, 'cv.md'), CV);
    writeFileSync(join(dir, 'config', 'profile.yml'), 'candidate:\n  full_name: Test Candidate\n');
    writeFileSync(join(dir, 'modes', '_profile.md'), 'Backend roles.\n');
    const tracker = join(dir, 'data', 'applications.md');
    writeFileSync(tracker, `# Applications Tracker\n\n| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |\n|${'---|'.repeat(10)}\n`);
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `import { readFileSync } from 'node:fs';
const reply = readFileSync(new URL('./reply.txt', import.meta.url), 'utf8');
globalThis.fetch = async (url) => new Response(String(url).endsWith('/api/tags') ? '{"models":[]}'
  : String(url).includes(':countTokens') ? '{"totalTokens":1}' : reply, { headers: { 'content-type': 'application/json' } });\n`);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(CAREER_OPS_|OPENAI_|OLLAMA_|GEMINI_|DOTENV_|NODE_OPTIONS$|NODE_PATH$|HTTPS?_PROXY$|ALL_PROXY$)/i.test(key)));
    Object.assign(env, { CAREER_OPS_ROOT: dir, OLLAMA_NUM_CTX: '131072', GEMINI_API_KEY: 'test-key', DOTENV_CONFIG_QUIET: 'true' });
    let out = '';
    const node = (args) => {
      const run = spawnSync(NODE, args, { cwd: dir, encoding: 'utf8', timeout: 60000, env });
      out += run.stdout + run.stderr;
      assert.equal(run.status, 0, out);
    };
    for (const [content, posting] of runs) {
      writeFileSync(join(dir, 'reply.txt'), STREAMS[script](content));
      writeFileSync(join(dir, 'jd.txt'), posting);
      const endpoint = script === 'openai-eval.mjs' ? ['--url', 'http://localhost:1234/v1'] : [];
      node(['--import', pathToFileURL(preload).href, join(ROOT, script), ...endpoint, '--model', 'test-model', '--file', join(dir, 'jd.txt')]);
    }
    node([join(ROOT, 'merge-tracker.mjs')]);
    return {
      out,
      rows: readFileSync(tracker, 'utf8').split('\n').filter((line) => /^\| \d/.test(line)).map((line) => line.split('|').map((cell) => cell.trim())),
      reports: readdirSync(join(dir, 'reports')).filter((file) => file.endsWith('.md')).map((file) => readFileSync(join(dir, 'reports', file), 'utf8')),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

for (const script of Object.keys(STREAMS)) {
  test(`${script}: two postings with no employer and one title stay two rows`, () => {
    const { out, rows, reports } = evaluate(script, [
      [reply('Acme Systems', '4.2'), 'Our client, a bank in Leeds, needs a backend engineer for its payments team. '.repeat(3)],
      [reply('Unknown', '2.1'), 'An insurer in Cork needs a backend engineer for its claims team. '.repeat(3)],
    ]);
    assert.deepEqual(rows.map((row) => [row[3], row[5], row[6]]).sort(), [['?', 'Backend Engineer', '2.1/5'], ['?', 'Backend Engineer', '4.2/5']], out);
    assert.match(out, /does not name "Acme Systems", which is in your CV/);
    for (const report of reports) assert.match(report, /^# Evaluation: \? \u2014 Backend Engineer$/m);
  });

  test(`${script}: an employer the posting names is saved, also when the CV has it`, () => {
    const { out, rows } = evaluate(script, [[reply('Acme Systems'), 'Acme Systems needs a backend engineer for its payments team. '.repeat(3)]]);
    assert.deepEqual(rows.map((row) => row[3]), ['Acme Systems'], out);
    assert.doesNotMatch(out, /which is in your CV/);
  });
}
