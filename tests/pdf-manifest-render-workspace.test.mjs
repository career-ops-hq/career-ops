// tests/pdf-manifest-render-workspace.test.mjs — a render files its manifest row
// in the workspace it started in.
//
// updatePDFManifest resolved the manifest when it was called, while the relative
// PDF path beside it was computed against workspaceRoot, which is fixed when the
// module loads. The render awaits Chromium between those two points, and
// getCareerOpsRoot() re-reads the environment and the .career-ops-data marker on
// every call, so a data root that changed during that wait filed the row in the
// new workspace's manifest with a path relative to the old one: the PDF stayed
// where it was written and the manifest entry pointed somewhere else.
//
// Run: node test-all.mjs --only pdf-manifest-render-workspace
import './helpers.mjs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pass, fail } from './helpers.mjs';

console.log('\na render files its manifest row in the workspace it started in');

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const started = realpathSync(mkdtempSync(join(tmpdir(), 'cops-manifest-render-')));
const switched = realpathSync(mkdtempSync(join(tmpdir(), 'cops-manifest-render-')));
const startIndex = join(started, 'data', 'pdf-index.tsv');
const switchedIndex = join(switched, 'data', 'pdf-index.tsv');
for (const dir of [started, switched]) {
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'output'), { recursive: true });
  writeFileSync(join(dir, 'data', 'applications.md'), '# Applications Tracker\n');
}

// The module reads its workspace root at import time, so the render has to start
// in `started`: set the root before generate-pdf.mjs is loaded.
const previous = { root: process.env.CAREER_OPS_ROOT, index: process.env.CAREER_OPS_PDF_INDEX };
process.env.CAREER_OPS_ROOT = started;
process.env.CAREER_OPS_PDF_INDEX = startIndex;
const { renderHtmlToPdf, renderBatch } = await import(pathToFileURL(join(ROOT, 'generate-pdf.mjs')).href);

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'
  + '2 0 obj\n<< /Type /Pages /Count 1 >>\nendobj\n%%EOF');

// The data root moves while the render waits on the browser.
const launchBrowser = async () => ({
  async newPage() {
    return {
      async goto() {},
      async evaluate() {},
      async pdf() {
        process.env.CAREER_OPS_ROOT = switched;
        process.env.CAREER_OPS_PDF_INDEX = switchedIndex;
        return PDF;
      },
    };
  },
  async close() {},
});

try {
  let renderError = null;
  try {
    await renderHtmlToPdf('<!doctype html><html><body>cv</body></html>', join(started, 'output', '9-globex-cv.pdf'), {
      workspaceRoot: started,
      reportNum: '9',
      format: 'letter',
      launchBrowser,
    });
  } catch (err) {
    renderError = err;
  }

  if (renderError) {
    fail(`the render failed before the manifest row was written: ${renderError.message}`);
  } else if (!existsSync(startIndex)) {
    fail('the manifest row was not written to the workspace the render started in');
  } else {
    const row = readFileSync(startIndex, 'utf-8').split('\n').find((l) => l.startsWith('9\t')) || '';
    if (/^9\toutput\/9-globex-cv\.pdf\t/.test(row)) {
      pass('the row lands in the manifest of the workspace the render started in');
    } else {
      fail(`the row does not name the PDF relative to that workspace: ${row.slice(0, 140)}`);
    }
  }

  if (existsSync(switchedIndex)) {
    fail('the row was filed in the workspace the data root moved to mid-render');
  } else {
    pass('nothing was written to the workspace the data root moved to');
  }
} finally {
  if (previous.root === undefined) delete process.env.CAREER_OPS_ROOT; else process.env.CAREER_OPS_ROOT = previous.root;
  if (previous.index === undefined) delete process.env.CAREER_OPS_PDF_INDEX; else process.env.CAREER_OPS_PDF_INDEX = previous.index;
  rmSync(started, { recursive: true, force: true });
  rmSync(switched, { recursive: true, force: true });
}

