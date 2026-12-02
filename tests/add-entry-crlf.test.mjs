// tests/add-entry-crlf.test.mjs: add-entry.mjs on a CRLF cv.md and
// article-digest.md must insert CRLF lines, not a bare LF among CRLF lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAdd } from '../add-entry.mjs';

const CV = ['# CV', '', '## Experience', '', '- Job A', '', '## Projects', '', '- **Old** thing', '', '## Skills', '', '- x', ''].join('\r\n');
const DIGEST = ['# Digest', '', '## Old -- thing', '', 'body', ''].join('\r\n');
const noBareLf = (text) => !/[^\r]\n/.test(text);

test('a CRLF cv.md keeps CRLF after an insert, and dedup still sees the old entry', () => {
  const out = applyAdd({ cv: { section: 'Projects', dedupKey: 'New', entry: '- **New** thing' } }, { cvText: CV });
  assert.equal(out.result.cv.status, 'added');
  assert.ok(out.cv.includes('- **New** thing'));
  assert.ok(noBareLf(out.cv), 'every cv.md line must still end in CRLF');
  const again = applyAdd({ cv: { section: 'Projects', dedupKey: 'Old', entry: '- **Old** thing' } }, { cvText: CV });
  assert.equal(again.result.cv.status, 'duplicate');
});

test('a CRLF article-digest.md keeps CRLF after an add and after an update bullet', () => {
  const added = applyAdd({ articleDigest: { dedupKey: 'NewOne', entry: '## NewOne -- x\n\nhello' } }, { articleText: DIGEST });
  assert.equal(added.result.articleDigest.status, 'added');
  assert.ok(noBareLf(added.articleDigest), 'every digest line must still end in CRLF');
  const updated = applyAdd({ articleDigestUpdate: { dedupKey: 'Old', bullet: '- Update 2026-12-02: more' } }, { articleText: DIGEST });
  assert.equal(updated.result.articleDigestUpdate.status, 'appended');
  assert.ok(noBareLf(updated.articleDigest));
});

test('an LF file stays LF', () => {
  const out = applyAdd({ cv: { section: 'Projects', dedupKey: 'New', entry: '- **New** thing' } }, { cvText: CV.replace(/\r\n/g, '\n') });
  assert.ok(!out.cv.includes('\r'));
});

test('a CRLF entry in the payload is not doubled to CR CR LF', () => {
  const out = applyAdd({ cv: { section: 'Projects', dedupKey: 'New', entry: '- **New** thing\r\n  detail' } }, { cvText: CV });
  assert.ok(!out.cv.includes('\r\r'));
  assert.ok(noBareLf(out.cv));
  const digest = applyAdd({ articleDigest: { dedupKey: 'NewOne', entry: '## NewOne -- x\r\n\r\nhello' } }, { articleText: DIGEST });
  assert.ok(!digest.articleDigest.includes('\r\r'));
});
