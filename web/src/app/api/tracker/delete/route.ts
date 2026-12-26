import { spawn } from "node:child_process";
import { careerOpsRoot, rootScript, trackerCanDelete } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { isTrackerWriting } from "@/lib/core/run-registry";
import { parseOrphanReport } from "@/lib/tracker-delete-output.mjs";
import { keptReportFiles, removeReportFile, reportInUse, reportLinksInRow, reportRemovalDecision, trackerUnreadable } from "@/lib/orphan-report.mjs";
import { readTrackerFile } from "@/lib/core/tracker-files.mjs";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Remove ONE application row from applications.md by orchestrating the core
// write-gate `tracker.mjs delete --num N` (#1200) — we NEVER hand-edit the file
// (atomic write + SQLite reindex + orphan-report report all live in the script).
// This is the disc#9 fix: a bogus row (e.g. an evaluation that errored mid-run)
// must be removable. `--dry-run` previews; the real delete is irreversible, so the
// UI confirms first.

// One delete at a time (single local process). Real deletes only — dry-runs write
// nothing and can overlap.
let deleting = false;

export async function POST(req: Request) {
  const body = await readJsonObject<{ n?: string | number; dryRun?: boolean; deleteReport?: boolean; report?: string }>(req);
  if (!body) return Response.json({ error: "bad json" }, { status: 400 });
  const num = String(body.n ?? "").trim();
  if (!/^\d+$/.test(num)) {
    return Response.json({ error: "a numeric application number is required" }, { status: 400 });
  }
  const dryRun = !!body.dryRun;

  if (!trackerCanDelete()) {
    return Response.json(
      { error: "Removing a tracker row needs a newer career-ops — update to delete rows from here." },
      { status: 400 },
    );
  }
  // Serialize against this dashboard's own runs, which hold the tracker open in
  // this process. The delete itself acquires the shared writer transaction
  // (openTrackerTransaction → trackerLockDirFor in tracker-utils.mjs), the lock
  // merge-tracker and set-status use, so a concurrent CLI writer waits for it
  // instead of interleaving — tests/tracker-writer-lock.test.mjs covers
  // `tracker.mjs delete` under contention.
  if (isTrackerWriting()) {
    return Response.json(
      { error: "An evaluation is updating your tracker right now — try again in a moment." },
      { status: 409 },
    );
  }
  if (!dryRun && deleting) {
    return Response.json({ error: "Another delete is already in progress — try again in a moment." }, { status: 409 });
  }
  if (!dryRun) deleting = true;

  // Read the row's own report links before it goes: the CLI names only the
  // Report cell, so a second report linked from another cell of the same row
  // would otherwise stay behind unmentioned.
  let rowReports: string[] = [];
  if (!dryRun) {
    try {
      rowReports = reportLinksInRow(readTrackerFile(careerOpsRoot()), num, {
        roots: [careerOpsRoot(), resolveCodeRoot(process.cwd(), process.env)],
      });
    } catch {
      rowReports = [];
    }
  }

  const args = [rootScript("tracker"), "delete", "--num", num];
  if (dryRun) args.push("--dry-run");

  try {
    const result = await new Promise<{ code: number | null; err: string }>((resolve) => {
      let err = "";
      let child;
      try {
        // windowsHide: see api/doctor/route.ts — a stale inherited console
        // kills every child with 0xC0000142 on Windows; never inherit one.
        child = spawn(process.execPath, args, { cwd: resolveCodeRoot(process.cwd(), process.env), env: process.env, windowsHide: true });
      } catch (e) {
        resolve({ code: 1, err: e instanceof Error ? e.message : "failed to start tracker.mjs" });
        return;
      }
      child.stderr.on("data", (d: Buffer) => {
        err += d.toString();
      });
      child.stdout.on("data", () => {
        /* delete reports to stderr; drain stdout so the pipe never stalls */
      });
      // CAREER_OPS_CHILD_TIMEOUT_MS lets a test prove the kill without waiting
      // 30 seconds. A child that ignores SIGTERM used to leave this promise,
      // and the deleting flag, open forever. Exit 0 during the grace window
      // is the script finishing, so that result stands.
      const requested = Number(process.env.CAREER_OPS_CHILD_TIMEOUT_MS);
      const timeout = Number.isFinite(requested) && requested > 0 ? requested : 30_000;
      const grace = 2_000;
      let settled = false;
      let stopping = false;
      let gaveUp = false;
      let killer: ReturnType<typeof setTimeout> | undefined;
      let hardKill: ReturnType<typeof setTimeout> | undefined;
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      const finish = (value: { code: number | null; err: string }) => {
        if (settled) return;
        settled = true;
        if (killer) clearTimeout(killer);
        if (hardKill) clearTimeout(hardKill);
        if (giveUp) clearTimeout(giveUp);
        resolve(value);
      };
      const timedOut = () => ({ code: null, err: "Delete timed out after 30 seconds and was stopped." });
      killer = setTimeout(() => {
        stopping = true;
        try { child.kill("SIGTERM"); } catch { /* already gone */ }
        hardKill = setTimeout(() => {
          try { child.kill("SIGKILL"); } catch { /* already gone */ }
        }, grace);
        // close waits on the pipes. A descendant holding stdout never delivers
        // it, and SIGKILL does not reach that descendant.
        giveUp = setTimeout(() => {
          gaveUp = true;
          finish(timedOut());
        }, grace + 1_000);
      }, timeout);
      child.on("error", (e) => finish({ code: 1, err: e.message }));
      child.on("close", (code) => {
        if (gaveUp) return;
        if (stopping && code == null) {
          finish(timedOut());
          return;
        }
        finish({ code, err });
      });
    });

    if (result.code !== 0) {
      const notFound = /No application numbered/i.test(result.err);
      return Response.json(
        { error: result.err.trim().split("\n")[0] || "delete failed" },
        { status: notFound ? 404 : 400 },
      );
    }
    // #9760: the delete keeps the report on purpose, and verify-pipeline then
    // warns about it on every run with only CLI fixes to offer. The confirm
    // dialog can ask for the file to go too, off by default, so a web-only user
    // can leave the tracker clean without touching the CLI.
    const orphan = parseOrphanReport(result.err);
    // Consent is bound to the report the dialog previewed, and only the boolean
    // true asks for the removal at all (see reportRemovalDecision).
    const decision = reportRemovalDecision({ orphan, previewed: body.report, deleteReport: body.deleteReport });
    let removed: { removed: boolean; reason?: string } | null = null;
    if (!dryRun && decision) {
      const root = careerOpsRoot();
      // The row is already gone. A tracker that cannot be read after that is not
      // a failed delete: the report is kept and the reason is reported, because
      // deleting a file another row might use is the worse outcome.
      let inUse = false;
      let unreadable = false;
      try {
        // readTrackerFile answers null for a missing tracker instead of throwing,
        // and an unreadable tracker is not an empty one: keep the report.
        const tracker = readTrackerFile(root);
        if (trackerUnreadable(tracker)) unreadable = true;
        else inUse = !!orphan && reportInUse(tracker, orphan, root);
      } catch {
        unreadable = true;
      }
      if (!decision.remove) removed = { removed: false, reason: decision.reason ?? "changed" };
      // Another row can point at the same report (a re-application to the same
      // posting). The row is gone from the file by now, so any remaining link is
      // someone else's and the file stays.
      else if (orphan && inUse) removed = { removed: false, reason: "in-use" };
      else if (orphan && unreadable) removed = { removed: false, reason: "tracker-unreadable" };
      else if (orphan) removed = removeReportFile(root, orphan);
    }
    // What stayed on disk from that row: everything it linked, minus the one
    // report this request removed.
    const normalize = (value: string) => value.trim().replace(/^(?:\.\.\/)+/, "");
    const gone = removed?.removed && orphan ? normalize(orphan) : "";
    // Only files that still exist under reports/: a row can also link a PDF, an
    // http page or a report that is already gone, and none of those was kept.
    const reportsKept = dryRun ? [] : keptReportFiles(careerOpsRoot(), rowReports.filter((link) => normalize(link) !== gone));
    return Response.json({
      ok: true,
      dryRun,
      orphanReport: orphan,
      reportRemoved: removed?.removed ?? false,
      reportRemoveReason: removed?.reason,
      reportsKept,
    });
  } finally {
    if (!dryRun) deleting = false;
  }
}
