// eval-golden grades the verdict of the model's answer, read by the parser the evaluators use.
//
// It had a parser of its own that took the first SCORE_SUMMARY block of openai-eval's output.
// A reasoning model's thinking is printed first and often drafts one, so a model with a wrong
// answer passed on a right draft. Bold keys, which the evaluators accept, failed a right answer.
// Run: node --test tests/eval-golden-summary.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { ROOT, NODE } from './helpers.mjs';

const LABEL = { archetype: 'Agentic / Automation', score: 4.4 };
const block = (score, archetype, line = (key, value) => `${key}: ${value}`) => ['---SCORE_SUMMARY---',
  line('COMPANY', 'Acme'), line('ROLE', 'Engineer'), line('SCORE', score), line('ARCHETYPE', archetype),
  line('LEGITIMACY', 'High Confidence'), '---END_SUMMARY---'].join('\n');
const RIGHT = block('4.4', LABEL.archetype);
const WRONG = block('2.1', 'AI Platform / LLMOps');

/** The same block, with reasoning right behind its opening line. */
const openedWith = (reasoning, summary) => summary.replace('---SCORE_SUMMARY---', `---SCORE_SUMMARY---\n<think>\n${reasoning}\n</think>`);

/** Grade one case per reply, with openai-eval.mjs run for real against a stubbed endpoint. */
function grade(replies) {
  const dir = mkdtempSync(join(tmpdir(), 'co-golden-'));
  try {
    for (const sub of ['config', 'modes', 'golden']) mkdirSync(join(dir, sub));
    writeFileSync(join(dir, 'cv.md'), '# Test Candidate\n\nBuilds agents.\n');
    writeFileSync(join(dir, 'config', 'profile.yml'), 'candidate:\n  full_name: Test Candidate\n');
    writeFileSync(join(dir, 'modes', '_profile.md'), 'Agent roles.\n');
    const streams = replies.map(([, content, reasoning], i) => {
      const jd = `Posting number ${i}. ${'Acme needs an engineer to build agents. '.repeat(4)}`;
      writeFileSync(join(dir, 'golden', `case-${i}.json`), JSON.stringify({ id: `case-${i}`, jd, label: LABEL }));
      const events = [{ delta: { content } }, { delta: {}, finish_reason: 'stop' }];
      if (reasoning) events.unshift({ delta: { reasoning_content: reasoning } });
      return `${events.map((choice) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`).join('')}data: [DONE]\n\n`;
    });
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `const streams = ${JSON.stringify(streams)};
      globalThis.fetch = async (_url, init) => new Response(streams[/Posting number (\\d+)/.exec(init.body)[1]]);\n`);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(CAREER_OPS_|OPENAI_|DOTENV_|NODE_OPTIONS$|NODE_PATH$|HTTPS?_PROXY$|ALL_PROXY$)/i.test(key)));
    Object.assign(env, {
      CAREER_OPS_ROOT: dir, OPENAI_API_KEY: 'test-key', OPENAI_BASE_URL: 'http://localhost:1234/v1',
      DOTENV_CONFIG_QUIET: 'true', NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
    });
    const run = spawnSync(NODE, [join(ROOT, 'eval-golden.mjs'), '--live', '--model', 'test-model', '--golden', join(dir, 'golden')],
      { cwd: dir, encoding: 'utf8', timeout: 60000, env });
    return { status: run.status, out: run.stdout + run.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('a right answer agrees with the label, however its block is marked up', () => {
  const replies = [
    ['plain', RIGHT],
    ['bold keys', block('4.4/5', LABEL.archetype, (key, value) => `**${key}:** ${value}`)],
    ['bulleted bold keys', block('4.4', LABEL.archetype, (key, value) => `- **${key}**: ${value}`)],
    ['bold values', block('4.4', LABEL.archetype, (key, value) => `${key}: **${value}**`)],
    ['a wrong draft in the reasoning field', RIGHT, `Draft:\n${WRONG}\nNo, it builds agents.`],
    ['a wrong draft in <think> tags', `<think>\n${WRONG}\nNo.\n</think>\n\n${RIGHT}`],
    ['a closing tag the answer mentions', `${RIGHT}\n\nSome models end with </think> here.`, `Draft:\n${WRONG}`],
    ['the same, without reasoning', `${RIGHT}\n\nSome models end with </think> here.`],
    ['more reasoning after the answer, with a tag in it', `<think>\nHm.\n</think>\n\n${RIGHT}\n\n<think>\nI end with </think>.\n${WRONG}\n</think>`],
    ['a tag shown in a code block after the answer', `<think>${WRONG} No.</think>\n\n${RIGHT}\n\nThe template:\n\`\`\`xml\n</think>\n\`\`\``],
    ['the same, with a longer closing fence', `<think>${WRONG} No.</think>\n\n${RIGHT}\n\n\`\`\`xml\n</think>\n\`\`\`\`\``],
    ['the same, with tildes', `<think>${WRONG} No.</think>\n\n${RIGHT}\n\n~~~\n</think>\n~~~~`],
    ['the same, behind a line of both marks', `<think>${WRONG} No.</think>\n\n${RIGHT}\n\n\`\`\`\n\`\`\`~\n</think>\n\`\`\``],
    ['the same, with a tag on both sides of that line', `<think>${WRONG} No.</think>\n\n${RIGHT}\n\n\`\`\`\n</think>\n\`\`\`~\n</think>\n\`\`\``],
    ['the same, in a block of tildes', `<think>${WRONG} No.</think>\n\n${RIGHT}\n\n~~~\n</think>\n~~~\`\n</think>\n~~~`],
    ['a draft in a fence left open, and a fenced example before the block', `<think>\n${WRONG}\n\`\`\`\nNotes\n</think>\n\n\`\`\`yaml\na: 1\n\`\`\`\n${RIGHT}`],
    ['a draft, and lines of both marks around the tag that ends the reasoning', `${WRONG}\n\`\`\`~\n</think>\n\`\`\`~\n\`\`\`\n${RIGHT}`],
    ['a pair of tags in a line of the answer', `${RIGHT}\n\nThe tags are <think>x</think> here.`],
    ['mentions of both tags around the block', `I use <think> tags.\n${RIGHT}\n\nSome models end with </think> here.`],
    ['the same, with the start of a block named behind them', `I use <think> tags.\n${RIGHT}\n\nSome models end with </think> here.\nThe block starts with ---SCORE_SUMMARY---`],
    ['the same, with that sentence between two more tags', `I use <think> tags.\n${RIGHT}\n\nSome models end with </think> here.\nOr <think> and\n---SCORE_SUMMARY---\nand </think> in one text.`],
    ['the same, with reasoning that never ends behind it', `I use <think> tags.\n${RIGHT}\nSome models end with </think> here.\nPlan: <think>draft\n${WRONG}`],
    ['reasoning opened in the prompt that drafts a block and mentions a tag', `${WRONG}\nI use <think> tags.\n</think>\n\n${RIGHT}`],
    ['a wrong draft between tags in the middle of a line', `Plan: <think>draft\n${WRONG}\ndraft </think> the answer\n\n${RIGHT}`],
    ['the same, all in one line', `Plan: <think>draft ${WRONG.replaceAll('\n', ' ')} draft </think> the answer\n\n${RIGHT}`],
    ['the same, with a blank behind the tag', `Plan: <think> draft\n${WRONG}\ndraft </think> the answer\n\n${RIGHT}`],
    ['a wrong draft between such tags after the answer', `${RIGHT}\n\nPlan: <think>draft\n${WRONG}\ndraft </think> the original verdict stands.`],
    ['an opening tag after the answer', `${RIGHT}\n\nWrite <think>`],
    ['an opening tag in brackets', `I left the tags (<think>) out.\n${RIGHT}`],
    ['a wrong draft in the block', openedWith('SCORE: 2.1\nARCHETYPE: AI Platform / LLMOps', RIGHT)],
    ['a closing tag after a colon', `${RIGHT}\n\nThe closing tag is: </think> here.`],
    ['more reasoning after the answer', `${RIGHT}\n\n<think>\nOr is it:\n${WRONG}\n</think>`],
  ];
  const { status, out } = grade(replies);
  replies.forEach(([name], i) => assert.match(out, new RegExp(`✅ case-${i}: .*score 4\\.4 vs 4\\.4`), `${name}\n${out}`));
  assert.equal(status, 0, out);
});

