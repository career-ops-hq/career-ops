import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveCli } from "@/lib/clis";
import { careerOpsRoot, rootScript, findReportFile, readMemory } from "@/lib/career-ops";
import { codeRootAddDir, resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { readJsonObject } from "@/lib/json-body";
import { buildAnswerPrompt } from "@/lib/apply/answer-prompt.mjs";
import { runPlanner, type PlannerField } from "@/lib/apply/planner";
import { toAnswers } from "@/lib/apply/planner-answers.mjs";
import { buildSaveFromCurrent, buildSavePayload, mayReplaceSection } from "@/lib/apply/answers-snapshot.mjs";
import { readAnswersSection } from "@/lib/apply/answers-read.mjs";
import { NO_ANSWERS, answersMovedOn, answersRevision, savedRevision } from "@/lib/apply/answers-revision.mjs";
import { MAX_ANSWERS_BODY_BYTES, pastLimit, sanitizeQuestions, wordCapFrom, type Question } from "@/lib/apply/questions.mjs";
import { isSensitiveQuestion } from "@/lib/apply/sensitive-questions.mjs";
import { extractJsonObject } from "@/lib/extract-json-object.mjs";
import { atomicWrite } from "@/lib/core/safe-write";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 320;

// Application follow-up questions, against a REPORT rather than a live form.
//
// Applications routinely ask free-text questions ("Describe a workflow you've
// changed using AI, under 150 words"). Until now the only way to draft one was
// /api/apply/prefill, which requires an open Playwright session, so whenever the
// apply flow could not open the employer's form the drafting capability went
// with it, even though drafting needs no browser at all.
//
// GET  ?n=<report>                          → the questions stored on that report
// POST {n, questions[], base}               → save questions (no drafting)
// POST {n, questions:[], base, clear:true}  → deliberately remove saved questions
// POST {n, questions[], base, draft:true, cliId}
//                                           → draft the unanswered ones, then save
//
// `base` is the revision GET or the last save returned. A save whose base is no
// longer what the report holds is refused with 409 `answers-changed`, because
// the list it carries would replace answers saved in another tab or by the CLI.
//
// Storage is the report's `## Application Answers` section, written through the
// core application-answers.mjs, so the CLI `apply` mode reads back exactly what
// the web UI wrote (modes/apply.md step 4 already says to reuse it).

type Stored = {
  /** A `## Application Answers` section exists on this report. */
  present: boolean;
  /**
   * We know what that section holds. False means the core reader was
   * unavailable or threw, so `rest` below is empty because nothing was read, not
   * because nothing is there. Saving over that would delete it.
   */
  readable: boolean;
  date: string;
  state: string;
  freeText: Question[];
  source?: "saved" | "block-h";
  /** Which saved answers these are, see answers-revision.mjs. */
  revision: string;
  /** The whole section, for the core writer to compare. Missing with an older core. */
  identity?: string;
  /** What the saved section holds past the panel's caps, "" when `freeText` is all of it. */
  pastLimit: string;
  /** The three groups this panel does not edit, carried so a save cannot drop them. */
  rest: { selections: unknown[]; fieldValues: unknown[]; files: unknown[] };
};

const EMPTY_REST = { selections: [], fieldValues: [], files: [] };

const UNREADABLE_SECTION =
  "this report already has an Application Answers section that could not be read, and saving replaces the whole section. Update application-answers.mjs in your career-ops checkout, then try again.";

const SECTION_CHANGED =
  "the Application Answers section on this report changed or became unreadable while you worked, and saving replaces the whole section. Copy what you want to keep, reload the page, then try again.";

const ANSWERS_CHANGED = {
  error: "The answers saved on this report are not the ones this page last loaded, so nothing was saved. Copy what you want to keep, then reload the page.",
  code: "answers-changed",
};

/** application-answers.mjs exits with this when `--expect-section` no longer matches. */
const SECTION_MOVED = 3;

// One save per report at a time, so of two sent together the second is compared with
// what the first wrote. With an older core nothing else keeps them apart.
const saving = new Map<string, Promise<unknown>>();
function oneSaveAtATime<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const run = (saving.get(file) ?? Promise.resolve()).then(fn);
  const settled = run.catch(() => undefined).then(() => {
    if (saving.get(file) === settled) saving.delete(file);
  });
  saving.set(file, settled);
  return run;
}

/**
 * Load application-answers.mjs out of the user's career-ops checkout.
 *
 * pathToFileURL, not a hand-built `file://` string: a Windows path or a space in
 * the project path does not survive naive concatenation, and CI runs Windows.
 * Mirrors the loader in lib/core/text-key.ts.
 */
