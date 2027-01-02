// A worker that writes its report but no tracker addition, or one the merge
// will refuse, used to finish as a clean "✅ Completed". Its report then never
// got a tracker row, and the only sign was a later "Orphan report" warning from
// verify-pipeline that does not name the offer. The offer stays completed (the
// report is real, and a rerun would pay for a second evaluation), but the
// runner now says what is wrong with the addition, keeps that in the state
// row's error cell, and lists the offer in the batch summary.
//
// The fixtures run the runner's real result-handling code, as in
// batch-dealbreaker-skip.test.mjs, and the real merge-tracker.mjs on the same
// additions: for each fixture, the runner flags a file only when the merge
// refuses it too.
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, readdirSync, existsSync, chmodSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { ROOT, pass, fail, rmSync, getBash, installHeadlessLaunch } from './helpers.mjs';

console.log('\nBatch: completed without a valid tracker addition');
const read = (path) => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n');
const runner = read('batch/batch-runner.sh');
const resultStart = runner.indexOf('    local worker_result_json\n');
const resultEnd = runner.indexOf('\n  elif [[ "$terminal_failure_recorded"', resultStart);
assert(resultStart >= 0 && resultEnd > resultStart, 'runner result-handling boundaries');
const resultCode = runner.slice(resultStart, resultEnd);
const functionCode = (name) => {
  const match = runner.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'));
  assert(match, `runner function ${name}`);
  return match[0];
};
const work = mkdtempSync(join(tmpdir(), 'career-batch-rowless-'));
const check = (name, fn) => {
  try { fn(); pass(name); } catch (error) { fail(`${name}: ${error.message}`); }
};

const URL = 'https://jobs.example.test/acme/1';
const HEADER = 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl';
const REPORT = '042-acme-example-2026-01-31.md';
const row = (over = {}) => {
  const f = { num: '42', date: '2026-01-31', company: 'Acme Example', role: 'Data Engineer', status: 'Evaluated', score: '4.1/5', pdf: '❌', report: `[42](reports/${REPORT})`, notes: 'Fictional fixture', url: URL, ...over };
  return [f.num, f.date, f.company, f.role, f.status, f.score, f.pdf, f.report, f.notes, f.url].join('\t');
};
const VALID = `${HEADER}\n${row()}\n`;
const completedPayload = { status: 'completed', id: '1', score: 4.1, error: null };

