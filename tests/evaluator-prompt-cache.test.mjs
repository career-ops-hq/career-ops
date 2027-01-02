// tests/evaluator-prompt-cache.test.mjs — each evaluator sends its static context
// (shared rules, profile, CV) where the provider can cache it (#1709, #2432), and
// sends the same text whichever form it uses. Each script runs for real with fetch
// answered by a preload that saves the request. ollama-eval's request is in
// tests/ollama-eval-endpoint.test.mjs.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { buildCachedSystemMessage } from '../openrouter-runner.mjs';
import { ROOT } from './helpers.mjs';

const CV_LINE = 'CV-MARKER-5d1c: ran the payments platform.';
const JD_LINE = 'JD-MARKER-8e2f: build and run the payments API.';

// gemini-eval refuses a reply without all seven blocks and a score summary.
const EVALUATION = [
  ...'ABCDEFG'.split('').map((block) => `## ${block}) Block ${block}\nNotes.\n`),
  '---SCORE_SUMMARY---', 'COMPANY: Acme', 'ROLE: Platform Engineer', 'SCORE: 4.3',
  'ARCHETYPE: Platform', 'LEGITIMACY: High Confidence', '---END_SUMMARY---', '',
].join('\n');

const work = mkdtempSync(join(tmpdir(), 'co-prompt-cache-'));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(work, 'config'));
writeFileSync(join(work, 'cv.md'), `# Test Candidate\n\n## Experience\n\n${CV_LINE}\n`);
writeFileSync(join(work, 'config', 'profile.yml'), 'candidate:\n  full_name: Test Candidate\n');
writeFileSync(join(work, 'jd.txt'), `Platform Engineer at Acme.\n\n${JD_LINE}\n`);
writeFileSync(join(work, 'report.md'), '# Acme: Platform Engineer\n');
writeFileSync(join(work, 'fetch.mjs'), `
import { writeFileSync } from 'node:fs';
const html = '<!DOCTYPE html><html><body><h1>Test Candidate</h1></body></html>';
globalThis.fetch = async (url, init) => {
  if (String(url).includes(':countTokens')) return Response.json({ totalTokens: 1 });
  const body = JSON.parse(init.body);
  writeFileSync(process.env.REQUEST_CAPTURE, init.body);
  if (body.contents) return Response.json({
    candidates: [{ index: 0, finishReason: 'STOP', content: { role: 'model', parts: [{ text: process.env.EVALUATION }] } }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
  });
  if (!body.stream) return Response.json({ choices: [{ message: { content: html }, finish_reason: 'stop' }] });
  const event = { choices: [{ delta: { content: 'Fixture evaluation.' }, finish_reason: 'stop' }] };
  return new Response('data: ' + JSON.stringify(event) + '\\n\\ndata: [DONE]\\n\\n');
};
`);

const inherited = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(CAREER_OPS_|GEMINI_|OPENAI_|NODE_OPTIONS$)/i.test(name)),
);

/** Run an evaluator and return the request it sent to the model. */
function requestFrom(script, args) {
  const capture = join(work, 'request.json');
  rmSync(capture, { force: true });
  const run = spawnSync(process.execPath, ['--import', pathToFileURL(join(work, 'fetch.mjs')).href, join(ROOT, script), ...args], {
    cwd: work,
    env: {
      ...inherited, CAREER_OPS_ROOT: work, REQUEST_CAPTURE: capture, EVALUATION,
      OPENAI_API_KEY: 'fixture-key', GEMINI_API_KEY: 'fixture-key',
    },
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(readFileSync(capture, 'utf8'));
}

for (const [script, args] of [
  ['openai-eval.mjs', ['--no-save', '--file', join(work, 'jd.txt')]],
  ['openai-tailor.mjs', ['--jd', join(work, 'jd.txt'), '--report', join(work, 'report.md')]],
]) {
  test(`${script} marks the static context for caching, except on api.openai.com`, () => {
    // OpenAI caches long prefixes by itself and may reject the extra field.
    const [direct, directTurn] = requestFrom(script, args).messages;
    assert.equal(direct.role, 'system');
    assert.equal(typeof direct.content, 'string');
    assert.ok(direct.content.includes(CV_LINE));
    assert.ok(!direct.content.includes(JD_LINE), 'a job description in the prefix changes it on every run');
    assert.ok(directTurn.content.includes(JD_LINE));

    // A gateway whose name only starts like OpenAI's is still a gateway.
    const [gateway, gatewayTurn] = requestFrom(script, ['--url', 'https://api.openai.com.example.test/v1', ...args]).messages;
    assert.deepEqual(gateway, {
      role: 'system',
      content: [{ type: 'text', text: direct.content, cache_control: { type: 'ephemeral' } }],
    });
    assert.deepEqual(gatewayTurn, directTurn);
  });
}

test('gemini-eval.mjs sends the static context as systemInstruction and only the job description as the turn', () => {
  const request = requestFrom('gemini-eval.mjs', ['--no-save', '--file', join(work, 'jd.txt')]);
  const text = (content) => content.parts.map((part) => part.text).join('');
  assert.ok(text(request.systemInstruction).includes(CV_LINE));
  assert.ok(!text(request.systemInstruction).includes(JD_LINE));
  assert.equal(request.contents.length, 1);
  assert.ok(text(request.contents[0]).includes(JD_LINE));
  assert.ok(!text(request.contents[0]).includes(CV_LINE));
});

test('openrouter-runner.mjs marks the static context for caching and leaves its text alone', () => {
  const prefix = 'shared + profile + mode + cv\n  indented  ';
  assert.deepEqual(buildCachedSystemMessage(prefix), {
    role: 'system',
    content: [{ type: 'text', text: prefix, cache_control: { type: 'ephemeral' } }],
  });
});
