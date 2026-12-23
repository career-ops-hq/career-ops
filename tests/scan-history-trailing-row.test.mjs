import test from 'node:test';
import assert from 'node:assert/strict';
import { parsedScanHistory } from '../lib/scan-history-columns.mjs';

const row = 'https://jobs.example.com/acme/1\t2026-11-01\tgreenhouse\tPlatform Engineer\tAcme\tadded';

test('a trailing newline does not add an empty scan-history row', () => {
  const text = `url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n${row}\n`;
  const rows = parsedScanHistory(text);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, 'https://jobs.example.com/acme/1');
});

test('a header-only file with a trailing newline has no data rows', () => {
  assert.equal(parsedScanHistory('url\tfirst_seen\tstatus\n').length, 0);
});

test('an empty scan-history file has no rows', () => {
  assert.equal(parsedScanHistory('').length, 0);
});

test('a headerless file keeps its first row and still drops the trailing blank', () => {
  const rows = parsedScanHistory(`${row}\n`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'added');
});

test('a CRLF file with a trailing newline has no empty row', () => {
  const text = `url\tfirst_seen\tportal\ttitle\tcompany\tstatus\r\n${row}\r\n`;
  assert.equal(parsedScanHistory(text).length, 1);
});
