// tests/append-failure-undo.test.mjs — a line that could not be written whole is
// not left behind as half a line.
//
// A disk that fills up during an append takes the first part of the new text and
// refuses the rest. sync-batch-input.mjs, agent-inbox.mjs, assessment-log.mjs and
// coverage-check.mjs reported the failure and left that part in the file, and the
// next try wrote the whole line below it: a queued job with a cut-off link, or a
// posting that counted as logged because its link was in the half line. The same
// happened to the header of a file being created.
//
// Undoing an append cuts the file back to its old size, which is only safe when
// every writer takes turns, so the last cases check that the two logs do.
import { pass, fail, ROOT, NODE, rmSync } from './helpers.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';
import { acquirePipelineLock } from '../pipeline-lock.mjs';

const ok = async (name, fn) => { try { await fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

const tmp = mkdtempSync(join(tmpdir(), 'append-undo-'));
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CAREER_OPS_')));

// Write number HALF_WRITE_AT (0 is the first) to the file named HALF_WRITE stops
// halfway with ENOSPC. appendFileSync calls writeFileSync inside Node, so a write
// already being handled is passed through.
const hook = join(tmp, 'half-write.cjs');
writeFileSync(hook, `
const fs = require('node:fs');
const { basename } = require('node:path');
let seen = 0;
let inside = false;
for (const name of ['writeFileSync', 'appendFileSync']) {
  const real = fs[name];
  fs[name] = function (file, data, ...rest) {
    if (inside || typeof file !== 'string' || basename(file) !== process.env.HALF_WRITE) return real.call(this, file, data, ...rest);
    const stop = seen++ === Number(process.env.HALF_WRITE_AT);
    const bytes = Buffer.from(data);
    inside = true;
    try { real.call(this, file, stop ? bytes.subarray(0, bytes.length >> 1) : data, ...rest); } finally { inside = false; }
    if (stop) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  };
}
require('node:module').syncBuiltinESMExports();
`);

const COMMANDS = {
  queue: {
    file: 'batch/batch-input.tsv',
    args: (root) => ['sync-batch-input.mjs', '--pipeline', join(root, 'data/pipeline.md'),
      '--input', join(root, 'batch/batch-input.tsv'), '--state', join(root, 'batch/batch-state.tsv')],
  },
  inbox: { file: 'data/agent-inbox.md', args: () => ['agent-inbox.mjs', 'add', 'evaluate https://jobs.example.com/roles/2'] },
  assessments: {
    file: 'data/assessments.tsv',
    args: () => ['assessment-log.mjs', 'add', '--company', 'Acme', '--platform', 'Fictional Tests', '--subject', 'Spreadsheets'],
  },
  misses: {
    file: 'data/coverage-misses.tsv',
    args: () => ['coverage-check.mjs', 'https://jobs.example.com/roles/2', '--company', 'Acme', '--title', 'Platform Engineer', '--log', '--note', 'seen by hand'],
  },
};

let made = 0;
function workspace(command, before) {
  const root = join(tmp, `ws-${made++}`);
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'batch'));
  writeFileSync(join(root, 'data/pipeline.md'), '# Pipeline\n\n## Pending\n\n- [ ] https://jobs.example.com/roles/2 | Acme | Platform Engineer\n\n## Processed\n');
  writeFileSync(join(root, 'portals.yml'), 'title_filter:\n  positive: [Engineer]\ntracked_companies: []\n');
  const file = join(root, COMMANDS[command].file);
  if (before !== null) writeFileSync(file, before);
  const run = (env = {}, preload = []) => {
    const [script, ...args] = COMMANDS[command].args(root);
    return spawnSync(NODE, [...preload, join(ROOT, script), ...args], {
      cwd: root, encoding: 'utf-8', timeout: 60_000, env: { ...baseEnv, CAREER_OPS_ROOT: root, ...env },
    });
  };
  return {
    file,
    run,
    runTorn: (at) => run({ HALF_WRITE: basename(file), HALF_WRITE_AT: String(at) }, ['--require', hook]),
    text: () => (existsSync(file) ? readFileSync(file, 'utf-8') : ''),
  };
}

// The date and time a command stamps on its line can change between two runs.
const undated = (s) => s.replace(/\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?/g, '<when>');

