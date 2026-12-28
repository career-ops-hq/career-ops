/**
 * "What I did" notes: what the user says about one CV Match requirement that
 * the report marked as a gap. One small Markdown file per note under
 * documents/notes/, where intake.mjs already lists and fingerprints sources.
 *
 * Capture only. A note is not evidence for an evaluation and nothing here edits
 * cv.md: only the `intake` mode reads documents/, and it writes what the user
 * confirms.
 *
 * The file name is derived from the report and the requirement, so saving again
 * edits the same note, and a new report for the role starts without notes.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { asciiFold } from "./core/ascii-fold.mjs";
import { resolveCodeRoot } from "./core/code-root.mjs";
import { loadYaml } from "./core/yaml-document.mjs";
import { colIndex, parsePipeTable, pipeCells, splitPipeTables } from "./report-tables.mjs";
import { isLeadSection, splitSections } from "./report-sections.mjs";

export const MAX_NOTE_LENGTH = 4000;

/** @typedef {{ requirement: string, match: string }} MatchRow */

/** Cell text as the reader sees it, without Markdown emphasis. @param {string} cell */
export function cellText(cell) {
  return cell.replace(/[*`]/g, "").replace(/\s+/g, " ").trim();
}

/** The template puts the requirement first, so translated headers still work. @param {string[]} header */
const requirementColumn = (header) => Math.max(0, colIndex(header, ["requirement"]));

/**
 * The requirement on one line of a table, or "" on its header and separator.
 * Also "" when an earlier row has the same requirement: they share one note.
 *
 * @param {string} table
 * @param {number} line counted from 1
 */
export function requirementAtLine(table, line) {
  const lines = table.split("\n");
  if (line < 3) return "";
  const column = requirementColumn(pipeCells(lines[0]));
  const requirement = (/** @type {string | undefined} */ row) => cellText(pipeCells(row ?? "")[column] ?? "");
  const wanted = requirement(lines[line - 1]);
  return lines.slice(2, line - 1).some((row) => requirement(row) === wanted) ? "" : wanted;
}

/**
 * The requirement in each row of a CV Match table.
 *
 * @param {string} table
 * @returns {MatchRow[]}
 */
export function tableRequirements(table) {
  const parsed = parsePipeTable(table);
  if (!parsed) return [];
  const requirement = requirementColumn(parsed.header);
  const match = colIndex(parsed.header, ["match", "fit"]);
  return parsed.rows
    .map((row) => ({ requirement: cellText(row[requirement] ?? ""), match: match >= 0 ? cellText(row[match] ?? "") : "" }))
    .filter((row) => row.requirement);
}

/**
 * The requirements of a report's CV Match block, from its first table.
 *
 * @param {string} report
 * @returns {MatchRow[]}
 */
export function cvMatchRequirements(report) {
  const section = splitSections(report).sections.find(isLeadSection);
  const table = splitPipeTables(section?.content ?? "").find((chunk) => chunk.type === "table");
  return table ? tableRequirements(table.text) : [];
}

/**
 * What a note is tied to: the report file and its CV Match rows. Saving
 * application answers into the same report does not change it.
 *
 * @param {string} reportFile
 * @param {MatchRow[]} rows
 */
export function matchRevision(reportFile, rows) {
  return createHash("sha256").update(JSON.stringify([reportFile, rows])).digest("hex").slice(0, 16);
}

/**
 * Where intake.mjs looks, including its own override. intake.mjs runs from the
 * checkout and this server from web/, so a relative override starts at the checkout.
 *
 * @param {string} root
 * @param {NodeJS.ProcessEnv} [env]
 */
export function notesDir(root, env = process.env) {
  const override = env.CAREER_OPS_DOCUMENTS_DIR;
  const documents = override
    ? path.resolve(/* turbopackIgnore: true */ resolveCodeRoot(process.cwd(), env), override)
    : path.join(/* turbopackIgnore: true */ root, "documents");
  return path.join(/* turbopackIgnore: true */ documents, "notes");
}

/**
 * @param {string} reportFile basename of the report
 * @param {string} requirement "" for the note about the whole role
 */
export function noteFileName(reportFile, requirement) {
  const number = /^\d+/.exec(reportFile)?.[0] ?? "report";
  const slug = (asciiFold(requirement || "anything else").toLowerCase().match(/[a-z0-9]+/g) ?? []).join("-").slice(0, 40).replace(/-$/, "");
  const key = createHash("sha256").update(`${reportFile}\n${requirement}`).digest("hex").slice(0, 10);
  return [number, slug, key].filter(Boolean).join("-") + ".md";
}

/**
 * @param {{ report: string, company: string, role: string, requirement: string, match: string, date: string }} about
 * @param {string} text
 */
export function formatNote(about, text) {
  // JSON strings are valid YAML, so a colon or a quote in a requirement is safe.
  const field = (/** @type {string} */ name, /** @type {string} */ value) => (value ? [`${name}: ${JSON.stringify(value)}`] : []);
  return [
    "---",
    ...field("report", `reports/${about.report}`),
    ...field("company", about.company),
    ...field("role", about.role),
    ...field("requirement", about.requirement),
    ...field("match", about.match),
    ...field("date", about.date),
    "---",
    "",
    text,
    "",
  ].join("\n");
}

/** The user's text in a note file. A file without our header is all text. @param {string} content */
export function noteText(content) {
  const normalized = content.replace(/\r\n?/g, "\n");
  const header = /^---\n([\s\S]*?)\n---\n/.exec(normalized);
  if (header) {
    try {
      loadYaml(header[1]);
      return normalized.slice(header[0].length).trim();
    } catch {
      // Not a header: show the file as it is.
    }
  }
  return normalized.trim();
}

/** @param {string} file @returns {string} "" when there is no note. Any other failure throws. */
export function readNoteText(file) {
  try {
    return noteText(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8"));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return "";
    throw error;
  }
}

/**
 * The saved notes of one report, by requirement ("" is the whole-role note).
 * A note that cannot be read is listed in `unreadable`, so the page does not
 * offer an empty box in its place.
 *
 * @param {string} root
 * @param {string} reportFile
 * @param {MatchRow[]} rows
 * @returns {{ revision: string, texts: Record<string, string>, unreadable: string[] }}
 */
export function readMatchNotes(root, reportFile, rows) {
  const dir = notesDir(root);
  /** @type {Record<string, string>} */
  const texts = Object.create(null); // a requirement can be any text, even "constructor"
  const unreadable = [];
  for (const requirement of new Set(["", ...rows.map((row) => row.requirement)])) {
    try {
      const text = readNoteText(path.join(/* turbopackIgnore: true */ dir, noteFileName(reportFile, requirement)));
      if (text) texts[requirement] = text;
    } catch {
      unreadable.push(requirement);
    }
  }
  return { revision: matchRevision(reportFile, rows), texts, unreadable };
}
