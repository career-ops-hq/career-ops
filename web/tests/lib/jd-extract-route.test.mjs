// POST /api/jd/extract (#7854): the text of an uploaded job description, for
// the Paste text box. The real handler runs under the @/ loader. The extractor
// is the real one too, behind a pass-through stub that a test can make throw,
// to show the route stays closed even then, or point at a PDF reader child
// that cannot load pdf.js, to show what an install without it answers.
//
// Run (from web/):  node --test tests/lib/jd-extract-route.test.mjs

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../helpers/web-ts-alias-loader.mjs";
import { docxFixture as docx } from "../helpers/docx-fixture.mjs";

const real = new URL("../../src/lib/jd-extract.mjs", import.meta.url).href;
const extractStub = `
import * as real from ${JSON.stringify(real)};
export * from ${JSON.stringify(real)};
export async function extractJdFile(bytes, name, options) {
  if (globalThis.__jdExtractThrows) throw new Error("reader fault: /secret/path");
  if (globalThis.__jdPdfScript) return real.extractJdFile(bytes, name, { pdf: { script: globalThis.__jdPdfScript } });
  return real.extractJdFile(bytes, name, options);
}`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/jd-extract.mjs") return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(extractStub)}), shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);

// The PDF reader script is found from the checkout, which the server takes to
// be the parent of its working directory (web/). test-all runs these suites
// from the checkout itself, so name it here.
process.env.CAREER_OPS_CODE_ROOT ||= fileURLToPath(new URL("../../..", import.meta.url));

// A data root the route must never write to.
const root = mkdtempSync(join(tmpdir(), "co-jd-extract-route-"));
process.env.CAREER_OPS_ROOT = root;
after(() => rmSync(root, { recursive: true, force: true }));
const { POST } = await import("../../src/app/api/jd/extract/route.ts");

let skipPdf = false;
try {
  import.meta.resolve("pdfjs-dist/legacy/build/pdf.mjs");
} catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND" || existsSync(new URL("../../node_modules", import.meta.url))) throw error;
  skipPdf = "web dependencies are not installed (PDF extraction runs in web CI)";
}

const POSTING = `Senior Platform Engineer at Fixture Labs\n\n${"Own the fictional deploy pipeline and its build cache. ".repeat(8)}`.trim();

