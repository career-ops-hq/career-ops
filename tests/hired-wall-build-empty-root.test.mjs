// tests/hired-wall-build-empty-root.test.mjs — `--root ""` is a usage error,
// as `--root=` already is.
//
// requireOperand refuses `--root=` and a swallowed flag, but an empty string
// after the flag (a shell variable that expanded to nothing) read as absent,
// so the build fell back to this checkout: `--rebuild --root ""` rewrote the
// checkout's HIRED.md and wall assets instead of the root asked for.
//
// The cases below stop before any write even on a build without the check
// (no --rebuild, or --add without --level), so the test never touches the
// checkout; the stderr assertion is what tells the two builds apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WALL = join(ROOT, 'HIRED.md');

function run(...args) {
  const r = spawnSync(process.execPath, [join(ROOT, 'hired-wall-build.mjs'), ...args], { encoding: 'utf-8', timeout: 60_000 });
  assert.equal(r.error, undefined, describeSpawn(r));
  return r;
}

test('--root "" exits 1 as a usage error, like --root=', () => {
  const before = readFileSync(WALL, 'utf8');
  for (const args of [['--root', ''], ['--add', '--root', ''], ['--root=']]) {
    const r = run(...args);
    assert.equal(r.status, 1, `${args.join(' ')}\n${describeSpawn(r)}`);
    assert.match(r.stderr, /--root requires a value/, `${args.join(' ')}\n${describeSpawn(r)}`);
  }
  assert.equal(readFileSync(WALL, 'utf8'), before, 'the checkout HIRED.md must not change');
});
