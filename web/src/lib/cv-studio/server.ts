import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { careerOpsRoot, findReportFile, isRegularContainedFile, pdfPathStatusForReport, rootScript } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { dataFolderMissingMessage, unsafeDataRootMessage } from "@/lib/core/data-root.mjs";
import { atomicWrite } from "@/lib/core/safe-write";
import { resolvePdfIndexPath } from "@/lib/core/pdf-index";
import { matchesTailoredCv, sortNewestFirst } from "@/lib/apply/cv-match.mjs";
import { markTrackerReady, spawnGeneratePdf, undeliveredRenderError } from "@/lib/pdf-render.mjs";
import { escapeHtml, htmlText, parseBlocks, renderBlocks, type BlockTree } from "./html-blocks.mjs";
import { parseBaseCv } from "./base-cv.mjs";
import { unsupportedClaims } from "./rewrite.mjs";
import { withPdfExport } from "./put-order.mjs";
import { restoreFullPdfIndex } from "./restore-pdf.mjs";
import { isInlineCapture, pickJobDescription, type JobDescription } from "./reference.mjs";
import { readDataRootFile } from "./data-root-read.mjs";
import { buildStudioDoc, emptyEdits, parseEdits, resolveStudio, type StudioDoc, type StudioEdits } from "./studio.mjs";

const EDITED_SUFFIX = "-edited";

export function missingDataFolderMessage(): string | null {
  let root: string;
  try {
    root = careerOpsRoot();
  } catch (err) {
    const unsafe = unsafeDataRootMessage(err);
    if (!unsafe) throw err;
    return unsafe;
  }
  return fs.existsSync(root) ? null : dataFolderMissingMessage(root);
}

export type PdfExportFailure = { ok: false; error: string };

export type StudioLoad =
  | { ok: true; reportNum: string; trackerRow?: string; company: string; file: string; tree: BlockTree; doc: StudioDoc; edits: StudioEdits; revision: string; stale: boolean; hasBase: boolean; pdfExport: PdfExportFailure | null }
  | { ok: false; reason: "no-report" | "no-tailored-cv" | "unreadable-layout" };

type KeywordMatch = { extractKeywords: (report: string) => string[]; keywordCount: (keyword: string, text: string) => number };

async function coreModule<T>(name: string): Promise<T> {
  return import(/* webpackIgnore: true */ pathToFileURL(rootScript(name)).href) as Promise<T>;
}

function reportIdentity(n: string) {
  const file = findReportFile(n);
  if (!file) return null;
  const m = path.basename(file).match(/^(\d+)-(.+?)-\d{4}-\d{2}-\d{2}\.md$/);
  const reportNum = (m?.[1] ?? n).replace(/^0+(?=\d)/, "").padStart(3, "0");
  return { file, reportNum, slug: m?.[2] ?? "" };
}

function originalOf(htmlPath: string) {
  return htmlPath.replace(new RegExp(`${EDITED_SUFFIX}\\.html$`), ".html");
}

/**
 * The tailored HTML for a report: the HTML path recorded in data/pdf-index.tsv
 * when it sits inside output/, or the sibling of the recorded PDF. Only
 * reports without an index row use a filename match. Studio edits the
 * original the tailor wrote.
 */