function onePagePdf(lines) {
  const stream = "BT /F1 10 Tf 40 760 Td " + lines.map((l, i) => `${i ? "0 -14 Td " : ""}(${l}) Tj`).join("\n") + " ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const at = Buffer.byteLength(out);
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

/**
 * POST the files as a browser would, as encoded multipart bytes. A Request
 * built straight from a FormData has a body that Node's fetch generates, and
 * cancelling that body (the route does, past its cap) leaves a rejection inside
 * undici. A server's request body is a plain byte stream, as here.
 * @param {Array<[string, Buffer|string]>} files
 */
async function upload(files) {
  const form = new FormData();
  for (const [name, bytes] of files) form.append("file", new File([bytes], name));
  const encoded = new Response(form);
  const headers = { "content-type": encoded.headers.get("content-type") };
  const res = await POST(new Request("http://127.0.0.1/api/jd/extract", { method: "POST", headers, body: await encoded.arrayBuffer() }));
  return { status: res.status, body: await res.json() };
}

test("a .docx, a .txt and a .md answer with their text", async () => {
  for (const [name, bytes] of [["posting.docx", docx(POSTING)], ["posting.txt", POSTING], ["posting.md", `﻿${POSTING.replace(/\n/g, "\r\n")}`]]) {
    const { status, body } = await upload([[name, bytes]]);
    assert.equal(status, 200, `${name}: ${JSON.stringify(body)}`);
    assert.deepEqual(body, { ok: true, text: POSTING }, name);
  }
});

test("a .pdf answers with its text", { skip: skipPdf }, async () => {
  const { status, body } = await upload([["posting.pdf", onePagePdf(["Senior Platform Engineer", "Fixture Labs"])]]);
  assert.equal(status, 200, JSON.stringify(body));
  assert.match(body.text, /Senior Platform Engineer\s+Fixture Labs/);
});

// The words an install without pdf.js answers with, for any .pdf.
const NO_PDFJS = "PDF reading isn't available in this install (the web app's dependencies are missing; run npm install in web/). Paste the posting text instead.";
const UNREADABLE_PDF = "That PDF could not be read. Paste the posting text instead.";

test("a malformed PDF is refused as unreadable, with nothing else said", { skip: skipPdf }, async () => {
  const good = onePagePdf(["Senior Platform Engineer"]);
  for (const [name, bytes] of [["notpdf.pdf", "just text"], ["truncated.pdf", good.subarray(0, 120)], ["header-only.pdf", "%PDF-1.7\n%%EOF"]]) {
    const { status, body } = await upload([[name, bytes]]);
    assert.equal(status, 400, name);
    assert.deepEqual(body, { error: UNREADABLE_PDF }, name);
  }
});

test("without pdf.js, a PDF gets the install message, through the real reader child", async (t) => {
  // A child that resolves pdf.js as an install without web/node_modules does:
  // not at all. Everything else (the script, readPdf, the parent's check of the
  // answer, the route) is the real code, so this runs the same everywhere.
  const dir = mkdtempSync(join(tmpdir(), "co-jd-no-pdfjs-"));
  const script = join(dir, "no-pdfjs.mjs");
  const reader = new URL("../../scripts/jd-pdf-text.mjs", import.meta.url).href;
  const refuse = `export async function resolve(specifier, context, next) {
    if (specifier.startsWith("pdfjs-dist")) throw Object.assign(new Error("Cannot find package 'pdfjs-dist'"), { code: "ERR_MODULE_NOT_FOUND" });
    return next(specifier, context);
  }`;
  writeFileSync(script, `import { register } from "node:module";\nregister(${JSON.stringify(`data:text/javascript,${encodeURIComponent(refuse)}`)});\nawait import(${JSON.stringify(reader)});\n`);
  globalThis.__jdPdfScript = script;
  t.after(() => {
    delete globalThis.__jdPdfScript;
    rmSync(dir, { recursive: true, force: true });
  });
  for (const [name, bytes] of [["posting.pdf", onePagePdf(["Senior Platform Engineer"])], ["notpdf.pdf", "just text"]]) {
    const { status, body } = await upload([[name, bytes]]);
    assert.equal(status, 400, name);
    assert.deepEqual(body, { error: NO_PDFJS }, name);
  }
  // Text formats never need pdf.js.
  assert.equal((await upload([["posting.txt", POSTING]])).status, 200);
});

test("this install without web dependencies answers the same install message", { skip: !skipPdf && "pdf.js is installed here" }, async () => {
  const { status, body } = await upload([["notpdf.pdf", "just text"]]);
  assert.equal(status, 400);
  assert.deepEqual(body, { error: NO_PDFJS });
});

test("a PDF's scripts and launch actions are never run: its text is read and nothing is written", { skip: skipPdf }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "co-jd-pdf-actions-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = join(dir, "ran");
  const js = `require("fs").writeFileSync(${JSON.stringify(marker)}, "x"); app.alert("x");`.replace(/[()\\]/g, "\\$&");
  const pdf = onePagePdf(["Senior Platform Engineer"]).toString("latin1")
    .replace("<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (${js}) >> /AA << /WC << /S /Launch /F (${marker.replace(/[()\\]/g, "\\$&")}) >> >> >>`);
  // The xref offsets are now stale; pdf.js rebuilds them, as it does for any damaged table.
  const { status, body } = await upload([["actions.pdf", Buffer.from(pdf, "latin1")]]);
  assert.equal(status, 200, JSON.stringify(body));
  assert.match(body.text, /Senior Platform Engineer/);
  assert.equal(existsSync(marker), false, "no document action ran");
  assert.deepEqual(readdirSync(dir), []);
});

test("refusals are 400s that say how to go on", async () => {
  for (const [files, message] of [
    [[["old.doc", "x"]], /Save it as \.docx or PDF/],
    [[["tool.exe", "MZ"]], /Choose a PDF/],
    [[["empty.txt", ""]], /empty/],
    [[["broken.docx", docx(POSTING, { crc: 5 })]], /damaged/],
    [[["binary.txt", Buffer.from([0x41, 0x00, 0x42])]], /binary/],
    [[["latin1.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9])]], /isn't UTF-8/],
    [[], /Choose one file/],
    [[["a.txt", POSTING], ["b.txt", POSTING]], /Choose one file/],
  ]) {
    const { status, body } = await upload(files);
    assert.equal(status, 400, JSON.stringify(body));
    assert.match(body.error, message);
  }
});

test("a file over 10 MB is a 413, by its declared length and by what actually arrives", async () => {
  const big = await upload([["huge.txt", Buffer.alloc(10 * 1024 * 1024 + 1, 0x61)]]);
  assert.equal(big.status, 413);
  assert.match(big.body.error, /larger than 10 MB/);

  const declared = await POST(new Request("http://127.0.0.1/api/jd/extract", {
    method: "POST",
    headers: { "content-type": "multipart/form-data; boundary=x", "content-length": String(50 * 1024 * 1024) },
    body: "--x--",
  }));
  assert.equal(declared.status, 413);

  // No length header: the body is counted as it streams and dropped past the cap.
  let pulled = 0;
  let cancelled = false;
  const chunk = new Uint8Array(1024 * 1024).fill(0x61);
  const stream = new ReadableStream({
    pull(controller) {
      // The route cancels the body past its cap; a pull still in flight then stops.
      if (cancelled) return;
      pulled += chunk.length;
      if (pulled > 64 * 1024 * 1024) return controller.close();
      controller.enqueue(chunk);
    },
    cancel() {
      cancelled = true;
    },
  });
  const streamed = await POST(new Request("http://127.0.0.1/api/jd/extract", {
    method: "POST",
    headers: { "content-type": "multipart/form-data; boundary=x" },
    body: stream,
    duplex: "half",
  }));
  assert.equal(streamed.status, 413);
  assert.equal(cancelled, true, "the route stopped reading the body");
  assert.ok(pulled < 16 * 1024 * 1024, `stopped reading near the cap (${pulled} bytes pulled)`);
});

test("a file at the 10 MB limit is read, in a body Next's proxy passes on whole", async () => {
  const form = new FormData();
  form.append("file", new File([Buffer.alloc(10_000_000, 0x61)], "big.txt"));
  const body = await new Response(form).arrayBuffer();
  assert.ok(body.byteLength <= 10 * 1024 * 1024, `${body.byteLength} bytes`);
  const { status, body: answer } = await upload([["big.txt", Buffer.alloc(10_000_000, 0x61)]]);
  assert.equal(status, 400, "the reader's answer, not a 413");
  // A text file this size is refused by the reader's own byte limit.
  assert.match(answer.error, /larger than 800 KB/);
});

test("anything but one multipart file is a bad request that says how to go on", async () => {
  const json = await POST(new Request("http://127.0.0.1/api/jd/extract", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: POSTING }) }));
  assert.equal(json.status, 400);
  assert.match((await json.json()).error, /Choose the file again, or paste the posting text/);
  const garbled = await POST(new Request("http://127.0.0.1/api/jd/extract", { method: "POST", headers: { "content-type": "multipart/form-data; boundary=x" }, body: "not multipart at all" }));
  assert.equal(garbled.status, 400);
  assert.match((await garbled.json()).error, /Choose the file again, or paste the posting text/);
  const form = new FormData();
  form.append("file", "a string, not a file");
  const notFile = await POST(new Request("http://127.0.0.1/api/jd/extract", { method: "POST", body: form }));
  assert.equal(notFile.status, 400);
});

test("a reader that throws is still a 400 with no internals (#3770)", async (t) => {
  globalThis.__jdExtractThrows = true;
  t.after(() => { delete globalThis.__jdExtractThrows; });
  const { status, body } = await upload([["posting.txt", POSTING]]);
  assert.equal(status, 400);
  assert.deepEqual(body, { error: "That file could not be read. Paste the posting text instead." });
});

test("nothing is written: the data root is untouched after every request above", () => {
  assert.deepEqual(readdirSync(root), []);
});
