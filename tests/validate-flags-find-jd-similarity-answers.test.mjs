// find.mjs, jd-similarity.mjs and application-answers.mjs read their flags
// through the shared validateFlags() from lib/cli-flags.mjs (#5181), like the
// rest of the CLIs. Each one used to hand-roll the check, and the copies drifted:
// find and jd-similarity answered --help before looking at the other flags, so
// `--help --bogus` printed usage at exit 0, and application-answers took the
// next word as the value of `--report=x`, so the equals form never worked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, describeSpawn } from './helpers.mjs';
import { exitedNonZero } from './helpers/describe-spawn.mjs';

function run(script, args, cwd = ROOT) {
  const env = { ...process.env };
  delete env.FORCE_COLOR;
  return spawnSync(process.execPath, [join(ROOT, script), ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
    env,
  });
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'co-validate-flags-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

for (const script of ['find.mjs', 'jd-similarity.mjs', 'application-answers.mjs']) {
  test(`${script}: --help next to an unknown flag names the flag instead of printing help`, () => {
    const r = run(script, ['--help', '--bogus']);
    assert.ok(exitedNonZero(r), describeSpawn(r));
    assert.match(r.stderr, /unrecognized flag\(s\): --bogus/, describeSpawn(r));
    assert.equal(r.stdout, '', describeSpawn(r));
  });

  test(`${script}: --help alone still prints the usage at exit 0`, () => {
    const r = run(script, ['--help']);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.match(r.stdout, /Usage/, describeSpawn(r));
  });
}

test('application-answers.mjs: --report=<file> reads the report, as --report <file> does', (t) => {
  const dir = scratch(t);
  const report = join(dir, 'report.md');
  writeFileSync(report, '# Report\n\nNo answers yet.\n');
  for (const args of [['--report', report, '--read'], [`--report=${report}`, '--read']]) {
    const r = run('application-answers.mjs', args, dir);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(r.stdout.trim(), 'null', describeSpawn(r));
  }
});

test('application-answers.mjs: a value flag with no value is refused before --help', () => {
  const r = run('application-answers.mjs', ['--report', '--help']);
  assert.ok(exitedNonZero(r), describeSpawn(r));
  assert.match(r.stderr, /--report requires a value/, describeSpawn(r));
});
