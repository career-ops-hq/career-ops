// tests/verify-pdf-cli.test.mjs — `npm run pdf:verify` checks a PDF already on
// disk and says, through its exit code, whether it was verified, failed, or
// could not be checked at all (#1926).
//
// Run:  node --test tests/verify-pdf-cli.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../verify-pdf.mjs';
import { textlessPdf, truncatedPdf, validPdf } from './helpers/pdf-fixtures.mjs';
import { toolRequired } from './required-tools.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'verify-pdf.mjs');

const run = (args, env = process.env) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8', timeout: 60_000 });

test('arguments: one file, --json, --min-text=N; anything else is a usage error', () => {
  assert.deepEqual(parseArgs(['a.pdf', '--json', '--min-text=10']), { file: 'a.pdf', json: true, minTextChars: 10 });
  assert.match(parseArgs([]).error, /Give the PDF file/);
  assert.match(parseArgs(['a.pdf', 'b.pdf']).error, /exactly one/);
  assert.match(parseArgs(['a.pdf', '--min-text=abc']).error, /whole number/);
  assert.match(parseArgs(['a.pdf', '--require=x']).error, /Unknown option/);
  assert.deepEqual(parseArgs(['--help']), { help: true });
});

test('a missing file is a usage error, not a verdict', () => {
  const r = run([join(tmpdir(), 'career-ops-no-such-file-1926.pdf')]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Not a file/);
});

test('without Poppler on PATH: exit 2 for a sound file, exit 1 for a broken one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-verify-cli-'));
  try {
    writeFileSync(join(dir, 'ok.pdf'), validPdf());
    writeFileSync(join(dir, 'cut.pdf'), truncatedPdf());
    // An empty directory as PATH: node is started by absolute path, Poppler is not found.
    const env = { ...process.env, PATH: dir, Path: dir };
    const sound = run([join(dir, 'ok.pdf')], env);
    assert.equal(sound.status, 2, sound.stdout + sound.stderr);
    assert.match(sound.stderr, /Not verified: pdfinfo, pdffonts, pdftotext not found on PATH/);
    const broken = run([join(dir, 'cut.pdf')], env);
    assert.equal(broken.status, 1, broken.stdout + broken.stderr);
    assert.match(broken.stderr, /%%EOF/);
    assert.match(broken.stderr, /not found on PATH, so the checks that need them did not run/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function popplerInstalled() {
  try {
    for (const tool of ['pdfinfo', 'pdffonts', 'pdftotext']) execFileSync(tool, ['-v'], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch (err) {
    return typeof err?.status === 'number';
  }
}
const HAVE_POPPLER = popplerInstalled();

test('real Poppler: exit 0 with --json details for a valid file, exit 1 for a textless one', {
  skip: toolRequired('browser') || HAVE_POPPLER ? false : 'Poppler is not installed',
}, () => {
  assert.ok(HAVE_POPPLER, 'the tool-suites image provides Poppler next to Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-verify-cli-'));
  try {
    writeFileSync(join(dir, 'ok.pdf'), validPdf());
    writeFileSync(join(dir, 'blank.pdf'), textlessPdf());
    const ok = run([join(dir, 'ok.pdf'), '--json']);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    const json = JSON.parse(ok.stdout);
    assert.equal(json.status, 'verified');
    assert.equal(json.details.pages, 1);
    assert.equal(typeof json.details.metadata.producer, 'string');
    const blank = run([join(dir, 'blank.pdf')]);
    assert.equal(blank.status, 1);
    assert.match(blank.stderr, /no text layer/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
