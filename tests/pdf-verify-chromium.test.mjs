// tests/pdf-verify-chromium.test.mjs — the verification gate on real Chromium
// output, through the generate-pdf.mjs CLI (#1926).
//
// A fictional CV with text must pass; the same page drawn only as shapes (what
// an image-only CV looks like to a parser) must be refused, and neither the
// output path nor data/pdf-index.tsv may change. Needs Chromium and Poppler;
// the tool-suites job (`--needs browser`) has both.
//
// Run:  node --test tests/pdf-verify-chromium.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../lib/browser-launch.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';
import { toolRequired } from './required-tools.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const canLaunch = await chromium.launch(browserLaunchOptions()).then(async (browser) => { await browser.close(); return true; }, () => false);

function popplerInstalled() {
  try {
    for (const tool of ['pdfinfo', 'pdffonts', 'pdftotext']) execFileSync(tool, ['-v'], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch (err) {
    return typeof err?.status === 'number';
  }
}
const HAVE_POPPLER = popplerInstalled();

const TEXT_CV = `<!doctype html><html><head><meta charset="utf-8"><title>Fictional CV</title></head><body>
<h1>Jordan Example</h1><h2>Professional Summary</h2>
<p>Fictional platform engineer with an invented history of building internal tools, written only as a test fixture.</p>
<h2>Experience</h2><p>Imaginary Co. — Staff Engineer, 2020–2026. Café-grade naïve résumé text keeps non-ASCII glyphs in the layer.</p>
</body></html>`;

const SHAPES_CV = `<!doctype html><html><head><meta charset="utf-8"><title>Fictional CV</title></head><body>
<svg width="600" height="200" xmlns="http://www.w3.org/2000/svg"><rect x="10" y="10" width="300" height="30"/>
<rect x="10" y="60" width="500" height="12"/><rect x="10" y="80" width="460" height="12"/></svg></body></html>`;

const skip = toolRequired('browser') ? false
  : !canLaunch ? 'Chromium is not installed'
    : !HAVE_POPPLER ? 'Poppler is not installed'
      : false;

test('real Chromium: a text CV is verified, an image-only one is refused', { skip }, () => {
  assert.ok(HAVE_POPPLER, 'the tool-suites image provides Poppler next to Chromium');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-verify-chromium-')));
  try {
    mkdirSync(join(dir, 'output'), { recursive: true });
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'output', 'text.html'), TEXT_CV);
    writeFileSync(join(dir, 'output', 'shapes.html'), SHAPES_CV);
    const manifest = join(dir, 'data', 'pdf-index.tsv');
    const env = {
      ...process.env,
      CAREER_OPS_ROOT: dir,
      CAREER_OPS_DATA_DIR: '',
      CAREER_OPS_TRACKER: '',
      CAREER_OPS_PDF_INDEX: manifest,
      CAREER_OPS_PDF_SHARED: '',
      CAREER_OPS_PDF_VERIFY: 'require',
    };
    const cli = (input, output, report) => spawnSync(process.execPath, [
      join(ROOT, 'generate-pdf.mjs'), input, output, '--format=letter', `--report=${report}`, '--skip-fact-check',
    ], { cwd: dir, env, encoding: 'utf8', timeout: 120_000 });

    const ok = cli('output/text.html', 'output/text.pdf', '001');
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /🔎 Verified with Poppler: 1 page\(s\)/);
    const text = execFileSync('pdftotext', ['-enc', 'UTF-8', join(dir, 'output', 'text.pdf'), '-'], { encoding: 'utf8' });
    assert.match(text, /naïve résumé/);
    const before = readFileSync(manifest, 'utf8');
    assert.match(before, /^001\toutput\/text\.pdf\t/m);

    const refused = cli('output/shapes.html', 'output/shapes.pdf', '002');
    assert.ok(exitedNonZero(refused), describeSpawn(refused, 'image-only CV'));
    assert.match(refused.stderr, /PDF verification failed/);
    assert.match(refused.stderr, /no fonts, so it has no text layer/);
    assert.equal(existsSync(join(dir, 'output', 'shapes.pdf')), false);
    assert.equal(readFileSync(manifest, 'utf8'), before);

    // Every shipped template, placeholders and all, must clear the gate: a
    // template that drew its text in a way the checks reject would block
    // every CV built from it.
    const templates = readdirSync(join(ROOT, 'templates')).filter((f) => /^(cv-template.*|cover-letter-template)\.html$/.test(f));
    assert.ok(templates.length >= 2, 'templates/ should ship HTML templates');
    for (const [i, name] of templates.entries()) {
      writeFileSync(join(dir, 'output', name), readFileSync(join(ROOT, 'templates', name)));
      const out = `output/${name.replace(/\.html$/, '.pdf')}`;
      const r = cli(`output/${name}`, out, String(100 + i));
      assert.equal(r.status, 0, `${name}:\n${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /🔎 Verified with Poppler/, name);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
