// tests/application-answers-expect-section.test.mjs
//
// --expect-section lets application-answers check, under the report lock, that
// the section still is what the caller read. Without it a save replaces whatever
// another command saved in between.
//
// Run:  node --test tests/application-answers-expect-section.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applicationAnswersSectionIdentity as identity, upsertApplicationAnswersSection as upsert } from '../application-answers.mjs';

const CLI = join(dirname(dirname(fileURLToPath(import.meta.url))), 'application-answers.mjs');
const BARE = '# Report\n\nBody.\n';
const FIRST = { freeText: [{ question: 'Why us?', answer: 'The product.' }], date: '2026-12-01' };
const NEXT = { freeText: [{ question: 'When can you start?', answer: 'In March.' }], date: '2026-12-02' };

function save(t, text, args) {
  const dir = mkdtempSync(join(tmpdir(), 'co-answers-expect-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const report = join(dir, 'report.md');
  const input = join(dir, 'answers.json');
  writeFileSync(report, text);
  writeFileSync(input, JSON.stringify(NEXT));
  const r = spawnSync(process.execPath, [CLI, '--report', report, ...(args.includes('--read') ? [] : ['--input', input]), ...args], { encoding: 'utf8', timeout: 15_000 });
  return { ...r, report: readFileSync(report, 'utf8') };
}

test('a section nobody changed is saved, also the first one and in a CRLF report', (t) => {
  for (const text of [BARE, upsert(BARE, FIRST), upsert(BARE, FIRST).replace(/\n/g, '\r\n'), `${upsert(BARE, FIRST)}\n## Next\n\nMore.\n`]) {
    const r = save(t, text, ['--expect-section', identity(text)]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.report, upsert(text, NEXT), 'writes what it writes without the option');
  }
});

test('a section another save changed is left alone', (t) => {
  const read = upsert(BARE, FIRST);
  for (const [label, before, now] of [
    ['answers', read, upsert(read, { ...FIRST, freeText: [{ question: 'Why us?', answer: 'The team.' }] })],
    ['only a file', read, upsert(read, { ...FIRST, files: [{ field: 'Resume', path: 'cv.pdf' }] })],
    ['only the state', read, upsert(read, { ...FIRST, state: 'submitted' })],
    ['a first section', BARE, read],
    ['a removed section', read, BARE],
  ]) {
    const r = save(t, now, ['--expect-section', identity(before)]);
    assert.equal(r.status, 3, label);
    assert.match(r.stderr, /changed since it was read, so nothing was saved/, label);
    assert.equal(r.stdout, '', label);
    assert.equal(r.report, now, label);
  }
});

test('a change elsewhere in the report, or of its line endings, does not count', () => {
  const read = upsert(BARE, FIRST);
  for (const now of [read.replace('Body.', 'Edited.'), read.replace(/\n/g, '\r\n'), `${read}\n## Next\n\nMore.\n`]) {
    assert.equal(identity(now), identity(read));
  }
});

test('a value that is no hash, and the option on a read, are refused', (t) => {
  const text = upsert(BARE, FIRST);
  for (const args of [['--expect-section', 'abc'], ['--expect-section', identity(text).toUpperCase()], ['--read', '--expect-section', identity(text)]]) {
    const r = save(t, text, args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, /--expect-section only applies to a write and takes a lowercase SHA-256 hash/);
    assert.equal(r.report, text);
  }
});
