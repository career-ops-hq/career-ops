// tests/tracker-duplicate-observed-history.test.mjs — a duplicate tracker row
// keeps the status history only a sync observed when its index id moves
// (#9101).
//
// When two rows share a #, the index gives the second an id past the highest
// number in the file. A status changed by hand is recorded at sync and kept
// across syncs, and before the fix it was kept by that id. Merging a row with a
// higher number, or deleting the other duplicate, moved the id, and the history
// went to whichever application held it next while the duplicate lost its own.
//
// Run:  node --test tests/tracker-duplicate-observed-history.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const ACME = '| 42 | 2026-09-01 | Acme | Backend Engineer | 4.2/5 | Evaluated | ❌ | — | first |';
const BETA = '| 42 | 2026-09-02 | Beta | Data Analyst | 3.9/5 | Applied | ✅ | — | dup |';
const GAMMA = '| 44 | 2026-09-03 | Gamma | Platform Lead | 4.5/5 | Applied | ✅ | — | keep |';
const DELTA = '| 45 | 2026-09-04 | Delta | SRE | 4.0/5 | Evaluated | ❌ | — | new |';

let sqlite = true;
try {
  await import('node:sqlite');
} catch {
  sqlite = false;
}
const SQLITE = { skip: sqlite ? false : 'node:sqlite unavailable' };

function sandbox(rows) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-dup-history-'));
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'batch', 'tracker-additions'), { recursive: true });
  const tracker = join(dir, 'data', 'applications.md');
  writeFileSync(tracker, [
    '# Applications Tracker',
    '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    ...rows,
    '',
  ].join('\n'));
  return { dir, tracker };
}

function run(sb, script, args = []) {
  const r = spawnSync(process.execPath, [join(ROOT, script), ...args], {
    cwd: sb.dir, encoding: 'utf-8', timeout: 60_000,
    env: {
      ...process.env,
      CAREER_OPS_ROOT: sb.dir,
      CAREER_OPS_DATA_DIR: '',
      CAREER_OPS_TRACKER: '',
      CAREER_OPS_TRACKER_DB: '',
      CAREER_OPS_PDF_INDEX: '',
      CAREER_OPS_ADDITIONS: '',
    },
  });
  assert.equal(r.error, undefined, `spawn failed: ${r.error?.message}`);
  assert.equal(r.status, 0, describeSpawn(r, `${script} ${args.join(' ')}`));
  return r.stdout;
}

const sync = (sb) => run(sb, 'tracker.mjs', ['sync']);

// Edits applications.md by hand: no ledger row, so the change is observed at sync.
function edit(sb, from, to) {
  const before = readFileSync(sb.tracker, 'utf-8');
  assert.ok(before.includes(from), `fixture row not found: ${from}`);
  writeFileSync(sb.tracker, before.replace(from, to));
}

