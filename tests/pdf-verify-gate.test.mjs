// tests/pdf-verify-gate.test.mjs — generate-pdf.mjs publishes a PDF and its
// data/pdf-index.tsv row only after the written bytes pass verification (#1926).
//
// Each render runs in a child process against a sandbox data root, with a test
// double for Chromium and, except where real Poppler is used, a stub verifier.
// Every rejection must leave two things exactly as they were: the PDF already
// at the output path, and the manifest, byte for byte, including the rows of
// other reports and the same report's cover letter.
//
// Run:  node --test tests/pdf-verify-gate.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isPublishedPdf, writeVerifiedPdf } from '../lib/pdf-verify.mjs';
import { withPipelineLock } from '../pipeline-lock.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';
import { textlessPdf, validPdf } from './helpers/pdf-fixtures.mjs';
import { toolRequired } from './required-tools.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GENERATE_PDF_URL = pathToFileURL(join(ROOT, 'generate-pdf.mjs')).href;
const FIXTURES_URL = pathToFileURL(join(ROOT, 'tests', 'helpers', 'pdf-fixtures.mjs')).href;

const PREVIOUS = Buffer.from('%PDF-1.4 previous good render\n%%EOF\n');
const MANIFEST_HEADER = '# report\tpdf\thtml\tformat\tdate\tkind - written by generate-pdf.mjs, do not edit';
const SEEDED_MANIFEST = `${[
  MANIFEST_HEADER,
  '007\toutput/cv.pdf\toutput/cv.html\tletter\t2026-01-02\tcv',
  '007\toutput/cover.pdf\toutput/cover.html\tletter\t2026-01-02\tcover',
  '012\toutput/other.pdf\t\ta4\t2026-01-03\tcv',
].join('\n')}\n`;

const CHILD = `
const [genUrl, fixturesUrl, outPath, workspace, mode, verdict, bytesKind, report = '007'] = process.argv.slice(2);
const { renderHtmlToPdf } = await import(genUrl);
const fixtures = await import(fixturesUrl);
const { appendFileSync } = await import('node:fs');
const pdf = fixtures[bytesKind]();
const launchBrowser = async () => ({
  async newPage() { return { async goto() {}, async evaluate() {}, async pdf() { return pdf; } }; },
  async close() {},
});
const pass = { status: 'verified', errors: [], missing: [], details: { pages: 1, fonts: [{ name: 'F' }], textChars: 99, metadata: {} } };
const verifiers = {
  pass: async () => pass,
  fail: async () => ({ status: 'failed', errors: ['fixture says no text layer'], missing: [], details: {} }),
  unavailable: async () => ({ status: 'unavailable', errors: [], missing: ['pdfinfo', 'pdffonts', 'pdftotext'], details: {} }),
  crash: async () => { throw new Error('verifier crashed mid-check'); },
  tamper: async (file) => { appendFileSync(file, 'x'); return pass; },
  hang: async () => { process.stdout.write('VERIFYING\\n'); await new Promise((r) => setTimeout(r, 60_000)); return pass; },
};
let result;
try {
  result = await renderHtmlToPdf('<!doctype html><html><body>cv</body></html>', outPath, {
    ...(report === 'none' ? {} : { reportNum: report }), workspaceRoot: workspace, styleTokens: {}, launchBrowser, kind: 'cv',
    ...(mode === 'unset' ? {} : { verifyPdf: mode }),
    ...(verdict === 'real' ? {} : { pdfVerifier: verifiers[verdict] }),
  });
} catch (err) {
  console.error('❌ PDF generation failed:', err.message);
  process.exitCode = 1;
}
if (result) process.stdout.write('RESULT ' + JSON.stringify({ verification: result.verification }) + '\\n');
`;

