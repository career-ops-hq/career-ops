// tests/rank-pipeline-crlf.test.mjs: ranking a CRLF data/pipeline.md must put
// the rank segment before each row's line break, not after its \r.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendRankAnnotation, applyAnnotations, formatRankSegment, parsePendingEntries } from '../rank-pipeline.mjs';

const CRLF = '# Pipeline\r\n\r\n## Pending\r\n\r\n- [ ] https://e.test/1 | Acme | Eng\r\n- [ ] https://e.test/2 | Beta | Dev\r\n';

test('applyAnnotations keeps the \\r at the end of a CRLF row', () => {
  const pending = parsePendingEntries(CRLF);
  const segment = formatRankSegment(4, 'good fit');
  const { text, written } = applyAnnotations(CRLF, pending.map((e) => ({ raw: e.raw, index: e.index, segment })));
  assert.equal(written, 2);
  assert.equal(text, [
    '# Pipeline', '', '## Pending', '',
    `- [ ] https://e.test/1 | Acme | Eng | ${segment}`,
    `- [ ] https://e.test/2 | Beta | Dev | ${segment}`,
    '',
  ].join('\r\n'));
});

test('appendRankAnnotation puts the segment before a trailing \\r', () => {
  assert.equal(appendRankAnnotation('- [ ] https://e.test/1 | Acme | Eng\r', 4, 'good fit'), `- [ ] https://e.test/1 | Acme | Eng | ${formatRankSegment(4, 'good fit')}\r`);
});

test('an LF row is annotated as before', () => {
  const lf = '- [ ] https://e.test/1 | Acme | Eng\n';
  const [entry] = parsePendingEntries(lf);
  const segment = formatRankSegment(4, 'good fit');
  assert.equal(applyAnnotations(lf, [{ raw: entry.raw, index: entry.index, segment }]).text, `- [ ] https://e.test/1 | Acme | Eng | ${segment}\n`);
});

test('a duplicate CRLF row is still matched after its twin has been ranked', () => {
  const row = '- [ ] https://e.test/1 | Acme | Eng';
  const original = `## Pending\r\n${row}\r\n${row}\r\n`;
  const segment = formatRankSegment(4, 'good fit');
  const current = `## Pending\r\n${row} | ${segment}\r\n${row}\r\n`;
  const { text, written } = applyAnnotations(current, [{ raw: `${row}\r`, index: 2, segment }], original);
  assert.equal(written, 1);
  assert.equal(text, `## Pending\r\n${row} | ${segment}\r\n${row} | ${segment}\r\n`);
});