async function findTailoredHtml(reportNum: string, slug: string): Promise<string | null> {
  const dir = path.join(careerOpsRoot(), "output");
  const indexed = await pdfPathStatusForReport(reportNum);
  if ("html" in indexed && indexed.html) {
    const candidate = originalOf(indexed.html);
    const name = path.basename(candidate).toLowerCase();
    if (name.endsWith(".html") && !name.endsWith(`${EDITED_SUFFIX}.html`) && isRegularContainedFile(candidate, dir)) return candidate;
  }
  if (indexed.status === "found") {
    const sibling = originalOf(indexed.path.replace(/\.pdf$/i, ".html"));
    if (isRegularContainedFile(sibling, dir)) return sibling;
  }
  // An indexed report must not borrow another application's matching HTML
  // when its own files are missing or rejected. Keep guessing for legacy rows only.
  if (indexed.status !== "not-found") return null;
  if (!slug) return null;
  let files: string[];
  try {
    files = fs
      .readdirSync(dir)
      .filter((f) => {
        const name = f.toLowerCase();
        return name.endsWith(".html") && !name.endsWith(`${EDITED_SUFFIX}.html`) && !name.endsWith("-ats.html");
      })
      .filter((f) => matchesTailoredCv(f.toLowerCase(), slug))
      .filter((f) => isRegularContainedFile(path.join(dir, f), dir));
  } catch {
    return null;
  }
  const sorted = sortNewestFirst(dir, files);
  return sorted.length ? path.join(dir, sorted[0]) : null;
}

function editsPath(reportNum: string) {
  return path.join(careerOpsRoot(), ".career-ops-web", "cv-studio", `${reportNum}.json`);
}

