// tests/pdf-verify.test.mjs — lib/pdf-verify.mjs reads a PDF the way a text
// extractor does before generate-pdf.mjs indexes it (#1926).
//
// Two halves. The first feeds the decision logic canned tool output, so every
// verdict is covered on any machine, Poppler or not. The second runs the real
// pdfinfo/pdffonts/pdftotext over fictional PDFs built in
// tests/helpers/pdf-fixtures.mjs; it skips where Poppler is missing, except in
// the tool-suites job (`--needs browser`), whose image ships Poppler with
// Chromium.
//
// Run:  node --test tests/pdf-verify.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import {
  MIN_TEXT_CHARS,
  checkPdfStructure,
  countTextChars,
  evaluatePopplerRuns,
  isLoaderFailure,
  parsePdfFonts,
  parsePdfInfo,
  probePoppler,
  resolveVerifyMode,
  runTool,
  verifyModeSetting,
  verifyPdfFile,
  writeVerifiedPdf,
} from '../lib/pdf-verify.mjs';
import { encryptedPdf, missingFontPdf, notAPdf, textlessPdf, truncatedPdf, validPdf } from './helpers/pdf-fixtures.mjs';
import { toolRequired } from './required-tools.mjs';

const FONT_HEADER = 'name                                 type              encoding         emb sub uni object ID\n'
  + '------------------------------------ ----------------- ---------------- --- --- --- ---------\n';
const INFO_OK = 'Title:           Fictional CV\nCreator:         Chromium\nProducer:        Skia/PDF m159\nPages:           1\nEncrypted:       no\n';
const FONTS_OK = `${FONT_HEADER}AAAAAA+DMSans-Regular                CID TrueType      Identity-H       yes yes yes      4  0\n`;
const TEXT_OK = 'Jordan Example\nFictional Platform Engineer\nBuilt internal tools for an imaginary company.\n';

const ok = (stdout) => ({ code: 0, signal: null, missing: false, timedOut: false, stdout, stderr: '', error: '' });
const missing = () => ({ code: null, signal: null, missing: true, timedOut: false, stdout: '', stderr: '', error: 'ENOENT' });
const runs = (over = {}) => ({ info: ok(INFO_OK), fonts: ok(FONTS_OK), text: ok(TEXT_OK), ...over });

test('a readable, unencrypted PDF with embedded Unicode fonts and text is verified', () => {
  const result = evaluatePopplerRuns(runs(), { expectedPages: 1 });
  assert.equal(result.status, 'verified');
  assert.deepEqual(result.errors, []);
  assert.equal(result.details.pages, 1);
  assert.equal(result.details.fonts.length, 1);
  assert.ok(result.details.textChars >= MIN_TEXT_CHARS);
});

test('producer metadata is reported and never decides the verdict', () => {
  const forged = evaluatePopplerRuns(runs({ info: ok(INFO_OK.replace('Skia/PDF m159', 'Anything At All')) }));
  assert.equal(forged.status, 'verified');
  assert.equal(forged.details.metadata.producer, 'Anything At All');
  const textless = evaluatePopplerRuns(runs({ fonts: ok(FONT_HEADER), text: ok('\f') }));
  assert.equal(textless.details.metadata.producer, 'Skia/PDF m159');
  assert.equal(textless.status, 'failed');
});

test('a missing tool makes the result unavailable, never verified', () => {
  const result = evaluatePopplerRuns(runs({ fonts: missing(), text: missing() }));
  assert.equal(result.status, 'unavailable');
  assert.deepEqual(result.missing, ['pdffonts', 'pdftotext']);
});