function sandbox() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-verify-gate-')));
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'output'), { recursive: true });
  const outPath = join(dir, 'output', 'cv.pdf');
  const manifest = join(dir, 'data', 'pdf-index.tsv');
  writeFileSync(outPath, PREVIOUS);
  writeFileSync(manifest, SEEDED_MANIFEST);
  const script = join(dir, 'render-one.mjs');
  writeFileSync(script, CHILD);
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: dir,
    CAREER_OPS_DATA_DIR: '',
    CAREER_OPS_TRACKER: '',
    CAREER_OPS_PDF_INDEX: manifest,
    CAREER_OPS_PDF_SHARED: '',
    CAREER_OPS_PDF_VERIFY: '',
  };
  return { dir, outPath, manifest, script, env, cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

function render(box, mode, verdict, bytesKind = 'validPdf', { onStdout } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [box.script, GENERATE_PDF_URL, FIXTURES_URL, box.outPath, box.dir, mode, verdict, bytesKind], {
      env: box.env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; onStdout?.(out, child); });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (error) => resolve({ status: null, signal: null, error, out, err }));
    child.on('exit', (code, signal) => resolve({ status: code, code, signal, out, err }));
  });
}

function leftovers(box) {
  return readdirSync(join(box.dir, 'output')).filter((name) => name.endsWith('.tmp'));
}

function assertUntouched(box, run, label) {
  assert.deepEqual(readFileSync(box.outPath), PREVIOUS, `${label}: the previous PDF must stay\n${run.out}${run.err}`);
  assert.equal(readFileSync(box.manifest, 'utf8'), SEEDED_MANIFEST, `${label}: the manifest must not change`);
}

const REJECTIONS = [
  ['a failed verification', 'auto', 'fail', /PDF verification failed:\s+- fixture says no text layer/],
  ['a verifier that crashes', 'auto', 'crash', /verifier crashed mid-check/],
  ['a file changed while it was verified', 'auto', 'tamper', /changed on disk while it was being verified/],
  ['missing Poppler under require', 'require', 'unavailable', /required \(CAREER_OPS_PDF_VERIFY=require\) but Poppler is not available/],
];

for (const [label, mode, verdict, message] of REJECTIONS) {
  test(`${label} publishes nothing and keeps the previous PDF and manifest`, async () => {
    const box = sandbox();
    try {
      const run = await render(box, mode, verdict);
      assert.ok(exitedNonZero(run), describeSpawn(run, `${label} must fail the render\n${run.out}${run.err}`));
      assert.match(run.err, message);
      assertUntouched(box, run, label);
      assert.deepEqual(leftovers(box), []);
      if (verdict !== 'crash') assert.match(run.err, /The existing PDF was left unchanged, and data\/pdf-index\.tsv was not updated/);
    } finally {
      box.cleanup();
    }
  });
}

test('a rejected first render leaves no file at the output path', async () => {
  const box = sandbox();
  try {
    rmSync(box.outPath);
    const run = await render(box, 'auto', 'fail');
    assert.ok(exitedNonZero(run), describeSpawn(run, run.err));
    assert.match(run.err, /Nothing was written to the output path/);
    assert.deepEqual(readdirSync(join(box.dir, 'output')), []);
    assert.equal(readFileSync(box.manifest, 'utf8'), SEEDED_MANIFEST);
  } finally {
    box.cleanup();
  }
});