function companyOf(reportText: string, slug: string) {
  return reportText.match(/^#\s.*?:\s*(.+?)\s+(?:--|—|–)\s+/m)?.[1]?.trim() ?? slug;
}

export async function loadStudio(n: string): Promise<StudioLoad> {
  if (!/^\d+$/.test(n)) return { ok: false, reason: "no-report" };
  const id = reportIdentity(n);
  if (!id) return { ok: false, reason: "no-report" };
  // n is the tracker row; the manifest is keyed by report number, and the two
  // differ once a row is deleted or reports are renumbered (#1733).
  const file = await findTailoredHtml(id.reportNum, id.slug);
  if (!file) return { ok: false, reason: "no-tailored-cv" };

  const html = readDataRootText(file);
  const tree = parseBlocks(html);
  if (!tree.sections.some((s) => s.items.some((i) => i.bullets.length))) return { ok: false, reason: "unreadable-layout" };

  const reportText = readDataRootText(id.file);
  const km = await coreModule<KeywordMatch>("keyword-match");
  const keywords = km.extractKeywords(reportText);
  const keywordsIn = (text: string) => keywords.filter((k) => km.keywordCount(k, text) > 0);

  let cvMd = "";
  try {
    cvMd = readDataRootText(path.join(careerOpsRoot(), "cv.md"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const base = parseBaseCv(cvMd, await coreModule("lib/cv-markdown"));

  const bulletIds = tree.sections.flatMap((s) => s.items.flatMap((i) => i.bullets.map((b) => b.id)));
  const itemIds = tree.sections.flatMap((s) => s.items.map((i) => i.id));
  const items = new Map(tree.sections.flatMap((s) => s.items.map((i) => [i.id, i] as const)));
  const itemText = (itemId: string) => {
    const item = items.get(itemId)!;
    let out = html.slice(item.start, item.end);
    for (const b of [...item.bullets].reverse()) out = out.slice(0, b.start - item.start) + out.slice(b.end - item.start);
    return htmlText(out);
  };
  let withoutStyle = renderBlocks(tree, { hidden: new Set([...itemIds, ...bulletIds]), order: {}, text: {} });
  // Drop <style> blocks until stable so nested markers cannot leave a live tag.
  for (let prev = null; withoutStyle !== prev; ) {
    prev = withoutStyle;
    withoutStyle = withoutStyle.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  }
  const fixedText = htmlText(withoutStyle);

  const sourceHash = crypto.createHash("sha256").update(html).digest("hex").slice(0, 16);
  const doc = buildStudioDoc({ tree, base, keywords, sourceHash, keywordsIn, itemText, fixedText });

  const stored = readEdits(id.reportNum, sourceHash);
  const { raw, edits, stale } = stored;
  const pdfExport = stale ? null : readPdfExport(raw);
  return { ok: true, reportNum: id.reportNum, trackerRow: n, company: companyOf(reportText, id.slug), file: path.relative(path.join(careerOpsRoot(), "output"), file).split(path.sep).join("/"), tree, doc, edits, revision: revisionOf(stored), stale, hasBase: base.entries.length > 0 || base.summary !== null, pdfExport };
}

function readEdits(reportNum: string, sourceHash: string) {
  let raw: unknown = null;
  try {
    raw = JSON.parse(fs.readFileSync(editsPath(reportNum), "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  return { raw, ...(parseEdits(raw, sourceHash) ?? { edits: emptyEdits(sourceHash), stale: false }) };
}

/** Short id of a set of edits. A save sends back the one it started from, so a second tab cannot replace edits it never saw. */
export function editsRevision(edits: StudioEdits): string {
  return crypto.createHash("sha256").update(JSON.stringify(edits)).digest("hex").slice(0, 16);
}

// Edits made for another version of the CV keep their own revision. Read as
// empty edits, they would match a tab that loaded before any edit was saved.
function revisionOf({ raw, edits, stale }: ReturnType<typeof readEdits>): string {
  const own = stale ? parseEdits(raw, (raw as StudioEdits).sourceHash) : null;
  return editsRevision(own?.edits ?? edits);
}

/** The revision on disk right now. Synchronous, so the caller can compare it and write with no await in between. */
export function storedEditsRevision(reportNum: string, sourceHash: string): string {
  return revisionOf(readEdits(reportNum, sourceHash));
}

function readPdfExport(raw: unknown): PdfExportFailure | null {
  const flag = raw && typeof raw === "object" ? (raw as { pdfExport?: { ok?: unknown; error?: unknown } }).pdfExport : null;
  if (flag && flag.ok === false && typeof flag.error === "string" && flag.error.length > 0) return { ok: false, error: flag.error };
  return null;
}

export function saveEdits(reportNum: string, edits: StudioEdits, pdfExport?: PdfExportFailure | null) {
  const file = editsPath(reportNum);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let stored: PdfExportFailure | null = null;
  if (pdfExport === undefined) {
    try {
      stored = readPdfExport(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
  atomicWrite(file, JSON.stringify(withPdfExport(edits, stored, pdfExport), null, 2) + "\n");
}

/** Write the PDF result onto the draft already on disk. A save that landed during the render keeps its edits. */
export function recordPdfExport(reportNum: string, pdfExport: PdfExportFailure | null) {
  const file = editsPath(reportNum);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    return;
  }
  if (!raw || typeof raw !== "object") return;
  atomicWrite(file, JSON.stringify(withPdfExport(raw, null, pdfExport), null, 2) + "\n");
}

type IndexLock = {
  withPipelineLock?: (
    target: string,
    fn: () => FullPdfRestore,
    options?: { timeoutMs?: number; retryMs?: number },
  ) => Promise<FullPdfRestore>;
};

type FullPdfRestore = { restored: boolean; reason?: "missing" | "changed" };

/**
 * Point Apply back at the full PDF after Reset, when that file is still on disk.
 * `claim` runs under the index lock right before the index is written, with no
 * await in between. When it returns false nothing is written.
 */
export async function restoreIndexedFullPdf(reportNum: string, claim: () => boolean = () => true): Promise<FullPdfRestore> {
  const indexPath = await resolvePdfIndexPath();
  if (!indexPath || !fs.existsSync(indexPath)) return { restored: false };
  // generate-pdf.mjs holds this same lock while it rewrites the index.
  const lockFile = path.join(resolveCodeRoot(process.cwd(), process.env), "pipeline-lock.mjs");
  const mod = (await import(/* webpackIgnore: true */ pathToFileURL(lockFile).href)) as IndexLock;
  if (typeof mod.withPipelineLock !== "function") throw new Error("pipeline-lock.mjs has no withPipelineLock");
  const timeoutMs = Number(process.env.CAREER_OPS_WEB_LOCK_TIMEOUT_MS) || 5_000;
  return mod.withPipelineLock(indexPath, () => {
    const text = fs.readFileSync(indexPath, "utf8");
    const root = careerOpsRoot();
    const outputDir = path.resolve(root, "output");
    const result = restoreFullPdfIndex(text, reportNum, (rel) => {
      const abs = path.resolve(root, rel);
      return abs.startsWith(`${outputDir}${path.sep}`) && isRegularContainedFile(abs, outputDir);
    });
    if (!result.restored) return { restored: false, reason: result.reason };
    if (!claim()) return { restored: false, reason: "changed" };
    atomicWrite(indexPath, result.text.endsWith("\n") ? result.text : `${result.text}\n`);
    return { restored: true };
  }, { timeoutMs, retryMs: 50 });
}

type JdArchiveCore = Parameters<typeof pickJobDescription>[0]["archive"];
type JdCaptureCore = { findCaptureForReport?: (jdsDir: string, reportNum: string, opts: { companySlug?: string; companyName?: string | null }) => { path: string; filename: string; ext: string } | null; companyNameFromReport?: (reportText: string) => string | null };

export type StudioReferenceLoad = { reportText: string | null; jd: JobDescription } | { error: true };

/**
 * The archived job description and report for the reference panel. Read once
 * per page load, never per edit. A failure to read them leaves the editor
 * working: the panel says the reference could not be read.
 */
export async function loadStudioReference(n: string): Promise<StudioReferenceLoad> {
  try {
    const id = /^\d+$/.test(n) ? reportIdentity(n) : null;
    if (!id) return { reportText: null, jd: { kind: "missing", reason: "no-report" } };
    const reportText = readDataRootText(id.file);
    const archive = await coreModule<Partial<JdArchiveCore>>("check-jd-archive");
    const captures = await coreModule<JdCaptureCore>("jd-capture");
    const { extractStrippedJdSection, hasEmbeddedJdArchive, detectJdSectionMarker } = archive;
    if (typeof extractStrippedJdSection !== "function" || typeof hasEmbeddedJdArchive !== "function" || typeof detectJdSectionMarker !== "function" || typeof captures.findCaptureForReport !== "function") return { error: true };
    let capture: { file: string; ext: string; text: string | null } | null = null;
    const jdsDir = path.join(careerOpsRoot(), "jds");
    // The report-number lookup check-jd-archive.mjs uses (number plus company
    // slug). A capture linked only from the tracker's notes is not looked up.
    // Only read when the report's own section is not an archive.
    // id.slug is the report file name's slug, which is folded; the frontmatter
    // name is what the capture was named from, so both spellings resolve.
    const companyName = typeof captures.companyNameFromReport === "function" ? captures.companyNameFromReport(reportText) : null;
    const found = hasEmbeddedJdArchive(reportText) ? null : captures.findCaptureForReport(jdsDir, id.reportNum, { companySlug: id.slug, companyName });
    if (found && isRegularContainedFile(found.path, jdsDir)) {
      capture = { file: found.filename, ext: found.ext, text: isInlineCapture(found.ext, 0) ? readCaptureText(found.path) : null };
    }
    return { reportText, jd: pickJobDescription({ reportText, archive: { extractStrippedJdSection, hasEmbeddedJdArchive, detectJdSectionMarker }, capture }) };
  } catch {
    return { error: true };
  }
}

/**
 * A jds/ capture's text, or null when it is gone, is a link, is not a regular
 * file or is over the inline cap. The read itself lives in data-root-read.mjs so
 * the capture panel and the document loader below cannot drift apart; any other
 * read error (EACCES, EIO) is still thrown, so the panel says the reference
 * could not be read instead of calling the capture an unsupported format. A
 * capture is never read through a link: the panel checked this exact file.
 */
function readCaptureText(file: string): string | null {
  const read = readDataRootFile(file, {
    accept: (stat) => isInlineCapture(path.extname(file), stat.size),
  });
  return read.status === "ok" ? read.text : null;
}

/**
 * A studio document's text, read under the same handle rule. A symlink is read,
 * because every other cv.md reader in core reads it too and a linked cv.md is a
 * setup people rely on; the data root is the user's own directory. The capture
 * reader above stays strict, because it already checked that exact file.
 *
 * A refusal is an error the route can show, not an empty document: `missing`
 * keeps the ENOENT shape, because an absent cv.md is valid (a studio opened
 * before onboarding) while a link loop or a non-file is not.
 */
function readDataRootText(file: string): string {
  const read = readDataRootFile(file, { refuseLinks: false });
  if (read.status === "ok") return read.text;
  const why =
    read.status === "missing"
      ? "it does not exist"
      : read.status === "link"
        ? "it is a link that does not resolve to a file"
        : "it is not a regular file";
  const err = new Error(`refusing to read ${path.basename(file)}: ${why}`) as NodeJS.ErrnoException;
  err.code = read.status === "missing" ? "ENOENT" : "ELOOP";
  throw err;
}

export async function keywordsInText(n: string, text: string): Promise<string[] | null> {
  const id = reportIdentity(n);
  if (!id) return null;
  const km = await coreModule<KeywordMatch>("keyword-match");
  return km.extractKeywords(readDataRootText(id.file)).filter((k) => km.keywordCount(k, text) > 0);
}

type VerifyCvFacts = {
  verifyFacts: (text: string, opts: { sourcePaths: string[]; configPath: string }) => Parameters<typeof unsupportedClaims>[0];
  auditClaims: (text: string, sourceText: string) => Parameters<typeof unsupportedClaims>[1];
  crossEntryToolClaims: (text: string, originalText: string, cvMarkdown: string) => string[];
  droppedMetricClaims: (text: string, originalText: string) => string[];
};

type CvVoice = {
  voiceIssues: (generated: string, source: string) => { kind: string; value: string }[];
  voiceDashWarning: (issues: { kind: string; value: string }[], label?: string) => string | null;
  candidateOwnWords: (root: string) => string;
};

/** Claims and stock wording that discard a rewrite, plus a long-dash warning that does not. */
export async function unsupportedRewriteClaims(text: string, bulletText: string): Promise<{ claims: string[]; warning: string | null }> {
  const root = careerOpsRoot();
  const { verifyFacts, auditClaims, crossEntryToolClaims, droppedMetricClaims } = await coreModule<VerifyCvFacts>("verify-cv-facts");
  const voice = await coreModule<CvVoice>("cv-voice");
  const cvPath = path.join(root, "cv.md");
  // Checked as the list item it will render as: the PDF gate anchors each
  // <li> to its source bullet (bullet drift, #1411), and a bare string is not
  // a list item, so a rewrite that changed the verb would pass here and then
  // block the render on save.
  const cv = verifyFacts(`<ul><li>${escapeHtml(text)}</li></ul>`, { sourcePaths: [cvPath, path.join(root, "article-digest.md")], configPath: path.join(root, "config", "cv-facts.json") });
  // Wording evidence is cv.md, same as the PDF gate. The tailored bullet is
  // not the candidate's own words. The fact audit below stays on this bullet.
  let cvText = "";
  try {
    cvText = readDataRootText(cvPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const issues = voice.voiceIssues(text, `${cvText}\n${voice.candidateOwnWords(root)}`);
  const tells = issues.filter((issue) => issue.kind === "banned-phrase").map((issue) => issue.value);
  const claims = [...new Set([...unsupportedClaims(cv, auditClaims(text, bulletText)), ...tells])];
  // A tool cv.md names only under another entry is accepted with a warning (#9916).
  const borrowed = crossEntryToolClaims(text, bulletText, cvText);
  const borrowedWarning = borrowed.length ? `cv.md names ${borrowed.join(", ")}, but not under the entry this bullet comes from. Check you used it in this role before keeping the rewrite.` : null;
  // A metric the bullet states and the rewrite leaves out is accepted with a warning (#9917).
  const dropped = droppedMetricClaims(text, bulletText);
  const droppedWarning = dropped.length ? `This version leaves out ${dropped.join(", ")}.` : null;
  return { claims, warning: [voice.voiceDashWarning(issues), borrowedWarning, droppedWarning].filter(Boolean).join(" ") || null };
}

export type RenderOutcome = { ok: true; pdf: string; indexed: boolean; warnings: string[] } | { ok: false; error: string };

/**
 * Write the edited CV beside the original and render it through the same
 * generate-pdf.mjs the pdf flow uses, so the fact gate runs on every edit and
 * data/pdf-index.tsv points Apply at the edited PDF. `indexed` is false when
 * the render succeeded but the index still names another PDF.
 */
async function currentTailoredFile(n: string): Promise<string | null> {
  if (!/^\d+$/.test(n)) return null;
  const id = reportIdentity(n);
  if (!id) return null;
  const file = await findTailoredHtml(id.reportNum, id.slug);
  if (!file) return null;
  return path.relative(path.join(careerOpsRoot(), "output"), file).split(path.sep).join("/");
}

export async function renderEditedPdf(load: Extract<StudioLoad, { ok: true }>, edits: StudioEdits): Promise<RenderOutcome> {
  const root = careerOpsRoot();
  const currentFile = await currentTailoredFile(load.trackerRow ?? load.reportNum);
  if (currentFile !== load.file) return { ok: false, error: "changed" };
  const { view, added } = resolveStudio(load.doc, edits);
  const html = renderBlocks(load.tree, view, { added });
  const outDir = path.join(root, "output");
  const sourceMtime = fs.statSync(path.join(outDir, load.file)).mtimeMs;
  const editedStem = path.join(outDir, load.file.replace(/\.html$/i, EDITED_SUFFIX));
  const editedHtml = `${editedStem}.html`;
  const editedPdf = `${editedStem}.pdf`;
  const previousHtml = fs.existsSync(editedHtml) ? fs.readFileSync(editedHtml, "utf8") : null;
  atomicWrite(editedHtml, html);
  const format = /size:\s*a4/i.test(html) ? "a4" : "letter";
  const render = await spawnGeneratePdf({ spawnFn: spawn, execPath: process.execPath, coreRoot: resolveCodeRoot(process.cwd(), process.env), dataRoot: root, html: editedHtml, finalPdf: editedPdf, format, reportNum: load.reportNum, sourceMtime });
  // A render over a warn-only page budget exits 0 but leaves nothing at
  // editedPdf (the PDF went to a sibling .overflow.pdf draft, #6377), so the
  // exit code alone would keep an HTML and mark the tracker ready for a PDF
  // that was never written. Delivery is the file landing, same as the pdf run.
  if (!render.delivered) {
    if (previousHtml === null) fs.rmSync(editedHtml, { force: true });
    else atomicWrite(editedHtml, previousHtml);
    return { ok: false, error: undeliveredRenderError(render, editedPdf) };
  }
  const warnings = render.stderr.split("\n").map((l: string) => l.trim()).filter(Boolean);
  // If source arbitration kept a newer render's manifest row, surface this as
  // the changed-CV outcome rather than reporting delivery success with
  // indexed: false.
  if (warnings.some((w) => w.startsWith("⚠️  Manifest not updated:") && w.includes("already recorded another PDF"))) {
    return { ok: false, error: "changed" };
  }
  const mark = await markTrackerReady({ spawnFn: spawn, execPath: process.execPath, coreRoot: resolveCodeRoot(process.cwd(), process.env), dataRoot: root, reportNum: load.reportNum });
  if (!mark.ok) warnings.push(`PDF rendered, but the tracker's PDF column was not updated${mark.data?.error ? `: ${mark.data.error}` : "."}`);
  const index = await pdfPathStatusForReport(load.reportNum);
  return { ok: true, pdf: path.basename(editedPdf), indexed: index.status === "found" && index.path === path.resolve(editedPdf), warnings };
}
