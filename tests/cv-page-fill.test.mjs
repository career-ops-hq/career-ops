// generate-pdf.mjs measures how much of a one-page CV's page is used, and
// warns below MIN_PAGE_FILL. The measurement is checked against the PDF
// Chromium paints from the same page: content measured just under 100% must
// print on one page, and content measured over it must not.

import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, toolUnavailable, ROOT } from './helpers.mjs';

console.log('\ngenerate-pdf.mjs — page fill of a one-page CV');

const { measurePageFill, pageFillWarning, MIN_PAGE_FILL } = await import(pathToFileURL(join(ROOT, 'generate-pdf.mjs')).href);

// Pure parts first: they need no browser.
const expectWarning = [
  [0.62, { pageCount: 1, kind: 'cv' }, true],
  [MIN_PAGE_FILL, { pageCount: 1, kind: 'cv' }, false],
  [0.62, { pageCount: 2, kind: 'cv' }, false],
  [0.62, { pageCount: 1, kind: 'cover' }, false],
  [null, { pageCount: 1, kind: 'cv' }, false],
];
const wrongWarnings = expectWarning.filter(([fill, ctx, want]) => Boolean(pageFillWarning(fill, ctx)) !== want);
if (wrongWarnings.length === 0) pass('pageFillWarning() warns only for an underfilled one-page CV');
else fail(`pageFillWarning() disagrees for ${JSON.stringify(wrongWarnings)}`);
if (/62% of the page/.test(pageFillWarning(0.62, { pageCount: 1 }))) pass('the warning states the measured share');
else fail(`warning text: ${pageFillWarning(0.62, { pageCount: 1 })}`);
if (await measurePageFill({ evaluate: async () => 0 }, 'a4') === null) pass('a page without the needed methods gives null, not an error');
else fail('measurePageFill() on a bare test double did not return null');

// The page as generate-pdf.mjs paints it: the @page rule injectPrintPageCss()
// adds, a margin from --page-margin, preferCSSPageSize.
function html(blockPx, extra = '') {
  return `<!doctype html><html><head><style>
    :root { --page-margin: 0.5in; }
    @page { size: A4; margin: var(--page-margin); }
    body { margin: 0; font: 12px/1.4 sans-serif; }
    .filler { height: ${blockPx}px; }
  </style></head><body><p>Jane Doe</p><div class="filler"></div><p>Last line</p>${extra}</body></html>`;
}
// A4 minus two 0.5in margins, in CSS px.
const USABLE = (297 / 25.4) * 96 - 96;

let browser;
try {
  const { chromium } = await import('playwright');
  try {
    browser = await chromium.launch({ headless: true });
  } catch (e) {
    toolUnavailable('browser', `page-fill test skipped: Chromium cannot launch (${e.message.split('\n')[0]})`);
  }
  if (browser) {
    const measure = async (blockPx, extra) => {
      const page = await browser.newPage();
      try {
        await page.setContent(html(blockPx, extra));
        const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true, margin: { top: '0', right: '0', bottom: '0', left: '0' } });
        const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g) || []).length;
        return { fill: await measurePageFill(page, 'a4'), pages };
      } finally {
        await page.close();
      }
    };

    const short = await measure(0);
    if (short.pages === 1 && short.fill > 0 && short.fill < 0.1) pass(`two lines measure as a nearly empty page (${short.fill})`);
    else fail(`two lines: ${JSON.stringify(short)}`);

    const hidden = await measure(0, '<p style="position:absolute;top:900px;visibility:hidden">hidden</p><div style="visibility:hidden"><p style="position:absolute;top:500px;visibility:visible">shown</p></div>');
    if (hidden.fill > 0.4 && hidden.fill < 0.6) pass(`hidden text does not count, a visible child of a hidden parent does (${hidden.fill})`);
    else fail(`hidden text: ${JSON.stringify(hidden)}`);

    // display:contents elements have no box, so checkVisibility() is false for
    // them; their text still prints. A hidden one, or one inside an element
    // with opacity 0, does not count.
    const contents = await measure(0, '<div style="position:absolute;top:500px"><span style="display:contents">contents</span></div>'
      + '<div style="position:absolute;top:900px"><span style="display:contents;visibility:hidden">hidden</span></div>'
      + '<div style="position:absolute;top:950px;opacity:0"><span style="display:contents"><span style="display:contents">faded</span></span></div>');
    if (contents.fill > 0.4 && contents.fill < 0.6) pass(`text inside display:contents counts, unless hidden or faded out (${contents.fill})`);
    else fail(`display:contents text: ${JSON.stringify(contents)}`);

    const half = await measure(Math.round(USABLE * 0.5));
    if (half.pages === 1 && half.fill > 0.5 && half.fill < 0.6) pass(`a half-page block plus two lines measures just over half (${half.fill})`);
    else fail(`half page: ${JSON.stringify(half)}`);

    // The measurement agrees with the printed page: just under the bottom fits
    // on one page, just over it does not.
    const lineAllowance = 100; // two lines with their paragraph margins
    const nearlyFull = await measure(Math.round(USABLE - lineAllowance));
    if (nearlyFull.pages === 1 && nearlyFull.fill > 0.9 && nearlyFull.fill <= 1) pass(`a nearly full page measures between 90% and 100% and prints on one page (${nearlyFull.fill})`);
    else fail(`nearly full page: ${JSON.stringify(nearlyFull)}`);
    const over = await measure(Math.round(USABLE));
    if (over.pages === 2) pass('content measured past the bottom prints on two pages');
    else fail(`overfull page printed on ${over.pages} page(s)`);
  }
} catch (e) {
  fail(`page-fill test crashed: ${e.message}`);
} finally {
  if (browser) await browser.close();
}
