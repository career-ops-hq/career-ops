// A PDF saved with archive-posting.mjs --report=N must work as the report's JD
// archive: capture, point at it, save. No browser and no network request.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(tmpdir(), 'career-ops-capture-receipt-'));
const previousRoot = process.env.CAREER_OPS_ROOT;
process.env.CAREER_OPS_ROOT = root;
const { archiveUrl } = await import('../archive-posting.mjs?archive-posting-receipt');
const { validateEvaluationArchive } = await import('../lib/evaluation-archive.mjs');
const { persistEvaluationArtifacts } = await import('../persist-evaluation-report.mjs');
after(() => {
  if (previousRoot === undefined) delete process.env.CAREER_OPS_ROOT; else process.env.CAREER_OPS_ROOT = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
});

const pdf = fs.readFileSync(new URL('./fixtures/saved-posting.pdf', import.meta.url));
const text = 'Platform Engineer at Example. Build reliable services, support production operations, and improve platform observability. Work with engineering teams on software delivery and incident response. ';
const browser = ({ status = 200, settled, body = text.repeat(2), bytes = pdf } = {}) => ({ async newContext() {
  let url;
  return { async route() {}, async close() {}, async newPage() {
    return { async goto(value) { url = value; return { status: () => status }; }, url() { return settled ?? url; },
      async waitForTimeout() {}, async title() { return 'Platform Engineer | Example'; }, async $eval() { return 'Platform Engineer'; },
      async evaluate() { return body; }, async emulateMedia() {}, async pdf() { return bytes; } };
  } };
} });
const URL_A = 'https://careers.example.org/jobs/2468';
const capture = (report, page, url = URL_A) => archiveUrl(browser(page), url, { company: 'example', role: 'Platform Engineer', report });
const receiptOf = name => path.join(root, 'jds', `.${name}.receipt.json`);
const payload = (num, name, overrides = {}) => ({
  markdown: `# Evaluation: Example — Platform Engineer\n\n## Job Description (archived verbatim)\nSee jds/${name} for the full archive (archive-posting.mjs --report=${num}).\n`,
  num, today: '2026-12-14', company: 'Example', role: 'Platform Engineer', score: '4.1/5', notes: '', via: null, url: URL_A,
  reportFile: `${num}-example-2026-12-14.md`, ...overrides });

test('a capture made with --report can be the archive of that report', async () => {
  const { filename } = await capture(61);
  assert.match(filename, /^061-\d{4}-\d{2}-\d{2}_example_platform-engineer_/);
  const receipt = JSON.parse(fs.readFileSync(receiptOf(filename), 'utf8'));
  assert.equal(receipt.sourceUrl, URL_A);
  assert.equal(receipt.evaluationAllowed, false);
  const saved = await persistEvaluationArtifacts(root, payload('061', filename), { captureFn: async () => { throw new Error('must use the saved PDF'); } });
  assert.equal(saved.ok, true, saved.error);
  assert.match(fs.readFileSync(path.join(root, 'reports', '061-example-2026-12-14.md'), 'utf8'), /See jds\/061-/);
});

test('the receipt only vouches for its own report, company, posting and bytes', async () => {
  const { filename } = await capture(62);
  assert.equal(validateEvaluationArchive(root, payload('062', filename)).ok, true);
  assert.equal(validateEvaluationArchive(root, payload('063', filename)).ok, false);
  assert.equal(validateEvaluationArchive(root, payload('062', filename, { reportFile: '062-other-2026-12-14.md' })).ok, false);
  assert.equal(validateEvaluationArchive(root, payload('062', filename, { url: 'https://careers.example.org/jobs/9999' })).ok, false);
  fs.appendFileSync(path.join(root, 'jds', filename), '\n%%EOF\n');
  assert.equal(validateEvaluationArchive(root, payload('062', filename)).ok, false);
});

test('a page that is not that full posting keeps its PDF and gets no receipt', async () => {
  for (const [num, page, url] of [
    [71, { status: 410 }],
    [72, { settled: 'https://careers.example.org/jobs/1357' }],
    [73, { body: text }],
    [74, {}, 'https://careers.example.org/jobs'],
    [75, { bytes: Buffer.concat([pdf.subarray(0, -6), Buffer.alloc(10 * 1024 * 1024, 32), Buffer.from('%%EOF\n')]) }],
  ]) {
    const { filename } = await capture(num, page, url);
    assert.ok(fs.existsSync(path.join(root, 'jds', filename)), `PDF ${num} kept`);
    assert.equal(fs.existsSync(receiptOf(filename)), false, `no receipt for ${num}`);
  }
});

test('a capture without --report writes no receipt', async () => {
  const { filename } = await capture(undefined);
  assert.equal(fs.existsSync(receiptOf(filename)), false);
});