test('a draft in the reasoning is not the verdict', () => {
  const { status, out } = grade([
    ['the answer changed its mind', WRONG, `Draft:\n${RIGHT}\nNo, it is a platform role.`],
    ['the same, in <think> tags', `<think>\n${RIGHT}\nNo.\n</think>\n\n${WRONG}`],
    ['no block in the answer', 'The role is a good match.', `Draft:\n${RIGHT}`],
    ['reasoning that never ends', `<think>\n${RIGHT}`],
    ['the same, opened in the middle of a line', `Plan: <think>draft\n${RIGHT}`],
    ['the same, with a closing tag', `Plan: <think> draft\n${RIGHT}\n</think>\nThe role is a good match.`],
    ['a tag quoted in the reasoning', 'The role is a good match.', `I end with \`</think>\`.\n${RIGHT}`],
    ['the same tag without quotes', 'The role is a good match.', `I end with </think>.\n${RIGHT}`],
    ['a right draft in the block', openedWith(`SCORE: 4.4\nARCHETYPE: ${LABEL.archetype}`, WRONG)],
    ['reasoning opened in the prompt', `${RIGHT}\n</think>\n\nThe role is a good match.`],
    ['the same, with a tag named in the reasoning', `${RIGHT}\nI use <think> tags.\n</think>\nThe role is a good match.`],
    ['the same, with that tag in brackets', `${RIGHT}\nI left the tags (<think>) out.\n</think>\nThe role is a good match.`],
    // The draft's fence is never closed, so the answer's opening fence seems to close it.
    ['the same, with the draft in a fence left open', `\`\`\`\n${RIGHT}\n</think>\n\n\`\`\`\n${WRONG}\n\`\`\``],
    ['the same, with its closing tag between two sentences', `${RIGHT}\nDone. </think> The role is a good match.`],
  ]);
  assert.doesNotMatch(out, /✅ case-|\(match\)/, out);
  assert.match(out, /archetype agreement : 0%/, out);
  assert.equal(status, 1, out);
});