async function loadCore(): Promise<Record<string, Function> | null> {
  const core = path.join(resolveCodeRoot(process.cwd(), process.env), "application-answers.mjs");
  return import(/* webpackIgnore: true */ pathToFileURL(core).href).catch(() => null);
}

/**
 * Read the stored section through the core parser, the module that owns the format.
 *
 * fs and the dynamic import live here; what the bytes mean lives in
 * answers-read.mjs, which is also where `readable` gets its strict meaning: a
 * section that only partially parsed still renders (the page is editable), but
 * no save replaces it.
 */
async function readStored(file: string): Promise<Stored> {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    // The report cannot be opened at all, so whether it holds a section is
    // unknowable. Assume it does: a refused save is recoverable, a replaced
    // section is not.
    return { present: true, readable: false, date: "", state: "", freeText: [], pastLimit: "", revision: NO_ANSWERS, rest: EMPTY_REST };
  }

  const mod = await loadCore();
  return { ...(readAnswersSection(mod, text) as Omit<Stored, "revision">), revision: answersRevision(mod, text), identity: mod?.applicationAnswersSectionIdentity?.(text) };
}

/**
 * Persist through the core script so the CLI and the web UI produce a
 * byte-identical section. The payload, including the three groups this panel
 * does not edit, is built by answers-snapshot.mjs; see its tests for why.
 *
 * `expect` is the identity of the section the payload was built from. The script
 * compares it under its own lock, because the CLI can save after this route's read.
 */
function writeStored(file: string, snapshot: ReturnType<typeof buildSavePayload>, expect?: string): Promise<{ ok: boolean; moved?: boolean; error?: string }> {
  const { state } = snapshot;
  const payload = JSON.stringify(snapshot);
  const tmp = path.join(os.tmpdir(), `co-answers-${process.pid}-${randomUUID()}.json`);
  // 600: on Linux every account shares the temp folder.
  atomicWrite(tmp, payload, 0o600);
  return new Promise((resolve) => {
    // process.execPath + windowsHide: see api/doctor/route.ts — a stale inherited
    // console kills every child with 0xC0000142 on Windows; never inherit one.
    execFile(
      process.execPath,
      [rootScript("application-answers"), "--report", file, "--input", tmp, "--state", state, ...(expect ? ["--expect-section", expect] : [])],
      { cwd: resolveCodeRoot(process.cwd(), process.env), timeout: 20_000, windowsHide: true },
      (err, _out, stderr) => {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* best effort */
        }
        if (err) resolve({ ok: false, moved: err.code === SECTION_MOVED, error: (stderr || err.message).slice(0, 200) });
        else resolve({ ok: true });
      },
    );
  });
}

/**
 * The questions stored on a report, for the panel's first render.
 *
 * `rest` is stripped from the reply: the three groups the panel does not edit are
 * carried by the server across a save, and shipping them to a browser that has no
 * use for them only invites a client that starts round-tripping them.
 */
export async function GET(req: Request) {
  const n = new URL(req.url).searchParams.get("n")?.trim() ?? "";
  if (!n) return Response.json({ error: "a report number is required" }, { status: 400 });
  // findReportFile enforces containment under the project root.
  const file = findReportFile(n);
  if (!file) return Response.json({ error: `no report found for #${n}` }, { status: 404 });
  const { rest: _rest, readable: _readable, identity: _identity, ...stored } = await readStored(file);
  return Response.json(stored);
}

/**
 * Save questions onto a report, optionally drafting the blank ones first.
 *
 * Drafting never touches an answer that already has text, and never touches a
 * sensitive question at all. Nothing here submits anything to an employer: the
 * report is the only thing written.
 */
