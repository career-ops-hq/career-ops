// fetch-jd.mjs read its arguments positionally, so `fetch-jd.mjs --page-only
// <url>` probed "--page-only" as the URL and `fetch-jd.mjs <url> --pageonyl`
// silently fetched with the very API path the caller meant to skip — each a
// plain miss at exit 1, indistinguishable from "posting not found". Unknown
// options and extra positionals are now usage errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const POSTING = 'https://job-boards.greenhouse.io/fictional-employer/jobs/12345';

const run = (...args) => spawnSync(process.execPath, [join(ROOT, 'fetch-jd.mjs'), ...args], {
  cwd: ROOT, encoding: 'utf8', timeout: 20000, env: { ...process.env, CAREER_OPS_NO_DNS_CACHE: '', NODE_USE_ENV_PROXY: '' },
});

test('an unknown option is refused with a usage error, not a silent miss', () => {
  const r = run(POSTING, '--pageonyl');
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /unknown option\(s\): --pageonyl/, r.stderr);
  assert.equal(r.stdout, '');
});

test('a flag-shaped first argument is not read as the URL', () => {
  const r = run('--bogus', POSTING);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /unknown option\(s\): --bogus/, r.stderr);
});

test('a second positional argument is refused', () => {
  const r = run(POSTING, 'https://acme.test/other');
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /expected exactly one URL/, r.stderr);
});

test('--page-only before the URL still skips the API and misses silently offline', () => {
  const r = run('--page-only', POSTING);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, '');
});
