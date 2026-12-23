// A reasoning model drafts its verdict before it answers. openai-eval and ollama-eval
// read the first SCORE_SUMMARY block of the whole reply, so a draft of 2.1 was saved to
// the report and the tracker in place of the answer's 4.4, and openai-tailor saved the
// reasoning inside the CV. Drives the four real scripts with a stubbed fetch.
// Run: node --test tests/reasoning-reply.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { splitReasoning } from '../lib/tracker-addition.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const summary = (score, legitimacy) => `---SCORE_SUMMARY---\nCOMPANY: Acme\nROLE: Backend Engineer\nSCORE: ${score}\nARCHETYPE: Platform\nLEGITIMACY: ${legitimacy}\n---END_SUMMARY---`;
const DRAFT = `Let me draft the end.\n${summary('2.1', 'Suspicious')}\nWait, the CV lists Go. That changes the score.`;
const ANSWER = `**Decision:** Apply\n\n## A) Role\nBackend role.\n\n${summary('4.4', 'High Confidence')}`;

const sse = (...events) => [...events.map((e) => JSON.stringify(e)), '[DONE]'].map((data) => `data: ${data}\n\n`).join('');
const delta = (fields) => ({ choices: [{ delta: fields }] });
const STOP = { choices: [{ delta: {}, finish_reason: 'stop' }] };
const ndjson = (content) => `${JSON.stringify({ message: { content }, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop' })}\n`;