// `history --id N` as the heading's company and the event statuses, an event
// observed at sync marked with a trailing `*`.
function history(sb, id) {
  const out = run(sb, 'tracker.mjs', ['history', '--id', String(id)]);
  const [heading, ...lines] = out.trimEnd().split('\n');
  const company = heading.match(/^#\d+ (.+?) — /)?.[1];
  const events = lines.map((line) => {
    const [, status, note] = line.trim().split(/\s{2,}/);
    return note?.includes('observed at sync') ? `${status}*` : status;
  });
  return { company, events };
}

// The issue's first two steps: Beta takes id 45, then a hand edit moves it to
// Interview, which only the index records.
function betaInterviewByHand(rows) {
  const sb = sandbox(rows);
  sync(sb);
  edit(sb, BETA, BETA.replace('| Applied |', '| Interview |'));
  sync(sb);
  assert.deepEqual(history(sb, 45), { company: 'Beta', events: ['Applied', 'Interview*'] });
  return sb;
}

describe('tracker.mjs: a duplicate row keeps its observed history when its id moves (#9101)', SQLITE, () => {
  test('merge-tracker adding the next number: Beta keeps its history, Delta gets none of it', () => {
    const sb = betaInterviewByHand([ACME, BETA, GAMMA]);
    try {
      writeFileSync(join(sb.dir, 'batch', 'tracker-additions', '45-delta.tsv'),
        'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n45\t2026-09-04\tDelta\tSRE\tEvaluated\t4.0/5\t❌\t—\tnew\n');
      run(sb, 'merge-tracker.mjs');
      assert.match(readFileSync(sb.tracker, 'utf-8'), /\| 45 \| 2026-09-04 \| Delta \|/);
      sync(sb);
      assert.deepEqual(history(sb, 45), { company: 'Delta', events: ['Evaluated'] });
      assert.deepEqual(history(sb, 46), { company: 'Beta', events: ['Applied', 'Interview*'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  test('deleting the other duplicate: Beta takes #42 with its own history, not Acme\'s', () => {
    const sb = betaInterviewByHand([ACME, BETA, GAMMA]);
    try {
      edit(sb, ACME, ACME.replace('| Evaluated |', '| Discarded |'));
      sync(sb);
      assert.deepEqual(history(sb, 42), { company: 'Acme', events: ['Evaluated', 'Discarded*'] });
      edit(sb, `${ACME.replace('| Evaluated |', '| Discarded |')}\n`, '');
      sync(sb);
      assert.deepEqual(history(sb, 42), { company: 'Beta', events: ['Applied', 'Interview*'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  test('export --out writing the assigned id into Beta\'s # cell keeps its history', () => {
    const sb = betaInterviewByHand([ACME, BETA, GAMMA]);
    try {
      run(sb, 'tracker.mjs', ['export', '--out', sb.tracker]);
      assert.match(readFileSync(sb.tracker, 'utf-8'), /\| 45 \| 2026-09-02 \| Beta \|/);
      sync(sb);
      assert.deepEqual(history(sb, 45), { company: 'Beta', events: ['Applied', 'Interview*'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  for (const [what, from, to, company] of [
    ['date', '| 2026-09-02 | Beta |', '| 2026-09-06 | Beta |', 'Beta'],
    ['company', '| Beta |', '| Beta Labs |', 'Beta Labs'],
  ]) {
    test(`correcting the ${what} right after export --out keeps Beta's history`, () => {
      // No sync in between: export itself has to record the number it wrote.
      const sb = betaInterviewByHand([ACME, BETA, GAMMA]);
      try {
        run(sb, 'tracker.mjs', ['export', '--out', sb.tracker]);
        edit(sb, from, to);
        sync(sb);
        assert.deepEqual(history(sb, 45), { company, events: ['Applied', 'Interview*'] });
      } finally {
        rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
      }
    });
  }

  // #01 and #1 for one company and role, each with its own hand edit. Both
  // parse as 1; only the date tells them apart once a # cell changes.
  const PADDED = '| 01 | 2026-09-01 | Acme | Backend Engineer | 4.2/5 | Discarded | ❌ | — | first |';
  const PLAIN = '| 1 | 2026-09-05 | Acme | Backend Engineer | 4.2/5 | Interview | ❌ | — | second |';
  function paddedAndPlainByHand() {
    const sb = sandbox([PADDED.replace('| Discarded |', '| Evaluated |'), PLAIN.replace('| Interview |', '| Applied |')]);
    sync(sb);
    edit(sb, PADDED.replace('| Discarded |', '| Evaluated |'), PADDED);
    edit(sb, PLAIN.replace('| Interview |', '| Applied |'), PLAIN);
    sync(sb);
    assert.deepEqual(history(sb, 1), { company: 'Acme', events: ['Evaluated', 'Discarded*'] });
    assert.deepEqual(history(sb, 2), { company: 'Acme', events: ['Applied', 'Interview*'] });
    return sb;
  }

  test('export --out over #01 and #1 keeps each row\'s history apart', () => {
    // Export writes them as 1 and 2, so the first row's new cell is the second
    // row's old one. Compared as written, the histories crossed.
    const sb = paddedAndPlainByHand();
    try {
      run(sb, 'tracker.mjs', ['export', '--out', sb.tracker]);
      assert.match(readFileSync(sb.tracker, 'utf-8'), /\| 2 \| 2026-09-05 \| Acme \|/);
      sync(sb);
      assert.deepEqual(history(sb, 1), { company: 'Acme', events: ['Evaluated', 'Discarded*'] });
      assert.deepEqual(history(sb, 2), { company: 'Acme', events: ['Applied', 'Interview*'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  test('deleting #01 leaves #1 with its own history', () => {
    // Compared by parsed number alone, both rows were one identity and #1
    // took the deleted row's events.
    const sb = paddedAndPlainByHand();
    try {
      edit(sb, `${PADDED}\n`, '');
      sync(sb);
      assert.deepEqual(history(sb, 1), { company: 'Acme', events: ['Applied', 'Interview*'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  // Two rows alike in number, date, company and role, each with its own hand
  // edit. The notes differ here only so that a test can name one of them.
  const TWIN_A = '| 42 | 2026-09-01 | Acme | Backend Engineer | 4.2/5 | Discarded | ❌ | — | first |';
  const TWIN_B = '| 42 | 2026-09-01 | Acme | Backend Engineer | 4.2/5 | Interview | ❌ | — | second |';
  function twinsByHand(a = TWIN_A, b = TWIN_B) {
    const before = [a.replace('| Discarded |', '| Evaluated |'), b.replace('| Interview |', '| Applied |')];
    const sb = sandbox([...before, GAMMA]);
    sync(sb);
    edit(sb, before[0], a);
    edit(sb, before[1], b);
    sync(sb);
    return sb;
  }

  test('identical rows keep their own history while both are there', () => {
    const sb = twinsByHand();
    try {
      appendFileSync(sb.tracker, `${DELTA}\n`);
      sync(sb);
      assert.deepEqual(history(sb, 42), { company: 'Acme', events: ['Evaluated', 'Discarded*'] });
      assert.deepEqual(history(sb, 45), { company: 'Delta', events: ['Evaluated'] });
      assert.deepEqual(history(sb, 46), { company: 'Acme', events: ['Applied', 'Interview*'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  // delete refuses a # on two rows and lists the hash of each.
  function deleteRow(sb, note) {
    const env = { ...process.env, CAREER_OPS_ROOT: sb.dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '', CAREER_OPS_TRACKER_DB: '' };
    const script = join(ROOT, 'tracker.mjs');
    const refused = spawnSync(process.execPath, [script, 'delete', '--num', '42'], { cwd: sb.dir, encoding: 'utf-8', timeout: 60_000, env });
    assert.equal(refused.status, 3, describeSpawn(refused));
    const hashes = [...refused.stderr.matchAll(/--expect-row ([a-f0-9]{64})/g)].map(m => m[1]);
    const at = readFileSync(sb.tracker, 'utf-8').split('\n').filter(l => l.startsWith('| 42 |')).findIndex(l => l.endsWith(`| ${note} |`));
    run(sb, 'tracker.mjs', ['delete', '--num', '42', '--expect-row', hashes[at]]);
  }

  for (const [gone, events] of [['first', ['Applied', 'Interview*']], ['second', ['Evaluated', 'Discarded*']]]) {
    test(`delete --expect-row on the ${gone} of two rows alike in number, date, company and role keeps the other's history`, () => {
      const sb = twinsByHand();
      try {
        deleteRow(sb, gone);
        assert.deepEqual(history(sb, 42), { company: 'Acme', events });
        sync(sb);
        assert.deepEqual(history(sb, 42), { company: 'Acme', events });
      } finally {
        rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
      }
    });
  }

  test('export --out over #01 and #1 alike in every cell but Status keeps each row\'s history', () => {
    // Export writes them as 1 and 2, so the first row now reads like the second
    // one did.
    const a = TWIN_A.replace('| 42 |', '| 01 |');
    const b = TWIN_B.replace('| 42 |', '| 1 |').replace('| second |', '| first |');
    const sb = twinsByHand(a, b);
    try {
      run(sb, 'tracker.mjs', ['export', '--out', sb.tracker]);
      sync(sb);
      assert.deepEqual(history(sb, 1), { company: 'Acme', events: ['Evaluated', 'Discarded*'] });
      assert.deepEqual(history(sb, 45), { company: 'Acme', events: ['Applied', 'Interview*'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  test('a notes edit that gives one twin the other\'s old notes never swaps their histories', () => {
    const sb = twinsByHand();
    try {
      edit(sb, TWIN_B, TWIN_B.replace('| second |', '| third |'));
      edit(sb, TWIN_A, TWIN_A.replace('| first |', '| second |'));
      sync(sb);
      assert.deepEqual(history(sb, 42), { company: 'Acme', events: ['Evaluated', 'Discarded*'] });
      assert.deepEqual(history(sb, 45), { company: 'Acme', events: ['Applied', 'Interview*'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  test('deleting one of two rows alike in every cell but Status drops the history instead of moving it', () => {
    const b = TWIN_B.replace('| second |', '| first |');
    const sb = twinsByHand(TWIN_A, b);
    try {
      edit(sb, `${TWIN_A}\n`, '');
      sync(sb);
      assert.deepEqual(history(sb, 42), { company: 'Acme', events: ['Interview'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  for (const [name, a, b] of [
    ['identical rows', TWIN_A, TWIN_B],
    ['#01 and #1 on one date', TWIN_A.replace('| 42 |', '| 01 |'), TWIN_B.replace('| 42 |', '| 1 |')],
  ]) {
    test(`deleting one of ${name} by hand keeps the other's history when its notes tell it apart`, () => {
      const sb = twinsByHand(a, b);
      try {
        edit(sb, `${a}\n`, '');
        sync(sb);
        const id = Number(b.split('|')[1]);
        assert.deepEqual(history(sb, id), { company: 'Acme', events: ['Applied', 'Interview*'] });
      } finally {
        rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
      }
    });

    test(`export --out over ${name} keeps each row's history`, () => {
      const sb = twinsByHand(a, b);
      try {
        run(sb, 'tracker.mjs', ['export', '--out', sb.tracker]);
        assert.match(readFileSync(sb.tracker, 'utf-8'), /\| 45 \| 2026-09-01 \| Acme \|/);
        sync(sb);
        assert.deepEqual(history(sb, Number(a.split('|')[1])), { company: 'Acme', events: ['Evaluated', 'Discarded*'] });
        assert.deepEqual(history(sb, 45), { company: 'Acme', events: ['Applied', 'Interview*'] });
      } finally {
        rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
      }
    });
  }

  test('a date edit that makes #01 and #1 alike keeps each row\'s own history', () => {
    const sb = paddedAndPlainByHand();
    try {
      edit(sb, '| 01 | 2026-09-01 |', '| 01 | 2026-09-05 |');
      sync(sb);
      // #1 is unchanged, so it pairs with itself and leaves only #01 to pair.
      assert.deepEqual(history(sb, 1), { company: 'Acme', events: ['Evaluated', 'Discarded*'] });
      assert.deepEqual(history(sb, 2), { company: 'Acme', events: ['Applied', 'Interview*'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  test('correcting a duplicate\'s date keeps its history', () => {
    // The date is part of a row's identity, but no other row carries Beta's
    // number, company and role, so a new date alone still names Beta.
    const sb = betaInterviewByHand([ACME, BETA, GAMMA]);
    try {
      edit(sb, '| 2026-09-02 | Beta |', '| 2026-09-06 | Beta |');
      sync(sb);
      assert.deepEqual(history(sb, 45), { company: 'Beta', events: ['Applied', 'Interview*'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  test('a row whose events cannot be matched loses them rather than passing them on', () => {
    // Beta leaves and Delta arrives with Beta's old id in one edit.
    const sb = betaInterviewByHand([ACME, BETA, GAMMA]);
    try {
      edit(sb, `${BETA.replace('| Applied |', '| Interview |')}\n`, '');
      appendFileSync(sb.tracker, `${DELTA}\n`);
      sync(sb);
      assert.deepEqual(history(sb, 45), { company: 'Delta', events: ['Evaluated'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  test('a new application that reuses a deleted row\'s number starts with no history', () => {
    const sb = sandbox([ACME, BETA, GAMMA]);
    try {
      sync(sb);
      edit(sb, GAMMA, GAMMA.replace('| Applied |', '| Interview |'));
      sync(sb);
      edit(sb, GAMMA.replace('| Applied |', '| Interview |'), DELTA.replace('| 45 |', '| 44 |'));
      sync(sb);
      assert.deepEqual(history(sb, 44), { company: 'Delta', events: ['Evaluated'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  test('a sync that overlaps an export indexes the exported file, not the one before it', async (t) => {
    const { DatabaseSync } = await import('node:sqlite');
    const { runTracker } = await import('../tracker.mjs');
    const sb = betaInterviewByHand([ACME, BETA, GAMMA]);
    // The export runs to completion just before this sync gets the write lock.
    const exec = DatabaseSync.prototype.exec;
    let exported = false;
    t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
      if (!exported && sql === 'BEGIN IMMEDIATE') {
        exported = true;
        run(sb, 'tracker.mjs', ['export', '--out', sb.tracker]);
      }
      return exec.call(this, sql);
    });
    const quiet = { write: () => true };
    try {
      const code = await runTracker('sync', [], {
        mdPath: sb.tracker, dbPath: join(sb.dir, 'data', 'applications.db'), stdout: quiet, stderr: quiet,
      });
      assert.equal(code, 0);
      assert.ok(exported);
      assert.deepEqual(history(sb, 45), { company: 'Beta', events: ['Applied', 'Interview*'] });
    } finally {
      t.mock.restoreAll();
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  // Makes the index look like one built before num_cell existed.
  async function dropNumCell(sb) {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(sb.dir, 'data', 'applications.db'));
    db.exec("ALTER TABLE applications DROP COLUMN num_cell; UPDATE meta SET value = '5' WHERE key = 'schema_version'");
    db.close();
  }

  test('an index from before num_cell keeps its history on upgrade', async () => {
    const sb = betaInterviewByHand([ACME, BETA, GAMMA]);
    try {
      await dropNumCell(sb);
      assert.deepEqual(history(sb, 45), { company: 'Beta', events: ['Applied', 'Interview*'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  test('an index from before num_cell keeps Beta\'s history when its id moves in the same sync', async () => {
    const sb = betaInterviewByHand([ACME, BETA, GAMMA]);
    try {
      await dropNumCell(sb);
      appendFileSync(sb.tracker, `${DELTA}\n`);
      assert.deepEqual(history(sb, 45), { company: 'Delta', events: ['Evaluated'] });
      assert.deepEqual(history(sb, 46), { company: 'Beta', events: ['Applied', 'Interview*'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  test('two processes adding num_cell to one index both succeed', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const { openDb } = await import('../tracker.mjs');
    const sb = betaInterviewByHand([ACME, BETA, GAMMA]);
    const path = join(sb.dir, 'data', 'applications.db');
    let raced = false;
    // The other process adds the column right after this one has read the old ones.
    class Raced extends DatabaseSync {
      prepare(sql) {
        const statement = super.prepare(sql);
        if (raced || sql !== 'PRAGMA table_info(applications)') return statement;
        raced = true;
        const columns = statement.all();
        const other = new DatabaseSync(path);
        other.exec('ALTER TABLE applications ADD COLUMN num_cell TEXT');
        other.close();
        return { all: () => columns };
      }
    }
    try {
      await dropNumCell(sb);
      openDb(Raced, path).close();
      assert.ok(raced);
      assert.deepEqual(history(sb, 45), { company: 'Beta', events: ['Applied', 'Interview*'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  test('a row with a number of its own keeps its history when its company is corrected', () => {
    const sb = sandbox([ACME, BETA, GAMMA]);
    try {
      sync(sb);
      edit(sb, GAMMA, GAMMA.replace('| Applied |', '| Interview |'));
      sync(sb);
      edit(sb, '| Gamma |', '| Gamma Labs |');
      sync(sb);
      assert.deepEqual(history(sb, 44), { company: 'Gamma Labs', events: ['Applied', 'Interview*'] });
    } finally {
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });
});
