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
// Undoing an append cuts the file back to its old size. The commands take turns
// through a lock, but a person or an agent may add a line by hand meanwhile, so
// the undo must only ever take away what the failed command itself wrote.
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
// halfway with ENOSPC, or before its first byte with WRITE_NONE. OTHER_LINE is
// what someone without the lock adds to the file right before or right after that
// half (OTHER_WHEN). A write to an open file takes the half and refuses the rest
// on the next call, as a full disk does. appendFileSync uses the others inside
// Node, so what happens during a write already being handled is passed through.
const hook = join(tmp, 'half-write.cjs');
writeFileSync(hook, `
const fs = require('node:fs');
const { basename } = require('node:path');
const env = process.env;
let seen = 0;
let inside = false;
const appending = new Map();
const { openSync, writeSync, closeSync } = fs;
const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
const watched = (file) => !inside && typeof file === 'string' && basename(file) === env.HALF_WRITE;
function half(file, bytes, write) {
  const other = (when) => { if (env.OTHER_WHEN === when) fs.appendFileSync(file, env.OTHER_LINE); };
  inside = true;
  try {
    other('before');
    const n = env.WRITE_NONE ? 0 : bytes.length >> 1;
    if (n) write(bytes.subarray(0, n));
    other('after');
    return n;
  } finally { inside = false; }
}
for (const name of ['writeFileSync', 'appendFileSync']) {
  const real = fs[name];
  fs[name] = function (file, data, ...rest) {
    if (!watched(file)) return real.call(this, file, data, ...rest);
    if (seen++ !== Number(env.HALF_WRITE_AT)) {
      inside = true;
      try { return real.call(this, file, data, ...rest); } finally { inside = false; }
    }
    half(file, Buffer.from(data), (bytes) => real.call(this, file, bytes, ...rest));
    throw full();
  };
}
fs.openSync = function (file, flag, ...rest) {
  const fd = openSync.call(this, file, flag, ...rest);
  if (watched(file) && flag === 'a') appending.set(fd, { file, stop: seen++ === Number(env.HALF_WRITE_AT) });
  return fd;
};
fs.writeSync = function (fd, bytes, ...rest) {
  const it = appending.get(fd);
  if (!it?.stop) return writeSync.call(this, fd, bytes, ...rest);
  const n = it.done ? 0 : half(it.file, bytes, (part) => writeSync(fd, part));
  it.done = true;
  if (n === 0) throw full();
  return n;
};
fs.closeSync = function (fd) { appending.delete(fd); return closeSync.call(this, fd); };
require('node:module').syncBuiltinESMExports();
`);

