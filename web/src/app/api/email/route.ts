import { readCandidateInfo } from "@/lib/candidate-info";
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

    let subject = "";
    let emailBody = "";

    switch (type) {
      case "recruiter-app": {
        subject = `Application: ${role} — ${candidateName}`;
        const fitSection = fitPoints ? `\n\nA quick summary of my relevant experience:\n- ${fitPoints}` : "";
        emailBody = `Hi ${recipient},

I recently applied for the ${role} opening at ${company} and wanted to reach out directly to express my interest.${fitSection}

I have attached my CV for your convenience and would welcome the opportunity to connect briefly if my background aligns with what you are looking for.

Best regards,
${candidateName}`;
        break;
      }

      case "referral":
        subject = `Quick question regarding ${company} / ${role}`;
        emailBody = `Hi ${recipient},

Hope you're having a great week!

I noticed that ${company} is currently looking for a ${role}. Given your experience at ${company}, I was hoping to ask a couple of quick questions about the team and priorities.

If you have a quick 5 minutes, I'd be grateful for any insights you might be open to sharing.

Thanks so much,
${candidateName}`;
        break;

      case "followup":
        subject = `Following up: ${role} application — ${candidateName}`;
        emailBody = `Hi ${recipient},

I wanted to follow up on my application for the ${role} position at ${company}.

I remain very interested in the opportunity. Please let me know if there are any additional materials or details I can provide to support my application.

Thank you again for your time and consideration!

Best,
${candidateName}`;
        break;

      case "interview-thanks":
        subject = `Thank you — ${company} ${role} interview`;
        emailBody = `Hi ${recipient},

Thank you so much for taking the time to speak with me today about the ${role} role at ${company}.

I really enjoyed our conversation and learning more about the team's upcoming priorities. Our discussion reinforced my enthusiasm for joining ${company}.

Looking forward to the next steps!

Warmly,
${candidateName}`;
        break;

      default:
        subject = `Inquiry regarding ${role} at ${company}`;
        emailBody = `Hi ${recipient},

I am reaching out regarding the ${role} role at ${company}. I'd love to connect and share more about how my experience aligns with your team's goals.

Best,
${candidateName}`;
    }

    return Response.json({
      subject,
      body: emailBody,
    });
  } catch (err) {
    console.error("Failed to generate email draft:", err);
    return Response.json({ error: "Failed to generate email draft" }, { status: 500 });
  }
}
