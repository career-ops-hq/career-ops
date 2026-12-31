import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const script = fileURLToPath(new URL('../discard-analytics.mjs', import.meta.url));

function run(log, ...args) {
  return spawnSync(process.execPath, [script, '--log', log, ...args], { encoding: 'utf8', timeout: 30_000 });
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'discard-analytics-top-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, 'discard.log');
  writeFileSync(log, [
    '2026-11-20T10:00:00Z\thttps://first.example/jobs/1\treason',
    '2026-11-20T10:00:00Z\thttps://first.example/jobs/1\treason',
    '2026-11-20T10:00:00Z\thttps://second.example/jobs/2\treason',
    '',
  ].join('\n'));
  return log;
}

test('an unusable --top stops before printing an unfiltered discard report', (t) => {
  const log = fixture(t);
  for (const args of [['--top', ''], ['--top=-1'], ['--top', '0'], ['--top=2.5'], ['--top=0x10'], ['--top=9007199254740993']]) {
    const result = run(log, ...args);
    assert.equal(result.status, 1, describeSpawn(result, args.join(' ')));
    // An empty value is refused by the shared flag guard, before the script's
    // own check, with its own message (lib/cli-flags.mjs).
    assert.match(result.stderr, args[1] === '' ? /--top requires a value/ : /--top requires a positive integer/);
    assert.equal(result.stdout, '');
  }
});

test('a valid --top limits the domain and URL lists; omission uses the default', (t) => {
  const log = fixture(t);
  for (const args of [['--top', '1'], ['--top=1']]) {
    const result = run(log, ...args);
    assert.equal(result.status, 0, describeSpawn(result));
    assert.match(result.stdout, /By domain \(top 1\)/);
    assert.match(result.stdout, /https:\/\/first\.example\/jobs\/1/);
    assert.doesNotMatch(result.stdout, /second\.example/);
  }
  const result = run(log);
  assert.equal(result.status, 0, describeSpawn(result));
  assert.match(result.stdout, /By domain \(top 10\)/);
  assert.match(result.stdout, /https:\/\/second\.example\/jobs\/2/);
});
