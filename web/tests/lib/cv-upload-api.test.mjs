import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const { POST: postCvUpload } = await import("../../src/app/api/cv/upload/route.ts");

test("cv upload POST rejects PDF, DOCX, binary, empty, missing, and oversized files", async () => {
  const emptyReq = new Request("http://fixture.invalid/api/cv/upload", {
    method: "POST",
    body: new FormData(),
  });
  assert.equal((await postCvUpload(emptyReq)).status, 400);

  const zeroForm = new FormData();
  zeroForm.append("file", new File([""], "empty.txt", { type: "text/plain" }));
  const zeroRes = await postCvUpload(
    new Request("http://fixture.invalid/api/cv/upload", { method: "POST", body: zeroForm }),
  );
  assert.equal(zeroRes.status, 400);

  const bigForm = new FormData();
  bigForm.append("file", new File(["a".repeat(500_001)], "big.txt", { type: "text/plain" }));
  const bigRes = await postCvUpload(
    new Request("http://fixture.invalid/api/cv/upload", { method: "POST", body: bigForm }),
  );
  assert.equal(bigRes.status, 413);

  const pdfForm = new FormData();
  pdfForm.append("file", new File(["%PDF-1.5 fake"], "resume.pdf", { type: "application/pdf" }));
  const pdfRes = await postCvUpload(
    new Request("http://fixture.invalid/api/cv/upload", { method: "POST", body: pdfForm }),
  );
  assert.equal(pdfRes.status, 400);
  const pdfData = await pdfRes.json();
  assert.match(pdfData.error, /Direct PDF parsing/);

  const docxForm = new FormData();
  docxForm.append(
    "file",
    new File(["PK fake docx"], "resume.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  );
  const docxRes = await postCvUpload(
    new Request("http://fixture.invalid/api/cv/upload", { method: "POST", body: docxForm }),
  );
  assert.equal(docxRes.status, 400);
  const docxData = await docxRes.json();
  assert.match(docxData.error, /Word documents/);

  const binaryForm = new FormData();
  binaryForm.append("file", new File([new Uint8Array([0xff, 0xfe, 0x00, 0x01])], "bin.txt"));
  const binaryRes = await postCvUpload(
    new Request("http://fixture.invalid/api/cv/upload", { method: "POST", body: binaryForm }),
  );
  assert.equal(binaryRes.status, 400);

  const spoofedPdfForm = new FormData();
  spoofedPdfForm.append("file", new File(["%PDF-1.4 fake ascii pdf"], "resume.txt", { type: "text/plain" }));
  assert.equal(
    (await postCvUpload(new Request("http://fixture.invalid/api/cv/upload", { method: "POST", body: spoofedPdfForm }))).status,
    400,
  );

  const badExtForm = new FormData();
  badExtForm.append("file", new File(["plain text"], "resume.exe", { type: "text/plain" }));
  assert.equal(
    (await postCvUpload(new Request("http://fixture.invalid/api/cv/upload", { method: "POST", body: badExtForm }))).status,
    400,
  );

  const badMimeForm = new FormData();
  badMimeForm.append("file", new File(["plain text"], "resume.txt", { type: "application/pdf" }));
  assert.equal(
    (await postCvUpload(new Request("http://fixture.invalid/api/cv/upload", { method: "POST", body: badMimeForm }))).status,
    400,
  );

  const oversizedFieldForm = new FormData();
  oversizedFieldForm.append("file", new File(["# CV\nok"], "small.md", { type: "text/markdown" }));
  oversizedFieldForm.append("extra", "x".repeat(570_000));
  const oversizedFieldRes = await postCvUpload(
    new Request("http://fixture.invalid/api/cv/upload", { method: "POST", body: oversizedFieldForm }),
  );
  assert.equal(oversizedFieldRes.status, 413);
});

test("cv upload POST accepts plain text and markdown files", async () => {
  const textContent = `# CV -- Jane Doe\n**Email:** jane@example.com\n## Professional Summary\nExperienced Software Engineer.`;
  const textForm = new FormData();
  textForm.append("file", new File([textContent], "cv.md", { type: "text/markdown" }));
  const textRes = await postCvUpload(
    new Request("http://fixture.invalid/api/cv/upload", { method: "POST", body: textForm }),
  );
  assert.equal(textRes.status, 200);
  const textData = await textRes.json();
  assert.equal(textData.ok, true);
  assert.match(textData.markdown, /Jane Doe/);
  assert.equal(textData.candidate.email, "jane@example.com");
});

test("cv ingest keeps uploaded binary CV in owner-only 0o600 temp file outside repo", () => {
  const ingestPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../src/app/api/cv/ingest/route.ts",
  );
  const src = fs.readFileSync(ingestPath, "utf8");
  assert.match(src, /os\.tmpdir\(\)/);
  assert.match(src, /mode:\s*0o600/);
});
