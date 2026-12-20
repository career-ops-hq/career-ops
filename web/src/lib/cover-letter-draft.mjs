/**
 * Compose a tailored cover letter draft strictly from candidate info and user-supplied
 * talking points (never fabricating achievements or facts).
 *
 * @param {{
 *   candidateName: string;
 *   candidateEmail: string;
 *   company: string;
 *   role: string;
 *   motivation?: string;
 *   impactPoints?: string;
 *   approach?: string;
 *   date?: string;
 * }} input
 * @returns {string}
 */
export function composeCoverLetterDraft({
  candidateName,
  candidateEmail,
  company,
  role,
  motivation = "",
  impactPoints = "",
  approach = "",
  date,
}) {
  const today =
    date ||
    new Date().toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });

  const opening = motivation
    ? `I am writing to express my interest in the ${role} position at ${company}. ${motivation}`
    : `I am writing to express my interest in the ${role} position at ${company}.`;

  const bullets = [impactPoints, approach].filter(Boolean).map((point) => `- ${point}`);
  const bodySection = bullets.length > 0 ? `\n\nKey highlights from my background:\n${bullets.join("\n")}` : "";

  return `${candidateName}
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
}
