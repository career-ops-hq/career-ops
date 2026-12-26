// tests/hired-wall-build-weeks.test.mjs — `--add --weeks` takes a positive
// whole number, the only shape the ledger can read back.
//
// The ledger stores weeks as digits (LEDGER_RE: `weeks=(\d+)`), but `--weeks`
// went through Number(), so `--weeks 2.5` or `-3` wrote `weeks=2.5` into the
// ledger line. That line no longer parsed, and the next rebuild dropped the
// hire that `--add` had just reported as appended. `--weeks abc` or `""` left
// the weeks out without a word.
//
// Every run here uses a copy of the wall in a temporary --root, never the
// checkout's HIRED.md.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const tmp = mkdtempSync(join(tmpdir(), 'hired-wall-build-weeks-'));
after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 10 }));

let n = 0;
function freshRoot() {
  const root = join(tmp, String(n++));
  mkdirSync(join(root, 'docs'), { recursive: true });
  copyFileSync(join(ROOT, 'HIRED.md'), join(root, 'HIRED.md'));
  copyFileSync(join(ROOT, 'docs', 'hired-count.json'), join(root, 'docs', 'hired-count.json'));
  return root;
}

function run(root, ...args) {
  const r = spawnSync(process.execPath, [join(ROOT, 'hired-wall-build.mjs'), '--root', root, ...args], { encoding: 'utf-8', timeout: 60_000 });
  assert.equal(r.error, undefined, describeSpawn(r));
  return r;
}

const add = (root, weeks) => run(root, '--add', '--level', 'role', '--role', 'Fixture Engineer',
  '--weeks', weeks, '--link', 'https://github.com/example/fixture');
const hires = (root) => (readFileSync(join(root, 'HIRED.md'), 'utf8').match(/^<!-- hire n=/gm) ?? []).length;

test('a --weeks the ledger cannot read back exits 1 and writes nothing', () => {
  for (const weeks of ['2.5', '-3', '0', 'abc', '', '  ']) {
    const root = freshRoot();
    const before = readFileSync(join(root, 'HIRED.md'), 'utf8');
    const r = add(root, weeks);
    assert.equal(r.status, 1, `--weeks ${JSON.stringify(weeks)}\n${describeSpawn(r)}`);
    // An empty value is refused by the shared flag guard, before the ledger's
    // own check, with its own message (lib/cli-flags.mjs).
    assert.match(r.stderr, weeks === '' ? /--weeks requires a value/ : /--weeks must be a positive whole number of weeks/);
    assert.equal(readFileSync(join(root, 'HIRED.md'), 'utf8'), before, 'HIRED.md is unchanged');
  }
});

test('control: a whole number of weeks is appended and survives a rebuild', () => {
  const root = freshRoot();
  const before = hires(root);
  const r = add(root, '6');
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(readFileSync(join(root, 'HIRED.md'), 'utf8'), /role="Fixture Engineer" weeks=6 link=/);
  const rebuilt = run(root, '--rebuild');
  assert.equal(rebuilt.status, 0, describeSpawn(rebuilt));
  assert.equal(hires(root), before + 1, 'the new hire is still on the wall');
});
