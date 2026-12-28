// tests/generate-pdf-page-setup.test.mjs: how generate-pdf.mjs sets up the page
// it prints, what it asks the browser for, and what it leaves behind when the
// browser fails.
//
// The browser is a stand-in that records its calls, so no Chromium starts. The
// command-line test swaps the playwright package for the same kind of stand-in.
//
// Run:  node --test tests/generate-pdf-page-setup.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, NODE, ownRootEnv, rmSync } from './helpers.mjs';
import { injectPrintPageCss, renderHtmlToPdf, repoRelativeManifestPath } from '../generate-pdf.mjs';

const LETTER_RULE = '@page { size: Letter; margin: var(--page-margin, 0.6in); }';

function workspace(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-pdf-setup-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const leftovers = (dir) => readdirSync(dir).filter((name) => name.startsWith('.career-ops-render-'));

test('the page rule goes into the document head', () => {
  const out = injectPrintPageCss('<html><head><title>CV</title></head><body></body></html>', 'letter');
  assert.ok(out.includes(LETTER_RULE), out);
  assert.ok(out.indexOf('career-ops-page-setup') < out.indexOf('</head>'));
});

test('the page format ignores case', () => {
  assert.ok(injectPrintPageCss('<html><head></head><body></body></html>', 'Letter').includes(LETTER_RULE));
});

test('a full document with no head gets one, after its doctype', () => {
  const out = injectPrintPageCss('<!doctype html><html lang="en"><body></body></html>');
  assert.ok(out.startsWith('<!doctype html><html lang="en">\n<head>\n<style id="career-ops-page-setup">'), out);
  assert.ok(out.indexOf('</head>') < out.indexOf('<body>'));
});

test('an HTML fragment gets the page rule in front', () => {
  assert.ok(injectPrintPageCss('<section>CV</section>').startsWith('<style id="career-ops-page-setup">'));
});

test('the PDF index records a source HTML path only when it is in the workspace', () => {
  const root = join(tmpdir(), 'career-ops-root');
  assert.equal(repoRelativeManifestPath(join(root, 'output', 'cv.html'), root), 'output/cv.html');
  assert.equal(repoRelativeManifestPath(join(dirname(root), 'elsewhere.html'), root), '');
  assert.equal(repoRelativeManifestPath('', root), '');
});

test('a failed browser launch leaves no temporary HTML', async (t) => {
  const dir = workspace(t);
  const error = new Error('injected launch failure');
  await assert.rejects(renderHtmlToPdf('<html><body>private</body></html>', join(dir, 'cv.pdf'), {
    baseDir: dir, workspaceRoot: dir, launchBrowser: async () => { throw error; },
  }), error);
  assert.deepEqual(leftovers(dir), []);
});

test('a page that fails to open closes the browser and leaves no temporary HTML', async (t) => {
  const dir = workspace(t);
  const error = new Error('injected newPage failure');
  let written = [];
  let closed = 0;
  await assert.rejects(renderHtmlToPdf('<html><body>private</body></html>', join(dir, 'cv.pdf'), {
    baseDir: dir,
    workspaceRoot: dir,
    launchBrowser: async () => ({
      newPage: async () => { written = leftovers(dir); throw error; },
      close: async () => { closed += 1; },
    }),
  }), error);
  assert.equal(written.length, 1, 'the temporary HTML must exist by then, or this proves nothing');
  assert.equal(closed, 1);
  assert.deepEqual(leftovers(dir), []);
});

// The stand-in for playwright: it saves what the renderer asked for and returns
// a one-page PDF.
const STAND_IN = `
import { readFileSync, writeFileSync } from 'node:fs';
const seen = {};
const page = {
  async goto(url, options) { seen.goto = options; seen.html = readFileSync(new URL(url), 'utf8'); },
  async evaluate() {},
  async pdf(options) {
    seen.pdf = options;
    writeFileSync(process.env.PDF_CAPTURE, JSON.stringify(seen));
    return Buffer.from('%PDF-1.7\\n1 0 obj\\n<< /Type /Catalog /Pages 2 0 R >>\\nendobj\\n2 0 obj\\n<< /Type /Pages /Count 1 >>\\nendobj\\n%%EOF');
  },
};
export const chromium = { async launch() { return { async newPage() { return page; }, async close() {} }; } };
`;

test('the command prints with CSS page sizing and records the report and source HTML', (t) => {
  const dir = workspace(t);
  mkdirSync(join(dir, 'data'));
  mkdirSync(join(dir, 'output'));
  const standIn = join(dir, 'playwright.mjs');
  const hook = join(dir, 'hook.mjs');
  writeFileSync(standIn, STAND_IN);
  writeFileSync(hook, `import { registerHooks } from 'node:module';
registerHooks({ resolve: (name, context, next) => name === 'playwright'
  ? { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(standIn).href)} } : next(name, context) });`);
  writeFileSync(join(dir, 'output', 'cv.html'), `<!doctype html><html><head><style>
@font-face { src: url('./fonts/dm-sans-latin.woff2'); }</style></head><body><h1>Avery Quinn</h1></body></html>`);
  const capture = join(dir, 'capture.json');

  const run = spawnSync(NODE, ['--import', pathToFileURL(hook).href, join(ROOT, 'generate-pdf.mjs'),
    'output/cv.html', 'output/cv.pdf', '--format=letter', '--report=042'], {
    cwd: dir, encoding: 'utf8', timeout: 60_000,
    env: ownRootEnv({ CAREER_OPS_ROOT: dir, PDF_CAPTURE: capture, CAREER_OPS_PDF_VERIFY: 'off' }),
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);

  const seen = JSON.parse(readFileSync(capture, 'utf8'));
  // networkidle can wait forever, and the page loads nothing from the network.
  assert.deepEqual(seen.goto, { waitUntil: 'load' });
  // With a format or margin here, Playwright clips text at the right edge (#1341).
  assert.deepEqual(seen.pdf, {
    printBackground: true, preferCSSPageSize: true, margin: { top: '0', right: '0', bottom: '0', left: '0' },
  });
  assert.ok(seen.html.includes(LETTER_RULE));
  assert.match(seen.html, /url\('data:font\/woff2;base64,/);

  assert.ok(existsSync(join(dir, 'output', 'cv.pdf')));
  assert.deepEqual(leftovers(join(dir, 'output')), []);
  const row = readFileSync(join(dir, 'data', 'pdf-index.tsv'), 'utf8').split('\n').find((line) => line && !line.startsWith('#'));
  assert.deepEqual(row?.split('\t').slice(0, 3), ['042', 'output/cv.pdf', 'output/cv.html']);
});

test('the usage text lists --allow-reorder', (t) => {
  const dir = workspace(t);
  const run = spawnSync(NODE, [join(ROOT, 'generate-pdf.mjs')], { cwd: dir, encoding: 'utf8', timeout: 60_000, env: ownRootEnv({ CAREER_OPS_ROOT: dir }) });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Usage:.*\[--allow-reorder\]/);
});
