// tests/openai-eval-embedded-credentials.test.mjs — openai-tailor refuses an
// OPENAI_BASE_URL that carries embedded credentials (user:pass@host); openai-eval
// accepted it, so a config/gateway URL like https://api.openai.com@evil.example/v1
// parsed as host evil.example and printed the credential in the endpoint refusal.
// Apply the same refusal in openai-eval.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

test('openai-eval refuses an OPENAI_BASE_URL with embedded credentials before sending', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openai-eval-creds-'));
  try {
    mkdirSync(join(dir, 'config'), { recursive: true });
    mkdirSync(join(dir, 'modes'), { recursive: true });
    writeFileSync(join(dir, 'cv.md'), '# Synthetic Candidate\nWrites reliable software.\n');
    writeFileSync(join(dir, 'config', 'profile.yml'), 'language:\n  output: en\n');
    writeFileSync(join(dir, 'modes', '_profile.md'), 'Synthetic profile.\n');
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(CAREER_OPS_|OPENAI_|DOTENV_|NODE_OPTIONS$|NODE_PATH$|HTTPS?_PROXY$|ALL_PROXY$)/i.test(key)));
    Object.assign(env, {
      CAREER_OPS_ROOT: dir,
      OPENAI_BASE_URL: 'https://user:secret@api.openai.com/v1',
      OPENAI_API_KEY: 'sk-test-1234',
      DOTENV_CONFIG_QUIET: 'true',
    });
    const res = spawnSync(process.execPath, [join(ROOT, 'openai-eval.mjs'), 'Synthetic JD'], {
      cwd: dir, encoding: 'utf8', env, timeout: 30_000,
    });
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stderr, /embedded credentials/i);
    assert.ok(!res.stderr.includes('user:secret'), 'credentials must not be echoed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
