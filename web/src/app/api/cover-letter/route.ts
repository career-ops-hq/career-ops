import { readCandidateInfo } from "@/lib/candidate-info";
import { composeCoverLetterDraft } from "@/lib/cover-letter-draft.mjs";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await readJsonObject<{
      company?: unknown;
      role?: unknown;
      motivation?: unknown;
      impactPoints?: unknown;
      approach?: unknown;
    }>(req);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const company = typeof body.company === "string" ? body.company.trim() : "";
    const role = typeof body.role === "string" ? body.role.trim() : "";
    const motivation = typeof body.motivation === "string" ? body.motivation.trim() : "";
    const impactPoints = typeof body.impactPoints === "string" ? body.impactPoints.trim() : "";
    const approach = typeof body.approach === "string" ? body.approach.trim() : "";

    if (!company || !role) {
      return Response.json({ error: "Company and role are required" }, { status: 400 });
    }

    const { name: candidateName, email: candidateEmail } = readCandidateInfo();
    const draft = composeCoverLetterDraft({
      candidateName,
      candidateEmail,
      company,
      role,
      motivation,
      impactPoints,
      approach,
    });

    return Response.json({ draft });
  } catch (err) {
    console.error("Failed to generate cover letter draft:", err);
    return Response.json({ error: "Failed to generate cover letter draft" }, { status: 500 });
  }
}
