// tests/helpers/pdf-fixtures.mjs — small PDFs built byte by byte, for the
// lib/pdf-verify.mjs suites.
//
// Built here rather than committed or rendered: no binary in the repo, no
// Chromium needed, and the same bytes on every machine. The text is fictional.
//
// The "valid" document draws its text with a Type 3 font: its glyphs are
// defined inside the file, so it is embedded by construction, and a ToUnicode
// map makes the text extractable. No font program has to be shipped.

import { createCipheriv, createHash } from 'node:crypto';

export const FIXTURE_TEXT = 'Jordan Example - Fictional Platform Engineer - Built internal tools for an imaginary company';

// The fixed 32-byte padding string of ISO 32000-1, 7.6.3.3, Algorithm 2.
const PAD_STRING = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex');

function rc4(key, data) {
  // RC4 is absent from OpenSSL 3's default provider, so it is spelled out.
  try {
    const cipher = createCipheriv('rc4', key, null);
    return Buffer.concat([cipher.update(data), cipher.final()]);
  } catch {
    const s = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 0, j = 0; i < 256; i++) {
      j = (j + s[i] + key[i % key.length]) & 255;
      [s[i], s[j]] = [s[j], s[i]];
    }
    const out = Buffer.alloc(data.length);
    for (let n = 0, i = 0, j = 0; n < data.length; n++) {
      i = (i + 1) & 255;
      j = (j + s[i]) & 255;
      [s[i], s[j]] = [s[j], s[i]];
      out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
    }
    return out;
  }
}

// MD5 is required here: revision 2 of the standard security handler
// derives its RC4 key with it, and pdfinfo has to recognise the result as
// encrypted. Nothing secret goes in; this only builds a test fixture.
const md5 = (...parts) => createHash('md5').update(Buffer.concat(parts)).digest();

/**
 * Standard security handler, revision 2 (40-bit RC4), empty user password:
 * any reader opens it, and pdfinfo reports it as encrypted.
 */
function standardEncryption(fileId) {
  const ownerKey = md5(Buffer.from('fixture-owner'), PAD_STRING).subarray(0, 5);
  const O = rc4(ownerKey, PAD_STRING);
  const P = -4;
  const p = Buffer.alloc(4);
  p.writeInt32LE(P);
  const key = md5(PAD_STRING, O, p, fileId).subarray(0, 5);
  const U = rc4(key, PAD_STRING);
  return {
    dict: `<< /Filter /Standard /V 1 /R 2 /O <${O.toString('hex')}> /U <${U.toString('hex')}> /P ${P} >>`,
    encryptStream(objNum, data) {
      const id = Buffer.from([objNum & 255, (objNum >> 8) & 255, (objNum >> 16) & 255, 0, 0]);
      return rc4(md5(key, id).subarray(0, 10), data);
    },
  };
}

/**
 * Assemble numbered objects into a PDF with a correct xref table.
 * Each object is `{dict}` or `{dict, stream}`; `/Length` is filled in.
 */
function assemble(objects, { encrypt = false } = {}) {
  const fileId = md5(Buffer.from('career-ops-pdf-fixture'));
  const enc = encrypt ? standardEncryption(fileId) : null;
  const all = enc ? [...objects, { dict: enc.dict, plain: true }] : objects;
  const chunks = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  const offsets = [];
  let length = chunks[0].length;
  all.forEach((obj, i) => {
    const num = i + 1;
    let body;
    if (obj.stream !== undefined) {
      let data = Buffer.from(obj.stream, 'latin1');
      if (enc && !obj.plain) data = enc.encryptStream(num, data);
      const dict = obj.dict.replace(/>>\s*$/, `/Length ${data.length} >>`);
      body = Buffer.concat([Buffer.from(`${num} 0 obj\n${dict}\nstream\n`, 'latin1'), data, Buffer.from('\nendstream\nendobj\n')]);
    } else {
      body = Buffer.from(`${num} 0 obj\n${obj.dict}\nendobj\n`, 'latin1');
    }
    offsets.push(length);
    chunks.push(body);
    length += body.length;
  });
  const size = all.length + 1;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const off of offsets) xref += `${String(off).padStart(10, '0')} 00000 n \n`;
  const id = `<${fileId.toString('hex')}>`;
  const trailer = `trailer\n<< /Size ${size} /Root 1 0 R /ID [${id} ${id}]${enc ? ` /Encrypt ${all.length} 0 R` : ''} >>\nstartxref\n${length}\n%%EOF\n`;
  chunks.push(Buffer.from(xref + trailer, 'latin1'));
  return Buffer.concat(chunks);
}

function escapePdfString(text) {
  return text.replace(/[\\()]/g, (c) => `\\${c}`);
}

function textPage(fontRef, text) {
  return `BT /F1 11 Tf 72 720 Td (${escapePdfString(text)}) Tj ET`;
}

function catalogAndPage(content, fontObjects) {
  // 1 catalog, 2 pages, 3 page, 4 content, 5.. fonts
  return [
    { dict: '<< /Type /Catalog /Pages 2 0 R >>' },
    { dict: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
    { dict: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << ${fontObjects.length ? '/Font << /F1 5 0 R >>' : ''} >> >>` },
    { dict: '<< >>', stream: content },
    ...fontObjects,
  ];
}

function type3Font() {
  const names = [];
  for (let c = 32; c <= 126; c++) names.push(`/g${c}`);
  const procs = names.map((n) => `${n} 7 0 R`).join(' ');
  return [
    // 5 font, 6 ToUnicode, 7 shared glyph procedure
    { dict: `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 600 700] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << ${procs} >> /Encoding << /Type /Encoding /Differences [32 ${names.join(' ')}] >> /FirstChar 32 /LastChar 126 /Widths [${Array(95).fill(600).join(' ')}] /ToUnicode 6 0 R /Resources << >> >>` },
    {
      dict: '<< >>',
      stream: '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Fixture-UCS def\n/CMapType 2 def\n'
        + '1 begincodespacerange\n<00> <FF>\nendcodespacerange\n1 beginbfrange\n<20> <7E> <0020>\nendbfrange\n'
        + 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n',
    },
    { dict: '<< >>', stream: '600 0 0 0 500 700 d1\n50 0 400 600 re f\n' },
  ];
}

/** One page, embedded Type 3 font with a Unicode map, selectable fictional text. */
export function validPdf(text = FIXTURE_TEXT) {
  return assemble(catalogAndPage(textPage('F1', text), type3Font()));
}

/** The same document under the standard security handler (empty user password). */
export function encryptedPdf(text = FIXTURE_TEXT) {
  return assemble(catalogAndPage(textPage('F1', text), type3Font()), { encrypt: true });
}

/** Text drawn with Helvetica referenced by name only: extractable, not embedded. */
export function missingFontPdf(text = FIXTURE_TEXT) {
  return assemble(catalogAndPage(textPage('F1', text), [
    { dict: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>' },
  ]));
}

/** Shapes only: what an image-only CV looks like to a parser. */
export function textlessPdf() {
  return assemble(catalogAndPage('0.2 g 72 700 300 24 re f 72 660 460 10 re f', []));
}

/** A valid file cut off partway: the tail, the xref and the trailer are gone. */
export function truncatedPdf() {
  const full = validPdf();
  return full.subarray(0, Math.floor(full.length * 0.4));
}

/** Bytes that are not a PDF at all. */
export function notAPdf() {
  return Buffer.from('<!doctype html><html><body>Not a PDF</body></html>\n');
}
