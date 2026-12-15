// tests/scan-pipeline-crlf.test.mjs: scan.mjs appendToPipeline on a CRLF
// data/pipeline.md must write the new rows with CRLF, not a bare LF.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendToPipeline } from '../scan.mjs';

const offer = { url: 'https://example.test/jobs/engineer-1', title: 'Engineer', company: 'Example' };

function pipelineWith(t, lines, eol) {
  const dir = mkdtempSync(join(tmpdir(), 'co-scan-crlf-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  const path = join(dir, 'pipeline.md');
  writeFileSync(path, lines.join(eol));
  return { dir, path };
}

async function append(sb) {
  await appendToPipeline([offer], { pipelinePath: sb.path, scanHistoryPath: join(sb.dir, 'scan-history.tsv') });
  return readFileSync(sb.path, 'utf8');
}

const LINES = ['# Pipeline', '', '## Pending', '', '- [ ] https://example.test/jobs/old | Old | Role', '', '## Processed', '', '- [x] https://example.test/jobs/done | Done | Role', ''];

test('a row appended to Pending in a CRLF pipeline.md uses CRLF', async (t) => {
  const out = await append(pipelineWith(t, LINES, '\r\n'));
  assert.ok(out.includes('/jobs/engineer-1'));
  assert.equal(out.replace(/\r\n/g, '').includes('\n'), false, JSON.stringify(out));
});

test('a new Pending section in a CRLF pipeline.md uses CRLF', async (t) => {
  const out = await append(pipelineWith(t, ['# Pipeline', '', '## Processed', '', '- [x] https://example.test/jobs/done | Done | Role', ''], '\r\n'));
  assert.ok(out.includes('/jobs/engineer-1'));
  assert.equal(out.replace(/\r\n/g, '').includes('\n'), false, JSON.stringify(out));
});

test('an LF pipeline.md stays LF', async (t) => {
  const out = await append(pipelineWith(t, LINES, '\n'));
  assert.equal(out.includes('\r'), false);
});
