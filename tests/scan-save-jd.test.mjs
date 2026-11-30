// scan.mjs --save-jd: the description a provider already returned is saved to
// jds/ under the capture-jd.mjs name, so findCaptureForUrl() and
// auto-pipeline Step 0 find it by URL without opening the posting again.
// scan-history records the path in its last column, jd_file.
//
// Run:  node --test tests/scan-save-jd.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIN_SCAN_JD_CHARS, formatScanHistoryRow, saveScanJds } from '../scan.mjs';
import { findCaptureForUrl } from '../jd-capture.mjs';
import { SCAN_HISTORY_COLUMNS, parseScanHistoryLine } from '../lib/scan-history-columns.mjs';

const DESC = 'You will design data pipelines and own their quality checks for the analytics team. '.repeat(6);
const DATE = '2026-11-20';

function offer(over = {}) {
  return {
    url: 'https://boards.example/acme/jobs/101',
    source: 'example-api',
    company: 'Acme',
    title: 'Data Engineer',
    location: 'Remote',
    description: DESC,
    ...over,
  };
}

function tempJds(t) {
  const dir = mkdtempSync(join(tmpdir(), 'co-scan-save-jd-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return join(dir, 'jds');
}

test('a described offer is saved under the capture name and found by URL', (t) => {
  const jdsDir = tempJds(t);
  const o = offer();
  const counts = saveScanJds([o], DATE, jdsDir);
  assert.deepEqual(counts, { saved: 1, kept: 0, failed: 0 });
  assert.match(o.jdFile, /^jds\/2026-11-20_acme_data-engineer_[0-9a-f]{16}\.md$/);
  const found = findCaptureForUrl(jdsDir, o.url);
  assert.equal(`jds/${found.filename}`, o.jdFile);
  const text = readFileSync(found.path, 'utf8');
  assert.ok(text.includes('- **URL:** https://boards.example/acme/jobs/101'));
  assert.ok(text.includes(DESC.trim()));
});

test('HTML descriptions are stored as plain text', (t) => {
  const jdsDir = tempJds(t);
  const o = offer({ description: `<p>${DESC}</p><ul><li>Python</li></ul>` });
  saveScanJds([o], DATE, jdsDir);
  const text = readFileSync(join(jdsDir, o.jdFile.slice('jds/'.length)), 'utf8');
  assert.ok(!text.includes('<p>') && text.includes('Python'));
});

test('a URL that already has a capture keeps it', (t) => {
  const jdsDir = tempJds(t);
  const first = offer();
  saveScanJds([first], DATE, jdsDir);
  const again = offer({ description: `${DESC} Changed text.` });
  const counts = saveScanJds([again], '2026-11-21', jdsDir);
  assert.deepEqual(counts, { saved: 0, kept: 1, failed: 0 });
  assert.equal(again.jdFile, first.jdFile);
  assert.equal(readdirSync(jdsDir).length, 1);
});

test('a teaser or a missing description writes nothing', (t) => {
  const jdsDir = tempJds(t);
  const short = offer({ url: 'https://boards.example/acme/jobs/102', description: 'x'.repeat(MIN_SCAN_JD_CHARS - 1) });
  const none = offer({ url: 'https://boards.example/acme/jobs/103', description: undefined });
  assert.deepEqual(saveScanJds([short, none], DATE, jdsDir), { saved: 0, kept: 0, failed: 0 });
  assert.equal(short.jdFile, undefined);
  assert.equal(none.jdFile, undefined);
});

test('a symlink at the capture path is refused', (t) => {
  const jdsDir = tempJds(t);
  mkdirSync(jdsDir, { recursive: true });
  const probe = offer();
  saveScanJds([probe], DATE, jdsDir);
  const name = probe.jdFile.slice('jds/'.length);
  rmSync(join(jdsDir, name));
  const outside = join(jdsDir, '..', 'outside.md');
  writeFileSync(outside, 'keep me');
  symlinkSync(outside, join(jdsDir, name));
  const o = offer();
  const counts = saveScanJds([o], DATE, jdsDir);
  assert.equal(counts.saved, 0);
  assert.equal(readFileSync(outside, 'utf8'), 'keep me');
});

test('scan-history carries jd_file as its last column', () => {
  assert.equal(SCAN_HISTORY_COLUMNS.at(-1), 'jd_file');
  const withFile = parseScanHistoryLine(formatScanHistoryRow({ ...offer(), jdFile: 'jds/x.md' }, DATE));
  assert.equal(withFile.jd_file, 'jds/x.md');
  const line = formatScanHistoryRow(offer(), DATE);
  assert.equal(line.split('\t').length, SCAN_HISTORY_COLUMNS.length);
  assert.equal(parseScanHistoryLine(line).jd_file, '');
});
