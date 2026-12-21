import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { atomicWrite, atomicWriteWithBackup, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { CV_TOO_LARGE_ERROR, decideCvWrite, MAX_CV_BYTES } from "@/lib/cv-write.mjs";
import { readBytesUpTo } from "@/lib/json-body";

function cvPath() {
  return path.join(careerOpsRoot(), "cv.md");
}

// The version a save names as its base: SHA-256 of the text as read.
function cvHash(content: string) {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export async function GET() {
  try {
    const content = fs.readFileSync(cvPath(), "utf8");
    return NextResponse.json({ content, exists: true, hash: cvHash(content) });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return NextResponse.json({ content: "", exists: false, hash: "" });
    return NextResponse.json({ error: "Couldn't read cv.md." }, { status: 500 });
  }
}

function readCv(file: string): { exists: boolean; content: string } {
  try {
    return { exists: true, content: fs.readFileSync(file, "utf8") };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { exists: false, content: "" };
    throw err;
  }
}

// The new CV (up to MAX_CV_BYTES) is the only large field: the base travels as
// a hash. JSON writes a byte as at most 6 (a control character becomes
// \u00XX), and the rest of the body fits in the remainder.
const MAX_BODY_BYTES = 6 * MAX_CV_BYTES + 4096;

export async function POST(req: Request) {
  // A body past the cap can only hold a CV over the limit: say so, not "bad json".
  let bytes: Uint8Array | null;
  try {
    bytes = await readBytesUpTo(req, MAX_BODY_BYTES);
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400 }); // the upload broke off
  }
  if (bytes === null) return NextResponse.json({ error: CV_TOO_LARGE_ERROR }, { status: 413 });
  let body: { content?: string; backup?: boolean; expected?: { hash?: string; exists?: boolean } } | null = null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed;
  } catch {
    body = null;
  }
  if (!body) return NextResponse.json({ error: "bad json" }, { status: 400 });
  let disk: { exists: boolean; content: string };
  let target: string;
  try {
    target = resolveUserFileWriteTarget(cvPath());
    disk = readCv(target);
  } catch {
    return NextResponse.json({ error: "write failed" }, { status: 500 });
  }
  const decision = decideCvWrite({ exists: disk.exists, hash: disk.exists ? cvHash(disk.content) : "" }, body);
  if (!decision.ok) return NextResponse.json({ error: decision.error }, { status: decision.status });
  try {
    let bak = null;
    if (decision.backup) bak = atomicWriteWithBackup(target, body.content as string);
    else atomicWrite(target, body.content as string);
    return NextResponse.json({ ok: true, backedUp: !!bak, hash: cvHash(body.content as string) });
  } catch {
    return NextResponse.json({ error: "write failed" }, { status: 500 });
  }
}
