// tests/token-optimizer.test.mjs — Unit tests for opt-in Caveman compression,
// local Headroom Proxy routing, and context-budget integration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildAgentProxyEnv,
  buildCavemanOutputRule,
  cavemanCompressMarkdown,
  isCavemanEnabled,
  pruneHeadlessOfertaSections,
  resolveCavemanMode,
  resolveLlmProxy,
} from '../lib/token-optimizer.mjs';
import { buildBudgetedPrompt } from '../lib/context-budget.mjs';
import { isLlmRequestUrl } from '../lib/llm-outbound.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

test('resolveCavemanMode is opt-in by default and honors env precedence and aliases', () => {
  assert.equal(resolveCavemanMode({}), 'off');
  assert.equal(isCavemanEnabled({}), false);
  assert.equal(resolveCavemanMode({ CAREER_OPS_CAVEMAN: '0' }), 'off');
  assert.equal(resolveCavemanMode({ CAREER_OPS_CAVEMAN: 'off' }), 'off');
  assert.equal(resolveCavemanMode({ CAVEMAN_DEFAULT_MODE: 'manual' }), 'off');
  assert.equal(resolveCavemanMode({ CAREER_OPS_CAVEMAN: 'caveman' }), 'caveman');
  assert.equal(resolveCavemanMode({ CAREER_OPS_CAVEMAN: 'ultra' }), 'ultracave');
  assert.equal(resolveCavemanMode({ CAREER_OPS_CAVEMAN: 'ultracave', CAVEMAN_DEFAULT_MODE: 'off' }), 'ultracave');
  assert.equal(isCavemanEnabled({ CAREER_OPS_CAVEMAN: 'caveman' }), true);
  assert.equal(isCavemanEnabled({ CAREER_OPS_CAVEMAN: 'false' }), false);
  assert.equal(resolveCavemanMode({ CAREER_OPS_CAVEMAN: 'unknown-value' }), 'off');
});

test('cavemanCompressMarkdown shrinks prose while preserving code, quotes, headings, URLs, and negations verbatim', () => {
  const sample = [
    '---',
    'name: sample-doc',
    '---',
    '',
    '## Scoring System',
    '',
    '═══════════════════════════════════════════════════════',
    'You should always make sure to run the verification script in order to check that the output is valid.',
    'Furthermore, it is important to note that you must NEVER invent metrics or drop not/no/only rules.',
    'Keep exact status "Proceed with Caution" and URL https://openrouter.ai/api/v1/models intact.',
    'Inline command `node reserve-report-num.mjs --release 001` stays untouched.',
    '',
    '```bash',
    '# Comment inside fenced block must survive byte-for-byte',
    'node verify-cv-facts.mjs   --strict "the exact spacing"',
    '```',
  ].join('\n');

  const res = cavemanCompressMarkdown(sample, { mode: 'caveman' });
  assert.ok(res.afterTokens < res.beforeTokens, `expected token reduction (${res.beforeTokens} -> ${res.afterTokens})`);
  assert.ok(res.savedTokens > 15);
  assert.ok(res.text.includes('## Scoring System'));
  assert.ok(res.text.includes('"Proceed with Caution"'));
  assert.ok(res.text.includes('https://openrouter.ai/api/v1/models'));
  assert.ok(res.text.includes('`node reserve-report-num.mjs --release 001`'));
  assert.ok(res.text.includes('# Comment inside fenced block must survive byte-for-byte'));
  assert.ok(res.text.includes('node verify-cv-facts.mjs   --strict "the exact spacing"'));
  assert.ok(res.text.includes('NEVER'));
  assert.ok(res.text.includes('not/no/only'));
  assert.ok(!res.text.includes('══════════'));
});

test('pruneHeadlessOfertaSections strips tool-only sections while keeping safety gates and all A-H report rules', () => {
  const rawOferta = readFileSync(join(ROOT, 'modes', 'oferta.md'), 'utf-8');
  const { text, prunedSections } = pruneHeadlessOfertaSections(rawOferta);

  assert.ok(prunedSections.length >= 4, `expected >=4 pruned sections, got ${prunedSections.join(', ')}`);
  assert.ok(!text.includes('## Liveness gate (URL inputs)'));
  assert.ok(!text.includes('## Bounded Research Budget'));
  assert.ok(!text.includes('### 1b. Embed ATS keyword coverage'));

  for (const required of [
    '## Integrity gate (always)',
    '## Dealbreaker gate',
    '## Agency confirmation gate (#1596, #4359)',
    '## Step 0 — Archetype Detection',
    '## Block A — Role Summary',
    '## Block B — Match with CV',
    '## Block G — Posting Legitimacy',
    '## Verdict (lead)',
    '## Risk Summary',
    '## Score Evidence',
    '## H) Draft Application Answers (draft)',
    '## Machine Summary',
  ]) {
    assert.ok(text.includes(required), `pruned oferta.md lost required section: ${required}`);
  }
});

