import { readCandidateInfo } from "@/lib/candidate-info";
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
    const today = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

    const opening = motivation
      ? `I am writing to express my interest in the ${role} position at ${company}. ${motivation}`
      : `I am writing to express my interest in the ${role} position at ${company}.`;

    const bullets = [impactPoints, approach].filter(Boolean).map((point) => `- ${point}`);
    const bodySection = bullets.length > 0 ? `\n\nKey highlights from my background:\n${bullets.join("\n")}` : "";

    const draft = `${candidateName}
${candidateEmail}
${today}

Hiring Team
${company}

Re: Application for ${role}

Dear ${company} Hiring Team,

${opening}${bodySection}

Thank you for your time and consideration. I welcome the opportunity to discuss how my background aligns with ${company}'s goals.

Sincerely,

${candidateName}`;

    return Response.json({ draft });
  } catch (err) {
    console.error("Failed to generate cover letter draft:", err);
    return Response.json({ error: "Failed to generate cover letter draft" }, { status: 500 });
  }
}
