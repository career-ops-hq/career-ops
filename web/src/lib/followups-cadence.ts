import { execFile, type ExecFileException } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { coreProfileEnv } from "@/lib/core/profile-path.mjs";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { coreRunCache, dataRootDeps } from "@/lib/core-run-cache.mjs";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { selectDueFollowups, pickNextUpcoming, selectUpcomingFollowups } from "@/lib/core/followup-view.mjs";

// The DEMAND loop: surface follow-ups due, via the core's own
// followup-cadence.mjs --json (the SAME calculator the CLI uses) — we never
// reimplement the cadence logic, we read its verdict (mirrors /api/doctor).
// Default: capped list for the home card. `full`: the complete cadence
// (entries + metadata + cadenceConfig) for the /followups tracker page.
//
// Shared by GET /api/followups and the home page's first HTML, so both read the
// one cached run (lib/core-run-cache.mjs) and the body is the same either way.
// No time bound: the deps below list every input followup-cadence.mjs reads, and
// the cache token already carries the local day its verdicts depend on, so a
// cached run only goes stale when one of them changes. An idle server keeps
// answering the first page from cache however long it sat.
const CADENCE_TTL_MS = Number.POSITIVE_INFINITY;

export async function readFollowupsCadence(full: boolean): Promise<{ status: number; body: Record<string, unknown> }> {
  const script = rootScript("followup-cadence");
  if (!fs.existsSync(script)) {
    return { status: 200, body: { available: false, metadata: null, entries: [], upcoming: [], nextUpcoming: null } };
  }
  // One run serves the home card and the full tracker (same argv), reused while
  // the user-layer files and the local day are unchanged (lib/core-run-cache.mjs).
  // A failed run is not cached.
  const { stdout, failure } = await coreRunCache.get(
    "followup-cadence",
    // Every input followup-cadence.mjs reads is watched here (tracker, follow-ups,
    // status log, profile, reports/ listing, the script, states.yml beside it), so
    // the TTL can be long: an idle server still answers the first page from cache.
    [script, path.join(/* turbopackIgnore: true */ path.dirname(script), "templates", "states.yml"), ...dataRootDeps(careerOpsRoot())],
    () =>
      new Promise<{ stdout: string; failure: string | null }>((resolve) => {
        // process.execPath + windowsHide: see api/doctor/route.ts — a stale inherited
        // console kills every child with 0xC0000142 on Windows; never inherit one.
        execFile(process.execPath, [script, "--json"], { cwd: resolveCodeRoot(process.cwd(), process.env), env: coreProfileEnv(careerOpsRoot()), timeout: 12_000, windowsHide: true }, (err, out, errOut) => {
          const stdout = out || "";
          resolve({ stdout, failure: err ? cadenceFailure(err, stdout, errOut || "") : null });
        });
      }),
    { cacheIf: (r) => !r.failure && r.stdout.includes("{"), ttlMs: CADENCE_TTL_MS },
  );
  // A script that ran and failed is a server fault with a reason, not a
  // missing script: the page shows the reason instead of "check the scripts".
  if (failure) return { status: 500, body: { error: failure } };
  try {
    const start = stdout.indexOf("{");
    const j = JSON.parse(stdout.slice(start));
    const entries = Array.isArray(j.entries) ? j.entries : [];
    const upcoming = selectUpcomingFollowups(entries, full ? undefined : 8);
    if (full) {
      return {
        status: 200,
        body: {
          available: true,
          metadata: j.metadata ?? null,
          entries,
          upcoming,
          cadenceConfig: j.cadenceConfig ?? null,
          followupsEnabled: j.followupsEnabled !== false,
        },
      };
    }
    // Due now (urgency 'urgent'/'overdue'). Waiting and cold are not due and
    // must not be listed as if they were (#86). They go out as `upcoming`
    // so the home card and /followups can show them in their own section.
    // `nextUpcoming` stays the single nearest one, and only when nothing is
    // due, for callers that still read that field.
    const due = selectDueFollowups(entries, 8);
    const nextUpcoming = due.length ? null : pickNextUpcoming(entries);
    return { status: 200, body: { available: true, metadata: j.metadata ?? null, entries: due, upcoming, nextUpcoming, followupsEnabled: j.followupsEnabled !== false } };
  } catch {
    return { status: 500, body: { error: "followup-cadence.mjs printed no JSON" } };
  }
}

// Why the cadence run failed: its own JSON `error` (it prints one and exits 1),
// else how it ended plus the line from stderr that names the fault.
function cadenceFailure(err: ExecFileException, stdout: string, stderr: string): string {
  if (err.killed) return "followup-cadence.mjs timed out after 12s";
  try {
    const j = JSON.parse(stdout.slice(stdout.indexOf("{")));
    if (typeof j.error === "string" && j.error) return j.error;
  } catch {}
  const how = typeof err.code === "string" ? err.code : err.signal ? `killed by ${err.signal}` : `exit code ${err.code}`;
  // Node ends a crash with its version banner, which says nothing about it.
  const lines = stderr.split("\n").filter((l) => l.trim() && !/^Node\.js v\d/.test(l));
  const said = (lines.find((l) => /^\w*Error\b/.test(l)) ?? lines.pop())?.trim();
  return said ? `followup-cadence.mjs ${how}: ${said.slice(0, 300)}` : `followup-cadence.mjs ${how}`;
}
