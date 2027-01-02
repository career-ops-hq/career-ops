// A board that fails on a transient error (timeout, reset, 5xx) during the
// concurrent sweep gets one more attempt, alone, after the sweep — the
// contention that caused the failure is gone by then (Marvell, 2026-11-07:
// four page-0 timeouts mid-sweep, a clean 26 s read on its own). A permanent
// failure is not retried.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyFetchError } from '../verify-portals.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN = join(ROOT, 'scan.mjs');

// `setup` can add files to the data root before the scan.
function run(script, setup = (/** @type {string} */ _dir) => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'co-scan-transient-'));
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(join(dir, 'config', 'profile.yml'), '{}\n');
  writeFileSync(join(dir, 'portals.yml'), [
    'title_filter:', '  positive:', '    - "Engineer"',
    'tracked_companies:',
    '  - name: Flaky Co',
    '    careers_url: https://self-hosted.example.com/careers',
    '    parser:', '      command: node', `      script: ${script}`,
    'job_boards: []', '',
  ].join('\n'));
  setup(dir);
  const marker = join(dir, 'runs.txt');
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.toUpperCase().startsWith('CAREER_OPS_')) delete env[name];
  const result = spawnSync(process.execPath, [SCAN, '--quiet', '--dry-run'], {
    cwd: dir,
    env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: join(dir, 'portals.yml'), CO_TEST_PARSER_MARKER: marker },
    encoding: 'utf-8',
  });
  let runs = 0;
  try { runs = readFileSync(marker, 'utf-8').trim().split('\n').filter(Boolean).length; } catch { /* never ran */ }
  return { dir, result, runs };
}

test('a board that failed on a transient error is retried once, alone, and its jobs count', () => {
  const { dir, result, runs } = run('tests/fixtures/flaky-parser.mjs');
  try {
    assert.equal(result.status, 0, describeSpawn(result));
    assert.equal(runs, 2, 'one failed attempt in the sweep, one retry after it');
    assert.match(result.stderr, /retrying 1 board\(s\) that failed on a transient error/);
    assert.match(result.stdout + result.stderr, /Total jobs found:\s+1\b/);
    assert.doesNotMatch(result.stdout + result.stderr, /Errors \(\d+\)|Network errors/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a permanent failure is not retried', () => {
  const { dir, result, runs } = run('tests/fixtures/failing-parser.mjs');
  try {
    assert.equal(runs, 1, describeSpawn(result));
    assert.doesNotMatch(result.stderr, /retrying/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a parser that crashes in a folder named "network" is not a network failure', () => {
  // An uncaught error names the script's path twice: in the command line that
  // opens the message, and in the stack trace the parser wrote.
  const { dir, result, runs } = run('local/network/crashing-parser.mjs', (root) => {
    mkdirSync(join(root, 'local', 'network'), { recursive: true });
    writeFileSync(join(root, 'local', 'network', 'crashing-parser.mjs'), [
      "import { appendFileSync } from 'node:fs';",
      "appendFileSync(process.env.CO_TEST_PARSER_MARKER, 'ran\\n');",
      "throw new Error('job table not found');", '',
    ].join('\n'));
  });
  try {
    assert.equal(runs, 1, describeSpawn(result));
    assert.match(result.stdout + result.stderr, /job table not found/);
    assert.doesNotMatch(result.stdout + result.stderr, /retrying|Network errors/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The shape execFile gives a failed child process: `cmd` holds the command
// line, and the message is that line followed by the child's stderr.
const parserError = (cmd, stderr) => Object.assign(new Error(`Command failed: ${cmd}\n${stderr}`), { cmd });

test('a name that holds "network" is not a network failure', () => {
  const cases = {
    'script path': parserError('node /srv/network/parser.mjs', 'exiting 1'),
    'path with spaces': parserError('node /srv/my network files/parser.mjs', 'exiting 1'),
    'parser argument': parserError('python3 local/parser.py --company Fictional Network', 'exiting 1'),
    'address in an argument': parserError('node parser.mjs https://network.example.com/jobs', 'exiting 1'),
    'node stack trace': parserError('node /srv/network/parser.mjs', 'Error: no table\n    at read (file:///srv/network/parser.mjs:3:7)'),
    'python stack trace': parserError('python3 /srv/network/p.py', '  File "/srv/network/p.py", line 1, in <module>\nValueError: no table'),
    'shell error': parserError('sh /srv/network/p.sh', '/srv/network/p.sh: line 1: nosuchcmd: command not found'),
    'Windows stack trace': parserError('node C:\\network\\p.cjs', 'Error: no table\n    at read (C:\\network\\p.cjs:3:7)'),
    'command that cannot start': Object.assign(new Error('spawn /srv/network/parser EACCES'), { cmd: '/srv/network/parser' }),
    'address in a provider error': new Error('example: URL must use HTTPS: http://network.example.com/jobs'),
  };
  for (const [name, err] of Object.entries(cases)) assert.equal(classifyFetchError(err), 'unknown', name);
});

test('a network failure is recognised wherever the parser lives', () => {
  for (const stderr of [
    'fetch failed (ETIMEDOUT)',
    'OSError: [Errno 51] Network is unreachable',
    'NetworkError when attempting to fetch resource.',
    'GET https://jobs.example.com/list: network error',
    '{"error":"read failed:\\nnetwork timeout"}',
  ]) {
    assert.equal(classifyFetchError(parserError('node /srv/network/parser.mjs', stderr)), 'network', stderr);
    assert.equal(classifyFetchError(new Error(stderr)), 'network', stderr);
  }
});
