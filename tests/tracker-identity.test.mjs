// tests/tracker-identity.test.mjs — the tolerance options lib/tracker-identity.mjs
// exposes, where merge-tracker, dedup-tracker and verify-pipeline differ on
// purpose. The scripts' own suites cover each caller end to end; this file
// pins the differences so a later edit cannot quietly make them agree.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTrackerIdentity, roleKey, rolesMatch, reportNumOf } from '../lib/tracker-identity.mjs';

function row(fields) {
  return { num: 1, date: '2026-10-01', company: 'Fernhollow Labs', via: '', role: 'Analytics Engineer',
    status: 'Evaluated', report: '—', notes: '', url: '', ...fields };
}

async function withIdentity(fn) {
  const root = mkdtempSync(join(tmpdir(), 'tracker-identity-'));
  try {
    return await fn(createTrackerIdentity({ reportsRoot: root }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('role tolerance: exact keeps punctuation, folded drops it, fuzzy has no key', () => {
  assert.notEqual(roleKey('Engineer, Data', 'exact'), roleKey('Engineer Data', 'exact'));
  assert.equal(roleKey('Engineer, Data', 'folded'), roleKey('Engineer Data', 'folded'));
  assert.equal(roleKey('  Analytics   Engineer ', 'exact'), 'analytics engineer');
  assert.throws(() => roleKey('Analytics Engineer', 'fuzzy'), /no key/);
  assert.equal(rolesMatch('Senior Analytics Engineer', 'Analytics Engineer', 'exact'), false);
});

test('merge reads a cross-board URL pair as unknown and matches on company and title', async () => {
  await withIdentity(async (identity) => {
    const existing = row({ num: 1, url: 'https://www.indeed.com/viewjob?jk=a1b2c3d4e5f6a7b8' });
    const addition = row({ num: 9, url: 'https://www.linkedin.com/jobs/view/4001' });
    const match = await identity.findDuplicate(addition, [existing], { reportNum: null, csvImport: false, viaColumn: false });
    assert.equal(match.duplicate, existing);
    assert.equal(match.reason, 'fuzzy');
  });
});

test('dedup and verify read the same cross-board pair as two openings', async () => {
  await withIdentity((identity) => {
    const ids = identity.snapshot({ viaColumn: true });
    const indeed = row({ num: 1, url: 'https://www.indeed.com/viewjob?jk=a1b2c3d4e5f6a7b8' });
    const linkedin = row({ num: 2, url: 'https://www.linkedin.com/jobs/view/4001' });
    assert.equal(ids.distinctOpenings(indeed, linkedin), true);
    assert.equal(ids.sameOpening(indeed, linkedin), null);
  });
});

test('dedup compares titles exactly: a seniority word keeps two rows apart', async () => {
  await withIdentity((identity) => {
    const ids = identity.snapshot({ viaColumn: true });
    const a = row({ num: 1 });
    assert.equal(ids.sameOpening(a, row({ num: 2 })), 'title');
    assert.equal(ids.sameOpening(a, row({ num: 2, role: 'Senior Analytics Engineer' })), null);
    // The same tracker number and exact title is one report.
    assert.equal(ids.sameOpening(a, row({ num: 1 })), 'report');
  });
});

test('two blind rows are one employer only through one channel inside the re-post window', async () => {
  await withIdentity((identity) => {
    const ids = identity.snapshot({ viaColumn: true });
    const blind = (fields) => row({ company: '?', via: 'Hays', ...fields });
    assert.equal(ids.sameEmployer(blind({}), blind({ date: '2026-11-15' })), true);
    assert.equal(ids.sameEmployer(blind({}), blind({ via: 'Randstad' })), false);
    assert.equal(ids.sameEmployer(blind({}), blind({ date: '2027-03-01' })), false);
    assert.equal(ids.sameEmployer(blind({}), row({})), false);
    // Two blank channels say nothing when the tracker has a Via column.
    assert.equal(ids.sameEmployer(blind({ via: '' }), blind({ via: '', date: '2026-11-15' })), false);
    const legacy = identity.snapshot({ viaColumn: false });
    assert.equal(legacy.sameEmployer(blind({ via: '' }), blind({ via: '', date: '2026-11-15' })), true);
  });
});

test('one report means one file in the Report cells, not a shared number or a Notes link', async () => {
  await withIdentity((identity) => {
    const ids = identity.snapshot({ viaColumn: true });
    const linked = (n, file) => row({ num: n, status: 'Applied', report: `[42](../reports/${file})` });
    const data = linked(1, '042-acme-data.md');
    assert.equal(ids.sameOpening(data, linked(2, '042-acme-platform.md')), 'title');
    assert.equal(ids.sameOpening(data, linked(2, '042-acme-data.md')), 'report');
    const inNotes = (n) => row({ num: n, status: 'Applied', notes: 'Applied. Report: [42](../reports/042-acme-data.md).' });
    assert.equal(ids.sameOpening(inNotes(1), inNotes(2)), 'title');
    // Dropping a #section keeps the file name's own case.
    const section = (n, file) => row({ num: n, status: 'Applied', report: `[42](../reports/${file}#evaluation)` });
    assert.equal(ids.sameOpening(section(1, '042-acme.MD'), section(2, '042-acme.md')), 'title');
    assert.equal(ids.sameOpening(section(1, '042-acme.md'), section(2, '042-acme.md')), 'report');
    // A quoted destination with a space keys on the whole path.
    const spaced = (n, file) => row({ num: n, status: 'Applied', report: `[${n}](<../reports/Acme roles/${file}>)` });
    assert.equal(ids.sameOpening(spaced(42, '042-data.md'), spaced(43, '043-platform.md')), 'title');
  });
});

test('reportNumOf reads the Report cell, then a Report link in Notes', () => {
  assert.equal(reportNumOf('[42](../reports/042-acme.md)'), 42);
  assert.equal(reportNumOf('—', 'Applied. Report: [7](../reports/007-acme.md).'), 7);
  assert.equal(reportNumOf('—', 'see https://example.com/jobs/12'), null);
});
