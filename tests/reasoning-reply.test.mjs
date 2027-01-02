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
const ndjson = (content, thinking) => `${JSON.stringify({ message: { content, thinking }, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop' })}\n`;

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
  for (const [reasoning, gap] of [
    ['Hm.', '\n</think>\n\n'], ['Hm. Done', '</think>\n'], ['Hm. Done', '</think>'],
    // Reasoning may show the tags as well, or open a code block and never close it.
    ['I end with `</think>`, not <think>x</think>.', '</think>\n'], ['```\ndraft\n```\nOk', '</think>\n'], ['```\ndraft', '\n</think>\n\n'],
  ]) {
    assert.deepEqual(splitReasoning(`${reasoning}${gap}\`\`\`html\n<p>\n\`\`\``), { reasoning, answer: '```html\n<p>\n```' });
  }
  // The tag stands between two sentences, not in one.
  assert.deepEqual(splitReasoning(`${DRAFT} </think> ${ANSWER}`), { reasoning: DRAFT, answer: ANSWER });
  assert.deepEqual(splitReasoning('Done. </think> The role fits.'), { reasoning: 'Done.', answer: 'The role fits.' });
  assert.deepEqual(splitReasoning('<think>It`s `a`. Done.</think>`b` fits.'), { reasoning: 'It`s `a`. Done.', answer: '`b` fits.' });
  // Never closed: there is no answer.
  assert.deepEqual(splitReasoning('<think>Hm.'), { reasoning: 'Hm.', answer: '' });
  // Not reasoning: no tag, or tags the answer shows.
  for (const text of [
    ' Answer\n', 'Close it with `</think>`.', 'Use <think>x</think> here.',
    'Answer\n```xml\n<think>\nexample\n</think>\n```\nTail', 'Answer\n~~~\n</think>\n~~~\nTail',
    'Answer: `literal\nclose </think> here\n`\nTail', 'Close it with ``</think> ` ``.',
    'Answer\n\n<think>\nOr not.\n</think>', 'Some models end with </think> here.\nTail', 'It ends with </think>.\nTail',
    'The closing tag is: </think> here.\nTail',
  ]) {
    assert.deepEqual(splitReasoning(text), { reasoning: '', answer: text });
  }
  assert.deepEqual(splitReasoning('Close it with\n</think>\n', { promptOpened: false }).answer, 'Close it with\n</think>\n');
  // Not text: String() would make "[object Object]" or "false" of it.
  for (const content of [undefined, null, false, ['Answer'], [{ type: 'text', text: 'Answer' }]]) {
    assert.deepEqual(splitReasoning(content), { reasoning: '', answer: '' });
  }
});

