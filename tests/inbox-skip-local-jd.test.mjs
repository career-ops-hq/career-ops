// Inbox Skip/undo for a pasted job description's row (#7854). The row is cited
// as `local:jds/{file}` instead of a URL, and lib/inbox-skip.mjs matches it the
// way it matches a URL: the whole first cell, exact string, Pending rows only.
// It is what checks the row off once its evaluation is saved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyInboxSkip, inboxRowTarget, jdReference, jobUrlFromRest, setInboxSkip } from '../lib/inbox-skip.mjs';
import { withPipelineLock } from '../pipeline-lock.mjs';

const REF = 'local:jds/2026-11-20_acme_platform-engineer_0123456789abcdef.md';
const OTHER = 'local:jds/2026-11-20_acme_platform-engineer_fedcba9876543210.md';
const URL = 'https://boards.greenhouse.io/acme/jobs/1';

const FIXTURE = [
  '# Pipeline',
  '',
  '## Pending',
  '',
  `- [ ] ${REF} | Acme | Platform Engineer`,
  `- [ ] ${OTHER} | Acme | Platform Engineer (other paste)`,
  `- [ ] ${URL} | Acme | Staff Engineer`,
  `- [ ] https://example.com/job | Notes mention ${REF} here`,
  '',
  '## Processed',
  '',
  `- [ ] ${REF} | Acme | processed duplicate`,
  '',
].join('\n');

test('jdReference accepts one safe file under jds/ and nothing else', () => {
  assert.equal(jdReference(`  ${REF} `), REF);
  for (const bad of ['local:jds/../cv.md', 'local:jds/a/b.md', 'local:jds/.env.md', 'local:jds/a.pdf', 'local:data/pipeline.md', 'LOCAL:jds/a.md', 'local:jds/a b.md', 42, null]) {
    assert.equal(jdReference(bad), null, String(bad));
  }
});

test('inboxRowTarget is a URL or a reference; jobUrlFromRest still only returns URLs', () => {
  assert.equal(inboxRowTarget(URL), URL);
  assert.equal(inboxRowTarget(REF), REF);
  assert.equal(inboxRowTarget('Acme Staff Engineer'), null);
  assert.equal(jobUrlFromRest(`${REF} | Acme | Role`), null, 'URL-only callers are unchanged');
  assert.equal(jobUrlFromRest(`${URL} | Acme | Role`), URL);
});

test('Skip flips only the Pending row whose first cell is the reference', () => {
  const result = applyInboxSkip(FIXTURE, REF, true);
  assert.equal(result.ok, true);
  assert.equal(result.matched, 1);
  assert.equal(result.changed, 1);
  const expected = FIXTURE.replace(`- [ ] ${REF} | Acme | Platform Engineer`, `- [x] ${REF} | Acme | Platform Engineer`);
  assert.equal(result.text, expected, 'the other paste, the URL row, the mention and Processed stay byte-identical');

  const undo = applyInboxSkip(result.text, REF, false);
  assert.equal(undo.text, FIXTURE);
});

test('an unsafe reference is refused as invalid, not matched loosely', () => {
  assert.deepEqual(applyInboxSkip(FIXTURE, 'local:jds/../cv.md', true), { ok: false, error: 'invalid-url' });
  assert.deepEqual(applyInboxSkip(FIXTURE, 'local:jds/2026-11-20_acme_platform-engineer_0123456789abcdef', true), { ok: false, error: 'invalid-url' });
});

test('URL rows behave exactly as before', () => {
  const result = applyInboxSkip(FIXTURE, URL, true);
  assert.equal(result.matched, 1);
  assert.equal(result.text, FIXTURE.replace(`- [ ] ${URL}`, `- [x] ${URL}`));
});

test('setInboxSkip writes the reference row under the pipeline lock', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'inbox-skip-local-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'pipeline.md');
  writeFileSync(file, FIXTURE);
  const result = await setInboxSkip(file, REF, true, withPipelineLock);
  assert.equal(result.ok, true);
  assert.match(readFileSync(file, 'utf-8'), new RegExp(`^- \\[x\\] ${REF.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\| Acme \\| Platform Engineer$`, 'm'));
});
