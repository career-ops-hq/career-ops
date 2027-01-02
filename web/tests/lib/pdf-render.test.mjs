// Tests for pdf-render.mjs using Node's built-in test runner.
// Imports directly from pdf-render.mjs (the single source of truth) so the
// test and production code can never drift out of sync. spawnFn is a fake
// EventEmitter-based child process — no real generate-pdf.mjs/mark-pdf-
// ready.mjs subprocess is ever spawned by these tests.
//
// Run:  node --test tests/lib/pdf-render.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { StringDecoder } from "node:string_decoder";
import { mkdtempSync, writeFileSync, mkdirSync, readdirSync, readFileSync, rmSync, existsSync, utimesSync, chmodSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { atsPdfPath, styledCvNames } from "../../src/lib/apply/ats-pdf.mjs";
import {
  pdfRunOutcome,
  writeCvHtml,
  spawnGeneratePdf,
  markTrackerReady,
  cleanupPdfScratch,
  keepTailoredHtml,
  renderAndMarkPdf,
  failureReason,
  keepRejectedDraft,
  renderFailedMessage,
} from "../../src/lib/pdf-render.mjs";
import { tailoredCvForKeywordMatch } from "../../src/lib/keyword-match-cv.mjs";

// A fake stdio stream: emits raw Buffers, or decoded strings once the code
// under test calls setEncoding() — the same contract a real child's stream
// has, so a chunk boundary inside a multibyte character can be reproduced.
function fakeStream() {
  const stream = new EventEmitter();
  let decoder = null;
  stream.setEncoding = (enc) => { decoder = new StringDecoder(enc); };
  stream.push = (buf) => { stream.emit("data", decoder ? decoder.write(buf) : buf); };
  return stream;
}

// A fake child_process.spawn() result: stdout/stderr emit "data" (once, or
// per entry of `stderrChunks`), then the child emits "close" (or "error"
// instead, for a spawn failure) on the next microtask — close enough to the
// real async timing for these tests. `writes` is a file the fake "renderer"
// creates before closing, the way generate-pdf.mjs leaves a PDF at the final
// path; a route without it stands in for a render that wrote nothing there.
//
// Each write also moves the file's mtime to a time of its own. The fake writes
// the same bytes in place, so inode and size never change between two renders,
// and on Windows two writes inside one filesystem clock tick would share an
// mtime too: `pdfFingerprint` would see no change and a replaced PDF would read
// as kept (#6668). A real render takes seconds, so its mtime always moves.
let fakeRenderMtime = 1_700_000_000;
function fakeChild({ stdout = "", stderr = "", stderrChunks = null, exitCode = 0, spawnError = null, writes = null } = {}) {
  const child = new EventEmitter();
  child.stdout = fakeStream();
  child.stderr = fakeStream();
  queueMicrotask(() => {
    if (spawnError) {
      child.emit("error", spawnError);
      return;
    }
    if (stdout) child.stdout.push(Buffer.from(stdout));
    if (stderrChunks) for (const chunk of stderrChunks) child.stderr.push(chunk);
    else if (stderr) child.stderr.push(Buffer.from(stderr));
    if (writes) {
      writeFileSync(writes, "%PDF-fake");
      fakeRenderMtime += 10;
      utimesSync(writes, fakeRenderMtime, fakeRenderMtime);
    }
    child.emit("close", exitCode);
  });
  return child;
}

// spawnFn that dispatches based on the script path (args[0]) so a single
// fake stands in for both generate-pdf.mjs and mark-pdf-ready.mjs calls.
function makeRouterSpawn(routes) {
  const calls = [];
  const spawnFn = (execPath, args, opts) => {
    calls.push({ execPath, args, opts });
    const scriptPath = args[0];
    const route = Object.entries(routes).find(([suffix]) => scriptPath.endsWith(suffix));
    if (!route) throw new Error(`no fake route for ${scriptPath}`);
    return fakeChild(route[1]);
  };
  return { spawnFn, calls };
}

function makeScratchDir() {
  return mkdtempSync(join(tmpdir(), "co-pdfrender-"));
}

test("spawnGeneratePdf: clean exit -> ok:true, invokes generate-pdf.mjs with --allow-reorder", async () => {
  // Given generate-pdf.mjs will exit cleanly
  const calls = [];
  const spawnFn = (execPath, args, opts) => { calls.push({ execPath, args, opts }); return fakeChild({ exitCode: 0 }); };

  // When spawning the render
  const result = await spawnGeneratePdf({ spawnFn, execPath: "node", coreRoot: "/root", html: "/root/x.html", finalPdf: "/root/output/x.pdf", format: "letter", reportNum: "018" });

  // Then it reports ok:true (nothing landed at the final path, so not
  // delivered) and invoked generate-pdf.mjs with the expected args
  assert.deepEqual(result, { ok: true, delivered: false, stderr: "" });
  assert.equal(calls.length, 1);
  assert.match(calls[0].args[0], /generate-pdf\.mjs$/);
  assert.deepEqual(calls[0].args.slice(1), ["/root/x.html", "/root/output/x.pdf", "--format=letter", "--report=018", "--allow-reorder"]);
  assert.equal(calls[0].opts.cwd, "/root");
  // No console to inherit: a stale one kills the child on Windows (#3809)
  assert.equal(calls[0].opts.windowsHide, true);
  assert.equal(calls[0].opts.env.CAREER_OPS_PDF_SHARED, "1");
});

test("spawnGeneratePdf: non-zero exit -> ok:false, stderr surfaced", async () => {
  // Given generate-pdf.mjs will exit non-zero with a stderr message
  const spawnFn = () => fakeChild({ exitCode: 1, stderr: "section order guard failed" });

  // When spawning the render
  const result = await spawnGeneratePdf({ spawnFn, execPath: "node", coreRoot: "/root", html: "x.html", finalPdf: "x.pdf", format: "a4", reportNum: "1" });

  // Then it reports ok:false with that stderr
  assert.deepEqual(result, { ok: false, delivered: false, stderr: "section order guard failed" });
});

test("spawnGeneratePdf: spawn error -> ok:false, descriptive stderr", async () => {
  // Given the child process itself fails to spawn (e.g. missing binary)
  const spawnFn = () => fakeChild({ spawnError: new Error("ENOENT") });

  // When spawning the render
  const result = await spawnGeneratePdf({ spawnFn, execPath: "node", coreRoot: "/root", html: "x.html", finalPdf: "x.pdf", format: "letter", reportNum: "1" });

  // Then it reports ok:false with a descriptive message, not a raw crash
  assert.equal(result.ok, false);
  assert.equal(result.delivered, false);
  assert.match(result.stderr, /PDF rendering failed to start: ENOENT/);
});

test("spawnGeneratePdf: delivered is the PDF landing at the final path, not the exit code", async () => {
  // Given a final path with and without a previous PDF, and renders that do
  // or do not write there (#6377): a warn-only overflow exits 0 and leaves the
  // path as it was, a delivered render always puts a new file there.
  const dir = makeScratchDir();
  const finalPdf = join(dir, "x.pdf");
  const run = (route) => spawnGeneratePdf({ spawnFn: () => fakeChild(route), execPath: "node", coreRoot: "/root", html: join(dir, "x.html"), finalPdf, format: "letter", reportNum: "1" });
  try {
    // When the render writes the PDF where none was
    assert.equal((await run({ exitCode: 0, writes: finalPdf })).delivered, true, "a new PDF is delivered");
    // When a later render exits 0 and keeps the previous PDF in place
    assert.equal((await run({ exitCode: 0 })).delivered, false, "a kept previous PDF is not this render's");
    // When the render replaces the previous PDF
    assert.equal((await run({ exitCode: 0, writes: finalPdf })).delivered, true, "a replaced PDF is delivered");
    // When the render fails after writing (a non-zero exit never delivers)
    assert.equal((await run({ exitCode: 1, writes: finalPdf })).delivered, false, "a failed exit is never delivered");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── markTrackerReady ──

test("markTrackerReady: clean exit with JSON stdout -> ok:true, data parsed", async () => {
  // Given mark-pdf-ready.mjs succeeds and prints a --json payload
  const stdout = JSON.stringify({ changed: true, num: 5, company: "Acme" });
  const calls = [];
  const spawnFn = (execPath, args, opts) => { calls.push({ execPath, args, opts }); return fakeChild({ exitCode: 0, stdout }); };

  // When marking the tracker ready
  const result = await markTrackerReady({ spawnFn, execPath: "node", coreRoot: "/root", reportNum: "5" });

  // Then it reports ok:true with the parsed payload
  assert.equal(result.ok, true);
  assert.equal(result.code, 0);
  assert.deepEqual(result.data, { changed: true, num: 5, company: "Acme" });
  // and launched without a console to inherit (#3809)
  assert.equal(calls[0].opts.windowsHide, true);
});

test("markTrackerReady: failure exit with parseable --json error -> data.error available", async () => {
  // Given mark-pdf-ready.mjs fails but still prints a structured --json error
  const stdout = JSON.stringify({ error: "No tracker row links report #5", code: "not-found" });
  const spawnFn = () => fakeChild({ exitCode: 2, stdout });

  // When marking the tracker ready
  const result = await markTrackerReady({ spawnFn, execPath: "node", coreRoot: "/root", reportNum: "5" });

  // Then it reports ok:false with the specific error available for callers to surface
  assert.equal(result.ok, false);
  assert.equal(result.code, 2);
  assert.equal(result.data?.error, "No tracker row links report #5");
});

test("markTrackerReady: failure exit with no/garbled stdout -> data:null, raw stderr kept", async () => {
  // Given mark-pdf-ready.mjs crashes before printing any JSON
  const spawnFn = () => fakeChild({ exitCode: 1, stderr: "unexpected crash" });

  // When marking the tracker ready
  const result = await markTrackerReady({ spawnFn, execPath: "node", coreRoot: "/root", reportNum: "5" });

  // Then it reports ok:false with data:null, falling back to the raw stderr
  assert.equal(result.ok, false);
  assert.equal(result.data, null);
  assert.equal(result.stderr, "unexpected crash");
});

test("markTrackerReady: spawn error -> ok:false, descriptive stderr", async () => {
  // Given the child process itself fails to spawn
  const spawnFn = () => fakeChild({ spawnError: new Error("EACCES") });

  // When marking the tracker ready
  const result = await markTrackerReady({ spawnFn, execPath: "node", coreRoot: "/root", reportNum: "5" });

  // Then it reports ok:false with a descriptive message
  assert.equal(result.ok, false);
  assert.match(result.stderr, /mark-pdf-ready\.mjs failed to start: EACCES/);
});

// ── cleanupPdfScratch ──

test("cleanupPdfScratch: removes only files matching the prefix", () => {
  // Given a scratch dir with this run's files and an unrelated run's files
  const dir = makeScratchDir();
  try {
    writeFileSync(join(dir, "cv-web-7.html"), "x");
    writeFileSync(join(dir, "cv-web-7.meta.json"), "{}");
    writeFileSync(join(dir, "cv-web-7.payload.json"), "{}"); // a backend/generate-pdf.mjs leftover
    writeFileSync(join(dir, "cv-web-99.html"), "unrelated run");

    // When cleaning up report #7's scratch files
    cleanupPdfScratch(dir, "cv-web-7.");

    // Then only the #7-prefixed files are gone
    assert.deepEqual(readdirSync(dir).sort(), ["cv-web-99.html"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cleanupPdfScratch: missing directory logs but does not throw", () => {
  // Given the scratch directory itself doesn't exist
  const parent = makeScratchDir();
  const dir = join(parent, "does-not-exist");
  const originalError = console.error;
  const logged = [];
  console.error = (msg) => logged.push(msg);
  try {
    // When cleaning up
    // Then it logs the failure instead of throwing, so a caller can't crash on cleanup
    assert.doesNotThrow(() => cleanupPdfScratch(dir, "cv-web-1."));
    assert.equal(logged.length, 1);
    assert.match(logged[0], /pdf scratch cleanup: could not list/);
  } finally {
    console.error = originalError;
    // The mkdtemp parent is real even though the child isn't — without this the
    // suite leaves a co-pdfrender-* directory behind on every run.
    rmSync(parent, { recursive: true, force: true });
  }
});

test("cleanupPdfScratch: a single file's removal failure logs but does not throw or stop cleanup", () => {
  // Given one prefixed entry that can't be removed as a plain file (a
  // subdirectory, which fs.rmSync without `recursive` refuses) alongside a
  // normal prefixed file that CAN be removed
  const dir = makeScratchDir();
  const originalError = console.error;
  const logged = [];
  console.error = (msg) => logged.push(msg);
  try {
    mkdirSync(join(dir, "cv-web-3.stuck-dir"));
    writeFileSync(join(dir, "cv-web-3.html"), "x");

    // When cleaning up report #3's scratch files
    assert.doesNotThrow(() => cleanupPdfScratch(dir, "cv-web-3."));

    // Then the failure is logged, the removable file is still gone, and the
    // unremovable directory is left behind rather than crashing the caller
    assert.equal(logged.length, 1);
    assert.match(logged[0], /pdf scratch cleanup: could not remove cv-web-3\.stuck-dir/);
    assert.deepEqual(readdirSync(dir), ["cv-web-3.stuck-dir"]);
  } finally {
    console.error = originalError;
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── keepTailoredHtml ──

test("keepTailoredHtml: replaces a read-only sibling with the new CV", () => {
  const dir = makeScratchDir();
  try {
    const html = join(dir, "cv-web-1.html");
    const pdf = join(dir, "cv.pdf");
    const sibling = join(dir, "cv.html");
    writeFileSync(html, "new cv");
    writeFileSync(sibling, "old cv");
    chmodSync(sibling, 0o444);
    const warnings = [];
    keepTailoredHtml({ html, finalPdf: pdf }, warnings);
    assert.equal(readFileSync(sibling, "utf8"), "new cv");
    assert.deepEqual(warnings, []);
    assert.equal(tailoredCvForKeywordMatch(pdf), sibling);
    assert.equal(readdirSync(dir).some((name) => name.startsWith(".cv-html-")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("keepTailoredHtml: a failed copy does not leave the previous sibling selectable", () => {
  const dir = makeScratchDir();
  try {
    const html = join(dir, "missing.html");
    const pdf = join(dir, "cv.pdf");
    const sibling = join(dir, "cv.html");
    writeFileSync(sibling, "old cv");
    const warnings = [];
    keepTailoredHtml({ html, finalPdf: pdf }, warnings);
    assert.equal(existsSync(sibling), false);
    assert.equal(tailoredCvForKeywordMatch(pdf), null);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /HTML was not kept for the CV Studio/);
    assert.equal(readdirSync(dir).some((name) => name.startsWith(".cv-html-")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── renderAndMarkPdf ──

function makePdfPaths(dir, reportNum) {
  mkdirSync(join(dir, "output"), { recursive: true });
  return {
    html: join(dir, `cv-web-${reportNum}.html`),
    finalPdf: join(dir, "output", `cv-jane-acme-2026-07-26.pdf`),
  };
}

test("renderAndMarkPdf: happy path -> rendered with no warnings, scratch cleaned up", async () => {
  // Given both scripts succeeding
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "1");
  writeFileSync(pdfPaths.html, "<html></html>");
  const { spawnFn, calls } = makeRouterSpawn({
    "generate-pdf.mjs": { exitCode: 0, writes: pdfPaths.finalPdf },
    "mark-pdf-ready.mjs": { exitCode: 0, stdout: JSON.stringify({ changed: true }) },
  });
  try {
    // When rendering and marking
    const result = await renderAndMarkPdf({ spawnFn, execPath: "node", coreRoot: "/root", pdfPaths, format: "a4", reportNum: "1" });

    // Then it reports rendered with no warnings, and scratch is cleaned up
    assert.deepEqual(result, { kind: "rendered", warnings: [] });
    assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("cv-web-1.")), []);
    assert.equal(readFileSync(join(dir, "output", "cv-jane-acme-2026-07-26.html"), "utf8"), "<html></html>", "the CV Studio's source HTML is kept beside the PDF");
    // ...and the format actually reached generate-pdf.mjs. The argv was only
    // inspected on the failure path, so a hardcoded or defaulted format would pass
    // while every US/Canada CV rendered on the wrong page size.
    const renderCall = calls.find((c) => c.args.some((a) => String(a).includes("generate-pdf.mjs")));
    assert.ok(renderCall, "generate-pdf.mjs was never spawned");
    assert.ok(renderCall.args.includes("--format=a4"), `expected --format=a4, got ${renderCall.args.join(" ")}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: generate-pdf.mjs fails -> render-failed, mark-pdf-ready never invoked, scratch still cleaned up", async () => {
  // Given generate-pdf.mjs exits non-zero
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "3");
  writeFileSync(pdfPaths.html, "<html></html>");
  const { spawnFn, calls } = makeRouterSpawn({
    "generate-pdf.mjs": { exitCode: 1, stderr: "Refusing to write the PDF outside the project directory" },
    "mark-pdf-ready.mjs": { exitCode: 0 },
  });
  try {
    // When rendering
    const result = await renderAndMarkPdf({ spawnFn, execPath: "node", coreRoot: "/root", pdfPaths, format: "letter", reportNum: "3" });

    // Then it reports render-failed with the render's stderr, never calls mark-pdf-ready, and still cleans scratch
    assert.deepEqual(result, { kind: "render-failed", error: "Refusing to write the PDF outside the project directory" });
    assert.equal(calls.length, 1);
    assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("cv-web-3.")), []);
    assert.deepEqual(readdirSync(join(dir, "output")), [], "a failed render keeps no HTML");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: generate-pdf.mjs exits 0 over a warn-only page budget -> render-failed, nothing kept or marked", async () => {
  // Given generate-pdf.mjs exits 0 but kept the render as a sibling draft
  // because it ran over the page budget (#6377): it names the draft on stderr
  // and wrote nothing to the final path, so there is no PDF to deliver.
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "6");
  writeFileSync(pdfPaths.html, "<html></html>");
  // A second overflow takes the next free name, so the error must name the
  // draft this render wrote, not the ".overflow.pdf" pattern.
  const draftPath = pdfPaths.finalPdf.replace(/\.pdf$/, ".overflow-2.pdf");
  const stderr = [
    "⚠️  CV is 2 pages; the allowed maximum is 1 page. Trim lower-priority bullets, older roles, secondary projects, or the competencies strip, then regenerate. Overflow is warning-only by default; use --strict-pages to reject it.",
    `⚠️  Overflow draft: ${draftPath} (nothing was written to the output path). Trim and rerun to write ${pdfPaths.finalPdf}.`,
  ].join("\n");
  const { spawnFn, calls } = makeRouterSpawn({
    "generate-pdf.mjs": { exitCode: 0, stderr },
    "mark-pdf-ready.mjs": { exitCode: 0, stdout: JSON.stringify({ changed: true }) },
  });
  try {
    // When rendering
    const result = await renderAndMarkPdf({ spawnFn, execPath: "node", coreRoot: "/root", pdfPaths, format: "letter", reportNum: "6" });

    // Then it is reported like a failed render. The route shows only the first
    // 200 characters of the error, so the page counts and "no PDF was written"
    // must fit there, ahead of any advice. mark-pdf-ready is never invoked, and
    // no HTML is kept beside a PDF that does not exist
    assert.equal(result.kind, "render-failed");
    assert.match(result.error, /^CV is 2 pages; the allowed maximum is 1 page\./);
    assert.match(result.error, /No PDF was written/);
    assert.ok(result.error.includes("cv-jane-acme-2026-07-26.overflow-2.pdf"), `error must name the draft this render wrote, got: ${result.error}`);
    assert.ok(!result.error.includes(dir), "the error names the file, not the full path");
    assert.ok(result.error.length <= 200, `error must survive the route's 200-char cut, got ${result.error.length}`);
    assert.equal(calls.length, 1, "mark-pdf-ready.mjs must not run for a PDF that was never written");
    assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("cv-web-6.")), []);
    assert.deepEqual(readdirSync(join(dir, "output")), [], "an overflow draft keeps no HTML");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: a warn-only overflow over an existing PDF leaves it in place and is still not delivered", async () => {
  // Given a previous good PDF at the final path, and a render that ran over
  // the budget: generate-pdf.mjs keeps the previous PDF byte for byte and
  // writes the draft beside it. The old file still being there must not read
  // as "this render delivered a PDF".
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "8");
  writeFileSync(pdfPaths.html, "<html></html>");
  writeFileSync(pdfPaths.finalPdf, "PREVIOUS GOOD PDF");
  const stderr = [
    "⚠️  CV is 2 pages; the allowed maximum is 1 page. Trim lower-priority bullets, older roles, secondary projects, or the competencies strip, then regenerate. Overflow is warning-only by default; use --strict-pages to reject it.",
    `⚠️  Overflow draft: ${pdfPaths.finalPdf.replace(/\.pdf$/, ".overflow.pdf")} (the existing PDF at the output path was left unchanged). Trim and rerun to write ${pdfPaths.finalPdf}.`,
  ].join("\n");
  const { spawnFn, calls } = makeRouterSpawn({
    "generate-pdf.mjs": { exitCode: 0, stderr },
    "mark-pdf-ready.mjs": { exitCode: 0, stdout: JSON.stringify({ changed: true }) },
  });
  try {
    const result = await renderAndMarkPdf({ spawnFn, execPath: "node", coreRoot: "/root", pdfPaths, format: "letter", reportNum: "8" });

    assert.equal(result.kind, "render-failed");
    assert.match(result.error, /^CV is 2 pages; the allowed maximum is 1 page\. No PDF was written/);
    assert.ok(result.error.includes("cv-jane-acme-2026-07-26.overflow.pdf"), result.error);
    assert.equal(calls.length, 1, "mark-pdf-ready.mjs must not run");
    assert.equal(readFileSync(pdfPaths.finalPdf, "utf8"), "PREVIOUS GOOD PDF", "the previous PDF is untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: a stderr chunk boundary inside a multibyte character still yields the overflow error with the draft named intact", async () => {
  // Given the overflow warning arrives in two chunks, split inside a
  // multibyte character of the draft's own name (the warnings also open with
  // the multibyte ⚠️, so any boundary can land this way). Decoding each chunk
  // on its own would turn the split bytes into U+FFFD and misname the draft;
  // delivery is decided from the file either way.
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "9");
  writeFileSync(pdfPaths.html, "<html></html>");
  const draftPath = join(dir, "output", "cv-josé-acme-2026-07-26.overflow.pdf");
  const text = [
    "⚠️  CV is 2 pages; the allowed maximum is 1 page. Trim lower-priority bullets, older roles, secondary projects, or the competencies strip, then regenerate. Overflow is warning-only by default; use --strict-pages to reject it.",
    `⚠️  Overflow draft: ${draftPath} (nothing was written to the output path). Trim and rerun to write ${pdfPaths.finalPdf}.`,
  ].join("\n");
  const bytes = Buffer.from(text);
  const accent = bytes.indexOf(Buffer.from("é"));
  const cut = accent + 1; // between the two bytes of é
  assert.ok(accent > 0 && cut < bytes.length);
  const { spawnFn, calls } = makeRouterSpawn({
    "generate-pdf.mjs": { exitCode: 0, stderrChunks: [bytes.subarray(0, cut), bytes.subarray(cut)] },
    "mark-pdf-ready.mjs": { exitCode: 0, stdout: JSON.stringify({ changed: true }) },
  });
  try {
    const result = await renderAndMarkPdf({ spawnFn, execPath: "node", coreRoot: "/root", pdfPaths, format: "letter", reportNum: "9" });

    assert.equal(result.kind, "render-failed");
    assert.ok(result.error.includes("cv-josé-acme-2026-07-26.overflow.pdf"), `draft name broken across the chunk boundary: ${result.error}`);
    assert.ok(!result.error.includes("�"), "no replacement character in the error");
    assert.equal(calls.length, 1, "mark-pdf-ready.mjs must not run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: a ' (' inside a directory on the draft's path does not truncate the draft's name", async () => {
  // Given a data root like "Job (2026)": the draft line reads
  // "Overflow draft: /…/Job (2026)/output/cv….overflow.pdf (nothing was …",
  // and a capture that stopped at the first " (" would name the directory.
  const dir = join(makeScratchDir(), "Job (2026)");
  mkdirSync(join(dir, "output"), { recursive: true });
  const pdfPaths = makePdfPaths(dir, "11");
  writeFileSync(pdfPaths.html, "<html></html>");
  const draftPath = pdfPaths.finalPdf.replace(/\.pdf$/, ".overflow.pdf");
  const stderr = `⚠️  CV is 2 pages; the allowed maximum is 1 page. Trim it.\n⚠️  Overflow draft: ${draftPath} (nothing was written to the output path). Trim and rerun to write ${pdfPaths.finalPdf}.`;
  const { spawnFn } = makeRouterSpawn({
    "generate-pdf.mjs": { exitCode: 0, stderr },
    "mark-pdf-ready.mjs": { exitCode: 0, stdout: "{}" },
  });
  try {
    const result = await renderAndMarkPdf({ spawnFn, execPath: "node", coreRoot: "/root", pdfPaths, format: "letter", reportNum: "11" });

    assert.equal(result.kind, "render-failed");
    assert.ok(result.error.includes("the over-budget draft is cv-jane-acme-2026-07-26.overflow.pdf"), result.error);
  } finally {
    rmSync(join(dir, ".."), { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: exit 0 with no PDF and nothing on stderr -> render-failed that says so, not a guessed page budget", async () => {
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "10");
  writeFileSync(pdfPaths.html, "<html></html>");
  const { spawnFn, calls } = makeRouterSpawn({
    "generate-pdf.mjs": { exitCode: 0, stderr: "" },
    "mark-pdf-ready.mjs": { exitCode: 0, stdout: JSON.stringify({ changed: true }) },
  });
  try {
    const result = await renderAndMarkPdf({ spawnFn, execPath: "node", coreRoot: "/root", pdfPaths, format: "letter", reportNum: "10" });

    assert.equal(result.kind, "render-failed");
    assert.match(result.error, /reported success but wrote nothing to cv-jane-acme-2026-07-26\.pdf/);
    assert.equal(calls.length, 1, "mark-pdf-ready.mjs must not run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: render succeeds but mark-pdf-ready fails with a parseable error -> rendered with a specific warning", async () => {
  // Given generate-pdf.mjs succeeds but mark-pdf-ready.mjs fails with a --json error
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "4");
  writeFileSync(pdfPaths.html, "<html></html>");
  const { spawnFn } = makeRouterSpawn({
    "generate-pdf.mjs": { exitCode: 0, writes: pdfPaths.finalPdf },
    "mark-pdf-ready.mjs": { exitCode: 2, stdout: JSON.stringify({ error: "No tracker row links report #4", code: "not-found" }) },
  });
  try {
    // When rendering and marking
    const result = await renderAndMarkPdf({ spawnFn, execPath: "node", coreRoot: "/root", pdfPaths, format: "letter", reportNum: "4" });

    // Then the PDF is still reported rendered, but the warning carries mark-pdf-ready's specific error
    assert.equal(result.kind, "rendered");
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /No tracker row links report #4/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: render succeeds but mark-pdf-ready fails with no parseable stdout -> rendered with the generic fallback warning", async () => {
  // Given generate-pdf.mjs succeeds but mark-pdf-ready.mjs crashes before printing any JSON
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "5");
  writeFileSync(pdfPaths.html, "<html></html>");
  const { spawnFn } = makeRouterSpawn({
    "generate-pdf.mjs": { exitCode: 0, writes: pdfPaths.finalPdf },
    "mark-pdf-ready.mjs": { exitCode: 1, stderr: "unexpected crash" },
  });
  try {
    // When rendering and marking
    const result = await renderAndMarkPdf({ spawnFn, execPath: "node", coreRoot: "/root", pdfPaths, format: "letter", reportNum: "5" });

    // Then the PDF is still reported rendered, with the generic fallback
    // warning (no mark.data.error to quote) rather than the crash text
    assert.equal(result.kind, "rendered");
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /tracker's PDF column wasn't updated automatically/);
    assert.match(result.warnings[0], /node mark-pdf-ready\.mjs 5/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: successful render with stderr -> that stderr is surfaced as warnings", async () => {
  // Given generate-pdf.mjs exits cleanly but wrote advisories to stderr — the
  // page-budget overflow and the CV fact check both warn on that channel
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "6");
  writeFileSync(pdfPaths.html, "<html></html>");
  const stderr = [
    "\u26a0\ufe0f  CV is 3 pages; the allowed maximum is 2 pages.",
    "\u26a0\ufe0f  CV fact check warning: cv-web-6.html",
    "  - advisory phrase: world-class",
  ].join("\n");
  const { spawnFn } = makeRouterSpawn({
    "generate-pdf.mjs": { exitCode: 0, stderr, writes: pdfPaths.finalPdf },
    "mark-pdf-ready.mjs": { exitCode: 0, stdout: JSON.stringify({ changed: true }) },
  });
  try {
    // When rendering and marking
    const result = await renderAndMarkPdf({ spawnFn, execPath: "node", coreRoot: "/root", pdfPaths, format: "letter", reportNum: "6" });

    // Then the PDF is reported rendered and every stderr line reaches the caller,
    // one warning per line, rather than being collected and dropped
    assert.equal(result.kind, "rendered");
    assert.equal(result.warnings.length, 3);
    assert.match(result.warnings[0], /CV is 3 pages/);
    assert.match(result.warnings[1], /fact check warning/);
    assert.match(result.warnings[2], /advisory phrase: world-class/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: successful render with empty stderr -> no warnings invented", async () => {
  // Given generate-pdf.mjs exits cleanly having written nothing to stderr
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "7");
  writeFileSync(pdfPaths.html, "<html></html>");
  const { spawnFn } = makeRouterSpawn({
    "generate-pdf.mjs": { exitCode: 0, stderr: "", writes: pdfPaths.finalPdf },
    "mark-pdf-ready.mjs": { exitCode: 0, stdout: JSON.stringify({ changed: true }) },
  });
  try {
    // When rendering and marking
    const result = await renderAndMarkPdf({ spawnFn, execPath: "node", coreRoot: "/root", pdfPaths, format: "letter", reportNum: "7" });

    // Then a clean run still reports zero warnings — blank lines must not
    // become empty warnings the user has to read past
    assert.deepEqual(result, { kind: "rendered", warnings: [] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── writeCvHtml (#2185) ──
//
// The agent no longer writes the tailored CV — it emits it through the
// <<cv-html>> envelope and the backend persists it here. These cases guard the
// handover: the bytes must land verbatim, and a failed write must be reported
// rather than swallowed — a silent failure would render a stale or missing file.

test("writeCvHtml: writes the html verbatim", () => {
  // Given a tailored document with characters a re-encode would mangle
  const dir = makeScratchDir();
  const html = '<!DOCTYPE html>\n<html><head><style>a>b{content:"<<"}</style></head><body>José — 5 &lt; 10</body></html>';
  const paths = { html: join(dir, "cv-web-018.html"), finalPdf: join(dir, "out.pdf") };
  try {
    // When persisting the parsed envelope
    const result = writeCvHtml({ pdfPaths: paths, html });

    // Then the file lands byte-exact. The page format is NOT written here — it
    // goes straight to renderAndMarkPdf, so there is no sidecar to keep in sync.
    assert.equal(result.ok, true);
    assert.equal(readFileSync(paths.html, "utf8"), html);
    assert.deepEqual(readdirSync(dir), ["cv-web-018.html"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writeCvHtml: an unwritable target reports failure instead of continuing", () => {
  // Given an html path whose parent directory does not exist
  const dir = makeScratchDir();
  const paths = {
    html: join(dir, "no-such-dir", "cv.html"),
    finalPdf: join(dir, "out.pdf"),
  };
  try {
    // When persisting
    const result = writeCvHtml({ pdfPaths: paths, html: "<html></html>" });

    // Then it fails fast and says why — the caller must not go on to render
    assert.equal(result.ok, false);
    assert.match(result.error, /cv\.html/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writeCvHtml: an error carrying no path still names a file", () => {
  // Given a write that fails with a non-fs error — no `.path` property (e.g. an
  // oversized-content RangeError). Without the fallback the user is told the CV
  // could not be saved to "undefined".
  const dir = makeScratchDir();
  const paths = { html: join(dir, "cv.html"), finalPdf: join(dir, "out.pdf") };
  try {
    // When persisting a value writeFileSync refuses to serialize
    const result = writeCvHtml({ pdfPaths: paths, html: { not: "a string" } });

    // Then it fails naming the intended file rather than `undefined`
    assert.equal(result.ok, false);
    assert.ok(!result.error.includes("undefined"), `error names no file: ${result.error}`);
    assert.match(result.error, /cv\.html/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── pdfRunOutcome (#2185) ──
//
// The honesty gate. It decides both whether anything is written and whether the
// run is reported as success, so it must never call a run good on thin evidence.

const OK_ENVELOPE = { ok: true, html: "<html></html>", format: "a4", warnings: [] };
const GOOD = { envelope: OK_ENVELOPE, noOutputMessage: null, sawError: false, cleanExit: true, hasPaths: true };

test("pdfRunOutcome: a clean run with a parsed envelope is the only success", () => {
  // Given every signal healthy
  // Then the run proceeds to write and render
  assert.deepEqual(pdfRunOutcome(GOOD), { ok: true });
});

test("pdfRunOutcome: each degraded signal on its own blocks the render", () => {
  // Given one thing wrong at a time — no single failure may be shrugged off
  const degraded = {
    "unparsed envelope": { envelope: { ok: false, error: "never closed" } },
    "missing envelope": { envelope: undefined },
    "dirty exit": { cleanExit: false },
    "stderr error": { sawError: true },
    "no scratch paths": { hasPaths: false },
  };
  for (const [label, override] of Object.entries(degraded)) {
    // When deciding the outcome
    const outcome = pdfRunOutcome({ ...GOOD, ...override });

    // Then it fails with a message, never silently
    assert.equal(outcome.ok, false, `${label} must block the render`);
    assert.ok(outcome.message.length > 0, `${label} must explain itself`);
  }
});

test("pdfRunOutcome: the parser's reason is surfaced, not swallowed", () => {
  // Given the envelope failed for a specific, actionable reason
  const outcome = pdfRunOutcome({ ...GOOD, envelope: { ok: false, error: "the envelope was never closed" } });

  // Then that reason reaches the user — "never closed" and "no envelope at all"
  // are different bugs and the difference is what tells them what to do
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /never closed/);
});

test("pdfRunOutcome: the route's no-output verdict wins over the generic message", () => {
  // Given the caller already decided the CLI produced nothing usable. That is a
  // transport question, so the route owns the wording and passes it in — this
  // module must not carry a second copy of those strings.
  const outcome = pdfRunOutcome({
    ...GOOD,
    envelope: undefined,
    noOutputMessage: "The CLI produced no output — is it installed and authenticated?",
  });

  // Then that message is surfaced verbatim, not replaced by "didn't produce a CV",
  // because "nothing ran" and "ran but fell short" need different advice
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /installed and authenticated/);
});

test("pdfRunOutcome: a no-output verdict outranks an otherwise healthy envelope", () => {
  // Given contradictory signals — a parsed envelope but the route saw no output
  const outcome = pdfRunOutcome({ ...GOOD, noOutputMessage: "nothing came back" });

  // Then it fails closed rather than rendering on the strength of the envelope
  assert.equal(outcome.ok, false);
  assert.equal(outcome.message, "nothing came back");
});

test("writeCvHtml: a shorter re-render leaves no trailing bytes", () => {
  // Given the same report rendered twice, the second CV shorter than the first.
  // route.ts clears no stale scratch file because this function is documented to
  // rewrite the HTML before any render — a claim that rests entirely on
  // writeFileSync truncating. Switch to an append flag, or to a write-then-rename
  // helper, and every other test here stays green while the renderer reads the tail
  // of a previous run's CV.
  const dir = makeScratchDir();
  const paths = { html: join(dir, "cv-web-018.html"), finalPdf: join(dir, "out.pdf") };
  const long = `<!DOCTYPE html><html><body>${"X".repeat(4000)}</body></html>`;
  const short = "<!DOCTYPE html><html><body>short</body></html>";
  try {
    // When the long document is written and then the short one to the same path
    assert.equal(writeCvHtml({ pdfPaths: paths, html: long }).ok, true);
    assert.equal(writeCvHtml({ pdfPaths: paths, html: short }).ok, true);

    // Then the file is exactly the short document, with nothing left over
    const onDisk = readFileSync(paths.html, "utf8");
    assert.equal(onDisk, short);
    assert.ok(!onDisk.includes("XXXX"), "trailing bytes from the earlier write survived");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pdfRunOutcome: a JSON envelope with no HTML still proceeds to the builder", () => {
  const outcome = pdfRunOutcome({
    ...GOOD,
    envelope: { ok: true, kind: "json", payload: { candidate: { name: "Jane Doe" } }, format: "letter", warnings: [] },
  });
  assert.deepEqual(outcome, { ok: true });
});

test("atsPdfPath: the ATS suffix cannot be a styled PDF for a company whose slug ends in ats", () => {
  const acme = "/output/cv-jane-8-acme-2026-07-26.pdf";
  const acmeAtsStyled = "/output/cv-jane-8-acme-ats-2026-07-26.pdf";
  assert.equal(atsPdfPath(acme), "/output/cv-jane-8-acme-2026-07-26.ats.pdf");
  assert.notEqual(atsPdfPath(acme), acmeAtsStyled);
  assert.equal(atsPdfPath(acmeAtsStyled), "/output/cv-jane-8-acme-ats-2026-07-26.ats.pdf");
  const atsCompany = "/output/cv-jane-8-ats-2026-07-26.pdf";
  assert.equal(atsPdfPath(atsCompany), "/output/cv-jane-8-ats-2026-07-26.ats.pdf");
  assert.notEqual(atsPdfPath(atsCompany), atsCompany);
  assert.equal(atsPdfPath(atsPdfPath(acme)), atsPdfPath(acme));
});

test("styledCvNames: a .ats.pdf is never a styled CV, and a lone older -ats- name stays", () => {
  assert.deepEqual(styledCvNames(["cv-jane-8-acme-2026-07-26.ats.pdf"]), []);
  assert.deepEqual(
    styledCvNames([
      "cv-jane-8-acme-2026-07-26.pdf",
      "cv-jane-8-acme-2026-07-26.ats.pdf",
    ]),
    ["cv-jane-8-acme-2026-07-26.pdf"],
  );
  assert.deepEqual(
    styledCvNames(["cv-jane-doe-ats-2026-01-01.pdf"]),
    ["cv-jane-doe-ats-2026-01-01.pdf"],
  );
  assert.deepEqual(
    styledCvNames(["cv-jane-doe-acme-engineer-ats-2026-01-01.pdf"]),
    ["cv-jane-doe-acme-engineer-ats-2026-01-01.pdf"],
  );
  assert.deepEqual(
    styledCvNames([
      "cv-jane-doe-acme-engineer-ats-2026-01-01.pdf",
      "cv-jane-doe-acme-engineer-2026-01-01.pdf",
    ]),
    ["cv-jane-doe-acme-engineer-2026-01-01.pdf"],
  );
});

test("renderAndMarkPdf: a styled rerun with no ATS leaves the previous ATS PDF", async () => {
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "12");
  writeFileSync(pdfPaths.html, "<html>styled</html>");
  const staleAts = join(dir, "output", "cv-jane-acme-ats-2026-07-26.pdf");
  writeFileSync(staleAts, "old-ats");
  const { spawnFn } = makeRouterSpawn({
    "generate-pdf.mjs": { exitCode: 0, writes: pdfPaths.finalPdf },
    "mark-pdf-ready.mjs": { exitCode: 0, stdout: JSON.stringify({ changed: true }) },
  });
  try {
    const result = await renderAndMarkPdf({
      spawnFn,
      execPath: "node",
      coreRoot: "/root",
      pdfPaths,
      format: "letter",
      reportNum: "12",
    });
    assert.equal(result.kind, "rendered");
    assert.equal(readFileSync(staleAts, "utf8"), "old-ats");
    assert.equal(readFileSync(pdfPaths.finalPdf, "utf8"), "%PDF-fake");
    assert.ok(!result.warnings.some((warning) => warning.includes("previous ATS PDF")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: a failed styled render leaves the previous ATS PDF", async () => {
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "13");
  writeFileSync(pdfPaths.html, "<html>styled</html>");
  const staleAts = join(dir, "output", "cv-jane-acme-ats-2026-07-26.pdf");
  writeFileSync(staleAts, "old-ats");
  const spawnFn = () => fakeChild({ exitCode: 1, stderr: "❌ render failed" });
  try {
    const result = await renderAndMarkPdf({
      spawnFn,
      execPath: "node",
      coreRoot: "/root",
      pdfPaths,
      format: "letter",
      reportNum: "13",
    });
    assert.equal(result.kind, "render-failed");
    assert.equal(readFileSync(staleAts, "utf8"), "old-ats");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: an ATS path equal to the styled PDF does not replace that file", async () => {
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "14");
  pdfPaths.finalPdf = join(dir, "output", "cv-jane-ats-2026-07-26.pdf");
  writeFileSync(pdfPaths.html, "<html>styled</html>");
  let generateCalls = 0;
  const spawnFn = (execPath, args) => {
    const script = String(args[0]);
    if (script.endsWith("generate-pdf.mjs")) {
      generateCalls += 1;
      return fakeChild({ exitCode: 0, writes: pdfPaths.finalPdf });
    }
    if (script.endsWith("mark-pdf-ready.mjs")) {
      return fakeChild({ exitCode: 0, stdout: JSON.stringify({ changed: true }) });
    }
    throw new Error(script);
  };
  try {
    const result = await renderAndMarkPdf({
      spawnFn,
      execPath: "node",
      coreRoot: "/root",
      pdfPaths,
      format: "letter",
      reportNum: "14",
      ats: { html: join(dir, "cv-web-14.ats.html"), finalPdf: pdfPaths.finalPdf },
    });
    assert.equal(result.kind, "rendered");
    assert.equal(generateCalls, 1);
    assert.equal(readFileSync(pdfPaths.finalPdf, "utf8"), "%PDF-fake");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: the ATS sibling omits --report and --allow-nonchronological", async () => {
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "8");
  writeFileSync(pdfPaths.html, "<html>styled</html>");
  const atsHtml = join(dir, "cv-web-8.ats.html");
  writeFileSync(atsHtml, "<html>ats</html>");
  const atsPdf = join(dir, "output", "cv-jane-acme-ats-2026-07-26.pdf");
  const { spawnFn, calls } = makeRouterSpawn({
    "generate-pdf.mjs": { exitCode: 0, writes: pdfPaths.finalPdf },
    "mark-pdf-ready.mjs": { exitCode: 0, stdout: JSON.stringify({ changed: true }) },
  });
  try {
    const result = await renderAndMarkPdf({
      spawnFn,
      execPath: "node",
      coreRoot: "/root",
      pdfPaths,
      format: "letter",
      reportNum: "8",
      ats: { html: atsHtml, finalPdf: atsPdf },
    });
    assert.equal(result.kind, "rendered");
    const renders = calls.filter((call) => String(call.args[0]).endsWith("generate-pdf.mjs"));
    assert.equal(renders.length, 2);
    const styled = renders.find((call) => call.args.includes("--report=8"));
    const ats = renders.find((call) => !call.args.some((arg) => String(arg).startsWith("--report")));
    assert.ok(styled);
    assert.ok(ats);
    assert.deepEqual(styled.args.slice(1), [pdfPaths.html, pdfPaths.finalPdf, "--format=letter", "--report=8", "--allow-reorder"]);
    assert.deepEqual(ats.args.slice(1), [atsHtml, atsPdf, "--format=letter", "--allow-reorder"]);
    for (const call of renders) {
      assert.ok(!call.args.includes("--allow-nonchronological"));
      assert.equal(call.opts.windowsHide, true);
      assert.equal(call.opts.env.CAREER_OPS_PDF_SHARED, "1");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("failureReason: keeps the failing line, drops the advisories printed before it", () => {
  // Given stderr where a voice-check warning precedes the real failure
  const stderr = [
    "\u26a0\ufe0f  Voice check warning for cv-web-423.html: an en dash. The build continues.",
    "\u274c PDF generation failed: Fact check failed for cv-web-423.html: non-metric facts absent from sources: employer=X",
  ].join("\n");

  // Then only the failure line is reported
  assert.equal(
    failureReason(stderr),
    "\u274c PDF generation failed: Fact check failed for cv-web-423.html: non-metric facts absent from sources: employer=X",
  );
});

test("failureReason: keeps the detail lines that follow the failure header", () => {
  const stderr = [
    "⚠️  Voice check warning for cv-web-423.html: an en dash. The build continues.",
    "❌ PDF generation failed: Locked section 'education' was modified during tailoring.",
    "Expected (normalized): bs computer science",
    "Found (normalized): phd computer science",
  ].join("\n");

  assert.equal(
    failureReason(stderr),
    [
      "❌ PDF generation failed: Locked section 'education' was modified during tailoring.",
      "Expected (normalized): bs computer science",
      "Found (normalized): phd computer science",
    ].join("\n"),
  );
});

test("renderAndMarkPdf: a failed render with advisories before the failure surfaces only the failure", async () => {
  // Reverting the caller to `error: render.stderr` must fail this test, which the
  // direct failureReason tests above cannot catch.
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "423");
  writeFileSync(pdfPaths.html, "<html></html>");
  const failure = "❌ PDF generation failed: Fact check failed for cv-web-423.html: non-metric facts absent from sources: employer=X";
  const stderr = [
    "⚠️  Voice check warning for cv-web-423.html: an en dash. The build continues.",
    failure,
  ].join("\n");
  const { spawnFn } = makeRouterSpawn({
    "generate-pdf.mjs": { exitCode: 1, stderr },
    "mark-pdf-ready.mjs": { exitCode: 0 },
  });
  try {
    const result = await renderAndMarkPdf({ spawnFn, execPath: "node", coreRoot: "/root", pdfPaths, format: "letter", reportNum: "423" });
    assert.deepEqual(result, { kind: "render-failed", error: failure });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: a failed ATS render warns and the styled PDF still counts", async () => {
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "9");
  writeFileSync(pdfPaths.html, "<html>styled</html>");
  const atsHtml = join(dir, "cv-web-9.ats.html");
  writeFileSync(atsHtml, "<html>ats</html>");
  const staleAts = join(dir, "output", "cv-jane-acme-ats-2026-07-26.pdf");
  writeFileSync(staleAts, "stale-ats");
  let generateCalls = 0;
  const spawnFn = (execPath, args) => {
    const script = String(args[0]);
    if (script.endsWith("generate-pdf.mjs")) {
      generateCalls += 1;
      return fakeChild(generateCalls === 1
        ? { exitCode: 0, writes: pdfPaths.finalPdf }
        : { exitCode: 1, stderr: "ATS renderer exploded" });
    }
    if (script.endsWith("mark-pdf-ready.mjs")) {
      return fakeChild({ exitCode: 0, stdout: JSON.stringify({ changed: true }) });
    }
    throw new Error(script);
  };
  try {
    const result = await renderAndMarkPdf({
      spawnFn,
      execPath: "node",
      coreRoot: "/root",
      pdfPaths,
      format: "letter",
      reportNum: "9",
      ats: { html: atsHtml, finalPdf: join(dir, "output", "cv-jane-acme-ats-2026-07-26.pdf") },
    });
    assert.equal(result.kind, "rendered");
    assert.ok(result.warnings.some((warning) => warning.includes("ATS PDF was not created") && warning.includes("ATS renderer exploded")));
    assert.ok(result.warnings.some((warning) => warning.includes("styled PDF")));
    assert.equal(existsSync(staleAts), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: an ATS exit 0 that writes nothing removes the previous ATS PDF", async () => {
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "10");
  writeFileSync(pdfPaths.html, "<html>styled</html>");
  const atsHtml = join(dir, "cv-web-10.ats.html");
  writeFileSync(atsHtml, "<html>ats</html>");
  const atsPdf = join(dir, "output", "cv-jane-acme-ats-2026-07-26.pdf");
  writeFileSync(atsPdf, "stale-ats");
  let generateCalls = 0;
  const spawnFn = (execPath, args) => {
    const script = String(args[0]);
    if (script.endsWith("generate-pdf.mjs")) {
      generateCalls += 1;
      return fakeChild(generateCalls === 1
        ? { exitCode: 0, writes: pdfPaths.finalPdf }
        : { exitCode: 0 });
    }
    if (script.endsWith("mark-pdf-ready.mjs")) {
      return fakeChild({ exitCode: 0, stdout: JSON.stringify({ changed: true }) });
    }
    throw new Error(script);
  };
  try {
    const result = await renderAndMarkPdf({
      spawnFn,
      execPath: "node",
      coreRoot: "/root",
      pdfPaths,
      format: "letter",
      reportNum: "10",
      ats: { html: atsHtml, finalPdf: atsPdf },
    });
    assert.equal(result.kind, "rendered");
    assert.equal(existsSync(atsPdf), false);
    assert.equal(readFileSync(pdfPaths.finalPdf, "utf8"), "%PDF-fake");
    assert.ok(result.warnings.some((warning) => warning.includes("ATS PDF was not created") && warning.includes("wrote nothing")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// generate-pdf.mjs's stderr when the verifier refuses a render (#1926). With
// a file already at the output path it reports that file as kept, which stops
// being true here.
function verifierRefusal(hadPrevious) {
  return [
    "❌ PDF generation failed: PDF verification failed:",
    "  - the file uses no fonts, so it has no text layer",
    "  - pdftotext extracted 0 non-whitespace character(s); at least 50 expected from selectable text",
    `${hadPrevious ? "The existing PDF was left unchanged" : "Nothing was written to the output path"}, and data/pdf-index.tsv was not updated.`,
  ].join("\n");
}

async function renderWithAts(dir, reportNum, { previousAts, atsChild = null, duringStyled = null, styledStderr = "" }) {
  const pdfPaths = makePdfPaths(dir, reportNum);
  writeFileSync(pdfPaths.html, "<html>styled</html>");
  const atsHtml = join(dir, `cv-web-${reportNum}.ats.html`);
  writeFileSync(atsHtml, "<html>ats</html>");
  const atsPdf = join(dir, "output", "cv-jane-acme-2026-07-26.ats.pdf");
  if (previousAts) writeFileSync(atsPdf, previousAts);
  let generateCalls = 0;
  const spawnFn = (execPath, args) => {
    const script = String(args[0]);
    if (script.endsWith("generate-pdf.mjs")) {
      generateCalls += 1;
      if (generateCalls === 1) duringStyled?.(atsPdf);
      return fakeChild(generateCalls === 1
        ? { exitCode: 0, writes: pdfPaths.finalPdf, stderr: styledStderr }
        : atsChild?.(atsPdf) ?? { exitCode: 1, stderr: verifierRefusal(previousAts !== null) });
    }
    if (script.endsWith("mark-pdf-ready.mjs")) {
      return fakeChild({ exitCode: 0, stdout: JSON.stringify({ changed: true }) });
    }
    throw new Error(script);
  };
  const result = await renderAndMarkPdf({
    spawnFn,
    execPath: "node",
    coreRoot: "/root",
    pdfPaths,
    format: "letter",
    reportNum,
    ats: { html: atsHtml, finalPdf: atsPdf },
  });
  return { result, pdfPaths, atsPdf };
}

test("renderAndMarkPdf: a refused ATS render says the previous ATS PDF was removed", async () => {
  const dir = makeScratchDir();
  try {
    const { result, pdfPaths, atsPdf } = await renderWithAts(dir, "12", { previousAts: "%PDF-1.4 earlier ATS render" });
    assert.equal(result.kind, "rendered");
    assert.equal(readFileSync(pdfPaths.finalPdf, "utf8"), "%PDF-fake");
    assert.equal(existsSync(atsPdf), false);
    const warning = result.warnings.find((w) => w.startsWith("ATS PDF was not created"));
    assert.ok(warning, result.warnings.join("\n"));
    assert.match(warning, /PDF verification failed:\n {2}- the file uses no fonts/);
    assert.match(warning, /The existing PDF was left unchanged, and data\/pdf-index\.tsv was not updated\. cv-jane-acme-2026-07-26\.ats\.pdf was then removed, because the ATS PDF there before this run was built from the earlier CV\. Apply will use the styled PDF\.$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: a refused first ATS render reports no removal", async () => {
  const dir = makeScratchDir();
  try {
    const { result, atsPdf } = await renderWithAts(dir, "13", { previousAts: null });
    assert.equal(result.kind, "rendered");
    assert.equal(existsSync(atsPdf), false);
    const warning = result.warnings.find((w) => w.startsWith("ATS PDF was not created"));
    assert.ok(warning, result.warnings.join("\n"));
    assert.doesNotMatch(warning, /was then removed/);
    assert.ok(!result.warnings.some((w) => w.startsWith("Could not remove")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Another generator can publish the same ATS path while this run is rendering;
// the dashboard's queue only covers its own runs.
for (const [when, previousAts, writer] of [
  ["over the earlier one during the ATS render", "%PDF-1.4 earlier ATS render", "ats"],
  ["for the first time during the ATS render", null, "ats"],
  ["during the styled render", "%PDF-1.4 earlier ATS render", "styled"],
]) {
  test(`renderAndMarkPdf: a refused ATS render keeps an ATS PDF another writer published ${when}`, async () => {
    const dir = makeScratchDir();
    const publish = (file) => writeFileSync(file, "%PDF-1.4 a longer PDF from another generator");
    try {
      const { result, atsPdf } = await renderWithAts(dir, "14", {
        previousAts,
        duringStyled: writer === "styled" ? publish : null,
        atsChild: writer === "ats" ? (file) => { publish(file); return null; } : null,
      });
      assert.equal(result.kind, "rendered");
      assert.equal(readFileSync(atsPdf, "utf8"), "%PDF-1.4 a longer PDF from another generator");
      const warning = result.warnings.find((w) => w.startsWith("ATS PDF render did not succeed: "));
      assert.ok(warning, result.warnings.join("\n"));
      assert.match(warning, /cv-jane-acme-2026-07-26\.ats\.pdf was written while this run was rendering, so it was kept\. Apply will use the styled PDF\.$/);
      assert.doesNotMatch(warning, /removed/);
      assert.ok(!result.warnings.some((w) => w.includes("was not created")), result.warnings.join("\n"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("renderAndMarkPdf: a delivered ATS PDF's advisories are reported under its name", async () => {
  const dir = makeScratchDir();
  try {
    const { result, atsPdf } = await renderWithAts(dir, "15", {
      previousAts: null,
      styledStderr: "⚠️  styled advisory",
      atsChild: (file) => ({ exitCode: 0, writes: file, stderr: "⚠️  PDF not verified: pdffonts not found on PATH\n\n⚠️  second advisory\n" }),
    });
    assert.equal(existsSync(atsPdf), true);
    assert.deepEqual(result, {
      kind: "rendered",
      warnings: [
        "⚠️  styled advisory",
        "cv-jane-acme-2026-07-26.ats.pdf: ⚠️  PDF not verified: pdffonts not found on PATH",
        "cv-jane-acme-2026-07-26.ats.pdf: ⚠️  second advisory",
      ],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: a new ATS PDF replaces the previous file", async () => {
  const dir = makeScratchDir();
  const pdfPaths = makePdfPaths(dir, "11");
  writeFileSync(pdfPaths.html, "<html>styled</html>");
  const atsHtml = join(dir, "cv-web-11.ats.html");
  writeFileSync(atsHtml, "<html>ats</html>");
  const atsPdf = join(dir, "output", "cv-jane-acme-ats-2026-07-26.pdf");
  writeFileSync(atsPdf, "stale-ats");
  let generateCalls = 0;
  const spawnFn = (execPath, args) => {
    const script = String(args[0]);
    if (script.endsWith("generate-pdf.mjs")) {
      generateCalls += 1;
      return fakeChild(generateCalls === 1
        ? { exitCode: 0, writes: pdfPaths.finalPdf }
        : { exitCode: 0, writes: atsPdf });
    }
    if (script.endsWith("mark-pdf-ready.mjs")) {
      return fakeChild({ exitCode: 0, stdout: JSON.stringify({ changed: true }) });
    }
    throw new Error(script);
  };
  try {
    const result = await renderAndMarkPdf({
      spawnFn,
      execPath: "node",
      coreRoot: "/root",
      pdfPaths,
      format: "letter",
      reportNum: "11",
      ats: { html: atsHtml, finalPdf: atsPdf },
    });
    assert.equal(result.kind, "rendered");
    assert.equal(readFileSync(atsPdf, "utf8"), "%PDF-fake");
    assert.ok(!result.warnings.some((warning) => warning.includes("ATS PDF was not created")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("failureReason: no failure marker -> whole stderr; empty -> generic message", () => {
  assert.equal(failureReason("boom"), "boom");
  assert.equal(failureReason(""), "PDF rendering failed.");
});

// --- rejected drafts (#10958) ---

function rejectedRun() {
  const root = mkdtempSync(join(tmpdir(), "co-rejected-draft-"));
  const scratch = join(root, "scratch");
  mkdirSync(scratch);
  const pdfPaths = {
    html: join(scratch, "cv-web-018.html"),
    finalPdf: join(root, "output", "cv-jane-doe-018-acme-2027-01-02.pdf"),
    rejectedDraft: join(root, "output", "diagnostics", "018-acme-cv-draft-2027-01-02.html"),
  };
  writeFileSync(pdfPaths.html, "<p>tailored</p>");
  return { root, scratch, pdfPaths };
}

test("renderAndMarkPdf: a rejected CV keeps its draft and still cleans the scratch copy", async () => {
  const { root, scratch, pdfPaths } = rejectedRun();
  try {
    const result = await renderAndMarkPdf({
      spawnFn: () => fakeChild({ stderr: '❌ Banned phrase: "proven track record"', exitCode: 1 }),
      execPath: "node", coreRoot: root, dataRoot: root, pdfPaths, format: "a4", reportNum: "018",
    });
    assert.equal(result.kind, "render-failed");
    assert.equal(result.draft, pdfPaths.rejectedDraft);
    assert.equal(readFileSync(pdfPaths.rejectedDraft, "utf8"), "<p>tailored</p>");
    assert.deepEqual(readdirSync(scratch), []);
    const message = renderFailedMessage(result);
    assert.match(message, /proven track record/);
    assert.match(message, /output\/diagnostics\/018-acme-cv-draft-2027-01-02\.html$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: a delivered CV leaves no rejected draft", async () => {
  const { root, pdfPaths } = rejectedRun();
  mkdirSync(join(root, "output"));
  try {
    const result = await renderAndMarkPdf({
      spawnFn: (_bin, args) => String(args[0]).endsWith("generate-pdf.mjs")
        ? fakeChild({ writes: pdfPaths.finalPdf })
        : fakeChild({ stdout: "{}" }),
      execPath: "node", coreRoot: root, dataRoot: root, pdfPaths, format: "a4", reportNum: "018",
    });
    assert.equal(result.kind, "rendered");
    assert.equal(existsSync(join(root, "output", "diagnostics")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("keepRejectedDraft: a second rejection does not overwrite a draft the user edited", () => {
  const { root, pdfPaths } = rejectedRun();
  try {
    assert.equal(keepRejectedDraft(pdfPaths, root), pdfPaths.rejectedDraft);
    writeFileSync(pdfPaths.rejectedDraft, "<p>edited by hand</p>");
    const second = keepRejectedDraft(pdfPaths, root);
    assert.equal(second, pdfPaths.rejectedDraft.replace(/\.html$/, "-2.html"));
    assert.equal(readFileSync(pdfPaths.rejectedDraft, "utf8"), "<p>edited by hand</p>");
    assert.equal(readFileSync(second, "utf8"), "<p>tailored</p>");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("keepRejectedDraft: a draft that cannot be written is null, not a throw", () => {
  const { root, pdfPaths } = rejectedRun();
  const logged = console.error;
  console.error = () => {};
  try {
    writeFileSync(join(root, "output"), "a file where the folder should be");
    assert.equal(keepRejectedDraft(pdfPaths, root), null);
  } finally {
    console.error = logged;
    rmSync(root, { recursive: true, force: true });
  }
});

test("renderAndMarkPdf: a data folder that went missing is not created again", async () => {
  const { root, pdfPaths } = rejectedRun();
  rmSync(root, { recursive: true, force: true });
  const result = await renderAndMarkPdf({
    spawnFn: () => { throw new Error("renderer started"); },
    execPath: "node", coreRoot: root, dataRoot: root, pdfPaths, format: "a4", reportNum: "018",
  });
  const recreated = existsSync(root);
  rmSync(root, { recursive: true, force: true });
  assert.equal(result.kind, "render-failed");
  assert.equal("draft" in result, false);
  assert.equal(recreated, false);
});

for (const linked of ["output", join("output", "diagnostics")]) {
  test(`keepRejectedDraft: a ${linked} linked outside the data folder gets no draft`, (t) => {
    const { root, pdfPaths } = rejectedRun();
    const outside = mkdtempSync(join(tmpdir(), "co-draft-outside-"));
    const logged = console.error;
    console.error = () => {};
    try {
      mkdirSync(join(root, linked, ".."), { recursive: true });
      try {
        symlinkSync(outside, join(root, linked), "junction");
      } catch {
        t.skip("symlinks not permitted here");
        return;
      }
      assert.equal(keepRejectedDraft(pdfPaths, root), null);
      assert.deepEqual(readdirSync(outside), []);
    } finally {
      console.error = logged;
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
}

test("keepRejectedDraft: a data folder reached through a link still keeps the draft", (t) => {
  const { root } = rejectedRun();
  const link = `${root}-link`;
  const pdfPaths = {
    html: join(link, "scratch", "cv-web-018.html"),
    rejectedDraft: join(link, "output", "diagnostics", "018-acme-cv-draft-2027-01-02.html"),
  };
  try {
    try {
      symlinkSync(root, link, "junction");
    } catch {
      t.skip("symlinks not permitted here");
      return;
    }
    assert.equal(keepRejectedDraft(pdfPaths, link), pdfPaths.rejectedDraft);
    assert.equal(readFileSync(pdfPaths.rejectedDraft, "utf8"), "<p>tailored</p>");
  } finally {
    rmSync(link, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("renderFailedMessage: a long reason is cut before the draft path, and no draft adds nothing", () => {
  const draft = "/r/output/diagnostics/018-acme-cv-draft-2027-01-02.html";
  const message = renderFailedMessage({ kind: "render-failed", error: "x".repeat(3000), draft });
  assert.equal(message.length, 1500);
  assert.match(message, /018-acme-cv-draft-2027-01-02\.html$/);
  assert.equal(renderFailedMessage({ kind: "render-failed", error: "why" }), "why");
});
