import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'posting-pdf-text-'));
process.env.CAREER_OPS_ROOT = root;
const { postingPdfText } = await import('../archive-posting.mjs');
test.after(() => rmSync(root, { recursive: true }));

// One page per entry, one text line per array item, so no browser is needed.
function pdfOf(pages) {
  const objs = [];
  const kids = pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  pages.forEach((lines, i) => {
    const content = `BT /F1 10 Tf 12 780 Td 11 TL ${lines.map(l => `(${l}) Tj T*`).join(' ')} ET`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`);
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

// Distinct letters-only words (the check reads \p{L}{5,}).
const letters = 'abcdefghij';
const word = (prefix, i) => `${prefix}${letters[i % 10]}${letters[Math.floor(i / 10) % 10]}${letters[Math.floor(i / 100) % 10]}`;
const wordsOf = (prefix, n) => Array.from({ length: n }, (_, i) => word(prefix, i));
const lines = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size).join(' '));

test('a short interruption page after a complete posting is refused', async () => {
  const body = lines(wordsOf('description', 60), 6);
  const bytes = pdfOf([body, ['Please verify you are human. Ray ID: 8f2a']]);
  await assert.rejects(postingPdfText(bytes, { expectedText: body.join(' ') }), /refusing to archive: PDF/);
});

test('description words past the first 150 count toward retention', async () => {
  const head = wordsOf('navigation', 150);
  const tail = wordsOf('responsibility', 600);
  const bytes = pdfOf([lines(head, 8)]);
  await assert.rejects(postingPdfText(bytes, { expectedText: [...head, ...tail].join(' ') }), /lost the rendered posting description/);
});

test('a PDF that lost the expected role is refused', async () => {
  const body = lines(wordsOf('description', 60), 6);
  const bytes = pdfOf([body]);
  await assert.rejects(postingPdfText(bytes, { expectedText: `Backend Engineer ${body.join(' ')}`, title: 'Careers', expectedRole: 'Backend Engineer' }), /expected job title/);
});

test('a PDF that keeps the expected role passes', async () => {
  const body = ['Backend Engineer', ...lines(wordsOf('description', 60), 6)];
  const bytes = pdfOf([body]);
  const text = await postingPdfText(bytes, { expectedText: body.join(' '), title: 'Backend Engineer', expectedRole: 'Backend Engineer' });
  assert.match(text, /Backend Engineer/);
});
