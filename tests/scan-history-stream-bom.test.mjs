// A UTF-8 BOM at the start of scan-history.tsv: the streamed reader must give
// the same lines as the text reader at any chunk size.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SCAN_HISTORY_COLUMNS,
  forEachScanHistoryLine,
  scanHistoryDataLines,
} from '../lib/scan-history-columns.mjs';

const HEADER = SCAN_HISTORY_COLUMNS.join('\t');
const row = (cells) => cells.join('\t');

function streamedLines(text, chunkBytes) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-history-bom-'));
  try {
    const file = join(dir, 'scan-history.tsv');
    writeFileSync(file, text);
    const lines = [];
    forEachScanHistoryLine(file, (line) => lines.push(line), { chunkBytes });
    return lines;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a BOM-prefixed header is skipped and streamed lines match the text reader', () => {
  const text = `\uFEFF${HEADER}\n${row(['https://a.example/1', '2026-11-01', 'p', 'Dev', 'Acme', 'added'])}\n${row(['https://a.example/2', '2026-11-02'])}`;
  const want = scanHistoryDataLines(text);
  assert.deepEqual(want, [row(['https://a.example/1', '2026-11-01', 'p', 'Dev', 'Acme', 'added']), row(['https://a.example/2', '2026-11-02'])]);
  for (const chunkBytes of [4096, 5]) {
    assert.deepEqual(streamedLines(text, chunkBytes), want, `chunkBytes=${chunkBytes}`);
  }
});

test('a BOM-prefixed headerless file keeps its first row without the BOM', () => {
  const text = `\uFEFF${row(['https://a.example/1', '2026-11-01', 'p', 'Dev', 'Acme', 'added'])}\n${row(['https://a.example/2', '2026-11-02'])}`;
  const want = scanHistoryDataLines(text);
  assert.deepEqual(want, [row(['https://a.example/1', '2026-11-01', 'p', 'Dev', 'Acme', 'added']), row(['https://a.example/2', '2026-11-02'])]);
  for (const chunkBytes of [4096, 5]) {
    assert.deepEqual(streamedLines(text, chunkBytes), want, `chunkBytes=${chunkBytes}`);
  }
});
