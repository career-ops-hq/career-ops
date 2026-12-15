// jd-upload.mjs (#7854): the browser-safe half of the job description upload,
// shared by the form's check before sending and the route's check on arrival.
//
// Run (from web/):  node --test tests/lib/jd-upload.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  JD_UPLOAD_ACCEPT,
  MAX_JD_UPLOAD_BYTES,
  extensionOf,
  jdUploadError,
  jdUploadFormat,
  readExtractResult,
  requestJdExtract,
  shortFileName,
  uploadedTextStatus,
} from "../../src/lib/jd-upload.mjs";
import { MIN_JD_CHARS } from "../../src/lib/jd-source.mjs";

test("the accept list and the readers name the same five extensions", () => {
  const accepted = JD_UPLOAD_ACCEPT.split(",");
  assert.deepEqual(accepted, [".pdf", ".docx", ".md", ".markdown", ".txt"]);
  for (const ext of accepted) assert.ok(jdUploadFormat(`posting${ext.toUpperCase()}`), ext);
  assert.equal(jdUploadFormat("posting.pdf"), "pdf");
  assert.equal(jdUploadFormat("posting.docx"), "docx");
  assert.equal(jdUploadFormat("posting.markdown"), "text");
});

test("extensionOf: lowercased, and a dotfile has no extension", () => {
  assert.equal(extensionOf("Job Description.PDF"), ".pdf");
  assert.equal(extensionOf("a.b.docx"), ".docx");
  assert.equal(extensionOf("README"), "");
  assert.equal(extensionOf(".txt"), "");
  assert.equal(extensionOf(undefined), "");
});

test("the size limit is 10 MB, and a whole upload stays under Next's 10 MiB proxy body", () => {
  // Next's proxy passes a request body on only up to proxyClientMaxBodySize
  // (10 MiB by default) and cuts the rest, so the route would see a damaged
  // upload instead of one it can call too large.
  assert.equal(MAX_JD_UPLOAD_BYTES, 10_000_000);
  assert.ok(MAX_JD_UPLOAD_BYTES + 64 * 1024 <= 10 * 1024 * 1024);
});

test("jdUploadError: type first, then empty, then size", () => {
  assert.equal(jdUploadError({ name: "posting.pdf", size: 1 }), null);
  assert.equal(jdUploadError({ name: "posting.txt", size: MAX_JD_UPLOAD_BYTES }), null);
  assert.match(jdUploadError({ name: "posting.txt", size: MAX_JD_UPLOAD_BYTES + 1 }), /larger than 10 MB/);
  assert.match(jdUploadError({ name: "posting.md", size: 0 }), /empty/);
  assert.match(jdUploadError({ name: "old.doc", size: 0 }), /\.docx or PDF/, "a known format gets its own reason, even empty");
  for (const name of ["macro.docm", "sheet.xlsx", "page.html", "posting.pdf.exe", "noext", ""]) {
    assert.match(jdUploadError({ name, size: 10 }), /Choose a PDF/, name);
  }
  assert.match(jdUploadError(null), /Choose a PDF/);
});

test("readExtractResult: only non-blank text is a success; anything else is a message", () => {
  assert.deepEqual(readExtractResult({ ok: true, text: "Posting" }), { ok: true, text: "Posting" });
  assert.deepEqual(readExtractResult({ error: "That PDF could not be read." }), { ok: false, message: "That PDF could not be read." });
  for (const junk of [null, "text", 42, {}, { text: "   " }, { text: 5 }, { error: "" }]) {
    assert.equal(readExtractResult(junk).ok, false, JSON.stringify(junk));
    assert.match(readExtractResult(junk).message, /Paste the posting text/);
  }
});

test("shortFileName: no folders, and a long name is shortened", () => {
  assert.equal(shortFileName("C:\\Users\\x\\Downloads\\posting.pdf"), "posting.pdf");
  assert.equal(shortFileName("/home/x/posting.md"), "posting.md");
  assert.equal(shortFileName(""), "the file");
  const long = shortFileName(`${"a".repeat(100)}.pdf`);
  assert.equal(long.length, 58);
  assert.ok(long.endsWith("…"));
});

test("uploadedTextStatus: counts what was read, says when it replaced text, flags too little", () => {
  const text = "x".repeat(MIN_JD_CHARS + 1234);
  assert.deepEqual(uploadedTextStatus({ name: "posting.pdf", text, replaced: false }), {
    error: false,
    message: `Read ${(MIN_JD_CHARS + 1234).toLocaleString("en-US")} characters from posting.pdf. Check the text, then Add to pipeline or Evaluate.`,
  });
  assert.match(uploadedTextStatus({ name: "posting.pdf", text, replaced: true }).message, /replacing the text that was here/);
  const short = uploadedTextStatus({ name: "scan.pdf", text: "Engineer", replaced: false });
  assert.equal(short.error, true);
  assert.match(short.message, /Read only 8 characters from scan\.pdf, too few/);
});

// A real server on loopback, so the deadline is checked against Node's own
// fetch: the abort has to end both a request with no answer and an answer
// whose body stopped arriving.
async function withServer(handler, run) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const fetchImpl = (path, init) => fetch(base + path, init);
  try {
    return await run(fetchImpl);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const posting = () => new Blob(["Senior engineer posting"], { type: "text/plain" });

test("requestJdExtract: a request with no answer ends at the deadline as a refusal", async () => {
  await withServer(
    () => {},
    async (fetchImpl) => {
      const result = await requestJdExtract(posting(), { fetchImpl, timeoutMs: 200 });
      assert.deepEqual(result, { ok: false, message: "Reading that file took too long. Paste the posting text instead." });
    },
  );
});

test("requestJdExtract: an answer whose body stops arriving ends at the deadline too", async () => {
  await withServer(
    (req, res) => {
      req.resume();
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"text":"Senior');
    },
    async (fetchImpl) => {
      const result = await requestJdExtract(posting(), { fetchImpl, timeoutMs: 200 });
      assert.deepEqual(result, { ok: false, message: "Reading that file took too long. Paste the posting text instead." });
    },
  );
});

test("requestJdExtract: the route's text and refusals come through; no server is its own message", async () => {
  await withServer(
    (req, res) => {
      let size = 0;
      req.on("data", (chunk) => (size += chunk.length));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(size > 0 ? { text: "The posting text." } : { error: "empty" }));
      });
    },
    async (fetchImpl) => {
      assert.deepEqual(await requestJdExtract(posting(), { fetchImpl, timeoutMs: 5_000 }), { ok: true, text: "The posting text." });
    },
  );
  await withServer(
    (req, res) => {
      req.resume();
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "That PDF could not be read. Paste the posting text instead." }));
    },
    async (fetchImpl) => {
      assert.deepEqual(await requestJdExtract(posting(), { fetchImpl, timeoutMs: 5_000 }), {
        ok: false,
        message: "That PDF could not be read. Paste the posting text instead.",
      });
    },
  );
  const refused = async () => {
    throw new TypeError("fetch failed");
  };
  assert.deepEqual(await requestJdExtract(posting(), { fetchImpl: refused, timeoutMs: 5_000 }), {
    ok: false,
    message: "Could not reach career-ops to read that file.",
  });
});
