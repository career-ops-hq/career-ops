/**
 * tests/openrouter-apply-score-gate.test.mjs
 *
 * One evaluation has one score. cmdEvaluate takes the tracker score from the
 * reply's SCORE_SUMMARY, and cmdApply asks for low-fit confirmation from the
 * first Score line in the saved report. When a reply carries two different
 * scores, both must use the SCORE_SUMMARY one (#9764).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MODEL = 'google/model-a:free';
const LOW_FIT_WARNING = /below the 4\.0\/5 threshold/;

const evaluation = ({ leading, summary }) => `**Score:** ${leading}
**Decision:** Apply
**Legitimacy:** High Confidence

## Machine Summary
\`\`\`yaml
company: "Acme"
role: "Senior Backend Engineer"
final_decision: "Apply"
\`\`\`

## A) Role Summary
Backend platform role focusing on distributed systems in Go and Node.js.

## B) Match with CV
| Requirement | Importance | Match | JD signal | Evidence / gap |
|---|---|---|---|---|
| Node.js | critical (stated) | Strong | "Expert Node.js" | cv.md: 5 years experience |

## C) Level and Strategy
Targeted at senior level with solid engineering ownership.

## D) Comp and Demand
The posting does not state pay.

## E) Customization Plan
Emphasize backend scale, microservices, and high-throughput queue architectures.

## F) Interview Plan
Prepare STAR stories for distributed systems troubleshooting and latency reduction.

## G) Posting Legitimacy
Verified direct company board with transparent company information. High Confidence.

---SCORE_SUMMARY---
COMPANY: Acme
ROLE: Senior Backend Engineer
SCORE: ${summary}
ARCHETYPE: Platform
LEGITIMACY: High Confidence
---END_SUMMARY---
`;

const JD = [
  '# Senior Backend Engineer at Acme',
  'We are seeking an experienced Senior Backend Engineer to design, build, and scale our core infrastructure services.',
  'Key Responsibilities:',
  '- Architect high-throughput distributed backend services using Node.js, Go, and PostgreSQL.',
  '- Implement observability, structured logging, tracing, and automated test coverage.',
  'Requirements:',
  '- 5+ years of production experience in backend development and distributed cloud architectures.',
  '',
].join('\n');

const isRunnerEnv = (n) => n.startsWith('CAREER_OPS_') || n === 'OPENROUTER_API_KEY';

/** Evaluate a reply with these two scores, then apply to the saved report, answering "no" to any prompt. */
async function evaluateThenApply(name, scores) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-or-score-gate-'));
  const inherited = Object.fromEntries(Object.keys(process.env).filter(isRunnerEnv).map((n) => [n, process.env[n]]));
  const realFetch = globalThis.fetch;
  const realLog = console.log;
  const realStdin = Object.getOwnPropertyDescriptor(process, 'stdin');
  const printed = [];
  let reply = evaluation(scores);
  try {
    for (const dir of ['config', 'reports', join('batch', 'tracker-additions')]) {
      mkdirSync(join(dataRoot, dir), { recursive: true });
    }
    writeFileSync(join(dataRoot, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jane Doe"\n');
    for (const n of Object.keys(inherited)) delete process.env[n];
    process.env.CAREER_OPS_ROOT = dataRoot;
    process.env.CAREER_OPS_BATCH_STATE = join(dataRoot, 'batch-state.tsv');
    process.env.OPENROUTER_API_KEY = 'test-key';
    process.env.CAREER_OPS_MODEL = MODEL;
    globalThis.fetch = async (url) => (String(url).endsWith('/models')
      ? { ok: true, status: 200, json: async () => ({ data: [{ id: MODEL, pricing: { prompt: '0', completion: '0' } }] }) }
      : { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: reply }, finish_reason: 'stop' }], usage: {} }) });
    const runner = await import(`${pathToFileURL(join(ROOT, 'openrouter-runner.mjs')).href}?score-gate-${name}`);
    const ctx = runner.loadContext();

    const evaluated = await runner.cmdEvaluate(JD, ctx);
    assert.equal(evaluated?.success, true, `evaluation was not saved: ${evaluated?.reason}`);
    const additions = join(dataRoot, 'batch', 'tracker-additions');
    const [labels, row] = readFileSync(join(additions, readdirSync(additions)[0]), 'utf8').split('\n').map((l) => l.split('\t'));

    const stdin = new PassThrough();
    stdin.end('no\n');
    Object.defineProperty(process, 'stdin', { value: stdin, configurable: true });
    reply = 'DRAFTED ANSWERS';
    console.log = (...args) => { printed.push(args.join(' ')); };
    await runner.cmdApply('1', ctx);
    return { trackerScore: row[labels.indexOf('score')], applyOutput: printed.join('\n') };
  } finally {
    console.log = realLog;
    Object.defineProperty(process, 'stdin', realStdin);
    globalThis.fetch = realFetch;
    for (const n of Object.keys(process.env).filter(isRunnerEnv)) delete process.env[n];
    Object.assign(process.env, inherited);
    rmSync(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('a low SCORE_SUMMARY score asks for confirmation although the reply opens with a high one', async () => {
  const { trackerScore, applyOutput } = await evaluateThenApply('low', { leading: '4.3/5', summary: '3.2/5' });
  assert.equal(trackerScore, '3.2/5');
  assert.match(applyOutput, /This report scored 3\.2\/5/);
  assert.match(applyOutput, LOW_FIT_WARNING);
  assert.equal(applyOutput.includes('DRAFTED ANSWERS'), false, 'answers were drafted after "no"');
});

test('a high SCORE_SUMMARY score drafts answers although the reply opens with a low one', async () => {
  const { trackerScore, applyOutput } = await evaluateThenApply('high', { leading: '3.2/5', summary: '4.3/5' });
  assert.equal(trackerScore, '4.3/5');
  assert.doesNotMatch(applyOutput, LOW_FIT_WARNING);
  assert.match(applyOutput, /DRAFTED ANSWERS/);
});