test('splitReasoning() does not end the reasoning at a tag it quotes', () => {
  for (const quoted of ['I end with `</think>` here.', '```\n</think>\n```', 'I write <think>x</think> tags.',
    'I must emit "</think>" before the answer.', 'I must emit </think> first.\n```']) {
    const reasoning = `${quoted}\n${DRAFT}`;
    assert.deepEqual(splitReasoning(`<think>\n${reasoning}\n</think>\n\n${ANSWER}`), { reasoning, answer: ANSWER });
  }
  assert.deepEqual(splitReasoning('<think>I end with `</think>` here.'), { reasoning: 'I end with `</think>` here.', answer: '' });
  // Shown in a closed code block, with no real tag after it: still no answer.
  for (const fence of ['~~~', '```']) {
    const reasoning = `The template:\n${fence}xml\n</think>\n${fence}\n${DRAFT}`;
    assert.deepEqual(splitReasoning(`<think>\n${reasoning}`), { reasoning, answer: '' });
  }
  // The same in front of another fence that stays open, in a code span and in a pair.
  for (const shown of ['```xml\n</think>\n```\nThen:\n~~~', '~~~\n</think>\n~~~\nThen:\n```', '```xml\n</think>\n```\nThen:\n```html',
    'It is `literal </think> example`.', 'It is `a\nliteral </think> example`.', 'I write <think>x</think> tags.',
    // A backtick left open on another line does not undo the span, before it or after it.
    'I end with `</think>`.\nUse ` here.', 'Use ` here.\nI end with `</think>`.', 'It is `Tag: </think> Example`.\nUse ` here.',
    // Nor does it undo a span that wraps, on either side of it.
    'It is `a\nliteral </think> Example`.\nUse ` here.', 'Use ` here.\nIt is `a\nliteral </think> Example`.', 'It is `x` and `a\nliteral </think> Example`.\nUse ` here.',
    // With a line between its ends that has no backtick.
    'It is `a\nliteral </think> Example\nmore`.\nUse ` here.', 'Use ` here.\nIt is `a\nliteral </think> Example\nmore`.', 'Use ` here.\nIt is `a\nliteral </think> Example\nmore`.\nIt`s fine.',
    // A line indented by four spaces is no fence, so the span goes on across it.
    'It is `a\n    ~~~\nliteral </think> Example\nmore`.\nUse ` here.',
    'Example: ````Tag: </think> Example````.', 'Example: `````Tag: </think> Example`````.\nUse ` here.',
    // A sentence that mentions the tag, with and without quotes.
    'I must emit </think> before the answer.', 'I must emit "</think>" before the answer.', 'I must emit \u201c</think>\u201d first.',
    // One line break on: this fence can close the block that shows the tag.
    'The template:\n```\n</think>\n```\nThen:\n```\nx\n```']) {
    const reasoning = `${shown}\n${DRAFT}`;
    assert.deepEqual(splitReasoning(`<think>\n${reasoning}`), { reasoning, answer: '' }, shown);
  }
  // A fence or a backtick the reasoning never closes does not hide the real tag, with or
  // without the opening one. So a fence is taken to be unclosed when another opens after it.
  for (const [open, gap] of [['<think>', '\n</think>\n\n'], ['<think>', '</think>'], ['', '\n</think>\n\n']]) {
    for (const reasoning of ['```\ndraft', 'Use ` here.']) {
      const answer = '```html\n<p>`a`</p>\n```';
      assert.deepEqual(splitReasoning(`${open}${reasoning}${gap}${answer}`), { reasoning, answer });
    }
  }
  // Backticks left open on both sides do not hide a tag that stands between two sentences, nor do they
  // reach past a code block. A line of blanks ends a paragraph, whether the tag was opened or not.
  for (const start of ['Use ` here.\nDone.', 'Use ` here.\n```\nx\n```\nThat is it', 'Use ` here.\n~~~\nx\n~~~\nThat is it']) {
    const rest = 'Final answer.\nAnd ` there.\nOr ` here.';
    assert.deepEqual(splitReasoning(`<think>${start} </think> ${rest}`), { reasoning: start, answer: rest });
  }
  // The same with Windows line ends: at the end of a line, and in front of the answer's own block.
  for (const [reasoning, gap, rest] of [['Use ` here.\r\nDone', '</think>\r\n', 'Final answer.\r\nAnd ` there.\r\nOr ` here.'],
    ['```\r\ndraft', '\r\n</think>\r\n\r\n', '```\r\n<p>\r\n```']]) {
    assert.deepEqual(splitReasoning(`<think>${reasoning}${gap}${rest}`), { reasoning, answer: rest });
  }
  for (const blank of ['\n\n', '\n \n', '\n\t\n', '\r\n\r\n']) {
    for (const open of ['<think>', '']) {
      const reply = `${open}Unclosed \` here.${blank}${DRAFT} </think>Example: \`\`literal \` marker\`\`.\n\n${ANSWER}`;
      assert.equal(splitReasoning(reply).answer, `Example: \`\`literal \` marker\`\`.\n\n${ANSWER}`, JSON.stringify([open, blank]));
    }
  }
  // The answer's fence may have no language either, and the template may have opened the tag as well.
  const answer = '```\n<p>\n```';
  assert.deepEqual(splitReasoning(`<think>\n\`\`\`\ndraft\n</think>\n\n${answer}`), { reasoning: '```\ndraft', answer });
  assert.equal(splitReasoning('<think>\n<think>\nHm.\n</think>\nAnswer').answer, 'Answer');
});

