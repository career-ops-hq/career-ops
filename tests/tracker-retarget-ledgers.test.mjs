// tests/tracker-retarget-ledgers.test.mjs — a run reads one tracker, so its
// follow-ups and contacts must be that tracker's, even when the symlink
// CAREER_OPS_TRACKER names is pointed at another tracker before the run ends
// (#9088). A preload moves the link as soon as the tracker is read.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, NODE } from './helpers.mjs';

const HEAD = '# Applications Tracker\n\n'
  + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
  + '|---|---|---|---|---|---|---|---|---|\n';
const contact = (num) => `Ada\tAcme\tRecruiter\t\t\t\t\t${num}\t\n`;

// A file symlink needs a privilege on Windows that CI does not grant.
const opts = { skip: process.platform === 'win32' };

/** Two trackers, a/ and b/, with lane.md linked to a/ until the preload runs. */
function lanes(rows) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'retarget-')));
  for (const dir of ['data', 'a', 'b']) mkdirSync(join(root, dir));
  for (const dir of ['a', 'b']) writeFileSync(join(root, dir, 'applications.md'), HEAD + rows);
  const link = join(root, 'lane.md');
  symlinkSync(join(root, 'a', 'applications.md'), link);
  const preload = join(root, 'retarget.mjs');
  writeFileSync(preload, `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
let moved = false;
for (const name of ['readFileSync', 'openSync']) {
  const real = fs[name];
  fs[name] = (file, ...rest) => {
    const out = real(file, ...rest);
    if (!moved && file === ${JSON.stringify(join(root, 'a', 'applications.md'))}) {
      moved = true;
      fs.unlinkSync(${JSON.stringify(link)});
      fs.symlinkSync(${JSON.stringify(join(root, 'b', 'applications.md'))}, ${JSON.stringify(link)});
    }
    return out;
  };
}
syncBuiltinESMExports();
`);
  const run = (script, args) => {
    const r = spawnSync(NODE, ['--import', pathToFileURL(preload).href, join(ROOT, script), ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: link,
        CAREER_OPS_PROFILE: '', CAREER_OPS_FOLLOWUPS: '', CAREER_OPS_PIPELINE: '', CAREER_OPS_SCAN_HISTORY: '',
      },
    });
    assert.equal(realpathSync(link), join(root, 'b', 'applications.md'), `the preload never moved the link: ${r.stderr}`);
    return r;
  };
  return { root, run };
}

test('set-status seeds the pin beside the tracker it wrote', opts, () => {
  const { root, run } = lanes('| 1 | 2026-10-01 | Acme | Platform Engineer | 4.2/5 | Evaluated | ❌ | — | |\n');
  try {
    const r = run('set-status.mjs', ['1', 'Applied']);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!existsSync(join(root, 'b', 'follow-ups.md')), 'the pin went to the other tracker');
    assert.match(readFileSync(join(root, 'a', 'follow-ups.md'), 'utf8'), /next #1 /);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('close-stale keeps a row its own tracker\'s pin protects', opts, () => {
  const { root, run } = lanes('| 1 | 2026-01-01 | Acme | Platform Engineer | 4.2/5 | Applied | ❌ | — | |\n');
  try {
    writeFileSync(join(root, 'a', 'follow-ups.md'), '# Follow-ups\n\n- next #1 2026-12-01 (set 2026-10-13)\n');
    const r = run('close-stale.mjs', ['--confirm', '--today', '2026-10-24']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(root, 'a', 'applications.md'), 'utf8'), /\| Applied \|/, 'the pinned row was closed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('dedup-tracker moves the ledgers of the tracker it deduplicated', opts, () => {
  const { root, run } = lanes(
    '| 7 | 2026-10-01 | Acme | Platform Engineer | 4.5/5 | Evaluated | ❌ | [40](reports/040-acme.md) |  |\n'
    + '| 9 | 2026-01-02 | Acme | Platform Engineer | 4.0/5 | Applied | ❌ | [40](reports/040-acme.md) |  |\n');
  try {
    for (const dir of ['a', 'b']) {
      writeFileSync(join(root, dir, 'contacts.tsv'), contact(9));
      writeFileSync(join(root, dir, 'follow-ups.md'), '# Follow-ups\n\n- next #9 2026-10-20 (set 2026-10-13)\n');
    }
    const r = run('dedup-tracker.mjs', []);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(root, 'a', 'contacts.tsv'), 'utf8'), contact(7));
    assert.match(readFileSync(join(root, 'a', 'follow-ups.md'), 'utf8'), /moved #9 → #7/);
    assert.equal(readFileSync(join(root, 'b', 'contacts.tsv'), 'utf8'), contact(9), 'the other tracker\'s contacts changed');
    assert.doesNotMatch(readFileSync(join(root, 'b', 'follow-ups.md'), 'utf8'), /#7/, 'the other tracker\'s follow-ups changed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