test('a verified render replaces the PDF and only its own manifest row', async () => {
  const box = sandbox();
  try {
    const run = await render(box, 'auto', 'pass');
    assert.equal(run.code, 0, run.out + run.err);
    assert.match(run.out, /🔎 Verified with Poppler/);
    assert.match(run.out, /RESULT \{"verification":"verified"\}/);
    assert.deepEqual(readFileSync(box.outPath), validPdf());
    const rows = readFileSync(box.manifest, 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
    assert.ok(rows.includes('007\toutput/cover.pdf\toutput/cover.html\tletter\t2026-01-02\tcover'));
    assert.ok(rows.includes('012\toutput/other.pdf\t\ta4\t2026-01-03\tcv'));
    assert.equal(rows.filter((r) => r.startsWith('007\toutput/cv.pdf\t')).length, 1);
    assert.doesNotMatch(rows.join('\n'), /2026-01-02\tcv$/m, 'the stale cv row is superseded');
    assert.deepEqual(leftovers(box), []);
  } finally {
    box.cleanup();
  }
});

test('a render whose PDF was replaced before it could index leaves the newer row alone', async () => {
  const box = sandbox();
  try {
    let running;
    let newerManifest;
    await withPipelineLock(box.manifest, async () => {
      running = render(box, 'auto', 'pass');
      const deadline = Date.now() + 20_000;
      while (readFileSync(box.outPath).equals(PREVIOUS)) {
        assert.ok(Date.now() < deadline, 'the render should have published its PDF');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      // The older render now waits for this lock. A newer one publishes the same
      // bytes for another report and indexes them first.
      const newer = join(box.dir, 'output', 'newer.tmp');
      writeFileSync(newer, validPdf());
      renameSync(newer, box.outPath);
      newerManifest = SEEDED_MANIFEST.replace('007\toutput/cv.pdf\toutput/cv.html', '031\toutput/cv.pdf\toutput/newer.html');
      writeFileSync(box.manifest, newerManifest);
    });
    const run = await running;
    assert.equal(run.code, 0, run.out + run.err);
    assert.equal(readFileSync(box.manifest, 'utf8'), newerManifest);
    assert.match(run.err, /Manifest not updated: .*replaced or removed/);
    assert.doesNotMatch(run.out, /pdf-index\.tsv updated/);
  } finally {
    box.cleanup();
  }
});

test('a replacement with the same size and modification time is not taken for the published PDF', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-verify-stamp-')));
  const out = join(dir, 'cv.pdf');
  // Some volumes keep times to 10 ms or 2 s, so two renders can share one.
  const sameTime = (file) => utimesSync(file, 1_700_000_000, 1_700_000_000);
  try {
    const { stamp } = await writeVerifiedPdf(out, validPdf(), {
      verifier: async (file) => {
        sameTime(file);
        return { status: 'verified', errors: [], missing: [], details: {} };
      },
    });
    assert.equal(isPublishedPdf(out, stamp), true);
    const newer = join(dir, 'newer.tmp');
    writeFileSync(newer, validPdf());
    sameTime(newer);
    renameSync(newer, out);
    assert.equal(isPublishedPdf(out, stamp), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a render does not replace a PDF painted while it was being checked', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-verify-newer-')));
  const out = join(dir, 'cv.pdf');
  const verified = { status: 'verified', errors: [], missing: [], details: {} };
  const publish = (whileChecked) => writeVerifiedPdf(out, validPdf(), { verifier: async (file) => { whileChecked(file); return verified; } });
  const other = (seconds) => {
    writeFileSync(join(dir, 'other.tmp'), PREVIOUS);
    utimesSync(join(dir, 'other.tmp'), seconds, seconds);
    renameSync(join(dir, 'other.tmp'), out);
  };
  const now = Date.now() / 1000;
  try {
    for (const first of [true, false]) {
      if (!first) writeFileSync(out, 'an earlier PDF');
      await assert.rejects(publish(() => other(now + 60)), /a newer cv\.pdf was written while this one was being checked/);
      assert.deepEqual(readFileSync(out), PREVIOUS, 'the newer PDF stays');
      assert.deepEqual(readdirSync(dir), ['cv.pdf']);
      rmSync(out);
    }
    // One painted earlier gives way, as it did before there was a check.
    await publish(() => other(now - 60));
    assert.deepEqual(readFileSync(out), validPdf());
    // A file that was already there does not hold the path with a time from the future.
    other(now + 3600);
    await publish(() => {});
    assert.deepEqual(readFileSync(out), validPdf());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('without Poppler, auto publishes but says the PDF is unverified', async () => {
  const box = sandbox();
  try {
    const run = await render(box, 'auto', 'unavailable');
    assert.equal(run.code, 0, run.out + run.err);
    assert.match(run.err, /PDF not verified: pdfinfo, pdffonts, pdftotext not found on PATH/);
    assert.match(run.err, /CAREER_OPS_PDF_VERIFY=require/);
    assert.match(run.out, /RESULT \{"verification":"unverified"\}/);
    assert.deepEqual(readFileSync(box.outPath), validPdf());
    assert.notEqual(readFileSync(box.manifest, 'utf8'), SEEDED_MANIFEST);
  } finally {
    box.cleanup();
  }
});

test('off never calls the verifier and says so', async () => {
  const box = sandbox();
  try {
    const run = await render(box, 'off', 'crash');
    assert.equal(run.code, 0, run.out + run.err);
    assert.match(run.err, /PDF verification skipped \(CAREER_OPS_PDF_VERIFY=off\)/);
    assert.match(run.out, /RESULT \{"verification":"skipped"\}/);
  } finally {
    box.cleanup();
  }
});

test('require in the data-root .env is honored when the shell does not set it', async () => {
  const box = sandbox();
  try {
    writeFileSync(join(box.dir, '.env'), 'CAREER_OPS_PDF_VERIFY=require\n');
    delete box.env.CAREER_OPS_PDF_VERIFY;
    const run = await render(box, 'unset', 'unavailable');
    assert.ok(exitedNonZero(run), describeSpawn(run, run.out + run.err));
    assert.match(run.err, /CAREER_OPS_PDF_VERIFY=require/);
    assertUntouched(box, run, '.env require');
  } finally {
    box.cleanup();
  }
});

test('a mistyped mode fails before anything is rendered or written', async () => {
  const box = sandbox();
  try {
    const run = await render(box, 'yes-please', 'pass');
    assert.ok(exitedNonZero(run), describeSpawn(run, run.err));
    assert.match(run.err, /Invalid CAREER_OPS_PDF_VERIFY "yes-please"/);
    assertUntouched(box, run, 'invalid mode');
  } finally {
    box.cleanup();
  }
});

test('a render killed during verification keeps the previous PDF and manifest', async () => {
  const box = sandbox();
  try {
    const run = await render(box, 'auto', 'hang', 'validPdf', {
      onStdout: (out, child) => { if (out.includes('VERIFYING')) child.kill('SIGKILL'); },
    });
    assert.ok(run.signal === 'SIGKILL' || run.code !== 0, `the child should have been killed: ${run.code} ${run.signal}`);
    assertUntouched(box, run, 'killed mid-verification');
    // No cleanup runs in a killed process; the only trace is the hidden temp
    // file beside the output, never a file at the output path.
    for (const name of leftovers(box)) assert.match(name, /^\.career-ops-verify-\d+-[0-9a-f-]+\.pdf\.tmp$/);
  } finally {
    box.cleanup();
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

test('real Poppler: a textless render is refused, a readable one is published', {
  skip: toolRequired('browser') || HAVE_POPPLER ? false : 'Poppler is not installed',
}, async () => {
  assert.ok(HAVE_POPPLER, 'the tool-suites image provides Poppler next to Chromium');
  const box = sandbox();
  try {
    const refused = await render(box, 'require', 'real', 'textlessPdf');
    assert.ok(exitedNonZero(refused), describeSpawn(refused, refused.err));
    assert.match(refused.err, /no fonts, so it has no text layer/);
    assertUntouched(box, refused, 'textless');
    const published = await render(box, 'require', 'real', 'validPdf');
    assert.equal(published.code, 0, published.out + published.err);
    assert.match(published.out, /RESULT \{"verification":"verified"\}/);
    assert.deepEqual(readFileSync(box.outPath), validPdf());
  } finally {
    box.cleanup();
  }
});

test('writeVerifiedPdf hands the verifier the temp file, never the output path', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-verify-write-')));
  try {
    const out = join(dir, 'cv.pdf');
    let seen = null;
    const result = await writeVerifiedPdf(out, textlessPdf(), {
      mode: 'require',
      expectedPages: 1,
      verifier: async (file, opts) => {
        seen = { file, opts, bytes: readFileSync(file) };
        return { status: 'verified', errors: [], missing: [], details: {} };
      },
    });
    assert.equal(result.verification, 'verified');
    assert.notEqual(seen.file, out);
    assert.equal(dirname(seen.file), dir, 'same directory, so the rename cannot cross devices');
    assert.deepEqual(seen.bytes, textlessPdf());
    assert.deepEqual(seen.opts, { expectedPages: 1 });
    assert.deepEqual(readdirSync(dir), ['cv.pdf']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a PDF the user made private stays private while it is verified and after it is published', {
  skip: process.platform === 'win32' && 'POSIX file permissions',
}, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-verify-mode-')));
  const mode = (file) => (statSync(file).mode & 0o777).toString(8);
  try {
    const out = join(dir, 'cv.pdf');
    let checked = null;
    const verifier = async (file) => {
      checked = mode(file);
      return { status: 'verified', errors: [], missing: [], details: {} };
    };
    // 664 is wider than the usual umask lets a new file be, so only chmod keeps
    // it. 200 is write-only: the check must still be able to read the temp file.
    for (const kept of ['600', '664', '200']) {
      for (const verifyMode of ['auto', 'off']) {
        checked = null;
        rmSync(out, { force: true });
        writeFileSync(out, PREVIOUS);
        chmodSync(out, Number.parseInt(kept, 8));
        await writeVerifiedPdf(out, validPdf(), { mode: verifyMode, verifier });
        assert.equal(checked, verifyMode === 'off' ? null : '600', 'only the owner can read the temp file');
        assert.equal(mode(out), kept, 'the published PDF');
        chmodSync(out, 0o600);
        assert.deepEqual(readFileSync(out), validPdf());
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a umask that hides new files from their owner does not stop a PDF from being replaced', {
  skip: process.platform === 'win32' && 'POSIX file permissions',
}, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-verify-umask-')));
  const out = join(dir, 'cv.pdf');
  writeFileSync(out, PREVIOUS, { mode: 0o600 });
  const umask = process.umask(0o400);
  try {
    let checked = null;
    await writeVerifiedPdf(out, validPdf(), {
      verifier: async (file) => {
        checked = (statSync(file).mode & 0o777).toString(8);
        return { status: 'verified', errors: [], missing: [], details: {} };
      },
    });
    assert.equal(checked, '600');
    assert.equal((statSync(out).mode & 0o777).toString(8), '600');
    assert.deepEqual(readFileSync(out), validPdf());
  } finally {
    process.umask(umask);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a first render is private while it is checked, then gets the permissions of any new file', {
  skip: process.platform === 'win32' && 'POSIX file permissions',
}, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-verify-first-')));
  const out = join(dir, 'cv.pdf');
  const mode = (file) => (statSync(file).mode & 0o777).toString(8);
  const initial = process.umask();
  try {
    // 022 is the usual umask; 400 takes the owner's read bit from a new file.
    for (const [umask, published] of [[0o022, '644'], [0o077, '600'], [0o400, '266']]) {
      for (const verifyMode of ['auto', 'off']) {
        let checked = null;
        process.umask(umask);
        await writeVerifiedPdf(out, validPdf(), {
          mode: verifyMode,
          verifier: async (file) => {
            checked = mode(file);
            return { status: 'verified', errors: [], missing: [], details: {} };
          },
        });
        process.umask(initial);
        assert.equal(checked, verifyMode === 'off' ? null : '600', `umask ${umask.toString(8)}: while checked`);
        assert.equal(mode(out), published, `umask ${umask.toString(8)}: published`);
        assert.deepEqual(readdirSync(dir), ['cv.pdf']);
        rmSync(out);
      }
    }
  } finally {
    process.umask(initial);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a change to the previous PDF\'s permissions during the check decides the published ones', {
  skip: process.platform === 'win32' && 'POSIX file permissions',
}, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-verify-mode-change-')));
  const out = join(dir, 'cv.pdf');
  const mode = () => (statSync(out).mode & 0o777).toString(8);
  const publish = (whileChecked) => writeVerifiedPdf(out, validPdf(), {
    verifier: async () => {
      whileChecked();
      return { status: 'verified', errors: [], missing: [], details: {} };
    },
  });
  try {
    writeFileSync(out, PREVIOUS);
    chmodSync(out, 0o644);
    await publish(() => chmodSync(out, 0o600));
    assert.equal(mode(), '600', 'made private while it was checked');

    rmSync(out);
    await publish(() => {
      writeFileSync(out, PREVIOUS, { mode: 0o600 });
      utimesSync(out, 1_700_000_000, 1_700_000_000); // painted earlier, so it gives way
    });
    assert.equal(mode(), '600', 'a private PDF that appeared while the first one was checked');

    chmodSync(out, 0o664);
    await publish(() => rmSync(out));
    assert.equal(mode(), '664', 'removed while it was checked: the last permissions it had');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const WEB_PDF_RENDER = join(ROOT, 'web', 'src', 'lib', 'pdf-render.mjs');

test('the dashboard reports the ATS PDF it removes after a refused ATS render', {
  skip: existsSync(WEB_PDF_RENDER) ? false : 'web/ is not in this checkout',
}, async () => {
  const { renderAndMarkPdf } = await import(pathToFileURL(WEB_PDF_RENDER).href);
  // The web flow renders the styled CV, then the ATS copy without --report.
  // Each spawn runs renderHtmlToPdf in the child above, which reports a failure
  // the way the CLI does: the styled render passes, the ATS render is refused
  // by the verifier, and the warning is built from that stderr.
  const box = sandbox();
  try {
    const scratch = join(box.dir, 'scratch');
    mkdirSync(scratch);
    const pdfPaths = { html: join(scratch, 'cv-web-007.html'), finalPdf: box.outPath };
    writeFileSync(pdfPaths.html, '<!doctype html><html><body>cv</body></html>');
    const ats = { html: join(scratch, 'cv-web-007.ats.html'), finalPdf: join(box.dir, 'output', 'cv.ats.pdf') };
    writeFileSync(ats.html, '<!doctype html><html><body>cv</body></html>');
    writeFileSync(ats.finalPdf, PREVIOUS);
    const spawnFn = (execPath, args) => {
      if (String(args[0]).endsWith('mark-pdf-ready.mjs')) {
        return spawn(process.execPath, ['-e', 'process.stdout.write(JSON.stringify({ changed: true }))']);
      }
      const styled = args.some((arg) => String(arg).startsWith('--report='));
      return spawn(process.execPath, [
        box.script, GENERATE_PDF_URL, FIXTURES_URL, args[2], box.dir, 'auto', styled ? 'pass' : 'fail', 'validPdf', styled ? '007' : 'none',
      ], { env: box.env, stdio: ['ignore', 'pipe', 'pipe'] });
    };
    const result = await renderAndMarkPdf({
      spawnFn, execPath: process.execPath, coreRoot: ROOT, pdfPaths, format: 'letter', reportNum: '007', ats,
    });
    assert.equal(result.kind, 'rendered', JSON.stringify(result));
    assert.notDeepEqual(readFileSync(box.outPath), PREVIOUS, 'the styled PDF is the new render');
    assert.equal(readdirSync(join(box.dir, 'output')).includes('cv.ats.pdf'), false);
    const warning = result.warnings.find((w) => w.startsWith('ATS PDF was not created'));
    assert.ok(warning, result.warnings.join('\n'));
    assert.match(warning, /^ATS PDF was not created: ❌ PDF generation failed: PDF verification failed:\s+- fixture says no text layer/);
    assert.match(warning, /The existing PDF was left unchanged, and data\/pdf-index\.tsv was not updated\. cv\.ats\.pdf was then removed, because the ATS PDF there before this run was built from the earlier CV\. Apply will use the styled PDF\.$/);
    assert.doesNotMatch(readFileSync(box.manifest, 'utf8'), /cv\.ats\.pdf/);
    assert.deepEqual(leftovers(box), []);
  } finally {
    box.cleanup();
  }
});
