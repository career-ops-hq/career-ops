import { getSession, finalizeDrivenSession, extractCurrent, isApplicationFormFn, handoffSession, fillSession, earlierCvLeft, refusedDestination } from "@/lib/apply/session";
import { unsupportedSessionJson } from "@/lib/apply/unsupported-ats.mjs";
import { driveSession } from "@/lib/apply/drive";
import { classifyEmpty, verifyFill } from "@/lib/apply/diagnose";
import { resolveSessionCv, uploadNameForCv } from "@/lib/apply/cv";
import { CV_ROLES_ISSUE } from "@/lib/apply/cv-roles.mjs";
import { answersForRefreshedFields, fillIssue, handoffDecision } from "@/lib/apply/handoff-gate.mjs";
import { prepareLabeledAnswers, readApplyProfile } from "@/lib/apply/blank-unknown.mjs";
import { readbackIssues } from "@/lib/apply/prefilled-banner.mjs";
import { careerOpsRoot } from "@/lib/career-ops";
import type { ApplyIssue } from "@/lib/apply/issue";
import { resolveCliOrFallback } from "@/lib/clis";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Streamed agentic drive over an OPEN session: the AI drives the headed page to
// REACH a fillable application form (the user watches each step live), then we
// extract + finalize. NEVER submits (enforced in driveSession).
// Up to MAX_QUESTIONS answers of MAX_ANSWER_CHARS each: more than the 1 MiB default.
const MAX_BODY_BYTES = 4 * 1024 * 1024;

