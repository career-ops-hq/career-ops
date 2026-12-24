import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { resolveCvTemplate, resolveUserTemplatesDir } from "@/lib/core/cv-template.mjs";
import { readPageFormatSetting, resolveRenderPageFormat } from "@/lib/core/page-format.mjs";
import { getProfilePath } from "@/lib/core/profile-path.mjs";
import { atomicWriteWithBackup } from "@/lib/core/safe-write";
import { inlineDisposition } from "@/lib/content-disposition.mjs";
import { readJsonObject } from "@/lib/json-body";
import { KIT_ID_RE, KIT_PDF_REL_RE, candidateSlugFromProfile, kitCvPdfPaths, renderKitCvPdf, stashKitPdf } from "@/lib/kit-cv-pdf.mjs";
import { withKitLock } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

// Generate PDF on the New application page (#8918). Renders the kit's tailored
// CV the way the Pipeline PDF is rendered (kit-cv-pdf.mjs), records the PDF on
// the kit, and serves it. Nothing is sent or submitted: the PDF is a draft in
// output/ for the user to review.

function kitFile(root: string, id: string) {
  return path.join(root, "data", "application-kits", `${id}.json`);
}

function readKit(file: string): { kit: any } | { status: number; error: string } {
  try {
    return { kit: JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch (err: any) {
    if (err?.code === "ENOENT") return { status: 404, error: "Application kit not found." };
    return { status: 500, error: "Application kit is invalid or unreadable." };
  }
}

// The candidate's name for the file name. A missing profile falls back to
// "candidate"; a profile that exists but cannot be read or parsed is the
// user's to fix, so it is reported, not replaced by a default.
function candidateSlug(root: string): { slug: string } | { error: string } {
  let text: string;
  try {
    text = fs.readFileSync(getProfilePath(root), "utf8");
  } catch (err: any) {
    if (err?.code === "ENOENT") return { slug: "candidate" };
    return { error: `Your profile could not be read: ${err?.message || err}` };
  }
  try {
    return { slug: candidateSlugFromProfile(text) };
  } catch (err: any) {
    return { error: `Your profile is not valid YAML, so the PDF was not generated: ${err?.message || err}` };
  }
}

export async function POST(req: Request) {
  const body = await readJsonObject<{ id?: unknown }>(req);
  const id = typeof body?.id === "string" ? body.id : "";
  if (!KIT_ID_RE.test(id)) return Response.json({ error: "Invalid application kit id." }, { status: 400 });
  const root = careerOpsRoot();
  const file = kitFile(root, id);

  return await withKitLock(file, async () => {
    const read = readKit(file);
    if ("error" in read) return Response.json({ error: read.error }, { status: read.status });
    const { kit } = read;
    const markdown = typeof kit.tailoredCvMarkdown === "string" ? kit.tailoredCvMarkdown : "";
    if (!markdown.trim()) return Response.json({ error: "This kit has no tailored CV to render." }, { status: 400 });
    if (!fs.existsSync(path.join(root, "cv.md"))) return Response.json({ error: "Create cv.md first." }, { status: 400 });

    const candidate = candidateSlug(root);
    if ("error" in candidate) return Response.json({ error: candidate.error }, { status: 500 });

    const codeRoot = resolveCodeRoot(process.cwd(), process.env);
    const profilePath = getProfilePath(root);
    // The profile's page_format decides the sheet. A kit names no country, so
    // `auto` falls back to the core's default; the warning that says so is
    // about an agent envelope this route does not have, so it is not shown.
    const setting = await readPageFormatSetting(codeRoot, profilePath);
    const { format } = await resolveRenderPageFormat(codeRoot, { setting: setting.setting });
    const paths = kitCvPdfPaths({ dataRoot: root, kitId: id, candidateSlug: candidate.slug, recorded: kit.cvPdf });

    // Open PDF serves the path recorded on the kit, so the record is what
    // publishes a render. The previous PDF is kept until the record holds: a
    // render that fails, or that the kit cannot record, is rolled back.
    let stash: { restore: () => void; discard: () => void };
    try {
      stash = stashKitPdf(paths.finalPdf, paths.backup);
    } catch (err: any) {
      return Response.json({ error: `PDF not generated: the current PDF could not be backed up first: ${err?.message || err}` }, { status: 500 });
    }
    let result: Awaited<ReturnType<typeof renderKitCvPdf>>;
    try {
      result = await renderKitCvPdf({
        markdown,
        coreRoot: codeRoot,
        dataRoot: root,
        // Template and page format come from the same profile.
        cvTemplate: await resolveCvTemplate(codeRoot, root, { profilePath }),
        userTemplatesDir: await resolveUserTemplatesDir(codeRoot, root),
        format,
        paths,
        spawnFn: spawn,
        execPath: process.execPath,
      });
    } catch (err) {
      stash.restore();
      throw err;
    }
    if (!result.ok) {
      stash.restore();
      return Response.json({ error: `PDF not generated. ${result.error}` }, { status: 422 });
    }

    const rel = path.relative(root, result.pdf).split(path.sep).join("/");
    try {
      atomicWriteWithBackup(file, `${JSON.stringify({ ...kit, cvPdf: rel }, null, 2)}\n`);
    } catch (err: any) {
      stash.restore();
      return Response.json({ error: `The kit could not record the new PDF, so it was rolled back and the kit's earlier PDF, if any, is unchanged: ${err?.message || err}` }, { status: 500 });
    }
    stash.discard();
    return Response.json({ pdf: rel, warnings: result.warnings });
  });
}

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id") || "";
  if (!KIT_ID_RE.test(id)) return new Response("Invalid application kit id.", { status: 400 });
  const root = careerOpsRoot();
  const read = readKit(kitFile(root, id));
  if ("error" in read) return new Response(read.error, { status: read.status });
  const rel = read.kit?.cvPdf;
  if (typeof rel !== "string" || !KIT_PDF_REL_RE.test(rel) || !rel.endsWith(`-kit-${id}.pdf`)) return new Response("No PDF for this kit yet.", { status: 404 });
  const abs = path.join(root, ...rel.split("/"));
  try {
    return new Response(new Uint8Array(fs.readFileSync(abs)), {
      status: 200,
      headers: { "Content-Type": "application/pdf", "Content-Disposition": inlineDisposition(path.basename(abs)), "Cache-Control": "no-store" },
    });
  } catch (err: any) {
    if (err?.code === "ENOENT") return new Response("The PDF file is missing. Generate it again.", { status: 404 });
    return new Response("Could not read the PDF.", { status: 500 });
  }
}
