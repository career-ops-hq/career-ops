import { fillSession, handoffSession, heldFill, getSession, refusedDestination } from "@/lib/apply/session";
import { unsupportedSessionJson } from "@/lib/apply/unsupported-ats.mjs";
import { resolveSessionCv, uploadNameForCv } from "@/lib/apply/cv";
import { fillIssue, handoffDecision } from "@/lib/apply/handoff-gate.mjs";
import { prepareFillAnswers, readApplyProfile } from "@/lib/apply/blank-unknown.mjs";
import { careerOpsRoot } from "@/lib/career-ops";
import { restoreTags } from "@/lib/apply/session";
import type { ApplyField } from "@/lib/apply/extract";
import type { ApplyIssue } from "@/lib/apply/issue";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

// Fill the real form behind the scenes (headed-but-off-screen), screenshotting
// each step for the "behind the scenes" strip, then bring the window to the front
// so the HUMAN reviews and submits. NEVER submits — there is no submit path here.
// Up to MAX_QUESTIONS answers of MAX_ANSWER_CHARS each, plus the form's
// fields: more than the 1 MiB default.
const MAX_BODY_BYTES = 4 * 1024 * 1024;

export async function POST(req: Request) {
  const body = await readJsonObject<{ sessionId?: string; answers?: Record<string, string>; fields?: ApplyField[]; edited?: string[]; handoff?: boolean; company?: string; application?: string }>(req, { maxBytes: MAX_BODY_BYTES });
  if (!body) return Response.json({ error: "bad json" }, { status: 400 });
  const { sessionId, answers = {}, fields = [], handoff, company, application } = body;
  const edited = Array.isArray(body.edited) ? body.edited.filter((id): id is string => typeof id === "string") : [];
  if (!sessionId) return Response.json({ error: "sessionId required" }, { status: 400 });
  if (company !== undefined && typeof company !== "string") {
    return Response.json({ error: "company must be a string" }, { status: 400 });
  }
  if (application !== undefined && typeof application !== "string") {
    return Response.json({ error: "application must be a string" }, { status: 400 });
  }

  // Resolve the tailored CV server-side (never trust a client path): by the
  // offer's company if known, else best-effort from the form title.
  const session = getSession(sessionId);
  // A pasted-URL session carries no identifiers from the client; use the
  // tracker match the session route kept, as prefill and drive do.
  const matchCompany = company?.trim() ? company : session?.company;
  const matchApplication = application?.trim() ? application : session?.application;
  const cvPath = (await resolveSessionCv({ company: matchCompany, application: matchApplication, title: session?.title })) ?? undefined;

  try {
    const cvUploadName = cvPath ? uploadNameForCv({ application: matchApplication, title: session?.title }) : undefined;
    const safeAnswers = prepareFillAnswers({
      fields,
      answers,
      profile: readApplyProfile(careerOpsRoot()),
      edited,
    });
    const held = await heldFill(sessionId);
    if (held) return Response.json({ ...held, handedOff: false, cvAttached: !!cvPath });
    // A page that moved onto a refused host (Workday, iCIMS, UKG or
    // apply.handoff_hosts) since the session opened is not filled: its window is
    // closed and the answer is the same refusal the session open and the drive
    // give. Checked once the fill has the page, since it may first wait for an earlier
    // one, and right before the first write, so nothing awaited in between can move the
    // page past it.
    let refused = null as Awaited<ReturnType<typeof refusedDestination>>;
    const prepare = async () => {
      await restoreTags(sessionId, fields); // before the check, for that reason
      refused = await refusedDestination(sessionId);
      return !refused;
    };
    const result = await fillSession(sessionId, safeAnswers, fields, cvPath, cvUploadName, undefined, prepare);
    // The refusal closes the window, so it has to say itself that the application may
    // have been sent.
    const refusal = (hit: NonNullable<typeof refused>, moved: boolean) => {
      const answer = unsupportedSessionJson(hit, application, true);
      return Response.json(moved ? { ...answer, message: `${fillIssue("page-moved").message} ${answer.message}` } : answer);
    };
    if (refused) return refusal(refused, result.navigated);
    const unmetLabels = (result.issues ?? []).flatMap((issue) =>
      issue.code === "required-empty" && Array.isArray(issue.labels) ? issue.labels : [],
    );
    const decision = handoffDecision({
      fields,
      answers: safeAnswers,
      cvAttached: !!cvPath,
      steps: result.steps,
      unmetLabels,
      issues: result.issues,
      movedNow: result.movedNow,
    });
    const issues = [...(result.issues ?? [])];
    for (const gap of decision.gaps) {
      if (!issues.some((issue) => issue.message === gap.message)) issues.push(gap as ApplyIssue);
    }
    const opening = !!handoff && decision.handoff;
    // The page can also move onto a refused host during the fill.
    const movedTo = opening && result.movedNow ? await refusedDestination(sessionId) : null;
    if (movedTo) return refusal(movedTo, true);
    // Asked again after that wait, and with none before the handoff: another fill can
    // have started, and the handoff would end it.
    const takenOver = opening && !!result.takenOver?.();
    const handedOff = opening && !takenOver && (await handoffSession(sessionId)) !== false;
    if (opening && !handedOff) issues.push(fillIssue(takenOver ? "fill-ended" : "submit-held"));
    return Response.json({ ...result, issues, handedOff, cvAttached: !!cvPath });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message.slice(0, 200) : "fill failed" }, { status: 500 });
  }
}
