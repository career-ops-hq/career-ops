// tests/blacklist-legal-forms.test.mjs: a company row matches the feed's label when one of
// the two adds a legal form ("Acme" and "Acme Inc.").
//
// Run:  node --test tests/blacklist-legal-forms.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { findBlacklistEntry, parseBlacklist } from '../scan.mjs';

const URL_ON_LEVER = 'https://jobs.lever.co/x/1';
const list = (...rows) => parseBlacklist(
  ['| Company | Since | Scope | Reason |', '|---|---|---|---|', ...rows.map((row) => `| ${row} |`)].join('\n'),
);
const reason = (blacklist, company, url = URL_ON_LEVER) => findBlacklistEntry(blacklist, company, url)?.reason ?? null;

test('a legal form on one side only still matches', () => {
  for (const [row, company] of [
    ['Acme', 'Acme Inc.'],
    ['Acme', 'Acme, LLC'],
    ['Acme', 'Acme L.L.C.'],
    ['Acme GmbH', 'Acme'],
    ['Acme Corp', 'Acme'],
    ['Acme', 'ACME GmbH & Co. KG'],
  ]) {
    assert.equal(reason(list(`${row} | 2026-01-15 | company | listed`), company), 'listed', `${row} / ${company}`);
  }
});

test('a word that is not a legal form names another company', () => {
  for (const [row, company] of [
    ['Acme', 'Acme Robotics'],
    ['Acme', 'Acme Technologies'],
    ['Acme', 'Acme Group'],
    ['Acme Robotics Inc.', 'Acme'],
    ['Acme', ''],
    ['Acme', 'Inc.'],
  ]) {
    assert.equal(reason(list(`${row} | 2026-01-15 | company | listed`), company), null, `${row} / ${company}`);
  }
});

test('the row written like the label wins over one that differs by a legal form', () => {
  const blacklist = list('Acme | 2026-01-15 | company | bare', 'Acme Inc. | 2026-01-15 | company | incorporated');
  assert.equal(reason(blacklist, 'Acme'), 'bare');
  assert.equal(reason(blacklist, 'Acme, Inc.'), 'incorporated');
  assert.equal(reason(blacklist, 'Acme LLC'), 'bare');
});

test('a domain row is never read as a company name', () => {
  const blacklist = list('acme | 2026-01-15 | domain | host');
  assert.equal(reason(blacklist, 'Acme Inc.'), null);
  assert.equal(reason(blacklist, 'Acme Inc.', 'https://jobs.acme/1'), 'host');
});
