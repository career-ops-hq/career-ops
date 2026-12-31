import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, installHeadlessLaunch, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

// When fetch-jd.mjs says a posting is closed, the runner skips the offer with a
// one-line note made from page text: it cuts the text at 160 bytes and turns
// every character that is not printable into a space. Under a UTF-8 locale the
// BSD `tr` of macOS works on characters, not bytes. A cut that lands inside a
// two-byte letter leaves half a character, `tr` stops with "Illegal byte
// sequence", and under `set -e` the offer's process ended there: the offer
// stayed `processing`, the tracker merge was skipped and the run exited 1, on
// every rerun too. GNU `tr` always works on bytes, so Linux and Git Bash never
// saw it.
//
// This runs the real batch-runner.sh under a UTF-8 locale. On macOS it fails
// when the exit status of that `tr` can end the offer's process; elsewhere it
// pins the text of the note.
const bash = getBash();

function fixture(fetchJd) {
  const root = mkdtempSync(join(tmpdir(), 'batch-closed-note-'));
  const batch = join(root, 'batch');
  const bin = join(root, 'bin');
  mkdirSync(batch);
  mkdirSync(bin);
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  installHeadlessLaunch(root);
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  // localhost is refused by the JD prefetch guard before curl connects, so the
  // JD file stays empty and the runner asks fetch-jd.mjs.
  writeFileSync(join(batch, 'batch-input.tsv'),
    'id\turl\tsource\tnotes\n1\thttp://localhost/jobs/1\ttest\tfirst\n');
  writeFileSync(join(root, 'reserve-report-num.mjs'), [
    "import fs from 'node:fs';",
    "const f = new URL('./.counter', import.meta.url);",
    "let n = 0; try { n = Number(fs.readFileSync(f, 'utf8')); } catch {}",
    'n += 1; fs.writeFileSync(f, String(n));',
    "console.log(String(n).padStart(3, '0'));",
    '',
  ].join('\n'));
  for (const name of ['merge-tracker.mjs', 'reconcile-pipeline.mjs', 'verify-pipeline.mjs']) {
    writeFileSync(join(root, name), '// stub: the merge steps are not under test\n');
  }
  writeFileSync(join(root, 'fetch-jd.mjs'), fetchJd);
  // The offer should not reach a worker. If it does, the worker fails and the
  // state row says `failed`.
  writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
  return {
    root, batch,
    run: () => spawnSync(bash, [join(batch, 'batch-runner.sh'), '--model', 'test-model'], {
      encoding: 'utf8', timeout: 120000,
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH, LC_ALL: 'en_US.UTF-8' },
    }),
  };
}

test('a closure text cut inside a two-byte letter: the offer is skipped and the run ends well', () => {
  // "CLOSED_POSTING " is 15 bytes and the a's are 144, so the two bytes of "é"
  // are bytes 160 and 161: the cut at 160 keeps only the first.
  const cut = `CLOSED_POSTING ${'a'.repeat(144)}é closed`;
  const f = fixture([
    `process.stdout.write(${JSON.stringify(cut)});`,
    'process.exitCode = 3;',
    '',
  ].join('\n'));
  try {
    const result = f.run();
    assert.ifError(result.error);
    const state = readFileSync(join(f.batch, 'batch-state.tsv'), 'utf8');
    // Kept on ONE line: test-all.mjs prints only the first line of a message.
    const context = ` | batch-state.tsv=${JSON.stringify(state)} | runner=${JSON.stringify(describeSpawn(result, 'batch-runner.sh'))}`;
    assert.equal(result.status, 0, `the run stopped${context}`);

    // [status, note] of each state row. BSD tr stops before the half letter
    // and GNU tr turns it into a space, so the note may end in one space.
    const rows = state.split('\n').filter(Boolean).slice(1)
      .map((row) => row.split('\t'))
      .map((cells) => [cells[2], cells[7].replace(/ $/, '')]);
    assert.deepEqual(rows, [
      ['skipped', `posting closed (fetch-jd): ${'a'.repeat(144)}`],
    ], `state rows differ${context}`);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
