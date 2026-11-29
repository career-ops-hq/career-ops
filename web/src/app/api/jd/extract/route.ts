import { extractJdFile } from "@/lib/jd-extract.mjs";
import { jdUploadError, MAX_JD_UPLOAD_BYTES } from "@/lib/jd-upload.mjs";
import { readBytesUpTo } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The file's own limit plus room for the multipart boundaries and headers,
// still under the 10 MiB body that Next's proxy passes on whole.
const MAX_BODY_BYTES = MAX_JD_UPLOAD_BYTES + 64 * 1024;
const UNREADABLE = "That file could not be read. Paste the posting text instead.";
const BAD_UPLOAD = "That upload could not be read. Choose the file again, or paste the posting text.";

// Add job → Paste text → Choose file (#7854): the text of an uploaded PDF,
// DOCX, MD or TXT job description, for the form to put in the Paste text box.
// This route reads and answers; it writes nothing, archives nothing and starts
// nothing. Saving goes through /api/pipeline/capture as pasted text, once the
// user has seen what was read.
//
// One file per request, multipart/form-data, field "file". The body is counted
// as it arrives and dropped past MAX_BODY_BYTES, so an oversized upload is
// never held in full. Every reader fault becomes a 400 with a way out.
export async function POST(req: Request) {
  const type = req.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\b/i.test(type)) return Response.json({ error: BAD_UPLOAD }, { status: 400 });
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return tooLarge();

  let file: FormDataEntryValue | null;
  try {
    const body = await readBytesUpTo(req, MAX_BODY_BYTES);
    if (body === null) return tooLarge();
    const form = await new Response(body as BodyInit, { headers: { "content-type": type } }).formData();
    const files = form.getAll("file");
    if (files.length !== 1) return Response.json({ error: "Choose one file." }, { status: 400 });
    file = files[0];
  } catch {
    return Response.json({ error: BAD_UPLOAD }, { status: 400 });
  }
  if (!(file instanceof File)) return Response.json({ error: "Choose one file." }, { status: 400 });
  const refused = jdUploadError(file);
  if (refused) return Response.json({ error: refused }, { status: file.size > MAX_JD_UPLOAD_BYTES ? 413 : 400 });

  try {
    const extracted = await extractJdFile(new Uint8Array(await file.arrayBuffer()), file.name);
    if (!extracted.ok) return Response.json({ error: extracted.error }, { status: 400 });
    return Response.json({ ok: true, text: extracted.text });
  } catch {
    // extractJdFile does not throw; this keeps the route closed if it ever does.
    return Response.json({ error: UNREADABLE }, { status: 400 });
  }
}

function tooLarge() {
  return Response.json({ error: "That file is larger than 10 MB. Choose the job description itself, or paste the text." }, { status: 413 });
}
