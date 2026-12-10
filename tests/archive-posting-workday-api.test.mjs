// archiveUrl() reads a Workday posting from its CXS API (the scanner's curl
// path) instead of navigating: Cloudflare answers the headless browser with a
// 429 "Security Check", so the title check failed on every Workday posting.
//
// Run:  node --test tests/archive-posting-workday-api.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'career-ops-archive-wd-'));
process.env.CAREER_OPS_ROOT = tmp;

const { archiveUrl } = await import('../archive-posting.mjs');

const WORKDAY_URL = 'https://nshs.wd1.myworkdayjobs.com/en-US/nshs-careers/job/Manhasset-NY/Clinical-Research-Coordinator_R-12345';
const TITLE = 'Clinical Research Coordinator';
const TEXT = 'Location: Manhasset, NY\n\nThe Clinical Research Coordinator supports trial operations, regulatory submissions, participant visits, and data entry for the research institute. Requirements include a bachelor degree and two years of clinical research experience.';

function fixturePdf(text) {
  const escaped = text.replace(/[^\x20-\x7e]/g, ' ').replace(/[\\()]/g, '\\$&');
  const lines = escaped.match(/.{1,80}(?:\s|$)|\S{1,80}/g) ?? [''];
  const stream = `BT /F1 10 Tf 12 TL 30 750 Td ${lines.map((line, i) => `${i ? 'T* ' : ''}(${line.trim()}) Tj`).join('\n')} ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, value] of objects.entries()) { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${value}\nendobj\n`; }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

// Navigation behaves like Cloudflare's challenge; setContent() renders what it
// was given, so only an API-fed archive can pass.
function makeBrowser() {
  const state = { navigated: false, html: '' };
  const page = {
    async goto() { state.navigated = true; return { status: () => 429 }; },
    url() { return WORKDAY_URL; },
    async waitForTimeout() {},
    async title() { return state.navigated ? 'Just a moment...' : 'rendered'; },
    async $eval() { return ''; },
    async setContent(html) { state.html = html; },
    async evaluate() { return state.navigated ? 'Performing security verification' : state.html.replace(/<[^>]+>/g, ' '); },
    async emulateMedia() {},
    async pdf() { return fixturePdf(`${TITLE} ${TEXT}`); },
  };
  const context = { async newPage() { return page; }, async close() {}, async route() {} };
  return { browser: { async newContext() { return context; } }, state };
}

test('a Workday posting is archived from the API without navigating', async () => {
  const { browser, state } = makeBrowser();
  const result = await archiveUrl(browser, WORKDAY_URL, {
    role: TITLE,
    fetchJd: async () => ({ url: WORKDAY_URL, title: TITLE, text: TEXT, ats: 'workday' }),
  });
  assert.equal(state.navigated, false, 'Workday must not be navigated by Playwright');
  assert.match(result.filename, /\.pdf$/);
  assert.ok(readdirSync(join(tmp, 'jds')).includes(result.filename));
});

test('a Workday posting with a different title is still refused', async () => {
  const { browser } = makeBrowser();
  await assert.rejects(() => archiveUrl(browser, WORKDAY_URL, {
    role: 'Data Scientist',
    fetchJd: async () => ({ url: WORKDAY_URL, title: TITLE, text: TEXT, ats: 'workday' }),
  }), /expected job title/i);
});

test('an inconclusive Workday API read falls back to the browser path', async () => {
  const { browser, state } = makeBrowser();
  await assert.rejects(() => archiveUrl(browser, WORKDAY_URL, { role: TITLE, fetchJd: async () => null }), /expected job title/i);
  assert.equal(state.navigated, true);
});

test('a Workday posting is read with a cap above the extractor default', async () => {
  const { browser } = makeBrowser();
  let cap;
  await archiveUrl(browser, WORKDAY_URL, {
    role: TITLE,
    fetchJd: async (_url, textCap) => { cap = textCap; return { url: WORKDAY_URL, title: TITLE, text: TEXT, ats: 'workday' }; },
  });
  assert.ok(cap > 12_000, `cap=${cap}`);
});

// A posting often closes after the user applies, which is when its archive is
// needed: the API's closure (closedPosting()) still archives the JD Workday
// serves, with the closure stated, instead of navigating into Cloudflare.
test('a closed Workday posting is archived from the JD the API still serves', async () => {
  const { normalizeWorkdayJob } = await import('../browser-extract.mjs');
  const closed = normalizeWorkdayJob({ jobPostingInfo: { title: TITLE, jobDescription: `<p>${TEXT}</p>`, canApply: false } }, WORKDAY_URL);
  assert.equal(closed.closed, true);
  const { browser, state } = makeBrowser();
  const result = await archiveUrl(browser, WORKDAY_URL, { role: TITLE, fetchJd: async () => ({ ...closed, ats: 'workday' }) });
  assert.equal(state.navigated, false, 'a closed Workday posting must not be navigated by Playwright');
  assert.match(state.html, /Posting closed \(Workday canApply: false\)/);
  assert.match(state.html, /Clinical Research Coordinator supports trial operations/);
  assert.match(result.filename, /\.pdf$/);
});