test('buildBudgetedPrompt preserves default output and compacts system instructions without altering CV or JD when opted in', () => {
  const shared = readFileSync(join(ROOT, 'modes', '_shared.md'), 'utf-8');
  const oferta = readFileSync(join(ROOT, 'modes', 'oferta.md'), 'utf-8');
  const cv = '# Exact Candidate\n\n### Acme Corp — Austin, TX\n- Reduced latency by 42.7% across 19 services in order to save cost.';
  const jd = 'We are looking for a Staff Engineer who will basically utilize Rust and Kubernetes in order to scale.';

  const defaultRun = buildBudgetedPrompt({
    sharedContent: shared,
    ofertaContent: oferta,
    cvContent: cv,
    jdText: jd,
    jdInContext: true,
  });

  const baseline = buildBudgetedPrompt({
    sharedContent: shared,
    ofertaContent: oferta,
    cvContent: cv,
    jdText: jd,
    jdInContext: true,
    noCompress: true,
  });

  assert.equal(defaultRun.contextBody, baseline.contextBody, 'default buildBudgetedPrompt must stay byte-identical');

  const optimized = buildBudgetedPrompt({
    sharedContent: shared,
    ofertaContent: oferta,
    cvContent: cv,
    jdText: jd,
    jdInContext: true,
    cavemanMode: 'caveman',
    pruneGenerationSections: true,
    headlessToolless: true,
  });

  assert.ok(
    optimized.budgetReport.afterTokens < baseline.budgetReport.beforeTokens - 2500,
    `expected >2500 token savings, got ${baseline.budgetReport.beforeTokens} -> ${optimized.budgetReport.afterTokens}`
  );
  // Candidate CV and raw JD must NEVER be altered by Caveman compression.
  assert.ok(optimized.contextBody.includes(cv), 'cv.md must remain byte-exact');
  assert.ok(optimized.contextBody.includes(jd), 'JD text must remain byte-exact');
  assert.match(buildCavemanOutputRule('caveman'), /Caveman Output Rule/);
  assert.equal(buildCavemanOutputRule('off'), '');
});

test('resolveLlmProxy routes through local Headroom Proxy while honoring explicit --url and OpenRouter guard', async () => {
  // 1. Explicit --url CLI flag always wins
  const directOverride = await resolveLlmProxy({
    protocol: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    explicitUrl: true,
    env: {
      HEADROOM_PROXY_URL: 'http://127.0.0.1:8787',
    },
  });
  assert.equal(directOverride.via, 'direct');
  assert.equal(directOverride.baseUrl, 'https://api.groq.com/openai/v1');

  // 2. Disabled Headroom stays direct
  const disabled = await resolveLlmProxy({
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    env: {
      CAREER_OPS_HEADROOM: 'off',
      HEADROOM_PROXY_URL: 'http://127.0.0.1:8787',
    },
  });
  assert.equal(disabled.via, 'direct');

  // 3. Headroom Proxy for OpenAI vs OpenRouter upstream safety
  const headroomOpenAi = await resolveLlmProxy({
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    env: { HEADROOM_PROXY_URL: 'http://127.0.0.1:8787' },
  });
  assert.equal(headroomOpenAi.via, 'headroom-proxy');
  assert.equal(headroomOpenAi.baseUrl, 'http://127.0.0.1:8787/v1');

  const headroomOpenRouterDefault = await resolveLlmProxy({
    protocol: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    env: { HEADROOM_PROXY_URL: 'http://127.0.0.1:8787' },
  });
  assert.equal(headroomOpenRouterDefault.via, 'direct');

  const headroomOpenRouterEnabled = await resolveLlmProxy({
    protocol: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    env: {
      HEADROOM_PROXY_URL: 'http://127.0.0.1:8787',
      HEADROOM_BACKEND: 'openrouter',
    },
  });
  assert.equal(headroomOpenRouterEnabled.via, 'headroom-proxy');
  assert.equal(headroomOpenRouterEnabled.baseUrl, 'http://127.0.0.1:8787/v1');

  // 4. Spawned CLI proxy env + outbound PII local port detection
  const agentEnv = buildAgentProxyEnv({
    HEADROOM_PROXY_URL: 'http://127.0.0.1:8787',
    CAREER_OPS_CAVEMAN: 'ultracave',
  });
  assert.equal(agentEnv.ANTHROPIC_BASE_URL, 'http://127.0.0.1:8787');
  assert.equal(agentEnv.OPENAI_BASE_URL, 'http://127.0.0.1:8787/v1');
  assert.equal(agentEnv.CAVEMAN_DEFAULT_MODE, 'ultracave');

  assert.equal(isLlmRequestUrl('http://127.0.0.1:8787/v1/chat/completions'), true);
  assert.equal(isLlmRequestUrl('http://127.0.0.1:8787/custom'), true);
});
