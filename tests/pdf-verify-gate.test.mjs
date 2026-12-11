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
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeVerifiedPdf } from '../lib/pdf-verify.mjs';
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
const [genUrl, fixturesUrl, outPath, workspace, mode, verdict, bytesKind] = process.argv.slice(2);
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
const result = await renderHtmlToPdf('<!doctype html><html><body>cv</body></html>', outPath, {
  reportNum: '007', workspaceRoot: workspace, styleTokens: {}, launchBrowser, kind: 'cv',
  ...(mode === 'unset' ? {} : { verifyPdf: mode }),
  ...(verdict === 'real' ? {} : { pdfVerifier: verifiers[verdict] }),
});
process.stdout.write('RESULT ' + JSON.stringify({ verification: result.verification }) + '\\n');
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
