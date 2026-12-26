// tests/report-number-ambiguity.test.mjs — one report number, one report.
//
// Report numbers and tracker row numbers are separate counters, and nothing
// stops two report files from carrying the same number: verify-pipeline.mjs
// Check 9 warns about exactly that state ("two files sharing one number still
// warn"). Three CLI readers resolve a number to a file on their own, and none
// of them said anything when the number matched more than one:
//
//   - slugFromReport() in lib/output-names.mjs names an attached PDF after the
//     report's company slug, and returned the alphabetically first match, so a
//     CV attached to Acme's row could be named for Globex;
//   - locateApplyReport() in apply-scope.mjs returned the first `NNN-*.md` it
//     listed, so `openrouter-runner apply --report N` could draft answers from
//     another application's evaluation;
//   - batch-tailor.mjs matched with `startsWith("<num>-")`, which misses the
//     zero-padded file the tracker stores as `042-…` when the row says `42`.
//
// The rule these tests pin: a number that names several reports is reported,
// not silently resolved.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { slugFromReport, findReportName, findReportNames, reportSlugs } from '../lib/output-names.mjs';
import { locateApplyReport } from '../apply-scope.mjs';

function reportsFixture(names) {
  const root = mkdtempSync(join(tmpdir(), 'co-report-ambiguity-'));
  mkdirSync(join(root, 'reports'));
  for (const name of names) writeFileSync(join(root, 'reports', name), '# report\n');
  return root;
}

test('slugFromReport refuses a number that names two reports', () => {
  const root = reportsFixture(['042-acme-2026-01-01.md', '042-globex-2026-02-02.md']);
  try {
    assert.equal(slugFromReport(42, join(root, 'reports')), null, 'an ambiguous number names no company');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('slugFromReport still reads the one report that carries the number', () => {
  const root = reportsFixture(['042-acme-2026-01-01.md', '043-globex-2026-02-02.md']);
  try {
    assert.equal(slugFromReport(42, join(root, 'reports')), 'acme');
    assert.equal(slugFromReport('042', join(root, 'reports')), 'acme');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('locateApplyReport refuses a number that names two reports', () => {
  const root = reportsFixture(['042-acme-2026-01-01.md', '042-globex-2026-02-02.md']);
  try {
    const located = locateApplyReport(root, '42', {
      exists: () => false,
      list: () => ['042-acme-2026-01-01.md', '042-globex-2026-02-02.md'],
    });
    assert.equal(located.ok, false, 'an ambiguous number resolves to nothing');
    assert.equal(located.reason, 'ambiguous');
    assert.deepEqual(located.candidates, ['042-acme-2026-01-01.md', '042-globex-2026-02-02.md']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('locateApplyReport still resolves a number only one report carries', () => {
  const root = reportsFixture(['042-acme-2026-01-01.md']);
  try {
    const located = locateApplyReport(root, '42', {
      exists: () => false,
      list: () => ['042-acme-2026-01-01.md', '043-globex-2026-02-02.md'],
    });
    assert.equal(located.ok, true);
    assert.equal(located.path, join(root, 'reports', '042-acme-2026-01-01.md'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('findReportName matches a zero-padded file for an unpadded row number', () => {
  // batch-tailor reads the tracker row's number (often unpadded) and looked for
  // `startsWith("<num>-")`, so `042-acme-…md` was invisible to it and the worker
  // was told there is no report at all.
  const names = ['042-acme-2026-01-01.md', '043-globex-2026-02-02.md'];
  assert.equal(findReportName(42, names), '042-acme-2026-01-01.md');
  assert.equal(findReportName('042', names), '042-acme-2026-01-01.md');
  assert.equal(findReportName(43, names), '043-globex-2026-02-02.md');
  assert.equal(findReportName(44, names), null);
});

test('findReportName refuses a number that names two reports', () => {
  const names = ['042-acme-2026-01-01.md', '042-globex-2026-02-02.md'];
  assert.equal(findReportName(42, names), null);
});

// A reservation sentinel is not a report. reserve-report-num.mjs writes
// `042-RESERVED.md` beside the report before the worker runs and removes it on
// `--release`, so for the whole length of a run every single report has a
// second file carrying its number. Counting that pair as two made a number
// that names exactly one report unresolvable.
test('a reservation sentinel beside the report keeps the number resolvable', () => {
  const names = ['042-acme-2026-01-01.md', '042-RESERVED.md'];
  const root = reportsFixture(names);
  try {
    assert.equal(findReportName(42, names), '042-acme-2026-01-01.md', 'the sentinel made one report look like two');
    assert.deepEqual(findReportNames(42, names), ['042-acme-2026-01-01.md']);
    assert.equal(slugFromReport(42, join(root, 'reports')), 'acme');
    const located = locateApplyReport(root, '42', { exists: () => false, list: () => names });
    assert.equal(located.ok, true, 'the reservation refused a number that names one report');
    assert.equal(located.path, join(root, 'reports', '042-acme-2026-01-01.md'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('locateApplyReport ignores a stray backup beside the report', () => {
  const names = ['042-acme-2026-01-01.md', '042-acme-2026-01-01.md.bak'];
  const root = reportsFixture(names);
  try {
    const located = locateApplyReport(root, '42', { exists: () => false, list: () => names });
    assert.equal(located.ok, true, 'a backup refused a number that names one report');
    assert.equal(located.path, join(root, 'reports', '042-acme-2026-01-01.md'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The shared-number case has to be distinguishable from the missing one:
// check-output-names.mjs said "no report numbered 042" when two files carry it.
test('reportSlugs counts every report so a shared number is not called missing', () => {
  const root = reportsFixture(['042-acme-2026-01-01.md', '042-globex-2026-02-02.md']);
  try {
    assert.deepEqual(reportSlugs(42, join(root, 'reports')), ['acme', 'globex']);
    assert.equal(slugFromReport(42, join(root, 'reports')), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const empty = reportsFixture(['043-globex-2026-02-02.md']);
  try {
    assert.deepEqual(reportSlugs(42, join(empty, 'reports')), []);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