test('the failed checks of a recorded case are read from its block', () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-golden-'));
  try {
    for (const sub of ['golden', 'fixtures']) mkdirSync(join(dir, sub));
    writeFileSync(join(dir, 'golden', 'case-0.json'), JSON.stringify({ id: 'case-0', jd: 'Acme needs an engineer.', label: LABEL }));
    const replay = (fixture) => {
      writeFileSync(join(dir, 'fixtures', 'case-0__test-model.txt'), fixture);
      const run = spawnSync(NODE, [join(ROOT, 'eval-golden.mjs'), '--replay', '--model', 'test-model', '--golden', join(dir, 'golden')],
        { cwd: dir, encoding: 'utf8', timeout: 60000 });
      return { status: run.status, out: run.stdout + run.stderr };
    };
    const recorded = (value) => RIGHT.replace('---END_SUMMARY---', `EXPECT_FAILURES: ${value}\n---END_SUMMARY---`);
    const failed = replay(`EXPECT_FAILURES: none\n\n${recorded('no archived posting')}`);
    assert.equal(failed.status, 1, failed.out);
    assert.match(failed.out, /1 case\(s\) failed/);
    for (const line of ['  EXPECT_FAILURES: no pay', '- EXPECT_FAILURES: no pay', '**EXPECT_FAILURES:** no pay', '* **EXPECT_FAILURES**: **no pay**',
      'EXPECT_FAILURES:\n  no pay', 'EXPECT_FAILURES:\n- no pay', 'EXPECT_FAILURES:\nPAY: missing', 'expect_failures: no pay', 'EXPECT_FAILURES: `</think>`', 'EXPECT_FAILURES: `<think>` in the report']) {
      assert.match(replay(RIGHT.replace('---END_SUMMARY---', `${line}\n---END_SUMMARY---`)).out, /1 case\(s\) failed/, line);
    }
    const passed = replay(`EXPECT_FAILURES: no archived posting\n\n${recorded('none')}`);
    assert.equal(passed.status, 0, passed.out);
    // Reasoning inside the block is left out, also when it quotes a tag. The quoted value stays.
    const reasoned = (value) => replay(openedWith('SCORE: 2.1\nI end with `</think>`.\nEXPECT_FAILURES: no pay', RIGHT)
      .replace('---END_SUMMARY---', `EXPECT_FAILURES: ${value}\n---END_SUMMARY---`));
    assert.match(reasoned('none').out, /✅ case-0: .*score 4\.4 vs 4\.4/);
    assert.match(reasoned('`</think>`').out, /expect FAILED: `<\/think>`/);
    // Reasoning behind the answer that opens in the middle of a line and ends on a line of its own.
    for (const reply of [`${RIGHT}\nPlan: <think> thought\n</think>\nThe original verdict stands.`,
      `I use <think> tags.\n${RIGHT}\nSome models end with </think> here.\nPlan: <think>draft\n${WRONG}\n</think>\nIt stands.`,
      `I left the tags (<think>) out.\n${RIGHT}\nPlan: <think> thought\n${WRONG}\n</think>\nIt stands.`]) {
      assert.match(replay(reply).out, /✅ case-0: .*score 4\.4 vs 4\.4/, reply);
    }
    // A tag named inside the answer's block does not hide it from the drafts in front.
    const naming = RIGHT.replace('ROLE: Engineer', 'ROLE: Engineer, some models end with </think> here');
    for (const reply of [naming, `${WRONG}\nPlan: <think> thought\n</think>\n${naming}`, `${WRONG}\nI use <think> tags.\n</think>\n${naming}\nIt starts with ---SCORE_SUMMARY---`]) {
      assert.match(replay(reply).out, /✅ case-0: .*score 4\.4 vs 4\.4/, reply);
    }
    // An empty value does not take the next line for one.
    for (const next of ['', 'ROLE: Engineer\n', '**ROLE:** Engineer\n', 'role: Engineer\n']) {
      const empty = replay(RIGHT.replace('---END_SUMMARY---', `EXPECT_FAILURES:\n${next}---END_SUMMARY---`));
      assert.equal(empty.status, 0, empty.out);
    }
    // The end marker is no part of the value it stands behind.
    const oneLine = replay(RIGHT.replace('---END_SUMMARY---', 'EXPECT_FAILURES: none ---END_SUMMARY---'));
    assert.equal(oneLine.status, 0, oneLine.out);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
