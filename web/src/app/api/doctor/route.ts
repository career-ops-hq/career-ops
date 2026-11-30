import { coreProfileEnv } from "@/lib/core/profile-path.mjs";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { coreRunCache, dataRootDeps } from "@/lib/core-run-cache.mjs";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { unsafeDataRootMessage } from "@/lib/core/data-root.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UNAVAILABLE = { available: false, onboardingNeeded: false, missing: [], unpersonalized: [], warnings: [] };

// The child's env, built without throwing on a refused data root. The proxy
// lets this route through on purpose (src/lib/data-root-gate.mjs): doctor
// resolves the same root from the same env and reports the refusal itself, in
// `dataRootError` and its warnings. careerOpsRoot() is only needed here to
// resolve CAREER_OPS_PROFILE, which a refused root cannot answer anyway, so
// the env goes to doctor unchanged and doctor gives the verdict (#7952).
function doctorEnv(): NodeJS.ProcessEnv {
  try {
    return coreProfileEnv(careerOpsRoot());
  } catch (err) {
    if (!unsafeDataRootMessage(err)) throw err;
    return { ...process.env };
  }
}

// The watched files for the cache. A refused data root has none to resolve, so
// that verdict is keyed on the env alone and still expires with the TTL.
function doctorDeps(): string[] {
  try {
    return dataRootDeps(careerOpsRoot());
  } catch (err) {
    if (!unsafeDataRootMessage(err)) throw err;
    return [];
  }
}

// Orchestrates the core's own cold-start check (doctor.mjs --json) — the SAME
// source of truth the CLI uses to decide onboarding. We never reimplement the
// prerequisite list; we read the core's verdict.
export async function GET() {
  const doctor = rootScript("doctor");
  if (!fs.existsSync(doctor)) {
    return Response.json(UNAVAILABLE);
  }
  // process.execPath, not "node": run the core with the very binary serving this
  // page, so PATH order can never pick a different Node. windowsHide: a child
  // that inherits a stale console dies at DLL init with 0xC0000142 on Windows
  // and prints nothing at all (#3809). The old `(_err, out) => out || ""` then
  // parsed that silence as `{}` (onboardingNeeded:false, missing:[]) and told a
  // user with no cv.md they were fully set up, hiding the onboarding banner.
  // "Doctor didn't answer" must surface as available:false, never as a clean
  // bill of health.
  const env = doctorEnv();
  // Reused while doctor.mjs and the user-layer files are unchanged
  // (lib/core-run-cache.mjs). A silent or failed run is not cached, so the next
  // request asks again.
  const { exitedWithError, stdout } = await coreRunCache.get(
    "doctor",
    [doctor, ...doctorDeps()],
    () =>
      new Promise<{ exitedWithError: boolean; stdout: string }>((resolve) => {
        execFile(process.execPath, [doctor, "--json"], { cwd: resolveCodeRoot(process.cwd(), process.env), env, timeout: 10_000, windowsHide: true }, (err, out) =>
          resolve({ exitedWithError: !!err, stdout: out || "" }),
        );
      }),
    { cacheIf: (r) => !r.exitedWithError && !!r.stdout.trim() },
  );
  if (!stdout.trim()) return Response.json(UNAVAILABLE);
  try {
    const j = JSON.parse(stdout.trim().split("\n").pop() || "");
    // A payload without the verdict is not a verdict: `!!undefined` would read
    // it as "no onboarding needed", the same false all-clear by another road.
    if (typeof j?.onboardingNeeded !== "boolean") throw new Error("doctor --json without onboardingNeeded");
    // A failed run decides on its own, whatever it printed, with one exception.
    // Doctor refuses a data root inside a plugin install by printing a verdict
    // and exiting 1 on purpose. That verdict needs onboarding, so it can never
    // read as an all-clear, and it carries the message naming what to fix.
    const refusedRoot = j.dataRootError?.code === "CAREER_OPS_UNSAFE_DATA_ROOT" && j.onboardingNeeded === true;
    if (exitedWithError && !refusedRoot) return Response.json(UNAVAILABLE);
    return Response.json({ available: true, onboardingNeeded: j.onboardingNeeded, missing: j.missing ?? [], unpersonalized: j.unpersonalized ?? [], warnings: j.warnings ?? [] });
  } catch {
    return Response.json(UNAVAILABLE);
  }
}
