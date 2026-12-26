// tests/capture-jd-pipeline-crlf.test.mjs: capture-jd.mjs appendPendingRow on a
// CRLF data/pipeline.md must write the new row with CRLF, not a bare LF.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendPendingRow } from '../capture-jd.mjs';

const URL_ = 'https://example.test/jobs/engineer-1';
const ROW = `- [ ] ${URL_} | Example | Engineer`;

async function appendTo(t, lines, eol) {
  const dir = mkdtempSync(join(tmpdir(), 'co-capture-crlf-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  const path = join(dir, 'pipeline.md');
  writeFileSync(path, lines.join(eol));
  const res = await appendPendingRow(path, ROW, URL_);
  assert.equal(res.appended, true);
  return readFileSync(path, 'utf8');
}

const bare = (out) => out.replace(/\r\n/g, '').includes('\n');

test('a row captured into an existing Pending section keeps CRLF', async (t) => {
  const out = await appendTo(t, ['# Pipeline', '', '## Pending', '', '- [ ] https://example.test/jobs/old | Old | Role', '', '## Processed', ''], '\r\n');
  assert.ok(out.includes(ROW));
  assert.equal(bare(out), false, JSON.stringify(out));
});

test('a row captured under an empty CRLF Pending heading keeps CRLF', async (t) => {
  const out = await appendTo(t, ['# Pipeline', '', '## Pending', ''], '\r\n');
  assert.equal(bare(out), false, JSON.stringify(out));
  assert.ok(out.includes(`## Pending\r\n\r\n${ROW}`));
});

test('a created Pending section keeps CRLF', async (t) => {
  const out = await appendTo(t, ['# Pipeline', '', '## Processed', ''], '\r\n');
  assert.equal(bare(out), false, JSON.stringify(out));
});

test('an LF pipeline.md stays LF', async (t) => {
  const out = await appendTo(t, ['# Pipeline', '', '## Pending', ''], '\n');
  assert.equal(out.includes('\r'), false);
});
