import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { estimateCost } from '../utils/token-tracker.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const openai = 'https://api.openai.com/v1';
const gateway = 'https://api.openai.com.example.test/v1';

test('estimates Luna usage at the standard OpenAI rate', () => {
  const usage = { prompt_tokens: 1000, cached_tokens: 500, completion_tokens: 500 };
  const cost = estimateCost('gpt-6-luna', usage, 'openai');
  assert.notEqual(cost, null);
  assert.equal(cost.toFixed(6), '0.000305');
});

for (const [command, gatewayModel, temperature] of [
  ['eval', 'gpt-4o-mini', 0.4],
  ['tailor', 'gpt-4o', 0.2],
]) {
  test(`openai-${command} model selection and sampling`, async (t) => {
    const work = mkdtempSync(join(tmpdir(), 'career-ops-openai-model-'));
    t.after(() => rmSync(work, { recursive: true, force: true }));
    const jd = 'Platform Engineer at Acme. Build and run the payments API.';
    const hook = join(work, 'fetch.mjs');
    const capture = join(work, 'capture.json');
    mkdirSync(join(work, 'config'));
    writeFileSync(join(work, 'cv.md'), '# Test Candidate\n\n## Experience\n');
    writeFileSync(join(work, 'config', 'profile.yml'), 'candidate:\n  full_name: Test Candidate\n');
    writeFileSync(join(work, 'jd.txt'), jd);
    writeFileSync(join(work, 'report.md'), '# Acme: Platform Engineer\n');
    writeFileSync(hook, `
      import { writeFileSync } from 'node:fs';
      globalThis.fetch = async (url, init) => {
        const body = JSON.parse(init.body);
        writeFileSync(process.env.REQUEST_CAPTURE, JSON.stringify({ url, body }));
        if (body.stream) {
          const event = { choices: [{ delta: { content: 'Fixture evaluation.' }, finish_reason: 'stop' }] };
          return new Response('data: ' + JSON.stringify(event) + '\\n\\ndata: [DONE]\\n\\n');
        }
        const content = '<!DOCTYPE html><html><body><h1>Test Candidate</h1></body></html>';
        return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
      };
    `);

    const args = command === 'eval'
      ? ['--no-save', jd]
      : ['--jd', join(work, 'jd.txt'), '--report', join(work, 'report.md')];
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OPENAI_|CAREER_OPS_|NODE_OPTIONS$)/i.test(key)));
    Object.assign(env, { CAREER_OPS_ROOT: work, OPENAI_API_KEY: 'fixture-key', REQUEST_CAPTURE: capture });

    for (const { name, base, settings, flags, model, effort } of [
      { name: 'direct default', base: openai, model: 'gpt-6-luna', effort: 'none' },
      { name: 'explicit Luna on OpenAI', base: openai, settings: { OPENAI_MODEL: 'gpt-6-luna' }, model: 'gpt-6-luna', effort: 'none' },
      { name: 'CLI model overrides environment', base: openai, settings: { OPENAI_MODEL: 'gpt-6-luna' }, flags: ['--model', 'custom-model'], model: 'custom-model' },
      { name: 'gateway default', base: gateway, model: gatewayModel },
      { name: 'explicit Luna on a gateway', base: gateway, flags: ['--model', 'gpt-6-luna'], model: 'gpt-6-luna' },
    ]) {
      await t.test(name, () => {
        rmSync(capture, { force: true });
        const result = spawnSync(process.execPath, [
          '--import', pathToFileURL(hook).href, join(root, `openai-${command}.mjs`),
          ...(base === openai ? [] : ['--url', base]), ...(flags ?? []), ...args,
        ], { cwd: work, env: { ...env, ...settings }, encoding: 'utf8', timeout: 15000 });
        assert.ifError(result.error);
        assert.equal(result.status, 0, result.stderr);
        const { url, body } = JSON.parse(readFileSync(capture, 'utf8'));
        assert.equal(url, `${base}/chat/completions`);
        assert.equal(body.model, model);
        assert.equal(body.temperature, temperature);
        if (effort) assert.equal(body.reasoning_effort, effort);
        else assert.equal(Object.hasOwn(body, 'reasoning_effort'), false);
        assert.equal(body[base === openai ? 'max_completion_tokens' : 'max_tokens'], 32768);
      });
    }
  });
}
