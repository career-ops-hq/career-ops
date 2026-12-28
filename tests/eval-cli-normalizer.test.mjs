// tests/eval-cli-normalizer.test.mjs — the evaluators that call a model API
// directly correct the reply before the user sees it.
//
// normalizeEvaluationText() makes the written decision follow the score band
// (tests/eval-evidence.test.mjs has its rules). A CLI that skips the call prints
// "Apply" over a 2.4. Each CLI runs for real here, with fetch() answering for
// the model in that API's own format.
//
// Run:  node --test tests/eval-cli-normalizer.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// gemini-eval refuses a reply without all seven blocks.
const BLOCKS = [...'ABCDEFG'].map((block) => `## ${block}) Block ${block}\n\nNotes.\n`).join('\n');
const REPLY = `${BLOCKS}
## Machine Summary

\`\`\`yaml
score: 2.4
final_decision: "Apply"
hard_stops: []
\`\`\`

**Decision:** Apply

---SCORE_SUMMARY---
COMPANY: Example Co
ROLE: Program Manager
SCORE: 2.4
ARCHETYPE: Program Manager
LEGITIMACY: High Confidence
---END_SUMMARY---
`;

const FETCH_STUB = `
const TEXT = ${JSON.stringify(REPLY)};
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.includes('generateContent')) {
    return Response.json({ candidates: [{ content: { role: 'model', parts: [{ text: TEXT }] }, finishReason: 'STOP' }] });
  }
  if (url.endsWith('/api/tags')) return Response.json({ models: [] });
  if (url.endsWith('/api/chat')) return new Response(JSON.stringify({ message: { content: TEXT }, done: true }) + '\\n');
  if (!url.endsWith('/chat/completions')) throw new Error('unexpected request: ' + url);
  const event = { choices: [{ index: 0, delta: { content: TEXT }, finish_reason: 'stop' }] };
  return new Response('data: ' + JSON.stringify(event) + '\\n\\ndata: [DONE]\\n\\n', { headers: { 'content-type': 'text/event-stream' } });
};`;

for (const [script, args, env] of [
  ['gemini-eval.mjs', [], { GEMINI_API_KEY: 'test-key' }],
  ['ollama-eval.mjs', ['--url=http://127.0.0.1:11434'], { OLLAMA_NUM_CTX: '1000000' }],
  ['openai-eval.mjs', ['--url=http://127.0.0.1:1234/v1', '--model=test/model'], {}],
]) {
  test(`${script} prints Skip for a 2.4 the model called Apply`, (t) => {
    const root = mkdtempSync(join(tmpdir(), 'co-eval-normalizer-'));
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
    mkdirSync(join(root, 'config'));
    writeFileSync(join(root, 'config', 'profile.yml'), 'language:\n  output: en\n');
    writeFileSync(join(root, 'cv.md'), '# Test Candidate\n');
    const inherited = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => !/^(CAREER_OPS_|OPENAI_|OLLAMA_|GEMINI_)/i.test(key)));
    const r = spawnSync(process.execPath, [
      '--import', `data:text/javascript,${encodeURIComponent(FETCH_STUB)}`,
      join(ROOT, script), ...args, '--no-save', 'Example Co is hiring a program manager. Remote.',
    ], { cwd: root, env: { ...inherited, CAREER_OPS_ROOT: root, ...env }, encoding: 'utf-8', timeout: 90_000 });
    assert.equal(r.status, 0, describeSpawn(r));
    assert.match(r.stdout, /final_decision: "Skip"/);
    assert.match(r.stdout, /\*\*Decision:\*\* Skip/);
  });
}
