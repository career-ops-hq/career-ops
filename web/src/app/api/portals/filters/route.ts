import fs from "node:fs";
import { careerOpsRoot, portalsConfigPath } from "@/lib/career-ops";
import { loadYaml } from "@/lib/core/yaml-document.mjs";
import { portalsFilterDefaults } from "@/lib/portals-filter-defaults.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function isMissing(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error
    && (error as { code?: unknown }).code === "ENOENT";
}

// The portals.yml filter lists a scheduled scan falls back to when its own list
// is left empty (#8473). Read-only: the file is never written here, and no path
// leaves the server (the form only needs the values and the file name).
export async function GET() {
  const file = portalsConfigPath(careerOpsRoot());
  let source: string;
  try {
    source = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (isMissing(error)) {
      // No portals.yml yet: an empty job list has no list to fall back to.
      return Response.json({ file: "portals.yml", values: portalsFilterDefaults({}) }, { headers: NO_STORE });
    }
    return Response.json({ error: "could not read portals.yml" }, { status: 500, headers: NO_STORE });
  }
  let doc: unknown;
  try {
    doc = loadYaml(source);
  } catch {
    return Response.json({ error: "portals.yml is not valid YAML" }, { status: 409, headers: NO_STORE });
  }
  return Response.json({ file: "portals.yml", values: portalsFilterDefaults(doc) }, { headers: NO_STORE });
}
