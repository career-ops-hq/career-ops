/**
 * kit-cv-pdf.mjs: render an application kit's tailored CV to PDF (#8918).
 *
 * The kit's Markdown becomes the build-cv-html.mjs payload (kit-cv-payload.mjs),
 * then goes the same way as a Pipeline PDF: materializeTailoredCv builds the
 * HTML with the user's resolved template and runs the title and structure
 * checks, and generate-pdf.mjs renders it with the CV fact gate, the locked
 * sections and the profile's page budget.
 *
 * The page budget is strict here. A kit CV over cv.max_pages is refused with
 * the generator's own error line and nothing is left in output/: no PDF and no
 * overflow draft. Trimming it is the user's call, so this module never drops
 * content to make it fit.
 *
 * Plain .mjs with `spawnFn` injected, like pdf-render.mjs, so `node --test`
 * can drive it with a fake renderer.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { kitMarkdownToPayload } from "./kit-cv-payload.mjs";
import { loadYaml } from "./core/yaml-document.mjs";
import { coreProfileEnv } from "./core/profile-path.mjs";
import { slugify } from "./pdf-paths.mjs";
import { materializeTailoredCv } from "./cv-from-json.mjs";
import { failureReason, spawnGeneratePdf, undeliveredRenderError } from "./pdf-render.mjs";

/** Kit ids are written by the application-kit route: a timestamp and a company slug. */
export const KIT_ID_RE = /^[a-z0-9-]{1,120}$/;

/** The start of the error for a kit CV the builder cannot read; the reason follows. */
export const UNREADABLE_KIT_CV =
  "This tailored CV is not in a layout the PDF builder can read without leaving something out.";

/**
 * The candidate's name from config/profile.yml text, slugged for the PDF file
 * name. Goes through loadYaml(), so a BOM-prefixed profile parses and an empty
 * or comment-only one is an empty profile ("candidate"), not an error.
 * Malformed YAML still throws: that profile is the user's to fix.
 * @param {string} text
 * @returns {string}
 */
export function candidateSlugFromProfile(text) {
  const doc = /** @type {any} */ (loadYaml(text));
  const name = doc?.candidate?.full_name;
  const slug = typeof name === "string" ? slugify(name) : "";
  return slug || "candidate";
}

/**
 * Kit PDFs live in their own folder under output/. Every lookup that finds "the
 * CV" for an application by file name (the dashboard's output/cv-*.pdf glob, the
 * web's Apply and View CV resolvers) reads output/ itself and not its
 * subfolders, so a kit's draft is never handed to another application.
 */
export const KIT_PDF_DIR = "output/kits";

/** A kit PDF path as the kit records it: data-root-relative, forward slashes. */
export const KIT_PDF_REL_RE = /^output\/kits\/cv-[a-z0-9-]+-kit-[a-z0-9-]+\.pdf$/;

/**
 * Where a kit's PDF, its scratch HTML and the backup of its previous PDF go
 * (beside the PDF, under a name Open PDF refuses).
 * One PDF per kit, so Regenerate replaces it and two kits for the same company
 * never share a file. `recorded` is the path the kit already records: when it
 * is this kit's PDF it is reused, so a change to the profile's name does not
 * leave the old file behind under a second name.
 * @param {{dataRoot: string, kitId: string, candidateSlug: string, recorded?: unknown}} args
 * @returns {{html: string, finalPdf: string, backup: string}}
 */
export function kitCvPdfPaths({ dataRoot, kitId, candidateSlug, recorded }) {
  if (!KIT_ID_RE.test(kitId)) throw new Error(`Invalid application kit id: ${kitId}`);
  const own = typeof recorded === "string" && KIT_PDF_REL_RE.test(recorded) && recorded.endsWith(`-kit-${kitId}.pdf`);
  const rel = own ? recorded : `${KIT_PDF_DIR}/cv-${candidateSlug || "candidate"}-kit-${kitId}.pdf`;
  const finalPdf = path.join(dataRoot, ...rel.split("/"));
  return {
    html: path.join(dataRoot, ".career-ops-web", "pdf-tmp", `cv-kit-${kitId}.html`),
    finalPdf,
    // Beside the PDF, so restore() is a rename on one filesystem even when
    // output/ is a separate mount. A dotted name without a .pdf extension:
    // KIT_PDF_REL_RE refuses it, so Open PDF never serves the backup.
    backup: path.join(path.dirname(finalPdf), `.${path.basename(finalPdf)}.previous`),
  };
}

/**
 * Keep a copy of the kit's current PDF while a new one is rendered over it.
 * The kit's record is what Open PDF serves, so a render the kit then fails to
 * record is rolled back: restore() puts the previous PDF back, or removes the
 * new file when there was none. discard() drops the copy once the record holds.
 * @param {string} finalPdf
 * @param {string} backup
 * @returns {{restore: () => void, discard: () => void}}
 */
