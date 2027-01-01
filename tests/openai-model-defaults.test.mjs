import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { estimateCost, formatBreakdown, TokenAccumulator } from '../utils/token-tracker.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const openai = 'https://api.openai.com/v1';
const gateway = 'https://api.openai.com.example.test/v1';

test('estimates Luna usage at the standard OpenAI rate', () => {
  const usage = { prompt_tokens: 1000, cached_tokens: 500, completion_tokens: 500 };
  const cost = estimateCost('gpt-6-luna', usage, 'openai');
  assert.notEqual(cost, null);
  assert.equal(cost.toFixed(6), '0.000305');
});

test('applies Luna’s higher rate to the whole request above 272,000 input tokens', () => {
  const cost = (prompt_tokens) => estimateCost('gpt-6-luna', { prompt_tokens, completion_tokens: 1000 }, 'openai');
  assert.equal(cost(272_000).toFixed(7), '0.0277000');
  assert.equal(cost(272_001).toFixed(7), '0.0551502');
  assert.equal(cost(300_000).toFixed(5), '0.06075');
});

test('prices short and long Luna requests separately within one step', () => {
  const tracker = new TokenAccumulator();
  tracker.record('evaluation', { prompt_tokens: 100_000, cached_tokens: 10_000, completion_tokens: 2_000, total_tokens: 102_000 });
  tracker.record('evaluation', { prompt_tokens: 300_000, cached_tokens: 50_000, completion_tokens: 2_000, total_tokens: 302_000 });
  assert.match(formatBreakdown(tracker, 'gpt-6-luna', 'openai'), /404\.0k tokens \(\$0\.0626\)/);
});

test('leaves the Luna estimate unavailable when rounded worker totals obscure the threshold', () => {
  const cost = (prompt_tokens) => estimateCost('gpt-6-luna', { prompt_tokens, completion_tokens: 1000 }, 'openai', { roundedTotal: true });
  assert.equal(cost(271_900).toFixed(5), '0.02769');
  assert.equal(cost(272_000), null);
  assert.equal(cost(300_000), null);
});

test('batch totals show an unavailable cost if a worker’s rate is unknown', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'career-ops-luna-batch-'));
  t.after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10 }));
  cpSync(join(ROOT, 'lib'), join(work, 'lib'), { recursive: true });
  for (const file of ['batch/aggregate-tokens.mjs', 'utils/token-tracker.mjs']) {
    const target = join(work, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(ROOT, file), target);
  }
  mkdirSync(join(work, 'batch', 'logs'));
  writeFileSync(join(work, 'batch', 'batch-state.tsv'), [
    'id\tcompany\tstatus\tx\ty\treport_num', '1\tAcme\tdone\t-\t-\t001', '2\tExample\tdone\t-\t-\t002',
  ].join('\n'));
  for (const [name, prompt] of [['001-1.log', '100.0k'], ['002-2.log', '272.0k']]) {
    writeFileSync(join(work, 'batch', 'logs', name), [
      'Token breakdown:', `  evaluation:    ${prompt} prompt / 1.0k completion`,
      '  (metadata: model=gpt-6-luna, provider=openai)', '',
    ].join('\n'));
  }
  const result = spawnSync(process.execPath, [join(work, 'batch', 'aggregate-tokens.mjs')], { encoding: 'utf8', timeout: 15000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /101\.0k tokens \(\$0\.0105\)/);
  assert.match(result.stdout, /273\.0k tokens \(est\. cost n\/a\)/);
  assert.match(result.stdout, /374\.0k tokens \(est\. cost n\/a\)/);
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
          const usage = { choices: [], usage: { prompt_tokens: 300000, completion_tokens: 2000 } };
          const stream = [event, usage].map(chunk => 'data: ' + JSON.stringify(chunk) + '\\n\\n').join('');
          return new Response(stream + 'data: [DONE]\\n\\n');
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
          '--import', pathToFileURL(hook).href, join(ROOT, `openai-${command}.mjs`),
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
        if (command === 'eval' && effort) {
          assert.match(result.stdout, /302\.0k tokens \(\$0\.0615\)/);
        }
      });
    }
  });
}
