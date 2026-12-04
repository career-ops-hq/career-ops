import { parseCvTextToMarkdown } from "@/lib/cv/pdf-parser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CV_BYTES = 500_000;

export async function POST(req: Request) {
  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return Response.json({ error: "Expected multipart form data" }, { status: 400 });
  }

  const file = formData.get("file");
  if (!file || !(file instanceof File)) {
    return Response.json({ error: "No file uploaded" }, { status: 400 });
  }
  if (file.size === 0) {
    return Response.json({ error: "Uploaded CV file is empty" }, { status: 400 });
  }
  if (file.size > MAX_CV_BYTES) {
    return Response.json({ error: "Uploaded CV file is too large (max 500KB)" }, { status: 413 });
  }

  const fileName = file.name.toLowerCase();
  if (fileName.endsWith(".docx")) {
    return Response.json(
      { error: "Word documents (.docx) are not supported in quick upload. Use AI Ingestion or upload plain text/markdown." },
      { status: 400 },
    );
  }
  if (fileName.endsWith(".pdf")) {
    return Response.json(
      { error: "Direct PDF parsing in quick upload is not supported. Use AI Ingestion (/api/cv/ingest) or upload a plain text/markdown file." },
      { status: 400 },
    );
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    if (!text.trim() || text.includes("\0")) {
      return Response.json({ error: "Uploaded file contains no readable UTF-8 text" }, { status: 400 });
    }
    const parsed = parseCvTextToMarkdown(text);
    return Response.json({
      ok: true,
      markdown: parsed.markdown,
      candidate: parsed.candidate,
      targetRoles: parsed.targetRoles,
      seed: {
        title: parsed.candidate.title,
        roles: parsed.targetRoles,
        location: parsed.candidate.location,
      },
    });
  } catch (err) {
    if (err instanceof TypeError) {
      return Response.json({ error: "Uploaded file is not valid UTF-8 text" }, { status: 400 });
    }
    console.error("POST /api/cv/upload failed", err);
    return Response.json({ error: "Failed to process CV upload" }, { status: 500 });
  }
}