export function stashKitPdf(finalPdf, backup) {
  fs.rmSync(backup, { force: true });
  let had = false;
  try {
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.copyFileSync(finalPdf, backup);
    had = true;
  } catch (err) {
    if (/** @type {any} */ (err)?.code !== "ENOENT") throw err;
  }
  return {
    restore() {
      if (had) fs.renameSync(backup, finalPdf);
      else fs.rmSync(finalPdf, { force: true });
    },
    discard() {
      fs.rmSync(backup, { force: true });
    },
  };
}

// generate-pdf.mjs keeps an over-budget render as a sibling draft. With
// --strict-pages it names the draft inside its error line ("Rejected draft:
// <path> (...)"); without, on a warning line ("Overflow draft: <path> (...)").
const DRAFT_RE = /(?:Rejected|Overflow) draft: (.*?\.overflow(?:-\d+)?\.pdf) \(/;
const REJECTED_DRAFT_CLAUSE = / Rejected draft: .*?\.overflow(?:-\d+)?\.pdf \([^)]*\)\.?/;

/**
 * Remove the over-budget draft generate-pdf.mjs wrote beside the final PDF,
 * and the clause naming it from the error, so a refused kit CV leaves nothing
 * in output/ and the message points at no file. Only a file in the final
 * PDF's directory is touched.
 * @param {string} stderr
 * @param {string} finalPdf
 * @returns {boolean} Whether a draft was removed.
 */
function removeOverflowDraft(stderr, finalPdf) {
  const draft = DRAFT_RE.exec(stderr || "")?.[1];
  if (!draft) return false;
  const resolved = path.resolve(draft);
  if (path.dirname(resolved) !== path.dirname(path.resolve(finalPdf))) return false;
  fs.rmSync(resolved, { force: true });
  return true;
}

/**
 * @param {object} args
 * @param {string} args.markdown The kit's tailoredCvMarkdown.
 * @param {string} args.coreRoot The career-ops code checkout.
 * @param {string} args.dataRoot The user's data root.
 * @param {string} [args.cvTemplate]
 * @param {string|null} [args.userTemplatesDir]
 * @param {"letter"|"a4"} args.format
 * @param {{html: string, finalPdf: string}} args.paths From kitCvPdfPaths.
 * @param {Function} args.spawnFn
 * @param {string} args.execPath
 * @returns {Promise<{ok: true, pdf: string, warnings: string[]} | {ok: false, error: string}>}
 */
export async function renderKitCvPdf({ markdown, coreRoot, dataRoot, cvTemplate, userTemplatesDir, format, paths, spawnFn, execPath }) {
  const core = (file) => import(/* webpackIgnore: true */ pathToFileURL(path.join(coreRoot, "lib", file)).href);
  const [cvMarkdown, aliases] = await Promise.all([core("cv-markdown.mjs"), core("cv-section-aliases.mjs")]);
  const read = kitMarkdownToPayload(markdown, cvMarkdown, aliases.aliasSectionKey);
  if (!read.ok) {
    return { ok: false, error: `${UNREADABLE_KIT_CV} ${read.reason} Download the Markdown instead, or generate the kit again.` };
  }
  const { payload } = read;

  const built = await materializeTailoredCv({
    envelope: { kind: "json", payload, format },
    coreRoot,
    dataRoot,
    cvTemplate,
    userTemplatesDir,
    htmlPath: paths.html,
    finalPdf: paths.finalPdf,
  });
  if (!built.ok) return { ok: false, error: built.error };

  fs.mkdirSync(path.dirname(paths.html), { recursive: true });
  fs.mkdirSync(path.dirname(paths.finalPdf), { recursive: true });
  fs.writeFileSync(paths.html, built.html);
  try {
    const render = await spawnGeneratePdf({
      spawnFn,
      execPath,
      coreRoot,
      html: paths.html,
      finalPdf: paths.finalPdf,
      format,
      strictPages: true,
      noReportInference: true,
      // The kit record publishes this PDF and a failed record rolls it back;
      // an upload copy from cv.upload_copy would survive that rollback.
      noUploadCopy: true,
      dataRoot,
      // A relative CAREER_OPS_PROFILE is anchored to the data root here; the
      // child runs from the checkout, so it gets the resolved path, and with it
      // the profile's page budget.
      env: coreProfileEnv(dataRoot),
    });
    if (!render.delivered) {
      if (removeOverflowDraft(render.stderr, paths.finalPdf)) {
        const reason = failureReason(render.stderr).replace(REJECTED_DRAFT_CLAUSE, "");
        return { ok: false, error: `${reason} No PDF was written.` };
      }
      return { ok: false, error: render.ok ? undeliveredRenderError(render, paths.finalPdf) : failureReason(render.stderr) };
    }
    const warnings = [...built.warnings];
    for (const line of render.stderr.split("\n")) {
      const text = line.trim();
      if (text) warnings.push(text);
    }
    return { ok: true, pdf: paths.finalPdf, warnings };
  } finally {
    fs.rmSync(paths.html, { force: true });
  }
}