export async function POST(req: Request) {
  const body = await readJsonObject<{ n?: string; questions?: unknown; draft?: boolean; clear?: unknown; cliId?: string; state?: string; base?: unknown }>(req, { maxBytes: MAX_ANSWERS_BODY_BYTES });
  if (!body) return Response.json({ error: "bad json" }, { status: 400 });

  const n = String(body.n ?? "").trim();
  if (!n) return Response.json({ error: "a report number is required" }, { status: 400 });
  const file = findReportFile(n);
  if (!file) return Response.json({ error: `no report found for #${n}` }, { status: 404 });

  // Said before anything is cut: a save replaces the whole list, so a question
  // dropped here would be one the candidate believes is saved.
  const tooMuch = pastLimit(body.questions);
  if (tooMuch) return Response.json({ error: `Nothing was saved: ${tooMuch}.` }, { status: 400 });
  const questions = sanitizeQuestions(body.questions);
  // Only an explicit, literally empty list can remove the saved questions.
  // Sanitizing malformed input to [] must never turn it into a deletion.
  const clear = body.clear === true && (body.draft === undefined || body.draft === false) &&
    Array.isArray(body.questions) && body.questions.length === 0;
  if (questions.length === 0 && !clear) return Response.json({ error: "add at least one question" }, { status: 400 });
  if (body.clear !== undefined && !clear) return Response.json({ error: "clear requires an empty question list without drafting" }, { status: 400 });
  // Optional, so an existing caller keeps working, but an unusable value is a
  // 400 rather than a silently dropped guard.
  const { base } = body;
  if ((base !== undefined && typeof base !== "string") || (clear && (typeof base !== "string" || base.length === 0))) {
    return Response.json({ error: "base must be the revision this page loaded" }, { status: 400 });
  }

  // Read once up front only to refuse early, before planner minutes are spent.
  // The save itself re-reads: drafting takes minutes, and the CLI `apply` mode
  // can write the other answer groups or flip the section's state against the
  // same report in that window (see buildSaveFromCurrent).
  const stored = await readStored(file);
  if (!mayReplaceSection(stored)) {
    const error = stored.readable
      ? `Nothing was saved: this report holds more than this page can show (${stored.pastLimit}), and saving would delete the rest. Edit the Application Answers section in the report instead.`
      : UNREADABLE_SECTION;
    return Response.json({ error }, { status: 409 });
  }
  const core = await loadCore();
  const sentRevision = savedRevision(core, questions);
  if (clear && !stored.identity) {
    return Response.json({ error: "Update application-answers.mjs in your career-ops checkout before removing questions; this core cannot guard the section at write time." }, { status: 409 });
  }
  if (clear ? stored.revision !== base && stored.revision !== sentRevision : answersMovedOn({ current: stored.revision, base, sent: sentRevision })) return Response.json(ANSWERS_CHANGED, { status: 409 });
  // A draft changes the list while the planner runs, so the save is compared
  // with what this check accepted, not with a base the report already left.
  const accepted = base === undefined ? undefined : stored.revision;
  const save = (qs: Question[]) => oneSaveAtATime(file, async () => {
    const sent = savedRevision(core, qs);
    const current = await readStored(file);
    if (!mayReplaceSection(current)) return { ok: false as const, conflict: true as const };
    if (clear && !current.identity) return { ok: false as const, conflict: true as const };
    // A lost reply or another identical clear can leave the requested result
    // already stored. Do not rewrite its other groups, state, or history.
    if (clear && current.present && current.revision === sent) {
      return { ok: true as const, conflict: false as const, revision: current.revision };
    }
    if (clear ? current.revision !== accepted : answersMovedOn({ current: current.revision, base: accepted, sent })) return { ok: false as const, moved: true as const };
    const planned = await buildSaveFromCurrent({
      readCurrent: () => current,
      questions: qs,
      state: body.state,
    });
    if (planned.conflict || !planned.payload) {
      return { ok: false as const, conflict: true as const };
    }
    const written = await writeStored(file, planned.payload, accepted === undefined ? undefined : current.identity);
    // What this save wrote, not what the report holds by now: the CLI can save
    // right after it, and the page has not seen those answers.
    return { ...written, conflict: false as const, revision: sent };
  });

  if (!body.draft) {
    const saved = await save(questions);
    if (saved.moved) return Response.json(ANSWERS_CHANGED, { status: 409 });
    if (saved.conflict) return Response.json({ error: SECTION_CHANGED }, { status: 409 });
    if (!saved.ok) return Response.json({ error: `could not save: ${saved.error}` }, { status: 500 });
    return Response.json({ ok: true, questions, drafted: 0, revision: saved.revision });
  }

  const cliId = String(body.cliId ?? "").trim();
  if (!cliId) return Response.json({ error: "no CLI selected to draft with" }, { status: 400 });
  const resolved = resolveCli(cliId);
  if (!resolved) return Response.json({ error: `CLI '${cliId}' not found on this machine` }, { status: 400 });

  // Only draft what is still blank, so an answer the user wrote or edited is
  // never silently overwritten by a regenerated one.
  const blank = questions.filter((q) => !q.answer.trim());
  // Sensitive questions are held back BEFORE the planner runs, not filtered out
  // of its reply. The planner is told to refuse them, but a refusal it declines
  // to make comes back as a confident invented answer about the candidate's visa
  // status or pay, so the safest generated value is the one never generated.
  // Each question carries the planner field id it was given, rather than the id
  // being rebuilt from a list position forty lines further down. The old form,
  // `todo.indexOf(q)`, worked only while `filter` kept the same object
  // references: insert one `.map()` between here and the merge and it returns -1
  // for every question, every draft is silently discarded, and nothing errors.
  const todo = blank.filter((q) => !isSensitiveQuestion(q.question)).map((q, i) => ({ q, id: `q${i}` }));
  if (todo.length === 0) {
    const saved = await save(questions);
    if (saved.moved) return Response.json(ANSWERS_CHANGED, { status: 409 });
    if (saved.conflict) return Response.json({ error: SECTION_CHANGED }, { status: 409 });
    if (!saved.ok) return Response.json({ error: `could not save: ${saved.error}` }, { status: 500 });
    return Response.json({
      ok: true,
      questions,
      drafted: 0,
      revision: saved.revision,
      note:
        blank.length > todo.length
          ? "left blank on purpose: legal, visa, work authorization, salary and demographic questions are yours to answer"
          : "every question already had an answer",
    });
  }

  const title = path.basename(file).replace(/^\d+-/, "").replace(/-\d{4}-\d{2}-\d{2}\.md$/, "").replace(/-/g, " ");
  // The cap is stated inside the question text, but stating it again as its own
  // field is what the planner acts on: buildAnswerPrompt renders it as
  // `[max N words]` and tells the planner to respect it. Parsing the cap for the
  // panel's counter and then not passing it here is how a question saying "in 50
  // words or fewer" came back at the flat ~120-word default, over the employer's
  // limit, with nothing but a red counter to show for it.
  const fields: PlannerField[] = todo.map(({ q, id }) => ({
    id,
    type: "textarea",
    label: q.question,
    required: false,
    maxWords: wordCapFrom(q.question),
  }));

  const t0 = Date.now();
  const logPath = path.join(careerOpsRoot(), ".career-ops-web", "answers.log");
  const log = (m: string) => {
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fs.appendFileSync(logPath, `${new Date().toISOString()} [+${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}\n`);
    } catch {
      /* diagnostics are best effort; never fail a draft over a log write */
    }
  };

  const run = await runPlanner({
    cliId,
    spec: resolved.spec,
    binPath: resolved.binPath,
    prompt: buildAnswerPrompt({ title, fields, memory: readMemory().trim() }),
    fieldCount: fields.length,
    cwd: careerOpsRoot(),
    // The code root on a split-root install, as every data-root worker gets it;
    // runPlanner grants it only beside an absolute .env deny for it (#8433).
    addDir: codeRootAddDir(resolveCodeRoot(process.cwd(), process.env), careerOpsRoot()),
    t0,
    log,
  });

  if (!run.buf.trim()) {
    return Response.json(
      { error: run.signal ? "the planner was killed before answering" : "the planner produced no output" },
      { status: 500 },
    );
  }

  const { obj, truncated } = extractJsonObject(run.buf);
  if (!obj) return Response.json({ error: "could not read the planner's answer" }, { status: 500 });
  const answers = toAnswers(obj);

  // Collect first, merge second. A `.map()` that also increments an outer counter
  // reads as a transformation while being a loop with a side effect, and the two
  // halves drift the moment either is edited.
  const drafts = new Map<Question, string>();
  for (const { q, id } of todo) {
    // Said twice on purpose. `todo` already excluded these, so no value for one
    // can exist; this line is what keeps that true after a later edit changes how
    // `todo` is built. A guarantee stated only as a side effect of a filter three
    // screens up is one edit away from being gone.
    if (isSensitiveQuestion(q.question)) continue;
    const answer = answers[id];
    // needs_confirmation is the planner's own refusal flag. It is a second signal
    // rather than the guarantee: the guarantee is the predicate above.
    if (!answer || answer.needs_confirmation || !answer.value.trim()) continue;
    drafts.set(q, answer.value);
  }

  const merged = questions.map((q) => {
    const draft = drafts.get(q);
    return draft === undefined ? q : { ...q, answer: draft };
  });
  const drafted = drafts.size;

  // A draft past the limit would be saved once and then lock this page out of the report.
  const draftTooLong = pastLimit(merged);
  if (draftTooLong) return Response.json({ error: `Drafted, but nothing was saved: ${draftTooLong}.`, questions: merged }, { status: 500 });

  const saved = await save(merged);
  // The drafts took minutes, so they go back to the page even though they were not saved.
  if (saved.moved) return Response.json({ ...ANSWERS_CHANGED, questions: merged }, { status: 409 });
  if (saved.conflict) return Response.json({ error: SECTION_CHANGED, questions: merged }, { status: 409 });
  if (!saved.ok) return Response.json({ error: `drafted, but could not save: ${saved.error}`, questions: merged }, { status: 500 });
  return Response.json({
    ok: true,
    questions: merged.map((q) => ({ ...q, maxWords: wordCapFrom(q.question) })),
    drafted,
    truncated,
    revision: saved.revision,
  });
}
