// tests/batch-evaluate-gemini-redact-key.test.mjs — the Gemini SDK error
// message (which can quote the x-goog-api-key the gateway echoed) was printed
// unredacted by batch-evaluate-gemini.mjs on retry and failure; the other
// evaluators (openai-eval, openai-tailor, openrouter-runner, gemini-eval) all
// redact their key. The retry/failure path must redact the key too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const KEY = 'AIzaFAKEKEY0123456789abcdef';

test('a Gemini SDK error quoting the API key is redacted in the retry and failure logs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-gemini-redact-'));
  try {
    const child = join(dir, 'retry.mjs');
    writeFileSync(child, `
import { TokenAccumulator } from ${JSON.stringify(pathToFileURL(join(ROOT, 'utils', 'token-tracker.mjs')).href)};
import { evaluateWithRetry } from ${JSON.stringify(pathToFileURL(join(ROOT, 'batch-evaluate-gemini.mjs')).href)};
const err = Object.assign(new Error('Error fetching from https://generativelanguage.googleapis.com: [401] bad key ${KEY}'), { status: 429, errorDetails: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] }] });
const fast = { sleep: async () => {} };
try { await evaluateWithRetry('JD', 2, async () => { throw err; }, new TokenAccumulator(), '', fast); } catch {}
`);
    const r = spawnSync(process.execPath, [child], {
      cwd: dir, encoding: 'utf-8', timeout: 60_000,
      env: { PATH: process.env.PATH, HOME: dir, CAREER_OPS_ROOT: dir, GEMINI_API_KEY: KEY, DOTENV_CONFIG_QUIET: 'true' },
    });
    const logs = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    assert.ok(!logs.includes(KEY), `the API key leaked into logs:\n${logs}`);
    assert.match(logs, /\u26a0|\u274c|API Error|Failed/, `expected the error to be logged: ${logs}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
