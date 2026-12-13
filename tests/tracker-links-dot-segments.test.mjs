// tests/tracker-links-dot-segments.test.mjs — a report link that carries a `..`
// segment must be left as written, not rewritten into a path out of the tracker.
//
// normalizeReportLink resolves a report path against the repo root and recomputes
// it relative to the tracker. That is correct for `reports/001-x.md` and wrong for
// `reports/../../secret.md`: join() collapses the segment, so the rewrite used to
// emit `../../secret.md` — a link the function itself guarantees can never exist.
//
// Run:  node --test tests/tracker-links-dot-segments.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const { normalizeReportLink } = await import(pathToFileURL(join(ROOT, 'tracker-links.mjs')).href);

const trackerDir = join(ROOT, 'data');
const repoRoot = ROOT;
const normalize = (text) => normalizeReportLink(text, trackerDir, repoRoot);

test('a .. segment inside the report path is left untouched', () => {
  const input = '[7](reports/../../secret.md)';
  assert.equal(normalize(input), input);
});

test('several .. segments are left untouched', () => {
  const input = '[7](../reports/../../../etc/passwd)';
  assert.equal(normalize(input), input);
});

test('a .. segment nested deeper is left untouched', () => {
  const input = '[7](reports/2026/../../data/applications.md)';
  assert.equal(normalize(input), input);
});

test('the canonical link still normalizes, so the guard did not swallow it', () => {
  assert.equal(normalize('[7](reports/007-acme-2026-09-01.md)'), '[7](../reports/007-acme-2026-09-01.md)');
});

test('an already-normalized link stays idempotent', () => {
  const input = '[7](../reports/007-acme-2026-09-01.md)';
  assert.equal(normalize(input), input);
});

test('one rejected link does not stop a good link in the same cell', () => {
  const out = normalize('[7](reports/../../secret.md) [8](reports/008-beta-2026-09-02.md)');
  assert.match(out, /\[7\]\(reports\/\.\.\/\.\.\/secret\.md\)/);
  assert.match(out, /\[8\]\(\.\.\/reports\/008-beta-2026-09-02\.md\)/);
});