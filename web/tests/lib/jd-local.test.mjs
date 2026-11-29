// jd-local.mjs: reading the file a `local:jds/…` run input names (#7854).
// The reference comes from a request body, so everything here is a refusal
// that must happen before any read outside jds/.
//
// Run (from web/):  node --test tests/lib/jd-local.test.mjs

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isLocalInput, isWorkerReadLocalCapture, MAX_LOCAL_JD_BYTES, readLocalJd } from "../../src/lib/jd-local.mjs";

const sandbox = mkdtempSync(join(tmpdir(), "co-jd-local-"));
after(() => rmSync(sandbox, { recursive: true, force: true }));

const JD = `Senior Engineer\n\n${"Own the platform and the deploy pipeline. ".repeat(10)}`;

function root() {
  const r = mkdtempSync(join(sandbox, "root-"));
  mkdirSync(join(r, "jds"));
  writeFileSync(join(r, "cv.md"), "# Secret CV\n".repeat(50));
  return r;
}

function trySymlink(t, target, link) {
  try {
    symlinkSync(target, link);
    return true;
  } catch (error) {
    if (["EPERM", "EACCES", "ENOSYS"].includes(error.code)) {
      t.skip(`symlinks unavailable: ${error.code}`);
      return false;
    }
    throw error;
  }
}

test("a saved capture is read back, line endings normalized", () => {
  const r = root();
  writeFileSync(join(r, "jds", "acme.md"), `  ${JD.replace(/\n/g, "\r\n")}  \r\n`);
  const result = readLocalJd(r, "local:jds/acme.md");
  assert.equal(result.ok, true);
  assert.equal(result.reference, "local:jds/acme.md");
  assert.equal(result.text, JD.trim());
});

test("traversal and malformed references are refused before the filesystem", () => {
  const r = root();
  for (const ref of ["local:jds/../cv.md", "local:jds/sub/x.md", "local:cv.md", "local:jds/.hidden.md", "https://example.com/a.md", 12, null]) {
    const result = readLocalJd(r, ref);
    assert.equal(result.ok, false, String(ref));
    assert.match(result.error, /No AI run was started\./);
    assert.doesNotMatch(result.error, /Secret CV/);
  }
});

test("a missing capture says so", () => {
  const result = readLocalJd(root(), "local:jds/gone.md");
  assert.equal(result.ok, false);
  assert.match(result.error, /is missing\. Paste it again\./);
});

test("a symlink inside jds/ pointing at the CV is refused, not read", (t) => {
  const r = root();
  if (!trySymlink(t, join(r, "cv.md"), join(r, "jds", "cv-link.md"))) return;
  const result = readLocalJd(r, "local:jds/cv-link.md");
  assert.equal(result.ok, false);
  assert.match(result.error, /link, not a file/);
});

test("a jds/ that is itself a link (the user's own setup) is read the way the writer writes it", (t) => {
  // capture-jd.mjs refuses a symlinked capture FILE but writes into a linked
  // jds/ directory (a synced folder, say). The reader matches it, or a paste
  // archived there could never be evaluated. A reference cannot create the
  // link; only the person who owns the data root can.
  const r = mkdtempSync(join(sandbox, "root-"));
  const elsewhere = mkdtempSync(join(sandbox, "elsewhere-"));
  writeFileSync(join(elsewhere, "acme.md"), JD);
  if (!trySymlink(t, elsewhere, join(r, "jds"))) return;
  assert.equal(readLocalJd(r, "local:jds/acme.md").ok, true);
  // ...while a file link inside it is still refused.
  writeFileSync(join(r, "cv.md"), "# Secret CV\n".repeat(50));
  if (!trySymlink(t, join(r, "cv.md"), join(elsewhere, "cv-link.md"))) return;
  assert.match(readLocalJd(r, "local:jds/cv-link.md").error, /link, not a file/);
});

test("a directory named like a capture is refused", () => {
  const r = root();
  mkdirSync(join(r, "jds", "dir.md"));
  const result = readLocalJd(r, "local:jds/dir.md");
  assert.equal(result.ok, false);
  assert.match(result.error, /not a regular file|could not be read/);
});

test("an oversized capture is refused by its size, before it is read", () => {
  const r = root();
  writeFileSync(join(r, "jds", "huge.md"), Buffer.alloc(MAX_LOCAL_JD_BYTES + 1, 0x61));
  const result = readLocalJd(r, "local:jds/huge.md");
  assert.equal(result.ok, false);
  assert.match(result.error, /too large/);
});

test("binary content and a too-short file are refused", () => {
  const r = root();
  writeFileSync(join(r, "jds", "bin.md"), Buffer.concat([Buffer.from(JD), Buffer.from([0, 1, 2])]));
  assert.match(readLocalJd(r, "local:jds/bin.md").error, /not text/);
  writeFileSync(join(r, "jds", "short.md"), "Engineer at Acme");
  assert.match(readLocalJd(r, "local:jds/short.md").error, /too short/);
});

test("isLocalInput claims every local: input, so none of them is ever fetched", () => {
  for (const input of ["local:jds/a.md", "LOCAL:jds/a.md", "  local:../../etc/passwd", "local:"]) assert.equal(isLocalInput(input), true, input);
  for (const input of ["https://example.com/job", "Acme Senior Engineer", "", null, undefined, 3]) assert.equal(isLocalInput(input), false, String(input));
});

test("a FIFO named like a capture is refused at once, without waiting for a writer", (t) => {
  if (process.platform === "win32") return t.skip("no FIFOs on Windows");
  const r = root();
  const made = spawnSync("mkfifo", [join(r, "jds", "pipe.md")]);
  if (made.error || made.status !== 0) return t.skip("mkfifo unavailable");
  // In a child, with a deadline: a blocking open would stall this process too.
  const reader = new URL("../../src/lib/jd-local.mjs", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e",
    `const { readLocalJd } = await import(${JSON.stringify(reader)}); console.log(JSON.stringify(readLocalJd(${JSON.stringify(r)}, "local:jds/pipe.md")));`,
  ], { encoding: "utf8", timeout: 10_000 });
  assert.equal(child.signal, null, "the read returned instead of blocking on the FIFO");
  const result = JSON.parse(child.stdout);
  assert.equal(result.ok, false);
  assert.match(result.error, /not a regular file/);
});

test("isWorkerReadLocalCapture keeps plain PDF and HTML captures on their existing path, and nothing else", () => {
  for (const input of ["local:jds/2026-01-05_acme_engineer_0123456789ab.pdf", "local:jds/acme-role.html", "local:jds/Société_rôle.pdf"]) {
    assert.equal(isWorkerReadLocalCapture(input), true, input);
  }
  for (const input of [
    "local:jds/../cv.pdf", "local:jds/sub/x.pdf", "local:jds/a..b.pdf", "local:jds/.hidden.pdf", "local:jds/x.pdf\n", " local:jds/x.pdf",
    "LOCAL:jds/x.pdf", "local:jds/x.md", "local:jds/x.txt", "local:jds/x.exe", "local:jds/x y.pdf", "local:data/x.pdf", `local:jds/${"a".repeat(300)}.pdf`, null,
  ]) {
    assert.equal(isWorkerReadLocalCapture(input), false, String(input));
  }
});
