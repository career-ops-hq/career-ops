// tests/paste-reply-cli-flags.test.mjs — paste-reply.mjs reads --file=path and
// refuses a flag it does not know.
//
// Only `--file path` was recognized. `--file=path` and a typo such as `--fiel`
// fell through to the interactive prompts, which took piped input as the
// subject, sender and body and saved that as the reply.
//
// Run: node --test tests/paste-reply-cli-flags.test.mjs

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const tmp = mkdtempSync(join(tmpdir(), 'career-ops-paste-reply-flags-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const email = join(tmp, 'email.txt');
writeFileSync(email, 'Subject: Interview\nFrom: hr@acme.example\n\nHello Jane\n');

let runs = 0;
function run(args) {
  const candidates = join(tmp, `candidates-${runs++}.json`);
  const result = spawnSync(process.execPath, [join(ROOT, 'paste-reply.mjs'), ...args], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 30_000,
    input: 'piped subject\npiped sender\npiped body\n',
    env: { ...process.env, CAREER_OPS_ROOT: tmp, CAREER_OPS_DATA_DIR: '', CAREER_OPS_REPLY_CANDIDATES: candidates },
  });
  return { result, saved: existsSync(candidates) ? JSON.parse(readFileSync(candidates, 'utf-8')) : null };
}

for (const args of [['--file', email], [`--file=${email}`]]) {
  test(`${args.length === 1 ? '--file=path' : '--file path'} reads the file`, () => {
    const { result, saved } = run(args);
    assert.equal(result.status, 0, describeSpawn(result));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].subject, 'Interview');
    assert.equal(saved[0].from, 'hr@acme.example');
    assert.equal(saved[0].body_snippet, 'Hello Jane');
  });
}

test('a mistyped flag exits 1 and saves nothing', () => {
  const { result, saved } = run(['--fiel', email]);
  assert.equal(result.status, 1, describeSpawn(result));
  assert.match(result.stderr, /unrecognized flag\(s\): --fiel/);
  assert.equal(saved, null);
});

test('--file without a path exits 1 and saves nothing', () => {
  for (const args of [['--file'], ['--file='], ['--file', '--help']]) {
    const { result, saved } = run(args);
    assert.equal(result.status, 1, `${args.join(' ')}\n${describeSpawn(result)}`);
    assert.match(result.stderr, /--file requires a value/);
    assert.equal(saved, null);
  }
});

test('--help and -h print the usage and exit 0', () => {
  for (const flag of ['--help', '-h']) {
    const { result, saved } = run([flag]);
    assert.equal(result.status, 0, describeSpawn(result));
    assert.match(result.stdout, /Usage:\s+node paste-reply\.mjs/);
    assert.equal(saved, null);
  }
});