/** Run one script against a canned reply, in a data root of its own. */
function run(script, reply, args) {
  const dir = mkdtempSync(join(tmpdir(), 'co-reasoning-'));
  const read = (sub, ext) => (existsSync(join(dir, sub))
    ? readdirSync(join(dir, sub)).filter((f) => f.endsWith(ext)).map((f) => readFileSync(join(dir, sub, f), 'utf8')) : []);
  try {
    for (const sub of ['config', 'modes']) mkdirSync(join(dir, sub));
    writeFileSync(join(dir, 'cv.md'), '# Test Candidate\n\nWrites Go services.\n');
    writeFileSync(join(dir, 'config', 'profile.yml'), 'candidate:\n  full_name: Test Candidate\n');
    writeFileSync(join(dir, 'modes', '_profile.md'), 'Backend roles.\n');
    writeFileSync(join(dir, 'jd.txt'), 'Acme needs a backend engineer. Salary $150,000 a year.');
    writeFileSync(join(dir, 'report.md'), '# Acme: Backend Engineer\n');
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `globalThis.fetch = async (url) => new Response(
      String(url).endsWith('/api/tags') ? '{"models":[]}' : ${JSON.stringify(reply)});\n`);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(CAREER_OPS_|OPENAI_|OLLAMA_|OPENROUTER_|DOTENV_|NODE_OPTIONS$|NODE_PATH$|HTTPS?_PROXY$|ALL_PROXY$)/i.test(key)));
    Object.assign(env, {
      CAREER_OPS_ROOT: dir, CAREER_OPS_BATCH_STATE: join(dir, 'batch-state.tsv'), DOTENV_CONFIG_QUIET: 'true',
      OLLAMA_NUM_CTX: '131072', OPENROUTER_API_KEY: 'test-key',
    });
    if (script === 'openrouter-runner.mjs') env.CAREER_OPS_MODEL = 'test/model';
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, script), ...args(dir)],
      { cwd: dir, encoding: 'utf8', timeout: 60000, env });
    return {
      status: result.status, out: result.stdout + result.stderr,
      reports: read('reports', '.md'), rows: read(join('batch', 'tracker-additions'), '.tsv'), html: read('output', '.html'),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
const evaluate = (engine, reply) => run(`${engine}-eval.mjs`, reply, (dir) => [
  '--url', engine === 'openai' ? 'http://localhost:1234/v1' : 'http://127.0.0.1:11434', '--model', 'test-model', '--file', join(dir, 'jd.txt')]);

test('splitReasoning() takes the reasoning out of the reply', () => {
  assert.deepEqual(splitReasoning('<think>\nHm.\n</think>\n\nAnswer\n'), { reasoning: 'Hm.', answer: 'Answer\n' });
  assert.deepEqual(splitReasoning('<think>a</think><think>b</think>Answer'), { reasoning: 'a\n\nb', answer: 'Answer' });
  // The chat template opened the tag in the prompt.
  assert.deepEqual(splitReasoning('Hm.\n</think>\n\nAnswer'), { reasoning: 'Hm.', answer: 'Answer' });
  // Never closed: there is no answer.
  assert.deepEqual(splitReasoning('<think>Hm.'), { reasoning: 'Hm.', answer: '' });
  // Not reasoning: no tag, a tag the answer quotes, no content at all.
  for (const text of [' Answer\n', 'Close it with `</think>`.', 'Use <think>x</think> here.']) {
    assert.deepEqual(splitReasoning(text), { reasoning: '', answer: text });
  }
  assert.deepEqual(splitReasoning(undefined), { reasoning: '', answer: '' });
});

for (const [name, engine, reply] of [
  ['openai-eval, reasoning in its own field', 'openai', sse(delta({ reasoning_content: DRAFT }), delta({ content: ANSWER }), STOP)],
  ['openai-eval, reasoning in the content', 'openai', sse(delta({ content: `<think>\n${DRAFT}\n</think>\n\n${ANSWER}` }), STOP)],
  ['ollama-eval, reasoning in the content', 'ollama', ndjson(`<think>\n${DRAFT}\n</think>\n\n${ANSWER}`)],
  ['ollama-eval, only the closing tag', 'ollama', ndjson(`${DRAFT}\n</think>\n\n${ANSWER}`)],
]) {
  test(`${name}: the answer's verdict is saved`, () => {
    const { status, out, reports, rows } = evaluate(engine, reply);
    assert.equal(status, 0, out);
    assert.match(reports[0], /^\*\*Score:\*\* 4\.4\/5$/m);
    assert.match(reports[0], /^\*\*Legitimacy:\*\* High Confidence$/m);
    // The decision follows the score, so the draft's 2.1 changed it too.
    assert.match(reports[0], /^\*\*Decision:\*\* Apply$/m);
    assert.match(rows[0], /\t4\.4\/5\t/);
    assert.doesNotMatch(reports[0], /That changes the score|SCORE_SUMMARY/);
    assert.match(out, /<think>\nLet me draft/, 'the reasoning is still shown on screen');
  });
}

test('a reply that is all reasoning is not saved as an evaluation', () => {
  for (const [engine, reply] of [['openai', sse(delta({ content: `<think>\n${DRAFT}` }), STOP)], ['ollama', ndjson(`<think>\n${DRAFT}`)]]) {
    const { status, out, reports, rows } = evaluate(engine, reply);
    assert.equal(status, 1, out);
    assert.match(out, /reasoning and no answer/);
    assert.deepEqual([reports, rows], [[], []], engine);
  }
});

test('openai-tailor saves the CV without the reasoning', () => {
  const html = '<!DOCTYPE html><html><body><h1>Test Candidate</h1></body></html>';
  const content = `<think>\nThe candidate has gaps in 2021. I will not mention them.\n</think>\n\n\`\`\`html\n${html}\n\`\`\``;
  const { status, out, html: saved } = run('openai-tailor.mjs', JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }), (dir) => [
    '--url', 'http://localhost:1234/v1', '--model', 'test-model', '--jd', join(dir, 'jd.txt'), '--report', join(dir, 'report.md')]);
  assert.equal(status, 0, out);
  assert.deepEqual(saved.map((text) => text.trim()), [html]);
});

test('openrouter-runner reads the score of the answer', () => {
  const blocks = ['Role', 'Match', 'Level', 'Comp', 'Plan', 'Interview', 'Legitimacy']
    .map((name, i) => `## ${'ABCDEFG'[i]}) ${name}\nThe posting and the CV both name Go services, so this part is covered.`).join('\n\n');
  const content = `<think>\nDraft score: 2.1/5.\n</think>\n\n**Score:** 4.4/5\n**Decision:** Apply\n**Legitimacy:** High Confidence\n\n${blocks}\n`;
  const { status, out, reports, rows } = run('openrouter-runner.mjs', JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }), () => [
    'eval', 'Acme is hiring a Backend Engineer to build and run its payments APIs in Go. '.repeat(4)]);
  assert.equal(status, 0, out);
  assert.match(rows[0], /\t4\.4\/5\t/);
  assert.doesNotMatch(reports[0], /Draft score/);
});
