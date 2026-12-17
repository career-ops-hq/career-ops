import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../lib/browser-launch.mjs';
import { toolRequired } from './required-tools.mjs';

const canLaunch = await chromium.launch(browserLaunchOptions()).then(async browser => { await browser.close(); return true; }, () => false);

test('a posting hidden by print CSS retains its title, employer, and description in the PDF', { skip: !toolRequired('browser') && !canLaunch && 'Chromium is not installed' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'posting-pdf-screen-'));
  process.env.CAREER_OPS_ROOT = root;
  const { archiveUrl, postingPdfText } = await import('../archive-posting.mjs');
  const browser = await chromium.launch(browserLaunchOptions());
  const text = 'Backend Engineer at Acme. Build reliable payment services with the platform team. Requirements include software delivery, production operations, observability, and incident response.';
  const url = 'https://boards.greenhouse.io/acme/jobs/screen-fixture';
  try {
    const adapter = {
      async newContext() {
        const context = await browser.newContext();
        const page = await context.newPage();
        return {
          async route() {},
          close: () => context.close(),
          async newPage() {
            return {
              async goto() { await page.setContent(`<title>Backend Engineer | Acme</title><style>@media print { body { display:none } }</style><h1>Backend Engineer</h1><main>${text}</main>`); return { status: () => 200 }; },
              url: () => url,
              title: () => page.title(),
              $eval: (...args) => page.$eval(...args),
              async waitForTimeout() {},
              evaluate: (...args) => page.evaluate(...args),
              emulateMedia: (...args) => page.emulateMedia(...args),
              pdf: (...args) => page.pdf(...args),
            };
          },
        };
      },
    };
    const result = await archiveUrl(adapter, url, { company: 'Acme', role: 'Backend Engineer' });
    const extracted = await postingPdfText(readFileSync(join(root, 'jds', result.filename)), { expectedText: text, title: 'Backend Engineer', company: 'Acme' });
    assert.match(extracted, /Backend Engineer/);
    assert.match(extracted, /Acme/);
    assert.match(extracted, /observability/);
  } finally {
    await browser.close();
    rmSync(root, { recursive: true });
  }
});
