/**
 * Compose an outreach/application email draft strictly from candidate info and
 * caller-supplied context (never fabricating achievements or fit points).
 *
 * @param {{
 *   type?: string;
 *   candidateName: string;
 *   company: string;
 *   role: string;
 *   recipient?: string;
 *   fitPoints?: string;
 * }} input
 * @returns {{ subject: string; body: string }}
 */
export function composeEmailDraft({
  type = "",
  candidateName,
  company,
  role,
  recipient = "there",
  fitPoints = "",
}) {
  const addressedRecipient = recipient.trim() || "there";

  switch (type) {
    case "recruiter-app": {
      const fitSection = fitPoints ? `\n\nA quick summary of my relevant experience:\n- ${fitPoints}` : "";
      return {
        subject: `Application: ${role} — ${candidateName}`,
        body: `Hi ${addressedRecipient},

I recently applied for the ${role} opening at ${company} and wanted to reach out directly to express my interest.${fitSection}

I have attached my CV for your convenience and would welcome the opportunity to connect briefly if my background aligns with what you are looking for.

Best regards,
${candidateName}`,
      };
    }

    case "referral":
      return {
        subject: `Quick question regarding ${company} / ${role}`,
        body: `Hi ${addressedRecipient},

Hope you're having a great week!

I noticed that ${company} is currently looking for a ${role}. Given your experience at ${company}, I was hoping to ask a couple of quick questions about the team and priorities.

If you have a quick 5 minutes, I'd be grateful for any insights you might be open to sharing.

Thanks so much,
${candidateName}`,
      };

    case "followup":
      return {
        subject: `Following up: ${role} application — ${candidateName}`,
        body: `Hi ${addressedRecipient},

I wanted to follow up on my application for the ${role} position at ${company}.

I remain very interested in the opportunity. Please let me know if there are any additional materials or details I can provide to support my application.

Thank you again for your time and consideration!

Best,
${candidateName}`,
      };

    case "interview-thanks":
      return {
        subject: `Thank you — ${company} ${role} interview`,
        body: `Hi ${addressedRecipient},

Thank you so much for taking the time to speak with me today about the ${role} role at ${company}.

I really enjoyed our conversation and learning more about the team's upcoming priorities. Our discussion reinforced my enthusiasm for joining ${company}.

Looking forward to the next steps!

Warmly,
${candidateName}`,
      };

    default:
      return {
        subject: `Inquiry regarding ${role} at ${company}`,
        body: `Hi ${addressedRecipient},

I am reaching out regarding the ${role} role at ${company}. I'd love to connect and share more about how my experience aligns with your team's goals.

Best,
${candidateName}`,
      };
  }
}
