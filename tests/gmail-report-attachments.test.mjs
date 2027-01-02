import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeRawMessage } from '../lib/gmail-mime.mjs';
import { createGmailReportPlugin } from '../lib/gmail-notify.mjs';
import { readPdfAttachments } from '../plugins.mjs';

const PDF_BYTES = Buffer.from('%PDF-1.4\nfixture resume\n%%EOF', 'utf8');

test('Gmail MIME encoder builds multipart PDF attachments without sending', () => {
  const raw = encodeRawMessage({
    from: 'sender@example.test',
    to: 'recipient@example.test',
    subject: 'Career-Ops Daily Job Search Report',
    body: 'Verified openings',
    attachments: [{ filename: 'Acme-qa-analyst-cv.pdf', contentType: 'application/pdf', contentBase64: PDF_BYTES.toString('base64') }],
  });
  const decoded = Buffer.from(raw, 'base64url').toString('utf8');
  assert.match(decoded, /Content-Type: multipart\/mixed; boundary=/);
  assert.match(decoded, /Content-Disposition: attachment; filename="Acme-qa-analyst-cv\.pdf"/);
  assert.match(decoded, /Content-Type: application\/pdf/);
  assert.ok(decoded.includes(PDF_BYTES.toString('base64')));
  assert.ok(decoded.includes(Buffer.from('Verified openings').toString('base64')));
});

test('Gmail MIME encoder leaves a no-attachment report as plain text', () => {
  const raw = encodeRawMessage({ from: 'sender@example.test', to: 'recipient@example.test', subject: 'Report', body: 'No matching jobs' });
  const decoded = Buffer.from(raw, 'base64url').toString('utf8');
  assert.match(decoded, /Content-Type: text\/plain; charset=UTF-8/);
  assert.doesNotMatch(decoded, /multipart\/mixed/);
});

test('Gmail MIME encoder rejects non-PDF, unsafe names, and malformed payloads', () => {
  const base = { filename: 'resume.pdf', contentType: 'application/pdf', contentBase64: PDF_BYTES.toString('base64') };
  for (const attachment of [
    { ...base, filename: '../resume.pdf' },
    { ...base, filename: 'resume.txt' },
    { ...base, contentType: 'text/plain' },
    { ...base, contentBase64: 'not base64' },
    { ...base, contentBase64: Buffer.from('not a pdf').toString('base64') },
  ]) assert.throws(() => encodeRawMessage({ from: 'a@example.test', to: 'b@example.test', subject: 'x', body: 'x', attachments: [attachment] }));
  assert.throws(() => encodeRawMessage({ from: 'a@example.test\r\nBcc: c@example.test', to: 'b@example.test', subject: 'x', body: 'x' }), /header is invalid/);
});

test('Gmail notify dry-run validates a PDF attachment without a network request', async () => {
  const plugin = createGmailReportPlugin({ allowedAddress: 'sender@example.test' });
  const requests = [];
  const result = await plugin.notify({
    message: 'Career-Ops Daily Job Search Report: fixture',
    attachments: [{ filename: 'role-cv.pdf', contentType: 'application/pdf', contentBase64: PDF_BYTES.toString('base64') }],
  }, {
    settings: { from: 'sender@example.test', to: 'sender@example.test' },
    env: {},
    dryRun: true,
    fetch: (...args) => { requests.push(args); throw new Error('network request attempted in dry-run'); },
  });

  assert.equal(result.sent, false);
  assert.equal(result.attachmentCount, 1);
  assert.ok(result.encodedBytes > 0);
  assert.deepEqual(requests, []);
});

test('Gmail notify dry-run rejects an invalid PDF attachment without a network request', async () => {
  const plugin = createGmailReportPlugin({ allowedAddress: 'sender@example.test' });
  const requests = [];
  await assert.rejects(plugin.notify({
    message: 'Career-Ops Daily Job Search Report: fixture',
    attachments: [{ filename: 'role-cv.pdf', contentType: 'application/pdf', contentBase64: Buffer.from('not a PDF', 'utf8').toString('base64') }],
  }, {
    settings: { from: 'sender@example.test', to: 'sender@example.test' },
    env: {},
    dryRun: true,
    fetch: (...args) => { requests.push(args); throw new Error('network request attempted in dry-run'); },
  }), /PDF/);
  assert.deepEqual(requests, []);
});

test('CLI attachment loader accepts only signed PDFs inside the data root', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-mail-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'output'));
  writeFileSync(join(root, 'output', 'resume.pdf'), PDF_BYTES);
  writeFileSync(join(root, 'output', 'not-pdf.pdf'), 'plain text');
  const outside = join(tmpdir(), `career-ops-outside-${process.pid}.pdf`);
  writeFileSync(outside, PDF_BYTES);
  t.after(() => rmSync(outside, { force: true }));
  const loaded = readPdfAttachments(['output/resume.pdf'], root);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].filename, 'resume.pdf');
  assert.equal(Buffer.from(loaded[0].contentBase64, 'base64').toString(), PDF_BYTES.toString());
  assert.throws(() => readPdfAttachments(['output/not-pdf.pdf'], root), /PDF signature/);
  assert.throws(() => readPdfAttachments(['missing.pdf'], root));
  assert.throws(() => readPdfAttachments([outside], root), /inside the Career-Ops data root/);
});
