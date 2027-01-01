// tests/merge-tracker-unfinished-offer.test.mjs — merge-tracker leaves alone a
// tracker row whose offer batch-state.tsv still marks unfinished.
//
// A batch attempt that was stopped, or that is still running, can have written
// its tracker addition before the runner accepted the result. batch-state.tsv
// then still says `processing` (or `rate_limited` while a retry runs, or
// `paused_rate_limit`). merge-tracker already refuses the row of a report
// number marked `failed`; it took an unfinished offer's row as if the offer had
// finished, from any merge: a later run limited to other offers, or a merge by
// hand. The row now waits, with a warning, while the offer is unfinished. So
// does a row that links no report, in the file named after the offer's id.
import { pass, fail, rmSync, NODE, ROOT } from './helpers.mjs';
import assert from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

const TRACKER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '',
].join('\n');
const HEADER = 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes';
const ROW = `${HEADER}\n7\t2026-10-07\tAcme\tPlatform Engineer\tEvaluated\t4.2/5\t❌\t[7](reports/007-acme-2026-10-07.md)\tok\n`;
const STATE_HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries';
const state = (status, num = '7') => `3\thttps://example.com/job/3\t${status}\t-\t-\t${num}\t-\t-\t0`;

// A worker that skips a posting for a hard rule writes no report, only a row in
// the file named after the offer's id.
const SKIP_ROW = `${HEADER}\n8\t2026-10-07\tGlobex\tField Engineer\tSKIP\tN/A\t❌\t-\tOn-site only\n`;

// The merge reads these from the environment of whoever starts it.
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith('CAREER_OPS_')) delete env[key];

function workspace(file = '007-acme.tsv', content = ROW) {
  const work = mkdtempSync(join(tmpdir(), 'cops-unfinished-'));
  const adds = join(work, 'adds');
  mkdirSync(adds, { recursive: true });
  writeFileSync(join(work, 'applications.md'), TRACKER);
  writeFileSync(join(adds, file), content);
  return {
    run(...stateRows) {
      const stateFile = join(work, 'batch-state.tsv');
      writeFileSync(stateFile, [STATE_HEADER, ...stateRows, ''].join('\n'));
      const r = spawnSync(NODE, [join(ROOT, 'merge-tracker.mjs')], {
        encoding: 'utf-8', timeout: 30000,
        env: { ...env, CAREER_OPS_TRACKER: join(work, 'applications.md'), CAREER_OPS_ADDITIONS: adds, CAREER_OPS_BATCH_STATE: stateFile },
      });
      const merged = join(adds, 'merged');
      return {
        status: r.status,
        out: `${r.stdout}${r.stderr}`,
        pending: readdirSync(adds).filter(f => f.endsWith('.tsv')).sort(),
        archived: existsSync(merged) ? readdirSync(merged).sort() : [],
        rows: readFileSync(join(work, 'applications.md'), 'utf-8').split('\n').filter(l => /^\|\s*\d+\s*\|/.test(l)),
      };
    },
    close: () => rmSync(work, { recursive: true, force: true }),
  };
}

console.log('\nmerge-tracker — the row of an unfinished batch offer waits');

for (const status of ['processing', 'rate_limited', 'paused_rate_limit']) {
  ok(`a row whose report number batch-state marks ${status} is left waiting`, () => {
    const ws = workspace();
    try {
      const r = ws.run(state(status));
      assert.strictEqual(r.rows.length, 0, `merged an unfinished offer's row:\n${r.out}`);
      assert.deepStrictEqual(r.pending, ['007-acme.tsv'], 'the file stays where the next merge looks');
      assert.deepStrictEqual(r.archived, []);
      assert.match(r.out, new RegExp(`Skipping 007-acme\\.tsv: report #7 belongs to an offer batch-state\\.tsv marks "${status}": .* is not merged before batch-state\\.tsv marks the offer completed or skipped`));
      assert.strictEqual(r.status, 0, 'a refusal is a skip, not a failed merge');
    } finally { ws.close(); }
  });
}

