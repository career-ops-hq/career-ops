import { readCandidateInfo } from "@/lib/candidate-info";
import { composeEmailDraft } from "@/lib/email-draft.mjs";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await readJsonObject<{
      type?: unknown;
      company?: unknown;
      role?: unknown;
      recipient?: unknown;
      fitPoints?: unknown;
    }>(req);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const type = typeof body.type === "string" ? body.type.trim() : "";
    const company = typeof body.company === "string" ? body.company.trim() : "";
    const role = typeof body.role === "string" ? body.role.trim() : "";
    const recipient = typeof body.recipient === "string" && body.recipient.trim() ? body.recipient.trim() : "there";
    const fitPoints = typeof body.fitPoints === "string" ? body.fitPoints.trim() : "";

    if (!company || !role) {
      return Response.json({ error: "Company and role are required" }, { status: 400 });
    }

    const { name: candidateName } = readCandidateInfo();
    const { subject, body: emailBody } = composeEmailDraft({
      type,
      candidateName,
      company,
      role,
      recipient,
      fitPoints,
    });

    return Response.json({
      subject,
      body: emailBody,
    });
  } catch (err) {
    console.error("Failed to generate email draft:", err);
    return Response.json({ error: "Failed to generate email draft" }, { status: 500 });
  }
}