// What another command left in the file before this one got the lock: THEN_FILE
// gets the text THEN_TEXT when this process first makes the lock folder.
const lockHook = join(tmp, 'changed-before-lock.cjs');
writeFileSync(lockHook, `
const fs = require('node:fs');
const mkdir = fs.mkdirSync;
let done = false;
fs.mkdirSync = function (path, ...rest) {
  if (!done && String(path).endsWith('.lock')) { done = true; fs.writeFileSync(process.env.THEN_FILE, process.env.THEN_TEXT); }
  return mkdir.call(this, path, ...rest);
};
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
    runTorn: (at, env = {}) => run({ HALF_WRITE: basename(file), HALF_WRITE_AT: String(at), ...env }, ['--require', hook]),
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

  for (const [label, command, before, line] of [
    ['batch queue', 'queue', `${QUEUE}\n`, '9\thttps://jobs.example.com/roles/9\tmanual\tGamma\n'],
    ['agent inbox', 'inbox', `${INBOX}\n`, '- [ ] 2026-01-02 09:00 — run a scan\n'],
    ['assessment log', 'assessments', `${ASSESSMENTS}\n`, '2026-01-02\tGamma\t-\tFictional Tests\tLogic\t-\t-\t\n'],
    ['missed-jobs log', 'misses', `${MISSES}\n`, '2026-01-02\thttps://jobs.example.com/roles/9\tGamma\tEngineer\tfilter\t-\tn\n'],
  ]) {
    for (const when of ['before', 'after']) {
      await ok(`${label}: a line someone else added right ${when} the failed write is kept`, () => {
        const ws = workspace(command, before);
        const failed = ws.runTorn(0, { OTHER_WHEN: when, OTHER_LINE: line });
        assert.ok(exitedNonZero(failed), describeSpawn(failed));
        assert.ok(ws.text().startsWith(before), 'what was there stays');
        assert.ok(ws.text().includes(line), `the other line is gone:\n${ws.text()}`);
        assert.match(failed.stderr, /ENOSPC/);
        assert.match(failed.stderr, /changed meanwhile/, 'the user is told that the file needs a look');
      });
    }
  }

  for (const [label, command, before] of [
    ['assessment log', 'assessments', `${ASSESSMENTS}\n`],
    ['missed-jobs log', 'misses', `${MISSES}\n`],
  ]) {
    await ok(`${label}: the same line added by someone else is kept when nothing of ours was written`, () => {
      const clean = workspace(command, before);
      clean.run();
      const line = clean.text().slice(before.length);
      const ws = workspace(command, before);
      const failed = ws.runTorn(0, { WRITE_NONE: '1', OTHER_WHEN: 'before', OTHER_LINE: line });
      assert.ok(exitedNonZero(failed), describeSpawn(failed));
      assert.match(failed.stderr, /ENOSPC/);
      assert.doesNotMatch(failed.stderr, /changed meanwhile/, 'there is nothing of ours to look for');
      assert.equal(ws.text(), before + line);
    });
  }

  const TAKE_HOME = ['--company', 'Acme', '--report', '12', '--subject', 'Case study'];
  const submitAfter = (change) => {
    const ws = workspace('assessments', null);
    const cli = (args, env = {}, preload = []) => spawnSync(NODE, [...preload, join(ROOT, 'assessment-log.mjs'), ...args], {
      cwd: tmp, encoding: 'utf-8', timeout: 60_000, env: { ...baseEnv, CAREER_OPS_ROOT: dirname(dirname(ws.file)), ...env },
    });
    const add = (deadline) => {
      const added = cli(['add', ...TAKE_HOME, '--platform', 'Email', '--kind', 'take-home', '--deliverable', 'file', '--deadline', deadline]);
      assert.equal(added.status, 0, describeSpawn(added));
    };
    add('2030-01-05T17:00Z');
    const first = ws.text();
    const then = change({ add, text: ws.text, header: first.slice(0, first.lastIndexOf('\n', first.length - 2) + 1) });
    writeFileSync(ws.file, first);
    const submitted = cli(['submit', ...TAKE_HOME, '--submitted-at', '2030-01-04T10:00Z', '--proof', 'sent.txt'],
      { THEN_FILE: ws.file, THEN_TEXT: then }, ['--require', lockHook]);
    return { ws, submitted, then };
  };

  await ok('assessment log: submit uses the deadline another command saved while it waited for the lock', () => {
    const { ws, submitted, then } = submitAfter(({ add, text }) => { add('2030-02-09T17:00Z'); return text(); });
    assert.equal(submitted.status, 0, describeSpawn(submitted));
    assert.ok(ws.text().startsWith(then));
    const row = ws.text().slice(then.length);
    assert.match(row, /2030-02-09/, `the old deadline came back: ${row}`);
    assert.doesNotMatch(row, /2030-01-05/);
  });

  await ok('assessment log: submit is refused when the take-home was undone while it waited for the lock', () => {
    const { ws, submitted, then } = submitAfter(({ header }) => header);
    assert.ok(exitedNonZero(submitted), describeSpawn(submitted));
    assert.match(submitted.stderr, /no logged take-home matches/);
    assert.equal(ws.text(), then, 'nothing is written');
    assert.equal(existsSync(`${ws.file}.lock`), false, 'the lock is given back');
  });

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
