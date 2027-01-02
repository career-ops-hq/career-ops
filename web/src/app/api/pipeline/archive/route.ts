import { careerOpsRoot } from "@/lib/career-ops";
import { readArchivedKeys, setArchived } from "@/lib/pipeline-archive.mjs";
import { readJsonObject } from "@/lib/json-body";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Archive/restore tracker rows in the pipeline view. A view flag only: it writes
// data/pipeline-archive.json and never touches data/applications.md.

export async function GET() {
  try {
    return Response.json({ archived: readArchivedKeys(careerOpsRoot()) });
  } catch (e) {
    console.error(`/api/pipeline/archive: read failed: ${e instanceof Error ? e.message : String(e)}`);
    return Response.json({ error: "Could not read the archive file." }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const body = await readJsonObject<{ keys?: unknown; archived?: unknown }>(req);
  if (!body) return Response.json({ error: "bad json" }, { status: 400 });
  if (body.archived !== undefined && typeof body.archived !== "boolean") {
    return Response.json({ error: "archived must be a boolean" }, { status: 400 });
  }
  try {
    // Follow a linked data/pipeline-archive.json so the save updates the shared
    // file instead of replacing the link with a regular copy.
    const writeArchive = (file: string, content: string) => atomicWrite(resolveUserFileWriteTarget(file), content);
    const result = await setArchived(careerOpsRoot(), body.keys, body.archived !== false, writeArchive);
    if (!result.ok) return Response.json({ error: "keys must be application keys" }, { status: 400 });
    return Response.json({ ok: true, changed: result.changed, archived: result.archived });
  } catch (e) {
    console.error(`/api/pipeline/archive: write failed: ${e instanceof Error ? e.message : String(e)}`);
    return Response.json({ error: "Could not save the archive. Please try again." }, { status: 500 });
  }
}
