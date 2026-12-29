// tests/tracker-identity-callers.test.mjs — dedup-tracker and verify-pipeline
// run end to end on row pairs whose identity turns on a pasted JD, a report
// link's #section, or the Via channel (#9195).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT } from './helpers.mjs';

const COLUMNS = ['#', 'Date', 'Company', 'Via', 'Role', 'Score', 'Status', 'PDF', 'Report', 'Notes', 'URL'];
const DEFAULTS = { Date: '2026-10-01', Company: 'Fernhollow Labs', Via: '—', Role: 'Analytics Engineer',
  Score: '4.0/5', Status: 'Evaluated', PDF: '❌', Report: '—', Notes: '—', URL: '—' };

function workspace(t, rows, omit = [], reports = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tracker-identity-callers-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'reports'));
  for (const [name, text] of Object.entries(reports)) writeFileSync(join(root, 'reports', name), text);
  const columns = COLUMNS.filter(c => !omit.includes(c));
  const line = (cells) => `| ${cells.join(' | ')} |`;
  const tracker = join(root, 'applications.md');
  writeFileSync(tracker, [
    '# Applications Tracker', '', line(columns), line(columns.map(() => '---')),
    ...rows.map((r, i) => line(columns.map(c => (c === '#' ? i + 1 : r[c] ?? DEFAULTS[c])))), '',
  ].join('\n'));
  return { root, tracker };
}

/** An environment that keeps every path inside the workspace. An inherited
 * override such as CAREER_OPS_FOLLOWUPS would send writes to the user's files. */
function workspaceEnv(root, tracker) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('CAREER_OPS_')));
  return { ...env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker };
}

/** The tracker rows dedup-tracker leaves. */
function dedupRows(t, rows, omit, reports) {
  const { root, tracker } = workspace(t, rows, omit, reports);
  execFileSync(process.execPath, [join(ROOT, 'dedup-tracker.mjs')], {
    cwd: root, encoding: 'utf8', timeout: 60_000,
    env: workspaceEnv(root, tracker),
  });
  return readFileSync(tracker, 'utf8').split('\n').filter(line => /^\| \d+ \|/.test(line));
}

/** The tracker numbers dedup-tracker leaves. */
const dedup = (...args) => dedupRows(...args).map(line => Number(line.split('|')[1]));

