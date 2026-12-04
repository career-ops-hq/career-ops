import { coreProfileEnv, getProfilePath } from "@/lib/core/profile-path.mjs";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { resolveTrackerPath } from "@/lib/core/tracker-files.mjs";
import { filesToken } from "@/lib/stat-file-cache.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type StatsBody = { available: boolean; stats: unknown };

// stats.mjs reads the whole scan history (100+ MB on a long search) on every
// run, so one run takes seconds. Its answer depends only on the files below,
// the script itself, and today's date (the cold follow-up count and
// generatedAt), so a run is reused until one of those changes. Only an
// available answer is kept: a failed run is tried again on the next request.
// Two requests that arrive while a run is going share it.
let cached: { token: string; body: StatsBody } | null = null;
let inFlight: { token: string; body: Promise<StatsBody> } | null = null;

function localDay(): string {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function statsToken(script: string, root: string): string {
  const tracker = resolveTrackerPath(root);
  const data = path.join(root, "data");
  return `${localDay()}\n${filesToken([
    script,
    tracker,
    path.join(path.dirname(tracker), "status-log.tsv"),
    path.join(data, "scan-history.tsv"),
    path.join(data, "follow-ups.md"),
    path.join(data, "scan-runs.tsv"),
    path.join(data, "portal-health.tsv"),
    path.join(root, "portals.yml"),
    getProfilePath(root),
  ])}`;
}

export async function GET() {
  const script = rootScript("stats");
  if (!fs.existsSync(script)) return Response.json({ available: false, stats: null });

  const root = careerOpsRoot();
  const token = statsToken(script, root);
  if (cached?.token === token) return Response.json(cached.body);
  if (inFlight?.token !== token) {
    // runStats answers unavailable rather than throwing, so a run never stays
    // stuck in flight; the recheck below only decides whether to keep it.
    const run = { token, body: runStats(script, root).catch((): StatsBody => ({ available: false, stats: null })) };
    inFlight = run;
    void run.body
      .then((body) => {
        // Keep it only if no file changed while the script ran.
        if (body.available && statsToken(script, root) === token) cached = { token, body };
      })
      .catch(() => {})
      .finally(() => {
        if (inFlight === run) inFlight = null;
      });
  }
  return Response.json(await inFlight.body);
}

// Lifetime pipeline stats, read from the core's own stats.mjs — the SAME
// calculator the CLI and the Go dashboard funnel agree on. We never recompute a
// rate here: computeFunnel()'s docstring in stats.mjs is the canonical funnel
// definition ("Hired counts into every stage through everOffer"), and a second
// implementation in TypeScript is how the web's numbers start disagreeing with
// the CLI's. Mirrors /api/followups and /api/doctor.
//
// stats.mjs prints JSON by DEFAULT and rejects a --json flag outright, so this
// passes no flags at all. Worth stating, because every sibling route here spawns
// the script with that flag and copying the shape silently fails.
//
// (The flag is named without quotes on purpose: tests/web-core-argv-contract
// greps this file for quoted --flag literals and requires each to appear in the
// argv it probes, so quoting it here would register a flag this route must
// never pass.)
async function runStats(script: string, root: string): Promise<StatsBody> {
  const stdout = await new Promise<string>((resolve) => {
    // process.execPath + windowsHide: see api/doctor/route.ts — a stale inherited
    // console kills every child with 0xC0000142 on Windows; never inherit one.
    execFile(process.execPath, [script], { cwd: resolveCodeRoot(process.cwd(), process.env), env: coreProfileEnv(root), timeout: 20_000, maxBuffer: 8 << 20, windowsHide: true }, (err, out) =>
      resolve(err ? "" : out || ""),
    );
  });

  try {
    // dotenv and friends can print a banner before the payload, so the JSON
    // starts at the first brace rather than at byte 0 (the same slice
    // /api/followups uses).
    const start = stdout.indexOf("{");
    if (start < 0) return { available: false, stats: null };
    return { available: true, stats: JSON.parse(stdout.slice(start)) };
  } catch {
    return { available: false, stats: null };
  }
}
