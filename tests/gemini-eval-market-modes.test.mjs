// tests/gemini-eval-market-modes.test.mjs: gemini-eval reads the profile from
// the data root, loads the market mode files it names, and keeps Turkish and
// Czech text intact, with or without a byte order mark.
//
// A preload answers the Gemini API and saves the request, so the test reads
// what the model would have been sent and nothing leaves the machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BOM = '\uFEFF';
const JD = 'Senior Engineer, Türkiye or Čeština team. Build the billing platform our clinics use every day.';

test('a profile saved with a BOM selects the Turkish modes, and the posting arrives unmangled', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-gemini-tr-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  mkdirSync(join(dir, 'config'));
  mkdirSync(join(dir, 'modes'));
  writeFileSync(join(dir, 'config', 'profile.yml'), `${BOM}language:\n  modes_dir: modes/tr\n`);
  writeFileSync(join(dir, 'modes', '_profile.md'), '# Profile\n');
  writeFileSync(join(dir, 'cv.md'), '# Test Candidate\n');
  writeFileSync(join(dir, 'jd.txt'), `${BOM}${JD}\n`);
  const request = join(dir, 'request.json');
  const hook = join(dir, 'gemini-fetch.mjs');
  writeFileSync(hook, `
import { writeFileSync } from 'node:fs';
globalThis.fetch = async (url, init) => {
  if (!String(url).includes(':countTokens')) writeFileSync(${JSON.stringify(request)}, String(init?.body ?? ''));
  return Response.json({ error: { code: 400, message: 'stopped by the test', status: 'INVALID_ARGUMENT' } }, { status: 400 });
};
`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('CAREER_OPS_')));
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(hook).href, join(ROOT, 'gemini-eval.mjs'), '--no-save', '--file', join(dir, 'jd.txt')], {
    cwd: dir, encoding: 'utf-8', timeout: 60_000, env: { ...env, CAREER_OPS_ROOT: dir, GEMINI_API_KEY: 'test-key-not-real' },
  });
  assert.match(r.stderr, /stopped by the test/, describeSpawn(r));

  const body = JSON.parse(readFileSync(request, 'utf-8'));
  const system = JSON.stringify(body.systemInstruction);
  const titleOf = (path) => readFileSync(join(ROOT, path), 'utf-8').split('\n')[0];
  for (const path of ['modes/oferta.md', 'modes/tr/_shared.md', 'modes/tr/is-ilani.md']) {
    assert.ok(system.includes(titleOf(path)), `${path} is not in the prompt`);
  }
  const user = body.contents.flatMap((turn) => turn.parts).map((part) => part.text).join('');
  assert.ok(user.includes(JD), user.slice(0, 400));
  assert.ok(!user.includes(BOM), 'the BOM reached the prompt');
});
