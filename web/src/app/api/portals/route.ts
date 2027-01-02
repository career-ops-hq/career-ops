import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot, portalsConfigPath } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { atomicWriteWithBackup, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { PortalsConfigError, savePortalFilters } from "@/lib/portals-config.mjs";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Merge-safe writer for portals.yml's web-owned filters (a USER-LAYER file).
// Replaces title_filter.positive and, when provided, location_filter.allow;
// seeds from templates/portals.example.yml on first create; and PRESERVES
// tracked_companies plus every other block. Atomic write, confirm-gated
// (setProfile/setPortals). This loads the first home scan after role confirmation.
// With `onlyIfUnset` (setProfile), titles and locations the user already has are
// left alone, and `filled` in the reply says what was written.
// The two lists are edited in the file's text so its comments and commented-out
// companies survive; yaml.dump is only the fallback for a shape the text edit
// cannot place. The read and the write run under the core's portals.yml lock,
// so a board `employers-pick --write` or `discover-ats --write` adds meanwhile
// is kept.

export async function POST(req: Request) {
  const body = await readJsonObject<{ roles?: string[]; location?: string[]; onlyIfUnset?: boolean }>(req);
  if (!body) return Response.json({ error: "bad json" }, { status: 400 });
  const roles = (Array.isArray(body.roles) ? body.roles : []).map((r) => String(r).trim()).filter(Boolean);
  if (roles.length === 0) return Response.json({ error: "no roles" }, { status: 400 });

  const root = careerOpsRoot();
  const codeRoot = resolveCodeRoot(process.cwd(), process.env);
  const lockModule = path.join(codeRoot, "pipeline-lock.mjs");
  const locations = Array.isArray(body.location)
    ? body.location.map((l) => String(l).trim()).filter(Boolean)
    : undefined;

  let result;
  try {
    // A linked portals.yml is followed once, so the lock, the read and the write
    // are all for the same file, also when the link changes meanwhile.
    const file = resolveUserFileWriteTarget(portalsConfigPath(root));
    result = await savePortalFilters(file, path.join(codeRoot, "templates", "portals.example.yml"), roles, locations, {
      write: atomicWriteWithBackup,
      lockModule: fs.existsSync(lockModule) ? lockModule : undefined,
      onlyIfUnset: body.onlyIfUnset === true,
    });
  } catch (error) {
    if (error instanceof PortalsConfigError) {
      return Response.json({ error: error.message }, { status: error.kind === "invalid-user-config" ? 409 : 500 });
    }
    return Response.json({ error: error instanceof Error ? error.message : "write failed" }, { status: 500 });
  }
  if (!result.ok) {
    return Response.json(
      { error: "portals.yml is being written right now by another command; try again", code: "busy" },
      { status: 409, headers: { "Retry-After": "5" } },
    );
  }
  if (result.filled) return Response.json({ ok: true, filled: result.filled });
  return Response.json({ ok: true, roles: roles.length });
}
