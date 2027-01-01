// #10550: a draft could pass the prompt's writing guidance but fail at PDF time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BANNED_PHRASES } from '../cv-voice.mjs';
import { NODE, ROOT } from './helpers.mjs';

test('the system prompt lists each phrase checked at render time on its own line', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'openai-tailor-phrases-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'cv.md'), '# Test Candidate\n\n## Experience\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: Test Candidate\n');
  writeFileSync(join(root, 'jd.txt'), 'Build and run the payments APIs.');
  writeFileSync(join(root, 'report.md'), '# Acme: Platform Engineer\n');

  // Capture the real CLI request without sending it to a provider.
  const stub = join(root, 'capture.mjs');
  writeFileSync(stub, `
    import { writeFileSync } from 'node:fs';
    globalThis.fetch = async (_, { body }) => {
      writeFileSync('request.json', body);
      const content = '<!DOCTYPE html><html><body><h1>Test Candidate</h1></body></html>';
      return Response.json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });
    };
  `);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OPENAI_|CAREER_OPS_)/.test(k)));
  execFileSync(NODE, [
    '--import', pathToFileURL(stub).href, join(ROOT, 'openai-tailor.mjs'),
    '--url', 'http://127.0.0.1:1234/v1', '--model', 'test/model',
    '--jd', join(root, 'jd.txt'), '--report', join(root, 'report.md'),
  ], {
    cwd: root,
    env: { ...env, CAREER_OPS_ROOT: root },
    timeout: 30_000,
    stdio: 'pipe',
  });

  const { messages } = JSON.parse(readFileSync(join(root, 'request.json'), 'utf8'));
  const { content } = messages.find((m) => m.role === 'system');
  const prompt = typeof content === 'string' ? content : content.map((part) => part.text).join('\n');
  const lines = new Set(prompt.split('\n'));
  const missing = BANNED_PHRASES.filter((phrase) => !lines.has(phrase));
  assert.deepEqual(missing, []);
});
