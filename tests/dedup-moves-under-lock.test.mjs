// tests/dedup-moves-under-lock.test.mjs — a removed row's contacts, follow-ups
// and interview references reach the kept row when something else writes at the
// same moment (#9721, #9727).
//
// Each race is held open with a real lock instead of a sleep: the test takes the
// contacts lock, so a script that needs it waits there until the test lets go.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';
import { acquirePipelineLock } from '../pipeline-lock.mjs';
import { canonicalizeTrackerPath, trackerLockDirFor } from '../tracker-utils.mjs';

const row = (num, company, score) =>
  `| ${num} | 2026-10-0${num} | ${company} | Platform Engineer | ${score}/5 | Evaluated | ❌ | — | — |`;

// #9 and #5 each match #7, but not each other. One run removes #9 into #7, and
// the next removes #7 into #5.
const CHAIN = [row(9, 'Fernhollow Group', '3.8'), row(7, 'Fernhollow', '4.2'), row(5, 'Fernhollow Technologies', '4.5')];
const PAIR = [row(9, 'Fernhollow', '3.8'), row(7, 'Fernhollow', '4.2')];

function workspace(t, rows, contactOn) {
  const root = mkdtempSync(join(tmpdir(), 'dedup-moves-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  const path = (name) => join(root, 'data', name);
  writeFileSync(path('applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|', ...rows, '',
  ].join('\n'));
  writeFileSync(path('contacts.tsv'), '# name\tcompany\ttype\ttitle\tphone\temail\tlinkedin\ttracker\tnotes\n'
    + (contactOn ? `Pat Example\tFernhollow\trecruiter\t\t\tpat@example.com\t\t${contactOn}\tnote\n` : ''));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const read = (name) => readFileSync(path(name), 'utf8');
  return {
    root, path, env, read,
    lockDir: trackerLockDirFor(canonicalizeTrackerPath(path('applications.md'))),
    numbers: () => read('applications.md').split('\n').filter(l => /^\| \d/.test(l)).map(l => Number(l.split('|')[1])),
    contacts: () => read('contacts.tsv').split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split('\t')[7]),
    run: (extra = {}, args = ['dedup-tracker.mjs']) => {
      const r = spawnSync(process.execPath, [join(ROOT, args[0]), ...args.slice(1)], { cwd: root, env: { ...env, ...extra }, encoding: 'utf8', timeout: 30_000 });
      return { code: r.status, output: r.stdout + r.stderr };
    },
    start: (extra = {}, args = ['dedup-tracker.mjs']) => {
      const child = spawn(process.execPath, [join(ROOT, args[0]), ...args.slice(1)], { cwd: root, env: { ...env, ...extra }, timeout: 30_000 });
      let output = '';
      child.stdout.on('data', c => { output += c; });
      child.stderr.on('data', c => { output += c; });
      return new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', code => resolve({ code, output }));
      });
    },
  };
}

async function until(what, check) {
  for (const end = Date.now() + 15_000; Date.now() < end;) {
    if (check()) return;
    await new Promise(r => setTimeout(r, 25));
  }
  assert.fail(`timed out waiting until ${what}`);
}

test('dedup keeps the tracker locked until the removed row\'s contacts have moved', async t => {
  const w = workspace(t, CHAIN, 9);
  const contacts = await acquirePipelineLock(w.path('contacts.tsv'));
  let first, second;
  try {
    first = w.start();
    await until('the first run has removed #9', () => !w.numbers().includes(9));
    assert.ok(existsSync(w.lockDir), 'the tracker lock was released before the contacts moved');
    second = w.start();
  } finally {
    contacts.release();
  }
  for (const r of await Promise.all([first, second])) assert.equal(r.code, 0, r.output);
  assert.deepEqual(w.numbers(), [5]);
  assert.deepEqual(w.contacts(), ['5']);
});

test('overlapping runs keep each other\'s saved moves', async t => {
  const w = workspace(t, CHAIN, 9);
  const contacts = await acquirePipelineLock(w.path('contacts.tsv'));
  try {
    // Both contact moves fail. The first run gives up before the second does.
    const giveUpAfter = (ms) => ({ CAREER_OPS_PIPELINE_LOCK_TIMEOUT_MS: String(ms), CAREER_OPS_PIPELINE_LOCK_MAX_WAIT_MS: String(ms) });
    const first = w.start(giveUpAfter(1500));
    await until('the first run has removed #9', () => !w.numbers().includes(9));
    const second = w.start(giveUpAfter(3000));
    await Promise.all([first, second]);
  } finally {
    contacts.release();
  }
  assert.deepEqual(w.numbers(), [5]);
  assert.deepEqual(w.contacts(), ['9'], 'premise: no contact has moved yet');
  const retry = w.run();
  assert.equal(retry.code, 0, retry.output);
  assert.deepEqual(w.contacts(), ['5'], retry.output);
});

test('contact-extract saves under the same lock as its last tracker check', async t => {
  const w = workspace(t, PAIR, null);
  writeFileSync(join(w.root, 'reply.txt'), 'Subject: Next steps\nFrom: Sam Example <sam@example.com>\n\nThanks for your time.\n');
  const contacts = await acquirePipelineLock(w.path('contacts.tsv'));
  let extract, dedup;
  try {
    extract = w.start({}, ['contact-extract.mjs', '--file', join(w.root, 'reply.txt'), '--company', 'Fernhollow', '--tracker', '9', '--yes']);
    await until('contact-extract holds the tracker lock', () => existsSync(w.lockDir));
    dedup = w.start();
  } finally {
    contacts.release();
  }
  for (const r of await Promise.all([extract, dedup])) assert.equal(r.code, 0, r.output);
  assert.deepEqual(w.numbers(), [7]);
  assert.deepEqual(w.contacts(), ['7']);
});

test('an interview edit saved while dedup rewrites the file is kept', t => {
  const w = workspace(t, PAIR, null);
  const interviews = w.path('active-interviews.md');
  writeFileSync(interviews, '| Date | Company | Notes |\n|---|---|---|\n| 2026-10-12 | Fernhollow | #9 in tracker |\n');
  // An editor saves just as dedup has written its temp file and is about to rename it.
  const preload = join(w.root, 'edit.mjs');
  writeFileSync(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const write = fs.writeFileSync;
fs.writeFileSync = (path, ...rest) => {
  write(path, ...rest);
  if (/\\.active-interviews\\.md\\..*\\.tmp$/.test(String(path))) fs.appendFileSync(${JSON.stringify(interviews)}, 'Ask about on-call.\\n');
};
syncBuiltinESMExports();
`);
  const r = w.run({ NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` });
  assert.deepEqual(w.numbers(), [7]);
  assert.match(w.read('active-interviews.md'), /Ask about on-call\./);
  assert.match(r.output, /active-interviews references were not moved .*kept for the next run/);
  // The next run finishes the move on top of the edit.
  const next = w.run();
  assert.equal(next.code, 0, next.output);
  assert.match(w.read('active-interviews.md'), /#7 in tracker/);
  assert.match(w.read('active-interviews.md'), /Ask about on-call\./);
  assert.ok(!existsSync(w.path('.dedup-pending-moves.json')));
});
