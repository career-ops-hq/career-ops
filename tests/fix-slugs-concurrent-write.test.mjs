// fix-slugs --fix reads portals.yml, works out the new links and writes the whole
// file back. It did so without the lock employers-pick, discover-ats and the web
// app's save hold, so a board one of them added in between was gone, and both
// reported success. It also gave a company the link suggested for its old one when
// that link had been changed while the boards were being checked.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as yaml from 'js-yaml';
import { ROOT, NODE } from './helpers.mjs';
import { computeFixes } from '../fix-slugs.mjs';
import { acquirePipelineLock, withPipelineLock } from '../pipeline-lock.mjs';
import { replaceUserFile } from '../tracker-utils.mjs';

const original = [
  '# User configuration',
  'tracked_companies:',
  '  - name: Fictional Systems',
  '    careers_url: https://jobs.ashbyhq.com/fictional-systems',
  '',
].join('\n');
const added = '  - name: Example Labs\n    careers_url: https://jobs.lever.co/example-labs\n';
// Longer than a slow machine needs to start a command while the test holds the lock.
const PATIENT = { CAREER_OPS_PIPELINE_LOCK_TIMEOUT_MS: '30000' };
const NEW_URL = 'https://job-boards.greenhouse.io/fictionalsystems';

async function until(check, what) {
  const deadline = Date.now() + 15000;
  while (!check()) {
    assert.ok(Date.now() < deadline, `fix-slugs did not reach ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Every company's link in the saved file, by name. */
const links = (portals) => Object.fromEntries(
  yaml.load(readFileSync(portals, 'utf8')).tracked_companies.map((c) => [c.name, c.careers_url]),
);

function fixture(t, { board = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-fix-slugs-concurrent-'));
  const portals = join(dir, 'portals.yml');
  const preload = join(dir, 'preload.mjs');
  const mark = (name) => join(dir, name);
  writeFileSync(portals, original);
  // Only the board answers are stubbed. The CLI, its edit, its write and the lock
  // are real; the hooks say how far the command has come, or hold it there.
  writeFileSync(preload, `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    globalThis.fetch = async (input) => {
      const url = new URL(input);
      if (process.env.CHANGE_LINK) setLink(process.env.CHANGE_LINK);
      if (!${board} || url.hostname !== 'boards-api.greenhouse.io') return new Response('', { status: 404 });
      return Response.json(url.pathname.endsWith('/jobs')
        ? { jobs: [{ id: 1, title: 'Engineer' }] }
        : { name: 'Fictional Systems' });
    };
    const { renameSync, mkdirSync, readFileSync, writeFileSync, existsSync } = fs;
    const mark = (name) => ${JSON.stringify(dir)} + '/' + name + (process.env.RUN ?? '');
    const portals = ${JSON.stringify(portals)};
    const setLink = (url) => writeFileSync(portals, readFileSync(portals, 'utf8')
      .replace(/careers_url: .*/, 'careers_url: ' + url));
    let link = process.env.CHANGE_LINK_AFTER_FIRST_READ;
    fs.readFileSync = (path, ...args) => {
      const text = readFileSync(path, ...args);
      if (link && path === portals) {
        setLink(link);
        link = undefined;
        writeFileSync(mark('changed-after-read'), '');
      }
      return text;
    };
    fs.renameSync = (from, to) => {
      const isPortals = String(to).endsWith('portals.yml');
      if (isPortals && process.env.PAUSE_WRITE) {
        writeFileSync(mark('paused'), '');
        const deadline = Date.now() + 15000;
        while (!existsSync(mark('resume'))) {
          if (Date.now() > deadline) throw new Error('fixture resume timed out');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
      }
      renameSync(from, to);
      if (isPortals) writeFileSync(mark('written'), '');
    };
    fs.mkdirSync = (path, ...args) => {
      try { return mkdirSync(path, ...args); } catch (err) {
        if (String(path).endsWith('portals.yml.lock')) writeFileSync(mark('waiting'), '');
        throw err;
      }
    };
    syncBuiltinESMExports();
  `);

  const env = { ...process.env, CAREER_OPS_ROOT: dir };
  for (const name of Object.keys(env)) {
    if (name.startsWith('CAREER_OPS_PIPELINE_LOCK_')) delete env[name];
  }
  delete env.CAREER_OPS_PORTALS;
  delete env.CAREER_OPS_TRUST_PROXY_EGRESS;
  const children = [];
  t.after(async () => {
    for (const { child } of children) if (child.exitCode === null) child.kill('SIGKILL');
    await Promise.all(children.map(({ done }) => done));
    rmSync(dir, { recursive: true, force: true });
  });
  const start = (args, extraEnv = {}) => {
    const child = spawn(NODE, [
      '--import', pathToFileURL(preload).href, join(ROOT, 'fix-slugs.mjs'), '--file', portals, ...args,
    ], { cwd: ROOT, env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const done = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
    children.push({ child, done });
    return done;
  };
  return { portals, mark, start };
}

test('a board another command is saving while fix-slugs --fix wants to write is kept', async (t) => {
  const f = fixture(t);
  const lock = await acquirePipelineLock(f.portals);
  let done;
  try {
    const text = readFileSync(f.portals, 'utf8');
    done = f.start(['--fix'], PATIENT);
    await until(() => existsSync(f.mark('waiting')) || existsSync(f.mark('written')), 'the lock or its write');
    replaceUserFile(f.portals, text + added);
  } finally {
    lock.release();
  }
  const result = await done;
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Fixed 1 entry/);
  assert.deepEqual(links(f.portals), {
    'Fictional Systems': NEW_URL,
    'Example Labs': 'https://jobs.lever.co/example-labs',
  });
});

test('another command cannot save a board between the read and the write of fix-slugs --fix', async (t) => {
  const f = fixture(t);
  const addBoard = (options) => withPipelineLock(
    f.portals, () => replaceUserFile(f.portals, readFileSync(f.portals, 'utf8') + added), options,
  );
  const done = f.start(['--fix'], { PAUSE_WRITE: '1' });
  await until(() => existsSync(f.mark('paused')), 'its write');
  let busy = false;
  try {
    await addBoard({ timeoutMs: 200, retryMs: 20, maxWaitMs: 200 });
  } catch (err) {
    assert.equal(err.name, 'LockTimeoutError', err.stack);
    busy = true;
  }
  writeFileSync(f.mark('resume'), '');
  const result = await done;
  assert.equal(result.status, 0, result.stderr);
  if (busy) await addBoard();
  assert.deepEqual(links(f.portals), {
    'Fictional Systems': NEW_URL,
    'Example Labs': 'https://jobs.lever.co/example-labs',
  });
  assert.equal(existsSync(`${f.portals}.lock`), false, 'the lock was left behind');
});

test('a link changed while the boards are being checked is kept', async (t) => {
  const f = fixture(t);
  const byHand = 'https://jobs.lever.co/set-by-hand';
  const result = await f.start(['--fix'], { CHANGE_LINK: byHand });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Left alone: Fictional Systems\./);
  assert.doesNotMatch(result.stdout, /Fixed|updated|nothing to do/);
  assert.deepEqual(links(f.portals), { 'Fictional Systems': byHand });
});

test('a link is compared with the one that was checked, not with an earlier read', async (t) => {
  const f = fixture(t);
  // A live board, away for a moment while the command starts, and back before it plans.
  const live = 'https://job-boards.greenhouse.io/live-board';
  writeFileSync(f.portals, original.replace(/careers_url: .*/, `careers_url: ${live}`));
  const result = await f.start(['--fix'], {
    CHANGE_LINK_AFTER_FIRST_READ: 'https://jobs.ashbyhq.com/fictional-systems', CHANGE_LINK: live,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(f.mark('changed-after-read')), 'the link was never changed');
  assert.doesNotMatch(result.stdout, /Fixed|updated/);
  assert.deepEqual(links(f.portals), { 'Fictional Systems': live });
});

test('two --fix runs at once apply a fix once', async (t) => {
  const f = fixture(t);
  const lock = await acquirePipelineLock(f.portals);
  let runs;
  try {
    runs = ['1', '2'].map((RUN) => f.start(['--fix'], { ...PATIENT, RUN }));
    await until(() => ['1', '2'].every((n) => existsSync(f.mark(`waiting${n}`))), 'the lock');
  } finally {
    lock.release();
  }
  const results = await Promise.all(runs);
  for (const r of results) assert.equal(r.status, 0, r.stderr);
  assert.equal(results.filter((r) => /Fixed 1 entry/.test(r.stdout)).length, 1);
  assert.equal(results.filter((r) => /Left alone: Fictional Systems\./.test(r.stdout)).length, 1);
  assert.equal(readFileSync(f.portals, 'utf8').split('slug migrated').length - 1, 1);
});

test('only a company whose own link changed is left alone, also with CRLF line endings', () => {
  const checkedText = [
    'boards:',
    '  - &shared https://jobs.ashbyhq.com/shared',
    'tracked_companies:',
    '  - name: Same',
    '    careers_url: https://jobs.ashbyhq.com/same',
    '  - name: Page',
    '    careers_url: https://jobs.ashbyhq.com/page',
    '  - name: Api',
    '    careers_url: https://example.com/jobs',
    '    api: https://boards-api.greenhouse.io/v1/boards/old/jobs',
    '  - name: Alias',
    '    careers_url: *shared',
    '  - name: Twice',
    '    careers_url: https://jobs.ashbyhq.com/first',
    '  - name: Twice',
    '    careers_url: https://jobs.ashbyhq.com/second',
    '',
  ].join('\n');
  const now = checkedText
    .replace('com/same', 'com/same\n    enabled: false')
    .replace('jobs.ashbyhq.com/page', 'jobs.lever.co/by-hand')
    .replace('boards/old', 'boards/by-hand')
    .replace('com/shared', 'com/by-hand')
    .replace('com/first', 'com/by-hand');
  const checkedEntries = yaml.load(checkedText).tracked_companies;
  const results = ['Same', 'Page', 'Api', 'Alias', 'Twice'].map((name) => (
    { name, status: 'missing', ats: 'ashby', suggested: { ats: 'lever', slug: 'suggested' } }
  ));
  for (const text of [now, now.replace(/\n/g, '\r\n')]) {
    const { text: saved, fixes, changed } = computeFixes(text, results, { checkedEntries });
    assert.deepEqual(fixes.map((x) => x.name), ['Same']);
    assert.deepEqual(changed, ['Page', 'Api', 'Alias', 'Twice']);
    const [same, page, api, ...rest] = yaml.load(saved).tracked_companies;
    assert.equal(same.careers_url, 'https://jobs.lever.co/suggested');
    assert.equal(page.careers_url, 'https://jobs.lever.co/by-hand');
    assert.equal(api.api, 'https://boards-api.greenhouse.io/v1/boards/by-hand/jobs');
    assert.deepEqual(rest.map((c) => c.careers_url), ['by-hand', 'by-hand', 'second'].map((s) => `https://jobs.ashbyhq.com/${s}`));
  }
});

test('a lock that stays busy fails the command without claiming a fix', async (t) => {
  const f = fixture(t);
  const lock = await acquirePipelineLock(f.portals);
  try {
    const result = await f.start(['--fix'], {
      CAREER_OPS_PIPELINE_LOCK_TIMEOUT_MS: '200', CAREER_OPS_PIPELINE_LOCK_MAX_WAIT_MS: '200',
    });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /lock timeout/);
    assert.doesNotMatch(result.stdout, /Fixed|updated/);
    assert.equal(readFileSync(f.portals, 'utf8'), original);
  } finally {
    lock.release();
  }
});

test('a preview, and a --fix with nothing to fix, do not wait for the lock', async (t) => {
  const preview = fixture(t);
  const nothing = fixture(t, { board: false });
  const locks = [await acquirePipelineLock(preview.portals), await acquirePipelineLock(nothing.portals)];
  try {
    const [shown, none] = await Promise.all([preview.start([]), nothing.start(['--fix'])]);
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, /\[dry run\] Would fix 1 entry/);
    assert.equal(none.status, 0, none.stderr);
    assert.match(none.stdout, /nothing to do/);
    for (const f of [preview, nothing]) {
      assert.equal(existsSync(f.mark('waiting')), false);
      assert.equal(readFileSync(f.portals, 'utf8'), original);
    }
  } finally {
    for (const lock of locks) lock.release();
  }
});