/** verify-pipeline's output, required to have reached its summary. */
function verify(t, rows) {
  const { root, tracker } = workspace(t, rows);
  const { stdout } = spawnSync(process.execPath, [join(ROOT, 'verify-pipeline.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 60_000,
    env: workspaceEnv(root, tracker),
  });
  assert.match(stdout, /Pipeline Health:/);
  return stdout;
}

const jd = (file) => ({ Notes: `Pasted; JD: local:jds/${file}.md` });

test('two different pasted JDs stay two rows in dedup and unflagged in verify', t => {
  const rows = [jd('fernhollow-a'), jd('fernhollow-b')];
  assert.deepEqual(dedup(t, rows), [1, 2]);
  assert.match(verify(t, rows), /No exact duplicates found/);
});

test('one pasted JD, or a JD on one row only, still reads as a duplicate', t => {
  for (const rows of [[jd('fernhollow-a'), jd('fernhollow-a')], [jd('fernhollow-a'), {}]]) {
    assert.equal(dedup(t, rows).length, 1);
    assert.match(verify(t, rows), /Possible duplicates: #1, #2/);
  }
});

test('a row with no JD cannot join two different pasted JDs into one cluster', t => {
  const a = jd('fernhollow-a');
  const b = jd('fernhollow-b');
  for (const rows of [[a, b, {}], [{}, a, b], [a, {}, b]]) {
    const left = dedupRows(t, rows);
    assert.equal(left.length, 2);
    for (const file of ['fernhollow-a', 'fernhollow-b']) {
      assert.equal(left.filter(line => line.includes(`local:jds/${file}.md`)).length, 1);
    }
  }
});

test('one posting URL outranks two captures of its JD', t => {
  const URL = 'https://jobs.example.com/openings/41';
  assert.equal(dedup(t, [{ ...jd('fernhollow-a'), URL }, { ...jd('fernhollow-b'), URL }]).length, 1);
});

test('a #section on a report link names the same report', t => {
  const applied = (Report) => ({ Status: 'Applied', Report });
  assert.equal(dedup(t, [applied('[42](reports/042-fernhollow.md)'), applied('[42](reports/042-fernhollow.md#evaluation)')]).length, 1);
  assert.deepEqual(dedup(t, [applied('[42](reports/042-data.md#evaluation)'), applied('[42](reports/042-platform.md#evaluation)')]), [1, 2]);
});

test('a removed row\'s report stays in Notes unless it is the kept row\'s own file', t => {
  const kept = (a, b) => dedupRows(t, [{ Report: a, Score: '4.5/5' }, { Report: b, Score: '4.0/5' }]);
  const own = '[42](reports/042-fernhollow-data.md)';
  // Two files that reuse one number are two reports.
  const other = kept(own, '[42](reports/042-fernhollow-platform.md)');
  assert.equal(other.length, 1);
  assert.match(other[0], /also evaluated in \[42\]\(reports\/042-fernhollow-platform\.md\)/);
  // One file is one report, with or without a #section.
  const same = kept(own, '[42](reports/042-fernhollow-data.md#evaluation)');
  assert.equal(same.length, 1);
  assert.doesNotMatch(same[0], /also evaluated in/);
});

test('a removed row\'s report is kept whatever form its Report cell takes', t => {
  const kept = (a, b) => dedupRows(t, [{ Report: a, Score: '4.5/5' }, { Report: b, Score: '4.0/5' }]);
  const own = '[42](reports/042-fernhollow-data.md)';
  const cases = [
    // Notes readers need a numbered link, so a cell without one is given it.
    ['reports/043-fernhollow-platform.md', 'also evaluated in [43](reports/043-fernhollow-platform.md)'],
    ['[report](reports/043-fernhollow-platform.md)', 'also evaluated in [43](reports/043-fernhollow-platform.md)'],
    ['[report](<reports/043 set/043-fernhollow.md>)', 'also evaluated in [43](<reports/043 set/043-fernhollow.md>)'],
    // Two links, the first reusing the kept report's number for another file.
    ['[42](reports/042-other.md) [43](reports/043-b.md)', 'also evaluated in [42](reports/042-other.md) [43](reports/043-b.md)'],
  ];
  for (const [report, note] of cases) {
    const rows = kept(own, report);
    assert.equal(rows.length, 1, report);
    assert.ok(rows[0].includes(`; ${note} |`), `${report}\n${rows[0]}`);
  }
  // Nothing is added when the kept row already links the same file, or neither has a report.
  for (const [a, b] of [[own, 'reports/042-fernhollow-data.md'], [`${own} [43](reports/043-b.md)`, '[43](reports/043-b.md)'], [own, '—'], ['—', '—']]) {
    const rows = kept(a, b);
    assert.equal(rows.length, 1, b);
    assert.doesNotMatch(rows[0], /also evaluated in/, b);
  }
});

test('a posting URL is read from a report linked with a #section', t => {
  // Evaluated rows, so only the two different URLs can keep them apart.
  const rows = [
    { Report: '[42](reports/042-fernhollow.md#evaluation)' },
    { Report: '[42](reports/042-fernhollow.md)', URL: 'https://jobs.example.com/openings/77' },
  ];
  const files = { '042-fernhollow.md': '# R\n\n**URL:** https://jobs.example.com/openings/41\n' };
  assert.deepEqual(dedup(t, rows, [], files), [1, 2]);
});

test('a report link in Notes does not lift the Applied/Rejected guard', t => {
  const Notes = 'Report: [42](../reports/042-fernhollow.md).';
  assert.deepEqual(dedup(t, [{ Status: 'Applied', Notes }, { Status: 'Rejected', Notes }], ['Report']), [1, 2]);
  assert.equal(dedup(t, [{ Notes }, { Notes }], ['Report']).length, 1);
});

test('one report sent through two channels keeps both submissions', t => {
  const pair = (viaA, viaB, cell) => [
    { Status: 'Applied', Via: viaA, ...cell }, { Status: 'Rejected', Via: viaB, ...cell },
  ];
  const inNotes = { Notes: 'Report: [42](../reports/042-fernhollow.md).' };
  const inColumn = { Report: '[42](reports/042-fernhollow.md)' };
  assert.deepEqual(dedup(t, pair('Hays', 'Randstad', inNotes), ['Report']), [1, 2]);
  assert.deepEqual(dedup(t, pair('Hays', 'Randstad', inColumn)), [1, 2]);
  assert.deepEqual(dedup(t, pair('—', 'Hays', inColumn)), [1, 2]);
  assert.equal(dedup(t, pair('Hays', 'HAYS', inColumn)).length, 1);
});

test('Check 11 warns on a direct listing and an agency repost with another URL', t => {
  const direct = { URL: 'https://jobs.example.com/openings/41' };
  const agency = { Via: 'Hays', URL: 'https://agency.example.net/roles/9' };
  assert.match(verify(t, [direct, agency]), /Cross-channel duplicate — #1 .* via — AND #2 .* via Hays/);
  const ids = [{ ...direct, Notes: 'Req# A100' }, { ...agency, Notes: 'Req# B200' }];
  assert.match(verify(t, ids), /Via channels consistent/);
});

test('Check 11 names rows that can be one opening, and warns once per opening', t => {
  const role = (Via, req) => ({ Via, Notes: req ? `Req ID: ${req}` : '—' });
  const warnings = (rows) => verify(t, rows).split('\n').filter(line => line.includes('Cross-channel duplicate'))
    .map(line => [...line.matchAll(/#(\d+) /g)].map(m => Number(m[1])));
  // Two openings under one title, each sent directly and through an agency.
  assert.deepEqual(warnings([role('—', 'JR-1001'), role('Hays', 'JR-2002'), role('—', 'JR-2002'), role('Hays', 'JR-1001')]), [[1, 4], [2, 3]]);
  // A row with no job ID could be either opening. It is named with one of them.
  assert.deepEqual(warnings([role('—', null), role('Hays', 'JR-1001'), role('Randstad', 'JR-2002')]), [[1, 2]]);
  // Three channels for one opening stay one warning.
  assert.deepEqual(warnings([role('—', null), role('Hays', null), role('Randstad', null)]), [[1, 2, 3]]);
  // Different openings only.
  assert.deepEqual(warnings([role('—', 'JR-1001'), role('Hays', 'JR-2002')]), []);
});
