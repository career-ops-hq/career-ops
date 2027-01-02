// tests/generate-pdf-kit-flags.test.mjs: the two flags the web's application-kit
// CV passes (#8918). --no-report-inference turns off taking a report number from
// the file name: a kit belongs to no report, and a kit for a company called
// "123 Labs" must not replace report 123's row in data/pdf-index.tsv.
// --no-upload-copy refuses to be combined with the flags that ask for a copy. The inference runs, and prints its warning, before
// any rendering, so the assertions need no browser. A run may go on to render
// where Chromium is installed. The temp directory is its own workspace, and the
// inherited overrides that could point a run at a real one (CAREER_OPS_TRACKER,
// CAREER_OPS_DATA_DIR, CAREER_OPS_PDF_INDEX) are removed, so such a run cannot
// write to a developer's real index.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs';

function run(args) {
  // Resolved: on macOS the temp directory is behind a symlink (/var ->
  // /private/var), and generate-pdf refuses an output path outside the
  // workspace when the two spellings differ.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gen-pdf-kit-flags-')));
  try {
    mkdirSync(join(dir, 'output'));
    writeFileSync(join(dir, 'in.html'), '<html><head><title>x</title></head><body><h1>Jane</h1></body></html>');
    const env = { ...process.env, CAREER_OPS_ROOT: dir };
    for (const key of ['CAREER_OPS_TRACKER', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_PDF_INDEX']) delete env[key];
    const r = spawnSync(process.execPath, [join(ROOT, 'generate-pdf.mjs'), 'in.html', 'output/cv-jane-kit-123-labs.pdf', '--skip-fact-check', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env,
      timeout: 60_000,
    });
    return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('without --no-report-inference, a three-digit token in the file name is taken as the report', () => {
  assert.match(run([]).out, /No --report given: using report 123/);
});

test('--no-report-inference takes no report number from the file name', () => {
  const { out } = run(['--no-report-inference']);
  // The run got past argument handling and the inference step: generate-pdf
  // prints the input path only after both. Without this, a child that failed
  // before reading its arguments would pass the check below (#8918 review).
  assert.match(out, /📄 Input:/);
  assert.doesNotMatch(out, /using report/);
});

test('--no-upload-copy with --upload-copy or --upload-role is refused before any work', () => {
  for (const flag of ['--upload-copy', '--upload-role=Analyst']) {
    const r = run(['--no-report-inference', '--no-upload-copy', flag]);
    assert.equal(r.code, 1, flag);
    assert.match(r.out, /--no-upload-copy contradicts --upload-copy and --upload-role/, flag);
  }
});