try {
  mkdirSync(join(work, 'reports'));
  const harness = join(work, 'result.sh');
  writeFileSync(harness, `set -euo pipefail
cd "$(dirname "$0")"
PROJECT_DIR=${JSON.stringify(ROOT)}
REPORTS_DIR="$PWD/reports"
TRACKER_DIR="$PWD/tracker-additions"
LOGS_DIR="$PWD/logs"
DISCARD_LOG="$LOGS_DIR/discard.log"
mkdir -p "$TRACKER_DIR" "$LOGS_DIR"
log_file="$PWD/worker.log"
MAX_RETRIES=2
MIN_SCORE=0
RECOVERY_DIR="$PWD/recovery"
update_state() { printf '%s\\n' "$@" > state; }
append_recovery_record() { printf '%s\\n' "$@" > recovery; }
sleep() { :; }
${functionCode('update_state_retrying')}
${functionCode('has_report_file')}
${functionCode('tracker_addition_problem')}
${functionCode('log_discard')}
release_report_num() { printf '%s' "$1" > released; }
apply_ats_comp() { :; }
is_decimal_number() { [[ "$1" =~ ^[0-9]+([.][0-9]+)?$ ]]; }
handle_result() {
  local id=1 url=${URL} started_at=start completed_at=end report_num=042 retries=0
${resultCode}
}
handle_result
`);
  const handle = ({ tsv, name = '1.tsv', others = {} } = {}) => {
    for (const f of ['state', 'recovery', 'released']) rmSync(join(work, f), { force: true });
    rmSync(join(work, 'tracker-additions'), { recursive: true, force: true });
    mkdirSync(join(work, 'tracker-additions'), { recursive: true });
    for (const f of readdirSync(join(work, 'reports'))) rmSync(join(work, 'reports', f), { force: true });
    writeFileSync(join(work, 'reports', REPORT), '# Fictional report\n');
    if (tsv !== undefined) writeFileSync(join(work, 'tracker-additions', name), tsv);
    for (const [other, text] of Object.entries(others)) writeFileSync(join(work, 'tracker-additions', other), text);
    writeFileSync(join(work, 'worker.log'), `\`\`\`json\n${JSON.stringify(completedPayload)}\n\`\`\`\n`);
    const res = spawnSync(getBash(), [harness], { encoding: 'utf8', timeout: 30000 });
    return {
      status: res.status,
      output: res.stdout + res.stderr,
      fields: existsSync(join(work, 'state')) ? readFileSync(join(work, 'state'), 'utf8').trimEnd().split('\n') : [],
    };
  };

  // What the real merge does with the same file: 'merged' or 'refused'.
  const mergeVerdict = (tsv) => {
    const root = mkdtempSync(join(tmpdir(), 'career-batch-rowless-merge-'));
    try {
      const additions = join(root, 'additions');
      for (const d of ['data', 'reports', additions, join(root, 'batch')]) mkdirSync(isAbsolute(d) ? d : join(root, d), { recursive: true });
      const tracker = join(root, 'data', 'applications.md');
      writeFileSync(tracker, '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|------|---------|------|-------|--------|-----|--------|-------|-----|\n');
      writeFileSync(join(root, 'reports', REPORT), '# Fictional report\n\n**Score:** 4.1/5\n');
      writeFileSync(join(root, 'batch', 'batch-state.tsv'), 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n');
      writeFileSync(join(additions, '1.tsv'), tsv);
      const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker, CAREER_OPS_ADDITIONS: additions,
        CAREER_OPS_BATCH_STATE: join(root, 'batch', 'batch-state.tsv'), CAREER_OPS_REPORTS_DIR: join(root, 'reports') };
      delete env.CAREER_OPS_DATA_DIR;
      const res = spawnSync(process.execPath, [join(ROOT, 'merge-tracker.mjs')], { encoding: 'utf8', env, timeout: 60000 });
      return /\| Acme Example \|/.test(readFileSync(tracker, 'utf8')) ? 'merged' : `refused: ${(res.stdout + res.stderr).split('\n').find((l) => l.includes('Skipping')) ?? ''}`;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  check('a completed offer with a valid addition is a clean completion', () => {
    const { status, fields, output } = handle({ tsv: VALID });
    assert.equal(status, 0, output);
    assert.equal(fields[2], 'completed');
    assert.equal(fields[7], '-');
    assert.match(output, /✅ Completed \(score: 4\.1, report: 042\)/);
    assert.equal(mergeVerdict(VALID), 'merged');
  });

  check('an addition named after the report number counts as the offer\'s addition', () => {
    const { fields, output } = handle({ tsv: VALID, name: '042-acme-example.tsv' });
    assert.equal(fields[7], '-', output);
  });

  check('a failed attempt\'s malformed id-named file does not hide this attempt\'s report-number addition', () => {
    const { fields, output } = handle({ tsv: VALID, name: '042-acme-example.tsv', others: { '1.tsv': `${row()}\n` } });
    assert.equal(fields[7], '-', output);
    assert.match(output, /✅ Completed \(score: 4\.1, report: 042\)/);
  });

  check('an id-named file an earlier attempt left does not count for this attempt\'s report', () => {
    const stale = `${HEADER}\n${row({ num: '41', report: '[41](reports/041-acme-example-2026-01-30.md)' })}\n`;
    const { status, fields, output } = handle({ tsv: stale });
    assert.equal(status, 0, output);
    assert.equal(fields[2], 'completed', output);
    assert.equal(fields[7], 'no valid tracker addition: tracker addition links report 041, not 042 (1.tsv)');
    assert.doesNotMatch(output, /✅/);
  });

  check('a report link without the leading zeros is still this attempt\'s', () => {
    const { fields, output } = handle({ tsv: `${HEADER}\n${row({ report: `[42](reports/${REPORT.slice(1)})` })}\n` });
    assert.equal(fields[7], '-', output);
  });

  check('the link destination decides which report it is, not the label', () => {
    const current = handle({ tsv: `${HEADER}\n${row({ report: `[reports/041-old.md](reports/${REPORT})` })}\n` });
    assert.equal(current.fields[7], '-', current.output);
    const earlier = handle({ tsv: `${HEADER}\n${row({ report: `[reports/${REPORT}](reports/041-old.md)` })}\n` });
    assert.equal(earlier.fields[7], 'no valid tracker addition: tracker addition links report 041, not 042 (1.tsv)', earlier.output);
  });

  const bad = [
    ['no addition at all', undefined, /^no tracker addition file \(1\.tsv or 042-\*\.tsv\)$/],
    ['an addition with no header row', `${row()}\n`, /^tracker addition has no header row \(1\.tsv\)$/],
    ['an addition with two data rows', `${HEADER}\n${row()}\n${row({ num: '43' })}\n`, /^tracker addition has 2 data rows, not 1 \(1\.tsv\)$/],
    ['an addition with a blank required cell', `${HEADER}\n${row({ company: '' })}\n`, /^tracker addition leaves company empty \(1\.tsv\)$/],
    ['an addition whose header lacks a required column', `${HEADER.replace('\tscore', '')}\n${row().replace('\t4.1/5', '')}\n`, /^tracker addition header lacks score \(1\.tsv\)$/],
    ['an empty addition', '', /^empty tracker addition \(1\.tsv\)$/],
  ];
  for (const [label, tsv, reason] of bad) {
    check(`${label}: the offer completes, flagged, and the merge refuses the same file`, () => {
      const { status, fields, output } = handle({ tsv });
      assert.equal(status, 0, output);
      assert.equal(fields[2], 'completed', output);
      assert.equal(fields[5], '042');
      assert.equal(fields[6], '4.1');
      assert.equal(fields.length, 9, 'the reason cannot split the state row');
      assert.ok(fields[7].startsWith('no valid tracker addition: '), fields[7]);
      assert.match(fields[7].slice('no valid tracker addition: '.length), reason);
      assert.equal(readFileSync(join(work, 'released'), 'utf8'), '042', 'the report on disk now holds the number');
      assert.match(output, /⚠️ {2}Completed \(score: 4\.1, report: 042\), but .*: the tracker gets no row for it/);
      assert.doesNotMatch(output, /✅/);
      if (tsv !== undefined) assert.match(mergeVerdict(tsv), /^refused/);
    });
  }

  const STATE_HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries';
  const flagged = (id, completedAt, report) => `${id}\thttps://jobs.example.test/acme/${id}\tcompleted\ts\t${completedAt}\t${report}\t4.1\tno valid tracker addition: no tracker addition file (${id}.tsv or ${report}-*.tsv)\t0`;

  check('the batch summary lists this run\'s offers that completed without a tracker row, not older ones', () => {
    const state = join(work, 'summary-state.tsv');
    writeFileSync(state, [
      STATE_HEADER,
      flagged(1, '2026-01-30T10:00:00Z', '041'),
      flagged(2, '2026-01-31T12:00:05Z', '042'),
      '3\thttps://jobs.example.test/acme/3\tcompleted\ts\t2026-01-31T12:00:06Z\t043\t3.9\t-\t0',
    ].join('\n') + '\n');
    const script = join(work, 'summary.sh');
    writeFileSync(script, `set -euo pipefail
STATE_FILE=${JSON.stringify(state)}
BATCH_DIR=${JSON.stringify(work)}
BATCH_STARTED_AT=2026-01-31T12:00:00Z
is_decimal_number() { [[ "$1" =~ ^[0-9]+([.][0-9]+)?$ ]]; }
${functionCode('effective_state_rows')}
${functionCode('print_summary')}
print_summary
`);
    const res = spawnSync(getBash(), [script], { encoding: 'utf8', timeout: 30000, env: { ...process.env, LC_ALL: 'C' } });
    const out = res.stdout + res.stderr;
    assert.equal(res.status, 0, out);
    assert.match(out, /Total: 3 \| Completed: 3/, out);
    assert.match(out, /Completed without a tracker row: 1 \(the report is kept; fix or write the offer's batch\/tracker-additions\/ file, then run node merge-tracker\.mjs\)/, out);
    assert.match(out, /  #2 https:\/\/jobs\.example\.test\/acme\/2 — report 042: no tracker addition file \(2\.tsv or 042-\*\.tsv\)/, out);
    assert.doesNotMatch(out, /#1 https|#3 https/, 'an earlier run\'s flag and a clean completion are not listed');
  });

  check('a run with nothing pending does not list an earlier run\'s flagged offer', () => {
    const dir = mkdtempSync(join(tmpdir(), 'career-batch-rowless-summary-'));
    try {
      const batchDir = join(dir, 'batch');
      mkdirSync(batchDir, { recursive: true });
      for (const d of ['reports', 'data']) mkdirSync(join(dir, d), { recursive: true });
      const copy = join(batchDir, 'batch-runner.sh');
      writeFileSync(copy, runner);
      installHeadlessLaunch(dir);
      chmodSync(copy, 0o755);
      writeFileSync(join(batchDir, 'batch-prompt.md'), 'Fixture prompt for {{URL}} {{ID}}\n');
      writeFileSync(join(batchDir, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://jobs.example.test/acme/1\tfixture\t-\n');
      writeFileSync(join(batchDir, 'batch-state.tsv'), `${STATE_HEADER}\n${flagged(1, '2026-01-30T10:00:00Z', '041')}\n`);
      // check_prerequisites wants the worker CLI on PATH before it looks for
      // pending offers. Nothing is pending, so this stub never runs.
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
      const env = { ...process.env, LC_ALL: 'C', PATH: `${bin}${delimiter}${process.env.PATH}` };
      const res = spawnSync(getBash(), [copy], { cwd: dir, encoding: 'utf8', timeout: 60000, env });
      const out = res.stdout + res.stderr;
      assert.match(out, /No offers to process\./, out);
      assert.match(out, /Total: 1 \| Completed: 1/, out);
      assert.doesNotMatch(out, /Completed without a tracker row/, out);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