export async function POST(req: Request) {
  const body = await readJsonObject<{ sessionId?: string; cliId?: string; goal?: "reach" | "full"; answers?: { id?: string; label: string; value: string }[]; editedLabels?: string[]; company?: string; application?: string }>(req, { maxBytes: MAX_BODY_BYTES });
  if (!body) return Response.json({ error: "bad json" }, { status: 400 });
  const { sessionId, goal = "reach", answers } = body;
  const editedLabels = Array.isArray(body.editedLabels) ? body.editedLabels.filter((label): label is string => typeof label === "string") : [];
  if (answers !== undefined && !Array.isArray(answers)) {
    return Response.json({ error: "answers must be an array" }, { status: 400 });
  }
  // Same fallback as the session open that precedes every drive, which is where
  // a substitution is reported (#4607); driveSession() itself needs Claude.
  const cliId = (body.cliId && resolveCliOrFallback(body.cliId)?.spec.id) || body.cliId || "";
  const s = sessionId ? getSession(sessionId) : undefined;
  if (!s) return Response.json({ error: "apply session not found (it may have expired)" }, { status: 404 });
  let safeAnswers = answers;
  if (answers) {
    let profile;
    try {
      profile = readApplyProfile(careerOpsRoot());
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 200) : "could not read the profile";
      return Response.json({ error: message }, { status: 500 });
    }
    safeAnswers = prepareLabeledAnswers(answers, profile, editedLabels, s.fields);
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (o: unknown) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(o) + "\n"));
        } catch {
          /* client gone */
        }
      };
      try {
        const page = s.page;
        const isFormReady = async () => {
          try {
            return isApplicationFormFn((await extractCurrent(page, s.url)).form);
          } catch {
            return false;
          }
        };
        const budget = goal === "full" ? 16 : 7;
        // A refused host (Workday, iCIMS, UKG or apply.handoff_hosts) ends the
        // drive with the same refusal panel the session open shows; its window
        // is already closed by then.
        const refuse = (hit: { vendor: string; label: string; postingUrl: string }) => emit({ t: "unsupported", ...unsupportedSessionJson(hit, body.application, true) });
        const result = await driveSession(page, cliId, goal, isFormReady, (step) => emit({ t: "step", ...step }), budget, safeAnswers, () => refusedDestination(s.id));
        if (result.unsupported) {
          refuse(result.unsupported);
          return;
        }

        if (goal === "full") {
          // What the person has to know about the page, however the drive ended. Asked
          // again after every wait: another fill can start.
          const aboutPage = (): ApplyIssue[] => [
            ...(s.moved ? [fillIssue("page-moved")] : []),
            ...(result.takenOver?.() ? [fillIssue("fill-ended")] : []),
            ...(result.unblockable ? [fillIssue("submit-unblockable")] : []),
            ...(result.held ? [fillIssue("submit-held")] : []),
          ];
          const notFilled = (reason: string, before: ApplyIssue[] = []) =>
            emit({ t: "done", filled: false, turns: result.turns, reason, gaps: [...before, ...aboutPage()] });
          // Open the window only when required screening answers have values and a claimed résumé file landed.
          const company = typeof body.company === "string" ? body.company : undefined;
          const application = typeof body.application === "string" ? body.application : undefined;
          // A throw here used to skip the gate and return t:error. The résumé is
          // unattached, the gate still decides, and the message rides the same
          // done stream as the other gaps.
          let cvPath: string | null = null;
          let cvResolveError = "";
          let cvAmbiguous = false;
          try {
            cvPath = await resolveSessionCv({ company, application, title: s.title, onAmbiguous: () => { cvAmbiguous = true; } });
          } catch (error) {
            cvPath = null;
            cvResolveError = error instanceof Error ? error.message.slice(0, 160) : "Could not resolve the résumé.";
          }
          // A page that is still blocked may never answer, so it is not read again. A fill
          // that has taken the page over reports an earlier CV itself.
          if (!result.reached || result.held) {
            const earlier = cvPath || result.takenOver?.() ? [] : earlierCvLeft(s.id);
            // Any gap replaces the CV warnings on the page, so the reason for no CV goes
            // along with it. With none, the page keeps them and says the AI couldn't finish.
            const why = cvAmbiguous && !result.takenOver?.() && (earlier.length || aboutPage().length) ? [CV_ROLES_ISSUE] : [];
            notFilled(result.reason, [...why, ...earlier]);
            return;
          }
          // Snapshot first: finalizing replaces s.fields.
          const beforeFields = Array.isArray(s.fields) ? s.fields.slice() : [];
          const fin = await finalizeDrivenSession(s.id, cliId);
          if (fin && "unsupported" in fin) {
            refuse(fin.unsupported);
            return;
          }
          if (!fin) {
            const unread = { level: "warn" as const, code: "fill-unverified", message: "Couldn't read the form back, so it is not counted as pre-filled." };
            notFilled(result.reason, [
              ...(cvResolveError ? [{ level: "warn" as const, code: "cv-resolve", message: cvResolveError }] : []),
              ...(cvAmbiguous ? [CV_ROLES_ISSUE] : []),
              ...(cvPath ? [] : earlierCvLeft(s.id)),
              unread,
            ]);
            return;
          }
          // Attaching the CV would end the fill that has the page now.
          if (result.takenOver?.()) {
            notFilled("ended");
            return;
          }
          const cvUploadName = cvPath ? uploadNameForCv({ application, title: s.title }) : undefined;
          const refreshed = answersForRefreshedFields(beforeFields, s.fields, safeAnswers);
          const supplied = refreshed.answers;
          // The agent already typed these answers. An empty fill map attaches
          // the résumé only, or takes off the one of an earlier try. `supplied` is what
          // read-back compares.
          const attached = cvPath || earlierCvLeft(s.id).length
            ? await fillSession(s.id, {}, s.fields, cvPath ?? undefined, cvUploadName, supplied)
            : { steps: [], movedNow: false, issues: [...await verifyFill(s.frame, s.fields, supplied), ...aboutPage()] };
          const unmetLabels = (attached.issues ?? []).flatMap((issue) =>
            issue.code === "required-empty" && Array.isArray(issue.labels) ? issue.labels : [],
          );
          const decision = handoffDecision({
            fields: s.fields,
            answers: supplied,
            cvAttached: !!cvPath,
            steps: attached.steps,
            unmetLabels,
            issues: attached.issues,
          });
          const handedOff = decision.handoff && (await handoffSession(s.id)) !== false;
          const readback = readbackIssues(attached.issues);
          if (decision.handoff && !handedOff) readback.push(fillIssue("submit-held"));
          const dropped = Array.isArray(refreshed.dropped) ? refreshed.dropped : [];
          const unmatched = dropped.length
            ? [{
              level: "warn" as const,
              code: "fill-unverified",
              message: `Couldn't match these answers to the form, so they are not counted as pre-filled: ${dropped.join(", ")}.`,
            }]
            : [];
          const gaps = [
            ...(cvResolveError ? [{ level: "warn" as const, code: "cv-resolve", message: cvResolveError }] : []),
            ...(cvAmbiguous ? [CV_ROLES_ISSUE] : []),
            ...(attached.issues ?? []).filter((issue) => issue.code === "cv-removed" || issue.code === "cv-may-remain"),
            ...(Array.isArray(fin.issues) ? fin.issues : []),
            ...decision.gaps,
            ...readback,
            ...unmatched,
          ];
          emit({
            t: "done",
            // A page that moved on is shown, but it is not a form to review and submit.
            filled: handedOff && !readback.some((issue) => issue.code === "page-moved"),
            turns: result.turns,
            reason: result.reason,
            gaps,
          });
          return;
        }

        // Not read again either: a form that is blocked is no form to fill in.
        if (result.held) {
          emit({ t: "error", reason: result.reason, message: fillIssue("submit-held").message });
          return;
        }
        if (result.reached) {
          const fin = await finalizeDrivenSession(s.id, cliId);
          if (fin && "unsupported" in fin) {
            refuse(fin.unsupported);
            return;
          }
          if (fin) {
            emit({ t: "done", reached: true, turns: result.turns, title: fin.title, fields: fin.fields, issues: fin.issues });
            return;
          }
        }
        if (result.unblockable) {
          emit({ t: "error", reason: result.reason, message: fillIssue("submit-unblockable").message });
          return;
        }
        // Didn't reach a real form → classify why for a clear message.
        const why = await classifyEmpty(page, s.url).catch(() => ({ message: "Couldn't reach a fillable form on this page." }));
        emit({ t: "error", reason: result.reason, message: result.reason === "stuck" ? result.steps.at(-1)?.detail || why.message : why.message });
      } catch (e) {
        emit({ t: "error", message: e instanceof Error ? e.message.slice(0, 160) : "drive failed" });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
}
