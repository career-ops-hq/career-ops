import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { atomicWrite } from "@/lib/core/safe-write";
import { readBytesUpTo } from "@/lib/json-body";
import {
  hasOversizedTask,
  MAX_TASK_TEXT,
  normalizeProgress,
  PROGRESS_EDIT_BYTES,
  progressBytes,
  progressStateLimit,
} from "@/lib/prep.mjs";
import { readJsonFile } from "@/lib/json-file.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Prep checklist progress lives in the user's data folder, separate from the
// generated prep guides (those are never rewritten by ticking a box).
const file = () => path.join(careerOpsRoot(), "data", "prep-progress.json");

// Missing file -> empty progress. A damaged file is reported, not replaced:
// the viewer stops saving until the user fixes it, so no progress is lost.
export async function GET() {
  try {
    return Response.json(normalizeProgress(readJsonFile(file(), { ticks: {}, tasks: {} })));
  } catch {
    return Response.json(
      { error: "data/prep-progress.json could not be read. Fix or delete it, then reload." },
      { status: 500 },
    );
  }
}

// The viewer sends the whole progress object on every edit, so the body grows
// with it. A saved state may weigh up to 8 MiB (measured as the compact JSON
// the viewer sends), or as much as the file already on disk when progress
// saved before this limit is bigger; the body cap adds room for one edit on
// top. Whatever the GET returns therefore fits the next PUT, and the body is
// still counted as it arrives. Over the limit, the save is refused rather than
// trimmed, so nothing is silently dropped.
// The existing state's size, measured the same way as the new one (compact
// JSON of the normalized state), so the file's pretty-printing never adds
// allowance from one save to the next.
// A missing file weighs 0. A damaged one throws: PUT then answers like GET and
// writes nothing, so a save can't replace progress the user may still recover.
// readJsonFile decides what "missing" means (ENOENT only), so a path that
// exists but can't be read, such as a symlink loop, still counts as damaged.
const savedBytes = (p: string) => {
  const saved = readJsonFile(p, null);
  return saved === null ? 0 : progressBytes(normalizeProgress(saved));
};

// 8 for the usual limit, one decimal for a larger grandfathered one.
const mib = (bytes: number) => {
  const n = bytes / (1024 * 1024);
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
};

export async function PUT(req: Request) {
  let existing: number;
  try {
    existing = savedBytes(file());
  } catch {
    return Response.json(
      { error: "data/prep-progress.json could not be read. Fix or delete it, then reload." },
      { status: 500 },
    );
  }
  const limit = progressStateLimit(existing);
  const tooLarge = () => Response.json(
    { error: `Your prep progress is over ${mib(limit)} MiB. Remove some tasks, then try again.` },
    { status: 413 },
  );
  let bytes: Uint8Array | null;
  try {
    bytes = await readBytesUpTo(req, limit + PROGRESS_EDIT_BYTES);
  } catch {
    return Response.json({ error: "Expected a JSON object." }, { status: 400 }); // the upload broke off
  }
  if (bytes === null) return tooLarge();
  let body: unknown = null;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "Expected a JSON object." }, { status: 400 });
  }
  if (hasOversizedTask(body)) {
    return Response.json({ error: `A task is longer than ${MAX_TASK_TEXT} characters. Shorten it.` }, { status: 400 });
  }
  const state = normalizeProgress(body);
  if (progressBytes(state) > limit) return tooLarge();
  try {
    atomicWrite(file(), JSON.stringify(state, null, 2));
    return Response.json({ ok: true });
  } catch {
    return Response.json({ error: "Could not write data/prep-progress.json." }, { status: 500 });
  }
}