const QUEUE = '# batch-input.tsv\n1\thttps://jobs.example.com/roles/1\tpipeline\tBeta';
const INBOX = '# Agent Inbox\n\n- [ ] 2026-01-01 09:00 — evaluate https://jobs.example.com/roles/1';
const ASSESSMENTS = '# assessments.tsv\n2026-01-01\tBeta\t-\tFictional Tests\tTyping\t-\t-\t';
const MISSES = 'date\turl\tcompany\ttitle\tgap\tfix\tnote\n2026-01-01\thttps://jobs.example.com/roles/1\tBeta\tEngineer\tfilter\t-\tn';
const crlf = (s) => s.replaceAll('\n', '\r\n');

try {
  for (const [label, command, before, at] of [
    ['batch queue, new file', 'queue', null, 0],
    ['batch queue, existing file', 'queue', `${QUEUE}\n`, 0],
    ['batch queue, last row not terminated', 'queue', QUEUE, 0],
    ['agent inbox, header of a new file', 'inbox', null, 0],
    ['agent inbox, first item of a new file', 'inbox', null, 1],
    ['agent inbox, existing file', 'inbox', `${INBOX}\n`, 0],
    ['agent inbox, CRLF file whose last line is not terminated', 'inbox', crlf(INBOX), 0],
    ['assessment log, new file', 'assessments', null, 0],
    ['assessment log, existing file', 'assessments', `${ASSESSMENTS}\n`, 0],
    ['assessment log, CRLF file whose last row is not terminated', 'assessments', crlf(ASSESSMENTS), 0],
    ['missed-jobs log, new file', 'misses', null, 0],
    ['missed-jobs log, existing file', 'misses', `${MISSES}\n`, 0],
    ['missed-jobs log, last row not terminated', 'misses', MISSES, 0],
  ]) {
    await ok(`${label}: a write that stops halfway is undone, and the retry completes it`, () => {
      const clean = workspace(command, before);
      const cleanRun = clean.run();
      assert.equal(cleanRun.status, 0, describeSpawn(cleanRun));
      if (before?.includes('\r\n')) assert.doesNotMatch(clean.text(), /(?<!\r)\n/, 'a CRLF file stays CRLF');
      if (before) assert.ok(clean.text().startsWith(before), 'what was there stays as written');

      const torn = workspace(command, before);
      const failed = torn.runTorn(at);
      assert.ok(exitedNonZero(failed), describeSpawn(failed, 'the failed write must be reported'));
      assert.match(failed.stderr, /ENOSPC/);
      // The inbox writes its header first; an item that fails leaves that header.
      const kept = at === 1 ? clean.text().slice(0, clean.text().indexOf('- [ ]')) : before ?? '';
      assert.equal(torn.text(), kept, 'nothing of the failed line stays');

      const retry = torn.run();
      assert.equal(retry.status, 0, describeSpawn(retry));
      assert.equal(undated(torn.text()), undated(clean.text()), 'the retry gives what one clean run gives');
    });
  }

  for (const [label, command, before] of [
    ['assessment log', 'assessments', `${ASSESSMENTS}\n`],
    ['missed-jobs log', 'misses', `${MISSES}\n`],
  ]) {
    await ok(`${label}: nothing is written while another command holds the file`, async () => {
      const ws = workspace(command, before);
      const held = await acquirePipelineLock(ws.file, { timeoutMs: 10_000 });
      let refused;
      try {
        refused = ws.run({ CAREER_OPS_PIPELINE_LOCK_TIMEOUT_MS: '200', CAREER_OPS_PIPELINE_LOCK_MAX_WAIT_MS: '400' });
      } finally {
        held.release();
      }
      assert.ok(exitedNonZero(refused), describeSpawn(refused, 'the command must not write past the lock'));
      assert.match(refused.stderr, /lock timeout/);
      assert.equal(ws.text(), before);
      const after = ws.run();
      assert.equal(after.status, 0, describeSpawn(after));
      assert.ok(ws.text().startsWith(before) && ws.text().length > before.length);
      assert.equal(existsSync(join(dirname(ws.file), `${basename(ws.file)}.lock`)), false, 'the lock is given back');
    });
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