// CodeRabbit on #8898: the same hazard one step earlier. The manifest target was
// read inside the render, after the browser launch, so a workspace switch during
// the launch (the app rewrites .career-ops-data, a profile changes the root) filed
// the row in the new workspace. The target is snapshotted before the launch now.
{
  const started2 = realpathSync(mkdtempSync(join(tmpdir(), 'cops-manifest-launch-')));
  const switched2 = realpathSync(mkdtempSync(join(tmpdir(), 'cops-manifest-launch-')));
  const startIndex2 = join(started2, 'data', 'pdf-index.tsv');
  const switchedIndex2 = join(switched2, 'data', 'pdf-index.tsv');
  for (const dir of [started2, switched2]) {
    mkdirSync(join(dir, 'data'), { recursive: true });
    mkdirSync(join(dir, 'output'), { recursive: true });
    writeFileSync(join(dir, 'data', 'applications.md'), '# Applications Tracker\n');
  }
  const previous2 = { root: process.env.CAREER_OPS_ROOT, index: process.env.CAREER_OPS_PDF_INDEX };
  process.env.CAREER_OPS_ROOT = started2;
  process.env.CAREER_OPS_PDF_INDEX = startIndex2;
  // The data root moves while the browser is still launching, before any page exists.
  const launchBrowserSwitching = async () => {
    process.env.CAREER_OPS_ROOT = switched2;
    process.env.CAREER_OPS_PDF_INDEX = switchedIndex2;
    return {
      async newPage() {
        return { async goto() {}, async evaluate() {}, async pdf() { return PDF; } };
      },
      async close() {},
    };
  };
  try {
    let err = null;
    try {
      await renderHtmlToPdf('<!doctype html><html><body>cv</body></html>', join(started2, 'output', '10-globex-cv.pdf'), {
        workspaceRoot: started2,
        reportNum: '10',
        format: 'letter',
        launchBrowser: launchBrowserSwitching,
      });
    } catch (error) {
      err = error;
    }
    if (err) {
      fail(`the render failed when the root moved during the launch: ${err.message}`);
    } else if (!existsSync(startIndex2)) {
      fail('a workspace switch during the browser launch moved the manifest row');
    } else {
      const row = readFileSync(startIndex2, 'utf-8').split('\n').find((l) => l.startsWith('10\t')) || '';
      if (/^10\toutput\/10-globex-cv\.pdf\t/.test(row)) {
        pass('the manifest target is taken before the browser launches');
      } else {
        fail(`the row does not name the PDF relative to the launching workspace: ${row.slice(0, 140)}`);
      }
    }
  } finally {
    if (previous2.root === undefined) delete process.env.CAREER_OPS_ROOT; else process.env.CAREER_OPS_ROOT = previous2.root;
    if (previous2.index === undefined) delete process.env.CAREER_OPS_PDF_INDEX; else process.env.CAREER_OPS_PDF_INDEX = previous2.index;
    rmSync(started2, { recursive: true, force: true });
    rmSync(switched2, { recursive: true, force: true });
  }
}

// The batch path launches its own browser and renders every entry on it. One
// snapshot taken before that launch covers the whole batch, so a data root that
// moves while Chromium starts still files both rows in the launching workspace.
{
  const started3 = realpathSync(mkdtempSync(join(tmpdir(), 'cops-manifest-batch-')));
  const switched3 = realpathSync(mkdtempSync(join(tmpdir(), 'cops-manifest-batch-')));
  const startIndex3 = join(started3, 'data', 'pdf-index.tsv');
  const switchedIndex3 = join(switched3, 'data', 'pdf-index.tsv');
  for (const dir of [started3, switched3]) {
    mkdirSync(join(dir, 'data'), { recursive: true });
    mkdirSync(join(dir, 'output'), { recursive: true });
    writeFileSync(join(dir, 'data', 'applications.md'), '# Applications Tracker\n');
  }
  const previous3 = { root: process.env.CAREER_OPS_ROOT, index: process.env.CAREER_OPS_PDF_INDEX };
  process.env.CAREER_OPS_ROOT = started3;
  process.env.CAREER_OPS_PDF_INDEX = startIndex3;
  const launchBrowserSwitching3 = async () => {
    process.env.CAREER_OPS_ROOT = switched3;
    process.env.CAREER_OPS_PDF_INDEX = switchedIndex3;
    return {
      async newPage() {
        return { async goto() {}, async evaluate() {}, async pdf() { return PDF; } };
      },
      async close() {},
    };
  };
  try {
    let err = null;
    let results = [];
    try {
      results = await renderBatch([
        { html: '<!doctype html><html><body>one</body></html>', outputPath: join(started3, 'output', '11-globex-cv.pdf'), reportNum: '11', format: 'letter', workspaceRoot: started3 },
        { html: '<!doctype html><html><body>two</body></html>', outputPath: join(started3, 'output', '12-globex-cv.pdf'), reportNum: '12', format: 'letter', workspaceRoot: started3 },
      ], { launchBrowser: launchBrowserSwitching3 });
    } catch (error) {
      err = error;
    }
    if (err) {
      fail(`the batch failed when the root moved during the launch: ${err.message}`);
    } else if (results.some((r) => !r.ok)) {
      fail(`a batch entry failed: ${results.find((r) => !r.ok)?.error}`);
    } else if (!existsSync(startIndex3)) {
      fail('a workspace switch during the batch launch moved every manifest row');
    } else {
      const rows = readFileSync(startIndex3, 'utf-8').split('\n');
      const one = rows.find((l) => l.startsWith('11\t')) || '';
      const two = rows.find((l) => l.startsWith('12\t')) || '';
      if (/^11\toutput\/11-globex-cv\.pdf\t/.test(one) && /^12\toutput\/12-globex-cv\.pdf\t/.test(two)) {
        pass('a batch files every row in the workspace it launched in');
      } else {
        fail(`a batch row does not name the PDF relative to the launching workspace: ${one.slice(0, 120)} | ${two.slice(0, 120)}`);
      }
    }
    if (existsSync(switchedIndex3)) {
      fail('a batch row was filed in the workspace the data root moved to mid-launch');
    } else {
      pass('a batch writes nothing to the workspace the data root moved to');
    }
  } finally {
    if (previous3.root === undefined) delete process.env.CAREER_OPS_ROOT; else process.env.CAREER_OPS_ROOT = previous3.root;
    if (previous3.index === undefined) delete process.env.CAREER_OPS_PDF_INDEX; else process.env.CAREER_OPS_PDF_INDEX = previous3.index;
    rmSync(started3, { recursive: true, force: true });
    rmSync(switched3, { recursive: true, force: true });
  }
}
