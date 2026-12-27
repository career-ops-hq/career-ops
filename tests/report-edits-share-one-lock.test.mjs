// tests/report-edits-share-one-lock.test.mjs — two commands that change one
// report at the same time keep both changes.
//
// Three commands read a report, change their own part and write it all back:
// application-answers, debrief-sync and evaluation-cache --invalidate. They
// locked under different names, so the later write put back the part the other
// had just changed, and both reported success.
//
// Each pair is stopped at the worst moment: the first command has read the
// report and is about to write it when the second one runs.
//
// Run:  node --test tests/report-edits-share-one-lock.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { NODE, ROOT, rmSync } from './helpers.mjs';
import * as identity from '../listing-fingerprint.mjs';

const URL = 'https://boards.greenhouse.io/example/jobs/12345';
const HOUR = 60 * 60 * 1000;
const REPORT = '007-northwind-2026-01-05.md';

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'cops-report-edits-'));
  const report = join(root, 'reports', REPORT);
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  const fingerprint = identity.computeListingFingerprint({
    url: URL, strong: { ats_provider: 'greenhouse', board_slug: 'example', posting_id: '12345' },
  });
  const file = (name, value) => { writeFileSync(join(root, name), JSON.stringify(value)); return join(root, name); };
  writeFileSync(join(root, 'data', 'applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    `| 7 | 2026-01-05 | Northwind | Platform Engineer | 4.2/5 | Interview | — | [7](reports/${REPORT}) | screen done |`, '',
  ].join('\n'));
  writeFileSync(report, `# Evaluation: Northwind — Platform Engineer

**Score:** 4.2/5
**URL:** ${URL}

## Machine Summary

\`\`\`yaml
company: "Northwind"
role: "Platform Engineer"
score: 4.2
final_decision: "Apply"
hard_stops: []
job_facts_cache: ${JSON.stringify({ schema_version: 1, listing_fingerprint: fingerprint, captured_at: new Date(Date.now() - HOUR).toISOString(), invalidated_at: null })}
\`\`\`
`);

  const commands = {
    answers: ['application-answers.mjs', '--report', report, '--state', 'filled', '--date', '2026-01-10',
      '--input', file('answers.json', { freeText: [{ question: 'Why us?', answer: 'I like maps.' }] })],
    debrief: ['debrief-sync.mjs', '--app', '7', '--dealbreaker', 'No on-site roles'],
    cache: ['evaluation-cache.mjs', '--invalidate', '--reports', join(root, 'reports'),
      '--identity', file('identity.json', fingerprint),
      '--liveness', file('liveness.json', { url: URL, listing_fingerprint: fingerprint, result: 'expired', code: 'expired_body', checked_at: new Date().toISOString() })],
  };
  // `patch`: the body of a preload script. It can use fs, the report's name and
  // mark(name), which leaves a file this test can see.
  const start = (name, patch = '') => {
    const preload = join(root, `${name}.cjs`);
    writeFileSync(preload, `const fs = require('fs'); const report = ${JSON.stringify(REPORT)};
const mark = (name) => fs.closeSync(fs.openSync(${JSON.stringify(root)} + '/' + name, 'w'));
${patch}
require('module').syncBuiltinESMExports();
`);
    const [script, ...args] = commands[name];
    const child = spawn(NODE, ['--require', preload, join(ROOT, script), ...args], {
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '', CAREER_OPS_FOLLOWUPS: '', CAREER_OPS_PROFILE: '' },
    });
    const run = { out: '', ended: false };
    child.stdout.on('data', (d) => { run.out += d; });
    child.stderr.on('data', (d) => { run.out += d; });
    run.done = new Promise((resolve) => child.on('close', (code) => { run.ended = true; resolve(code); }));
    return run;
  };
  const until = async (what, ready) => {
    for (const end = Date.now() + 60_000; !ready();) {
      if (Date.now() > end) throw new Error(`no ${what} after 60 s`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  return {
    root, report, start, until, text: () => readFileSync(report, 'utf-8'),
    seen: (name) => existsSync(join(root, name)),
    go: () => writeFileSync(join(root, 'go'), ''),
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}

// Stop right before the report is written, until the test says go.
const PAUSE = `const { renameSync, writeFileSync } = fs;
const pause = (to) => {
  // By name: the temp folder can be spelled two ways (/var, /private/var).
  if (!String(to).endsWith(report) || fs.existsSync(${'`${__dirname}/stopped`'})) return;
  mark('stopped');
  for (const end = Date.now() + 60_000; !fs.existsSync(${'`${__dirname}/go`'}) && Date.now() < end;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
};
fs.renameSync = (from, to) => { pause(to); renameSync(from, to); };
fs.writeFileSync = (to, ...rest) => { pause(to); writeFileSync(to, ...rest); };`;
// Say when a lock is found taken.
const NOTE_WAIT = `const { mkdirSync } = fs;
fs.mkdirSync = (dir, ...rest) => { try { return mkdirSync(dir, ...rest); } catch (err) { if (String(dir).endsWith('.lock')) mark('waiting'); throw err; } };`;

const EDITS = {
  answers: /## Application Answers[\s\S]*I like maps\./,
  debrief: /final_decision: "Skip"[\s\S]*No on-site roles/,
  cache: /"invalidated_at":"\d{4}-/,
};

for (const first of Object.keys(EDITS)) {
  for (const second of Object.keys(EDITS)) {
    if (first === second) continue;
    test(`${second} while ${first} is about to write the report: both changes stay`, async () => {
      const ws = workspace();
      try {
        const a = ws.start(first, PAUSE);
        await ws.until(`stop in ${first} (${a.out})`, () => ws.seen('stopped') || a.ended);
        assert.equal(a.ended, false, a.out);
        const b = ws.start(second, NOTE_WAIT);
        await ws.until(`wait or end of ${second}`, () => ws.seen('waiting') || b.ended);
        ws.go();
        assert.equal(await a.done, 0, a.out);
        assert.equal(await b.done, 0, b.out);
        assert.match(ws.text(), EDITS[first], `the change of ${first} is lost`);
        assert.match(ws.text(), EDITS[second], `the change of ${second} is lost`);
        assert.deepEqual(readdirSync(join(ws.root, 'reports')), [REPORT], 'no lock or temporary file stays');
      } finally { ws.close(); }
    });
  }
}

test('a report that stays busy is left alone, and the command says so', async () => {
  const ws = workspace();
  try {
    const before = ws.text();
    // Two more reports on the same posting: one busy as well, one free.
    const busyCopy = join(ws.root, 'reports', '008-northwind-2026-01-06.md');
    const freeCopy = join(ws.root, 'reports', '009-northwind-2026-01-07.md');
    for (const copy of [busyCopy, freeCopy]) writeFileSync(copy, before);
    for (const report of [ws.report, busyCopy]) {
      mkdirSync(`${report}.lock`);
      writeFileSync(join(`${report}.lock`, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'test', started_at: new Date().toISOString() }));
    }
    // debrief-sync and the invalidation share the tracker lock: one at a time.
    const answers = ws.start('answers');
    const debrief = ws.start('debrief');
    assert.equal(await answers.done, 1, answers.out);
    assert.match(answers.out, /report is busy/);
    assert.equal(await debrief.done, 1, debrief.out);
    assert.match(debrief.out, /report is busy/);
    const cache = ws.start('cache', `const { mkdirSync } = fs;
fs.mkdirSync = (dir, ...rest) => { if (String(dir).endsWith('008-northwind-2026-01-06.md.lock')) fs.appendFileSync(${JSON.stringify(join(ws.root, 'tries'))}, 'x'); return mkdirSync(dir, ...rest); };`);
    assert.equal(await cache.done, 3, cache.out);
    const said = JSON.parse(cache.out);
    assert.equal(said.status, 'invalidated-partial');
    assert.equal(said.stamped.length, 1);
    assert.match(said.stamped[0], /009-northwind/, 'the free report is still marked');
    assert.match(readFileSync(freeCopy, 'utf-8'), EDITS.cache);
    assert.deepEqual(said.skipped.map((s) => s.reason), Array(2).fill('another command is changing the report; run it again'));
    // The first busy report used up the time: the second one is not waited for.
    // With no time left the lock is still tried up to three times, depending on
    // when a 0 ms sleep wakes. A full wait tries it about 200 times.
    const tries = readFileSync(join(ws.root, 'tries'), 'utf-8').length;
    assert.ok(tries <= 10, `the second busy report was tried ${tries} times`);
    assert.equal(readFileSync(busyCopy, 'utf-8'), before);
    assert.equal(ws.text(), before);
    assert.doesNotMatch(readFileSync(join(ws.root, 'data', 'applications.md'), 'utf-8'), /Dealbreaker/);
  } finally { ws.close(); }
});

test('a folder that cannot be written is not called busy', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const ws = workspace();
  const reports = join(ws.root, 'reports');
  try {
    chmodSync(reports, 0o555);
    for (const name of Object.keys(EDITS)) {
      const started = Date.now();
      const run = ws.start(name);
      assert.equal(await run.done, 1, run.out);
      // evaluation-cache reports every file error with one general line.
      assert.match(run.out, name === 'cache' ? /unavailable report files/ : /cannot be locked \(EACCES\)/);
      assert.ok(Date.now() - started < 30_000, `${name} waited too long`);
    }
  } finally { chmodSync(reports, 0o755); ws.close(); }
});
