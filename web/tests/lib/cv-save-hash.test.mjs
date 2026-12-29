// /api/cv names the file a save started from by its SHA-256, which GET
// returns, so the request carries only the new CV: a cv.md larger than the
// body cap can still be replaced, a change made elsewhere is still refused,
// and each save returns the hash the next one names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import "../helpers/web-ts-alias-loader.mjs";

const adapter = `data:text/javascript,${encodeURIComponent('export const NextResponse = { json: (body, init) => Response.json(body, init) };')}`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return { url: ${JSON.stringify(adapter)}, shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);
const { GET, POST } = await import("../../src/app/api/cv/route.ts");

function useRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "co-cv-hash-"));
  const previous = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  t.after(() => {
    if (previous === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const save = (body) => POST(new Request("http://fixture.invalid/api/cv", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
}));

test("a cv.md larger than the body cap can be replaced by naming its hash", async t => {
  const root = useRoot(t);
  const old = `# Jane Doe\n\n${"Shipped the fictional widget.\n".repeat(85_000)}`;
  fs.writeFileSync(path.join(root, "cv.md"), old);
  const read = await (await GET()).json();
  assert.equal(read.hash, sha256(old));
  const res = await save({ content: "# Jane Doe\n\nShort.\n", backup: false, expected: { hash: read.hash, exists: true } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).hash, sha256("# Jane Doe\n\nShort.\n"), "the answer names the new file for the next save");
  assert.equal(fs.readFileSync(path.join(root, "cv.md"), "utf8"), "# Jane Doe\n\nShort.\n");
});

test("a save naming an older hash is refused and leaves the file alone", async t => {
  const root = useRoot(t);
  fs.writeFileSync(path.join(root, "cv.md"), "# Jane Doe\n\nEdited elsewhere.\n");
  const res = await save({ content: "# Jane Doe\n", backup: false, expected: { hash: sha256("# Jane Doe\n\nBefore.\n"), exists: true } });
  assert.equal(res.status, 409);
  assert.equal(fs.readFileSync(path.join(root, "cv.md"), "utf8"), "# Jane Doe\n\nEdited elsewhere.\n");
});

test("a missing cv.md reads as no file and a first save names no hash", async t => {
  const root = useRoot(t);
  const read = await (await GET()).json();
  assert.deepEqual(read, { content: "", exists: false, hash: "" });
  const res = await save({ content: "# Jane Doe\n", expected: { hash: "", exists: false } });
  assert.equal(res.status, 200);
  assert.equal(fs.readFileSync(path.join(root, "cv.md"), "utf8"), "# Jane Doe\n");
});

test("a body over the cap is a 413 that says the CV is too large", async t => {
  const root = useRoot(t);
  fs.writeFileSync(path.join(root, "cv.md"), "# Jane Doe\n");
  const res = await save({ content: "x".repeat(1_300_000), expected: { hash: sha256("# Jane Doe\n"), exists: true } });
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /too large/);
  assert.equal(fs.readFileSync(path.join(root, "cv.md"), "utf8"), "# Jane Doe\n");
});

test("a body that is not a JSON object is still a 400", async t => {
  useRoot(t);
  const res = await POST(new Request("http://fixture.invalid/api/cv", { method: "POST", body: "[]" }));
  assert.equal(res.status, 400);
});

test("a body that breaks off while it is read is a 400, not a thrown error", async t => {
  useRoot(t);
  const body = new ReadableStream({ pull(c) { c.error(new Error("connection reset")); } });
  const res = await POST(new Request("http://fixture.invalid/api/cv", { method: "POST", body, duplex: "half" }));
  assert.equal(res.status, 400);
});

test("the browser hash helper gives the same digest the route returns", async t => {
  const root = useRoot(t);
  const { cvTextHash } = await import("../../src/lib/cv-hash.mjs");
  const text = "# Jane Doe\n\nCafé, 東京, and an emoji 🚀.\n";
  fs.writeFileSync(path.join(root, "cv.md"), text);
  const read = await (await GET()).json();
  assert.equal(await cvTextHash(text), read.hash);
});

// Without Web Crypto (a page served over plain http on a LAN address), a save
// whose response body was lost asks GET for the hash, and takes it only while
// cv.md still holds the text that save wrote.
function withoutWebCrypto(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true, writable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "crypto", original);
    else delete globalThis.crypto;
  });
}

test("without Web Crypto, a saved CV is named by GET's hash when the file still matches", async t => {
  const root = useRoot(t);
  const { savedCvHash } = await import("../../src/lib/cv-hash.mjs");
  const text = "# Jane Doe\n\nSaved just now.\n";
  fs.writeFileSync(path.join(root, "cv.md"), text);
  withoutWebCrypto(t);
  assert.equal(await savedCvHash(text, () => GET()), sha256(text));
});

test("without Web Crypto, a CV changed since the save gets no hash, so the next save is a conflict", async t => {
  const root = useRoot(t);
  const { savedCvHash } = await import("../../src/lib/cv-hash.mjs");
  fs.writeFileSync(path.join(root, "cv.md"), "# Jane Doe\n\nEdited elsewhere.\n");
  withoutWebCrypto(t);
  assert.equal(await savedCvHash("# Jane Doe\n\nSaved just now.\n", () => GET()), "");
  assert.equal(await savedCvHash("# Jane Doe\n", async () => { throw new Error("offline"); }), "");
});