test('a missing tool does not hide what the other tools found', async () => {
  const textless = evaluatePopplerRuns(runs({ fonts: missing(), text: ok('\f') }));
  assert.equal(textless.status, 'failed');
  assert.match(textless.errors.join('\n'), /pdftotext extracted 0/);
  assert.deepEqual(textless.missing, ['pdffonts']);
  const timedOut = { ...ok(''), code: null, signal: 'SIGTERM', timedOut: true };
  const stalled = evaluatePopplerRuns(runs({ fonts: missing(), text: timedOut }));
  assert.equal(stalled.status, 'failed');
  assert.match(stalled.errors.join('\n'), /^pdftotext did not finish/m);
  assert.doesNotMatch(stalled.errors.join('\n'), /pdffonts/, 'the missing tool is not reported as a failure');
  const clean = evaluatePopplerRuns(runs({ fonts: missing() }));
  assert.equal(clean.status, 'unavailable');
  assert.deepEqual(clean.errors, []);

  const dir = mkdtempSync(join(tmpdir(), 'career-ops-verify-'));
  try {
    const out = join(dir, 'cv.pdf');
    await assert.rejects(
      writeVerifiedPdf(out, validPdf(), { mode: 'auto', verifier: async () => stalled }),
      (err) => err.code === 'PDF_VERIFICATION_FAILED' && /did not finish/.test(err.message),
    );
    assert.equal(existsSync(out), false, 'auto mode does not publish a file another tool failed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an encrypted file fails', () => {
  const info = INFO_OK.replace('Encrypted:       no', 'Encrypted:       yes (print:yes copy:no change:no addNotes:no algorithm:AES-256)');
  const result = evaluatePopplerRuns(runs({ info: ok(info) }));
  assert.equal(result.status, 'failed');
  assert.match(result.errors.join('\n'), /encrypted/);
});

test('pdfinfo output without an Encrypted line fails closed', () => {
  const result = evaluatePopplerRuns(runs({ info: ok(INFO_OK.replace(/Encrypted:.*\n/, '')) }));
  assert.equal(result.status, 'failed');
  assert.match(result.errors.join('\n'), /did not report whether the file is encrypted/);
});

test('a textless file fails on fonts and on text', () => {
  const result = evaluatePopplerRuns(runs({ fonts: ok(FONT_HEADER), text: ok('\f') }));
  assert.equal(result.status, 'failed');
  assert.match(result.errors.join('\n'), /no fonts/);
  assert.match(result.errors.join('\n'), /extracted 0 non-whitespace/);
});

test('a font that is not embedded, or has no Unicode map, fails', () => {
  const fonts = `${FONT_HEADER}Helvetica                            Type 1            WinAnsi          no  no  no       5  0\n`;
  const result = evaluatePopplerRuns(runs({ fonts: ok(fonts) }));
  assert.equal(result.status, 'failed');
  assert.match(result.errors.join('\n'), /fonts not embedded: Helvetica/);
  assert.match(result.errors.join('\n'), /without a Unicode mapping.*Helvetica/);
});

test('a page count that disagrees with the render fails', () => {
  const result = evaluatePopplerRuns(runs(), { expectedPages: 2 });
  assert.equal(result.status, 'failed');
  assert.match(result.errors.join('\n'), /counts 1 page\(s\) but the render produced 2/);
});

test('a timed-out or killed tool fails; it does not count as missing', () => {
  const timedOut = { ...ok(''), code: null, signal: 'SIGTERM', timedOut: true };
  const killed = { ...ok(''), code: null, signal: 'SIGKILL' };
  const a = evaluatePopplerRuns(runs({ text: timedOut }));
  const b = evaluatePopplerRuns(runs({ fonts: killed }));
  assert.equal(a.status, 'failed');
  assert.match(a.errors.join('\n'), /pdftotext did not finish/);
  assert.equal(b.status, 'failed');
  assert.match(b.errors.join('\n'), /pdffonts was interrupted \(SIGKILL\)/);
});

test('a complaint from a tool that read the file is a warning; a failed read is an error, merged', () => {
  const damaged = { ...ok(TEXT_OK), stderr: 'Syntax Error (12): Bad object\n' };
  const result = evaluatePopplerRuns(runs({ text: damaged, info: { ...ok(INFO_OK), stderr: 'Syntax Error (12): Bad object\n' } }));
  assert.equal(result.status, 'verified');
  assert.deepEqual(result.warnings, ['Syntax Error (12): Bad object']);
  const broken = { ...ok(''), code: 1, stderr: "Syntax Error: Couldn't find trailer dictionary\n" };
  const all = evaluatePopplerRuns({ info: broken, fonts: broken, text: broken });
  assert.equal(all.errors.filter((e) => e.includes('trailer')).length, 1);
  assert.match(all.errors[0], /^pdfinfo, pdffonts, pdftotext could not read the file/);
});

test('pdffonts rows are read from the end, so long names and Xpdf output both parse', () => {
  const longName = `${FONT_HEADER}ABCDEF+AVeryLongFontFamilyNameThatOverflowsTheColumn-BoldItalic CID TrueType Identity-H yes yes yes     12  0\n`;
  assert.deepEqual(parsePdfFonts(longName).fonts.map((f) => [f.name, f.embedded, f.unicode]),
    [['ABCDEF+AVeryLongFontFamilyNameThatOverflowsTheColumn-BoldItalic', true, true]]);
  const xpdf = 'name                                 type              emb sub uni object ID\r\n'
    + '------------------------------------ ----------------- --- --- --- ---------\r\n'
    + 'BAAAAA+Arial                         CID TrueType      yes yes yes      7  0\r\n';
  assert.equal(parsePdfFonts(xpdf).fonts[0].name, 'BAAAAA+Arial');
  assert.equal(parsePdfFonts('garbage'), null);
  const odd = evaluatePopplerRuns(runs({ fonts: ok(`${FONT_HEADER}something unexpected\n`) }));
  assert.equal(odd.status, 'failed');
  assert.match(odd.errors.join('\n'), /rows could not be read/);
});

test('pdfinfo values keep colons after the first', () => {
  assert.equal(parsePdfInfo('Title: a: b\r\nPages: 3\r\n').Title, 'a: b');
  assert.equal(countTextChars(' a\tb\n\fc d '), 4);
});

test('the byte structure catches what Poppler repairs silently', () => {
  assert.deepEqual(checkPdfStructure(validPdf()), []);
  assert.match(checkPdfStructure(notAPdf()).join('\n'), /PDF header/);
  assert.match(checkPdfStructure(truncatedPdf()).join('\n'), /%%EOF/);
  const misplaced = Buffer.from(validPdf().toString('latin1').replace(/startxref\n\d+/, 'startxref\n9'), 'latin1');
  assert.match(checkPdfStructure(misplaced).join('\n'), /startxref points to byte 9/);

  // startxref may name an object only when that object is a cross-reference stream.
  const latin = validPdf().toString('latin1');
  const firstObject = /\d+ 0 obj/.exec(latin).index;
  const atObject = Buffer.from(latin.replace(/startxref\n\d+/, `startxref\n${firstObject}`), 'latin1');
  assert.match(checkPdfStructure(atObject).join('\n'), new RegExp(`startxref points to byte ${firstObject}`));
  const head = '%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  const xrefStream = `${head}3 0 obj\n<< /Type/XRef /Size 4 /W [1 2 1] /Root 1 0 R /Length 0 >>\nstream\n\nendstream\nendobj\nstartxref\n${head.length}\n%%EOF\n`;
  assert.deepEqual(checkPdfStructure(Buffer.from(xrefStream, 'latin1')), []);
  // A comment is whitespace, so it may sit between /Type and /XRef.
  const commented = (between) => Buffer.from(xrefStream.replace('/Type/XRef', `/Type${between}/XRef`), 'latin1');
  assert.deepEqual(checkPdfStructure(commented(' %c\n')), []);
  assert.deepEqual(checkPdfStructure(commented('% one 100%\r\n  % two\r')), []);
  assert.match(checkPdfStructure(commented(' %c /XRef')).join('\n'), /startxref points to byte/, 'a /XRef inside the comment does not count');
  // A comment or a literal string can say anything: `stream` and `endobj` in
  // one do not end the dictionary, and a type named in one is not the type.
  const before = (text) => Buffer.from(xrefStream.replace('/Type/XRef', `${text}/Type/XRef`), 'latin1');
  assert.deepEqual(checkPdfStructure(before('% stream data follows later\n')), []);
  assert.deepEqual(checkPdfStructure(before('% endobj is not here\r\n')), []);
  assert.deepEqual(checkPdfStructure(before('/ID [(a%b stream)(c\\)endobj)] ')), []);
  // A literal string may hold balanced parentheses; it ends where the outer one closes.
  assert.deepEqual(checkPdfStructure(before('/Note (a (b) % stream c (d \\) endobj)) ')), []);
  // A name is a value: /stream and /endobj do not end the dictionary.
  assert.deepEqual(checkPdfStructure(before('/Subtype /stream /Kind/endobj ')), []);
  // Only the outer dictionary's /Type counts; inner dictionaries, arrays and hex strings are skipped.
  assert.deepEqual(checkPdfStructure(before('/DecodeParms << /Type /Foo /Columns 5 >> /ID [<ab12> <cd34>] ')), []);
  const typed = (text) => Buffer.from(xrefStream.replace('/Type/XRef', text), 'latin1');
  assert.match(checkPdfStructure(typed('% /Type /XRef\n/Type/Catalog')).join('\n'), /startxref points to byte/);
  assert.match(checkPdfStructure(typed('/Note (/Type /XRef) /Type/Catalog')).join('\n'), /startxref points to byte/);
  assert.match(checkPdfStructure(typed('/Note (a (b) /Type /XRef) /Type/Catalog')).join('\n'), /startxref points to byte/);
  assert.match(checkPdfStructure(typed('/Type /XRefs')).join('\n'), /startxref points to byte/);
  assert.match(checkPdfStructure(typed('/Type /XRef-Other')).join('\n'), /startxref points to byte/);
  assert.match(checkPdfStructure(typed('/DecodeParms << /Type /XRef >> /Type /Catalog')).join('\n'), /startxref points to byte/);
  assert.match(checkPdfStructure(typed('/Kids [<< /Type /XRef >>] /Type /Catalog')).join('\n'), /startxref points to byte/);
  // A skipped value still sits between the names around it: /Type's value here is not /XRef.
  for (const value of ['[/Foo]', '(x)', '<ab>', '<< /A 1 >>']) {
    assert.match(checkPdfStructure(typed(`/Type ${value} /XRef`)).join('\n'), /startxref points to byte/, value);
  }
  const started = performance.now();
  assert.match(checkPdfStructure(commented(`%${'%'.repeat(16 * 1024)}`)).join('\n'), /startxref points to byte/);
  assert.match(checkPdfStructure(typed('('.repeat(16 * 1024))).join('\n'), /startxref points to byte/);
  assert.match(checkPdfStructure(typed(`(${'\\('.repeat(8 * 1024)}`)).join('\n'), /startxref points to byte/);
  assert.match(checkPdfStructure(typed(`${'('.repeat(8 * 1024)}${')'.repeat(8 * 1024)}`)).join('\n'), /startxref points to byte/);
  assert.match(checkPdfStructure(typed(`/${'a'.repeat(16 * 1024)}`)).join('\n'), /startxref points to byte/);
  assert.match(checkPdfStructure(typed(`${'<<['.repeat(4 * 1024)}`)).join('\n'), /startxref points to byte/);
  assert.ok(performance.now() - started < 1000, 'long runs of %, ( and escapes stay linear');
});

test('verification modes: auto by default, exact values only', () => {
  assert.equal(resolveVerifyMode(null), 'auto');
  assert.equal(resolveVerifyMode(''), 'auto');
  const saved = process.env.CAREER_OPS_PDF_VERIFY;
  try {
    process.env.CAREER_OPS_PDF_VERIFY = 'require';
    assert.equal(resolveVerifyMode(), 'require', 'no argument reads CAREER_OPS_PDF_VERIFY');
    delete process.env.CAREER_OPS_PDF_VERIFY;
    assert.equal(resolveVerifyMode(), 'auto');
  } finally {
    if (saved === undefined) delete process.env.CAREER_OPS_PDF_VERIFY;
    else process.env.CAREER_OPS_PDF_VERIFY = saved;
  }
  assert.equal(resolveVerifyMode(' Require '), 'require');
  assert.equal(resolveVerifyMode('off'), 'off');
  assert.throws(() => resolveVerifyMode('0'), /Invalid CAREER_OPS_PDF_VERIFY "0"/);
  assert.throws(() => resolveVerifyMode('false'), /Use: auto, require, off/);
});

test('the mode is read from the shell first, then the data-root .env', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-verify-env-'));
  try {
    writeFileSync(join(dir, '.env'), 'OTHER=1\nCAREER_OPS_PDF_VERIFY=require # strict');
    assert.deepEqual(verifyModeSetting({ projectRoot: dir, processEnv: {} }), { value: 'require', source: '.env' });
    assert.equal(resolveVerifyMode(undefined, { projectRoot: dir, processEnv: {} }), 'require');
    assert.equal(resolveVerifyMode(undefined, { projectRoot: dir, processEnv: { CAREER_OPS_PDF_VERIFY: 'off' } }), 'off');
    // Set but empty in the shell still wins: auto, not the .env's require.
    assert.equal(resolveVerifyMode(undefined, { projectRoot: dir, processEnv: { CAREER_OPS_PDF_VERIFY: '' } }), 'auto');
    assert.equal(resolveVerifyMode('off', { projectRoot: dir, processEnv: {} }), 'off', 'an explicit value wins');
    writeFileSync(join(dir, '.env'), 'CAREER_OPS_PDF_VERIFY=sometimes\n');
    assert.throws(() => resolveVerifyMode(undefined, { projectRoot: dir, processEnv: {} }), /"sometimes" \(from \.env\)/);
    assert.equal(resolveVerifyMode(undefined, { projectRoot: join(dir, 'nope'), processEnv: {} }), 'auto');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('each tool runs in the file\'s directory with a bare relative name', async () => {
  // A directory name Windows builds of Poppler have choked on as an argument.
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-verify-ünï cødé-'));
  try {
    const file = join(dir, '-leading-dash.pdf');
    writeFileSync(file, validPdf());
    const calls = [];
    const stub = async (tool, args, opts) => {
      calls.push({ tool, args, cwd: opts.cwd });
      return ok({ pdfinfo: INFO_OK, pdffonts: FONTS_OK, pdftotext: TEXT_OK }[tool]);
    };
    const result = await verifyPdfFile(file, { run: stub });
    assert.equal(result.status, 'verified');
    assert.deepEqual(calls.map((c) => c.tool).sort(), ['pdffonts', 'pdfinfo', 'pdftotext']);
    for (const call of calls) {
      assert.equal(call.cwd, dir);
      assert.ok(call.args.includes(`.${sep}-leading-dash.pdf`), `${call.tool} got ${call.args.join(' ')}`);
      assert.ok(!call.args.some((a) => a.includes(dir)), `${call.tool} was given the directory`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a broken structure fails the file even when Poppler is missing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-verify-'));
  try {
    const file = join(dir, 'cut.pdf');
    writeFileSync(file, truncatedPdf());
    const result = await verifyPdfFile(file, { run: async () => missing() });
    assert.equal(result.status, 'failed');
    assert.deepEqual(result.missing, ['pdfinfo', 'pdffonts', 'pdftotext']);
    writeFileSync(file, validPdf());
    assert.equal((await verifyPdfFile(file, { run: async () => missing() })).status, 'unavailable');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runTool stops a tool that hangs and reports the timeout', async () => {
  const hung = await runTool(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { timeout: 300 });
  assert.equal(hung.timedOut, true);
  assert.equal(hung.missing, false);
  const absent = await runTool('career-ops-no-such-tool-1926', ['-v']);
  assert.equal(absent.missing, true);
  const xpdfLike = await probePoppler({ run: async () => ({ ...ok(''), code: 99, stderr: 'pdfinfo version 4.05\n' }) });
  assert.equal(xpdfLike.available, true);
  // A Windows install missing a DLL exits 0xC0000135 without running; runTool
  // marks that missing on win32, and a render treats it the same way.
  const broken = await probePoppler({ run: async () => ({ ...ok(''), code: 0xC0000135, missing: true }) });
  assert.deepEqual(broken.missing, ['pdfinfo', 'pdffonts', 'pdftotext']);
  assert.deepEqual(broken.unusable, []);
  const silent = await probePoppler({ run: async () => ok('') });
  assert.equal(silent.available, false, 'exit 0 with no version line is not Poppler');
  assert.deepEqual(silent.missing, []);
  assert.deepEqual(silent.unusable.map((u) => u.reason), ['it printed no version', 'it printed no version', 'it printed no version']);
  const denied = await probePoppler({
    run: async (tool) => (tool === 'pdffonts'
      ? { ...ok(''), code: null, error: 'EACCES' }
      : { ...ok(''), stdout: `${tool} version 26.12.0\n` }),
  });
  assert.equal(denied.available, false);
  assert.deepEqual(denied.missing, []);
  assert.deepEqual(denied.unusable, [{ tool: 'pdffonts', reason: 'could not run (EACCES)' }]);
});

test('only a Windows loader failure counts as a missing tool, not a crash', () => {
  for (const code of [0xC000007B, 0xC0000135, 0xC0000138, 0xC0000139, 0xC0000142]) {
    assert.equal(isLoaderFailure(code, 'win32'), true, code.toString(16));
    assert.equal(isLoaderFailure(code, 'linux'), false, code.toString(16));
  }
  // Access violation, stack overflow, heap corruption, stack buffer overrun, and plain exits.
  for (const code of [0xC0000005, 0xC00000FD, 0xC0000374, 0xC0000409, 0, 1, 99, null]) {
    assert.equal(isLoaderFailure(code, 'win32'), false, String(code));
  }
});

test('a tool that crashes on Windows fails the file instead of being skipped', { skip: process.platform !== 'win32' && 'NTSTATUS exit codes' }, async () => {
  const crashed = await runTool(process.execPath, ['-e', 'process.exitCode = 0xC0000005']);
  assert.equal(crashed.code, 0xC0000005);
  assert.equal(crashed.missing, false);
  assert.equal(evaluatePopplerRuns(runs({ fonts: crashed })).status, 'failed');
  assert.equal((await runTool(process.execPath, ['-e', 'process.exitCode = 0xC0000135'])).missing, true);
});

test('runTool tells a file it cannot execute from one that is absent', { skip: process.platform === 'win32' && 'POSIX execute permission' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-verify-'));
  try {
    const tool = join(dir, 'pdfinfo');
    writeFileSync(tool, '#!/bin/sh\necho pdfinfo version 0\n');
    chmodSync(tool, 0o644);
    const denied = await runTool(tool, ['-v']);
    assert.equal(denied.missing, false);
    assert.match(denied.error, /^(EACCES|EPERM)$/);
    assert.equal((await runTool(join(dir, 'absent'), ['-v'])).missing, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a tool on a relative PATH entry is found from the caller\'s directory, as doctor finds it', { skip: process.platform === 'win32' && 'the stand-in tool is a shell script' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-verify-'));
  try {
    const bin = join(dir, 'bin');
    const output = join(dir, 'output');
    mkdirSync(bin);
    mkdirSync(output);
    writeFileSync(join(bin, 'pdfinfo'), '#!/bin/sh\necho pdfinfo version 0\n', { mode: 0o755 });
    const path = relative(process.cwd(), bin);
    assert.equal((await runTool('pdfinfo', ['-v'], { path })).missing, false, 'from the caller\'s directory');
    assert.equal((await runTool('pdfinfo', ['-v'], { path, cwd: output })).missing, false, 'from the PDF\'s directory');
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
const popplerSkip = HAVE_POPPLER ? false : 'Poppler (pdfinfo, pdffonts, pdftotext) is not installed';

test('real Poppler: every fixture gets the verdict it should', { skip: toolRequired('browser') ? false : popplerSkip }, async () => {
  assert.ok(HAVE_POPPLER, 'the tool-suites image provides Poppler next to Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-verify-fixtures-'));
  try {
    const nested = join(dir, 'Résumé drafts');
    mkdirSync(nested);
    const cases = [
      ['valid.pdf', validPdf(), 'verified', null],
      ['encrypted.pdf', encryptedPdf(), 'failed', /encrypted/],
      ['textless.pdf', textlessPdf(), 'failed', /no fonts[\s\S]*extracted 0/],
      ['missing-font.pdf', missingFontPdf(), 'failed', /not embedded: Helvetica/],
      ['truncated.pdf', truncatedPdf(), 'failed', /%%EOF/],
      ['not-a-pdf.pdf', notAPdf(), 'failed', /PDF header/],
    ];
    for (const [name, bytes, status, pattern] of cases) {
      const file = join(nested, name);
      writeFileSync(file, bytes);
      const result = await verifyPdfFile(file, { expectedPages: status === 'verified' ? 1 : undefined });
      assert.equal(result.status, status, `${name}: ${result.errors.join('; ')}`);
      if (pattern) assert.match(result.errors.join('\n'), pattern, name);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