ok('the same row merges once the offer is completed', () => {
  const ws = workspace();
  try {
    assert.deepStrictEqual(ws.run(state('processing')).pending, ['007-acme.tsv'], 'premise: held while processing');
    const r = ws.run(state('completed'));
    assert.strictEqual(r.status, 0, r.out);
    assert.strictEqual(r.rows.length, 1, r.out);
    assert.deepStrictEqual(r.pending, []);
    assert.deepStrictEqual(r.archived, ['007-acme.tsv']);
  } finally { ws.close(); }
});

for (const status of ['processing', 'failed']) {
  ok(`a ${status} duplicate of a completed offer does not hold its row`, () => {
    // Same offer, same number: the completed row is the one that counts.
    const ws = workspace();
    try {
      const r = ws.run(state('completed'), state(status, '007'));
      assert.strictEqual(r.rows.length, 1, r.out);
      assert.deepStrictEqual(r.pending, []);
    } finally { ws.close(); }
  });
}

ok('an unfinished offer under another report number does not hold this row', () => {
  const ws = workspace();
  try {
    const r = ws.run(state('completed'), state('processing', '8').replace(/^3\t/, '4\t'));
    assert.strictEqual(r.rows.length, 1, r.out);
    assert.deepStrictEqual(r.pending, []);
  } finally { ws.close(); }
});

ok('a number a completed offer also holds says how to let the completed row in', () => {
  // batch-state.tsv from an older runner that handed one number to two offers.
  const ws = workspace();
  try {
    const r = ws.run(state('processing'), state('completed').replace(/^3\t/, '4\t'));
    assert.deepStrictEqual(r.pending, ['007-acme.tsv'], r.out);
    assert.match(r.out, /also has a "completed" row for #7: .*set report_num to "-" on the "processing" row and re-run/);
  } finally { ws.close(); }
});

for (const status of ['processing', 'rate_limited', 'paused_rate_limit']) {
  ok(`a row that links no report waits while its offer is ${status}`, () => {
    const ws = workspace('3.tsv', SKIP_ROW);
    try {
      const r = ws.run(state(status, '-'));
      assert.strictEqual(r.rows.length, 0, `merged an unfinished offer's row:\n${r.out}`);
      assert.deepStrictEqual(r.pending, ['3.tsv'], 'the file stays where the next merge looks');
      assert.match(r.out, /Skipping 3\.tsv: offer #3 is not finished in batch-state\.tsv/);
      assert.strictEqual(r.status, 0, 'a refusal is a skip, not a failed merge');
    } finally { ws.close(); }
  });
}

ok('that row merges once the offer is skipped, and under another offer\'s name', () => {
  const ws = workspace('3.tsv', SKIP_ROW);
  try {
    assert.deepStrictEqual(ws.run(state('processing', '-')).pending, ['3.tsv'], 'premise: held while processing');
    // Offer 4 is unfinished; the file is offer 3's.
    const r = ws.run(state('skipped', '-'), state('processing', '-').replace(/^3\t/, '4\t'));
    assert.strictEqual(r.status, 0, r.out);
    assert.strictEqual(r.rows.length, 1, r.out);
    assert.deepStrictEqual(r.pending, []);
  } finally { ws.close(); }
});

ok('a row named after an offer with a finished state row too is not held', () => {
  // An id can have more than one state row. Only an offer whose every row is
  // unfinished holds its file back, as for a failed one.
  const ws = workspace('3.tsv', SKIP_ROW);
  try {
    const r = ws.run(state('processing', '-'), state('skipped', '-'));
    assert.strictEqual(r.rows.length, 1, r.out);
    assert.deepStrictEqual(r.pending, []);
  } finally { ws.close(); }
});

ok('a malformed finished report number does not clear the failed one', () => {
  for (const num of ['7e0', '7.0', '0x7']) {
    const ws = workspace();
    try {
      const r = ws.run(state('completed', num), state('failed'));
      assert.strictEqual(r.status, 0, r.out);
      assert.match(r.out, /Skipping 007-acme\.tsv: report #7 is marked "failed"/, `completed row numbered ${num}`);
      assert.strictEqual(r.rows.length, 0, `completed row numbered ${num} let the failed row merge:\n${r.out}`);
    } finally { ws.close(); }
  }
});

ok('a finished report number with leading zeros still matches', () => {
  const ws = workspace();
  try {
    const r = ws.run(state('completed', '007'), state('failed'));
    assert.strictEqual(r.rows.length, 1, r.out);
  } finally { ws.close(); }
});
