import { parseCvTextToMarkdown } from "@/lib/cv/pdf-parser";
import { readBytesUpTo } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CV_BYTES = 500_000;
const MAX_BODY_BYTES = MAX_CV_BYTES + 64 * 1024;
const ALLOWED_EXTENSIONS = [".txt", ".md", ".markdown"];
const ALLOWED_MIME_TYPES = new Set([
  "",
  "application/octet-stream",
  "text/plain",
  "text/markdown",
  "text/x-markdown",
]);

function hasBinarySignature(bytes: Uint8Array): "pdf" | "zip" | "png" | null {
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return "pdf";
  }
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return "zip";
  }
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "png";
  }
  return null;
}

export async function POST(req: Request) {
  let formData: FormData;
  try {
    const body = await readBytesUpTo(req, MAX_BODY_BYTES);
    if (body === null) {
      return Response.json({ error: "Uploaded CV file is too large (max 500KB)" }, { status: 413 });
    }
    formData = await new Response(body as BodyInit, {
      headers: { "content-type": req.headers.get("content-type") ?? "" },
    }).formData();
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

  const hasAllowedExt = ALLOWED_EXTENSIONS.some((ext) => fileName.endsWith(ext));
  const mimeType = (file.type || "").split(";")[0].trim().toLowerCase();
  if (!hasAllowedExt || !ALLOWED_MIME_TYPES.has(mimeType)) {
    return Response.json(
      { error: "Unsupported CV file type. Upload plain text or markdown (.txt, .md, .markdown)." },
      { status: 400 },
    );
  }

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sig = hasBinarySignature(bytes);
    if (sig === "pdf") {
      return Response.json(
        { error: "Direct PDF parsing in quick upload is not supported. Use AI Ingestion (/api/cv/ingest) or upload a plain text/markdown file." },
        { status: 400 },
      );
    }
    if (sig !== null) {
      return Response.json({ error: "Uploaded file contains binary content rather than UTF-8 text" }, { status: 400 });
    }

    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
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