for (const [name, engine, reply] of [
  ['openai-eval, reasoning in its own field', 'openai', sse(delta({ reasoning_content: DRAFT }), delta({ content: ANSWER }), STOP)],
  ['openai-eval, reasoning in the content', 'openai', sse(delta({ content: `<think>\n${DRAFT}\n</think>\n\n${ANSWER}` }), STOP)],
  ['openai-eval, a closing tag in the answer', 'openai', sse(delta({ reasoning_content: DRAFT }), delta({ content: `${ANSWER}\n\nSome models end with </think> here.` }), STOP)],
  ['ollama-eval, reasoning in the content', 'ollama', ndjson(`<think>\n${DRAFT}\n</think>\n\n${ANSWER}`)],
  ['ollama-eval, only the closing tag', 'ollama', ndjson(`${DRAFT}\n</think>\n\n${ANSWER}`)],
  ['ollama-eval, reasoning in its own field, a closing tag on a line of the answer', 'ollama', ndjson(`${ANSWER}\n</think>`, DRAFT)],
  ['ollama-eval, a closing tag in the answer', 'ollama', ndjson(`<think>\n${DRAFT}\n</think>\n\n${ANSWER}\n\nSome models end with </think> here.`)],
  ['openai-eval, reasoning in the field OpenRouter uses, a closing tag on a line of the answer', 'openai',
    sse(delta({ reasoning: DRAFT }), delta({ content: `${ANSWER}\n</think>` }), STOP)],
  ['openai-eval, only the closing tag, at the end of a line', 'openai', sse(delta({ content: `${DRAFT}</think>\n${ANSWER}` }), STOP)],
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

const HTML = '<!DOCTYPE html><html><body><h1>Test Candidate</h1></body></html>';
const REPORT = `**Score:** 4.4/5\n**Decision:** Apply\n**Legitimacy:** High Confidence\n\n${['Role', 'Match', 'Level', 'Comp', 'Plan', 'Interview', 'Legitimacy']
  .map((name, i) => `## ${'ABCDEFG'[i]}) ${name}\nThe posting and the CV both name Go services, so this part is covered.`).join('\n\n')}\n\n${summary('4.4', 'High Confidence')}\n`;
const whole = (content, fields) => JSON.stringify({ choices: [{ message: { content, ...fields }, finish_reason: 'stop' }] });
const tailor = (content, fields) => run('openai-tailor.mjs', whole(content, fields), (dir) => [
  '--url', 'http://localhost:1234/v1', '--model', 'test-model', '--jd', join(dir, 'jd.txt'), '--report', join(dir, 'report.md')]);
const openrouter = (content, fields) => run('openrouter-runner.mjs', whole(content, fields), () => [
  'eval', 'Acme is hiring a Backend Engineer to build and run its payments APIs in Go. '.repeat(4)]);

test('openai-tailor saves the CV without the reasoning', () => {
  const { status, out, html } = tailor(`<think>\nThe candidate has gaps in 2021. I will not mention them.\n</think>\n\n\`\`\`html\n${HTML}\n\`\`\``);
  assert.equal(status, 0, out);
  assert.deepEqual(html.map((text) => text.trim()), [HTML]);
});

test('openrouter-runner reads the score of the answer', () => {
  const { status, out, reports, rows } = openrouter(`<think>\n${DRAFT}\n</think>\n\n${REPORT}`);
  assert.equal(status, 0, out);
  assert.match(rows[0], /\t4\.4\/5\t/);
  assert.doesNotMatch(reports[0], /Let me draft/);
});

test('with the reasoning in its own field, a closing tag in the content is part of the answer', () => {
  const page = HTML.replace('<h1>', '<!-- Written after\n</think>\n--><h1>');
  for (const field of ['reasoning', 'reasoning_content']) {
    const cv = tailor(page, { [field]: DRAFT });
    assert.equal(cv.status, 0, cv.out);
    assert.deepEqual(cv.html.map((text) => text.trim()), [page], field);
    const { status, out, reports, rows } = openrouter(`${REPORT}\n</think>`, { [field]: DRAFT });
    assert.equal(status, 0, out);
    assert.match(rows[0], /\t4\.4\/5\t/);
    assert.match(reports[0], /## A\) Role/, field);
  }
  // A blank field does not hide the other one.
  const both = tailor(page, { reasoning_content: ' \n', reasoning: DRAFT });
  assert.deepEqual(both.html.map((text) => text.trim()), [page], both.out);
  // An empty field says nothing about where the reasoning is.
  assert.deepEqual(tailor(`The CV has gaps.\n</think>\n${HTML}`, { reasoning: '' }).html.map((text) => text.trim()), [HTML]);
});

test('content that is not text is an empty reply, and nothing is saved', () => {
  const cv = tailor([{ type: 'text', text: HTML }]);
  assert.equal(cv.status, 1, cv.out);
  assert.deepEqual(cv.html, []);
  // An array of one string reads as a full report once it is made text.
  const evaluation = openrouter([REPORT]);
  assert.match(evaluation.out, /Empty response/);
  assert.deepEqual([evaluation.reports, evaluation.rows], [[], []]);
});
