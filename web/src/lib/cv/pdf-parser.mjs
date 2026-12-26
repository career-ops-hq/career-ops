// Client-safe local CV text structuring helper (no Node built-ins).
// Structures plain unformatted CV text strictly from content present in rawText;
// never invents roles, metrics, contact details, or sections.

const TITLE_REGEX =
  /(?:(?:Senior|Staff|Lead|Principal|Junior)[ \t]{1,3})?(?:AI|ML|Machine Learning|Software|Platform|Data|Full Stack|Frontend|Backend|Systems|DevOps|Solutions)[ \t]{1,3}(?:Engineer|Architect|Lead|Developer|Scientist|Manager)/gi;

const COMMON_SKILLS = [
  "Python", "TypeScript", "JavaScript", "Go", "Rust", "C++", "Java", "SQL",
  "PyTorch", "TensorFlow", "scikit-learn", "Hugging Face", "LangChain", "LLMs",
  "Next.js", "React", "Node.js", "Kubernetes", "Docker", "AWS", "GCP", "Azure",
  "Kafka", "Redis", "PostgreSQL", "MLOps", "SageMaker", "MLflow", "Airflow",
];

const COMMON_HEADING_PATTERN =
  /^(professional\s+summary|career\s+summary|executive\s+summary|summary(\s+of\s+qualifications)?|profile|technical\s+profile|about\s+me|objective|work\s+experience|professional\s+experience|experience|employment(\s+history)?|skills(\s+(&|and)\s+technologies)?|technical\s+skills|core\s+stack|(?:core|key)\s+(?:skills|competencies)|competencies|areas\s+of\s+expertise|education|projects|selected\s+projects|certifications?|qualifications?|highlights|achievements?|awards?|publications?|languages?|volunteer(ing)?|open\s+source|patents?|interests?|references?)$/i;

const NAME_PARTICLES = new Set([
  "de", "da", "do", "dos", "das", "del", "della", "di", "du", "des",
  "la", "le", "les", "el", "los", "las", "van", "von", "der", "den",
  "ter", "ten", "af", "av", "y", "i", "e",
]);

const PROSE_FUNCTION_WORDS = new Set(["For", "To", "In", "With", "Of", "At", "On", "And", "Or"]);

function isLikelyPersonName(text) {
  if (!text || /\d/.test(text)) return false;
  const words = text.split(" ");
  if (words.length === 0 || words.length > 6) return false;
  return words.every((word, idx) => {
    if (idx > 0 && NAME_PARTICLES.has(word)) return true;
    if (idx > 0 && PROSE_FUNCTION_WORDS.has(word)) return false;
    const segments = word.split("-");
    return segments.every((seg) => /^[\p{Lu}\p{Lt}\p{Lo}][\p{L}\p{M}'’.]*$/u.test(seg));
  });
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchSkill(text, skill) {
  const escaped = escapeRegExp(skill);
  return new RegExp(`(?<![A-Za-z0-9_.])${escaped}(?![A-Za-z0-9_+])`, "i").test(text);
}

function isKnownSectionHeading(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 70) return false;
  if (/^[-*•\d+\.]\s+/.test(trimmed)) return false;
  if (/@|https?:\/\/|www\./i.test(trimmed)) return false;
  if (/^#{1,6}\s+(.+)$/.test(trimmed)) return true;
  if (/^[A-Za-z0-9\s/&'-]{3,50}:$/.test(trimmed)) return true;
  return COMMON_HEADING_PATTERN.test(trimmed);
}

function categorizeSection(title) {
  const t = title.toLowerCase();
  if (/summary|profile|about/i.test(t)) return "summary";
  if (/experience|employment|work history/i.test(t)) return "experience";
  if (/education|academic/i.test(t)) return "education";
  if (/skills|technologies|stack|competencies|expertise/i.test(t)) return "skills";
  return "other";
}

function identifySectionHeading(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 70) return { isHeading: false, title: "" };

  // Skip list items / bullet points
  if (/^[-*•\d+\.]\s+/.test(trimmed)) return { isHeading: false, title: "" };

  // Skip lines that look like emails, URLs, or contact info
  if (/@|https?:\/\/|www\./i.test(trimmed)) return { isHeading: false, title: "" };

  // Markdown heading: e.g. "# Summary", "## Experience", "### Projects"
  const mdMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
  if (mdMatch) {
    const headingText = mdMatch[1].trim();
    return { isHeading: true, title: headingText, category: categorizeSection(headingText) };
  }

  // Standalone heading with colon: "Work Experience:", "Projects:"
  if (/^[A-Za-z0-9\s/&'-]{3,50}:$/.test(trimmed)) {
    const headingText = trimmed.slice(0, -1).trim();
    return { isHeading: true, title: headingText, category: categorizeSection(headingText) };
  }

  // All-caps heading: "WORK EXPERIENCE", "EDUCATION", "SKILLS", "PROJECTS", "PUBLICATIONS"
  if (/^[A-Z0-9\s/&'-]{3,45}$/.test(trimmed) && /[A-Z]/.test(trimmed)) {
    const words = trimmed.split(/\s+/);
    if (words.length <= 6) {
      const titleCased = words
        .map((w) => (w.length <= 2 ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
        .join(" ");
      return { isHeading: true, title: titleCased, category: categorizeSection(trimmed) };
    }
  }

  // Common heading patterns in Mixed Case
  if (COMMON_HEADING_PATTERN.test(trimmed)) {
    return { isHeading: true, title: trimmed, category: categorizeSection(trimmed) };
  }

  return { isHeading: false, title: "" };
}

export function parseCvTextToMarkdown(rawText) {
  if (!rawText || !rawText.trim()) {
    return {
      rawText: "",
      markdown: "",
      candidate: {},
      targetRoles: [],
      skills: [],
    };
  }

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const emailMatch = rawText.match(
    /(?<![A-Za-z0-9._%+-])(?=[A-Za-z0-9._%+\-@]{3,254}(?![A-Za-z0-9_@%+-]|\.[A-Za-z0-9]))[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,24}(?![A-Za-z0-9-]|\.[A-Za-z0-9])/,
  );
  const phoneMatch = rawText.match(/(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/);
  const linkedinMatch = rawText.match(/linkedin\.com\/in\/([a-zA-Z0-9_-]{1,100})/i);
  const githubMatch = rawText.match(/github\.com\/([a-zA-Z0-9_-]{1,64})/i);
  const textWithoutKnownLinks = rawText
    .replace(emailMatch ? emailMatch[0] : "", "")
    .replace(/linkedin\.com\/[^\s|]+/gi, "")
    .replace(/github\.com\/[^\s|]+/gi, "");
  const portfolioMatch = textWithoutKnownLinks.match(
    /(?<![a-zA-Z0-9-@])(?:https?:\/\/)?([a-zA-Z0-9-]{1,63}\.(?:dev|io|me|ai|tech))\b|(?:https?:\/\/)([a-zA-Z0-9-]{1,63}(?:\.[a-zA-Z0-9-]{1,63}){0,4}\.[a-zA-Z]{2,24})/i,
  );

  const stopsHeaderScan = (line) => {
    const isH1 = /^#\s+/.test(line);
    const bare = line.replace(/^#+\s*/, "").trim();
    return isKnownSectionHeading(isH1 ? bare : line);
  };

  const headerContactLines = [];
  for (const l of lines.slice(0, 12)) {
    if (stopsHeaderScan(l)) break;
    if (/^(?:[-*•]\s+|(?:\*\*|__)?(?:skills|tech\s*stack|core\s*stack|languages|technologies|stack)(?:\*\*|__)?\s*:)/i.test(l)) {
      continue;
    }
    headerContactLines.push(l);
  }
  const headerBlock = headerContactLines.join("\n");
  const locMatch = headerBlock.match(
    /\b([A-Z][A-Za-z.'-]{0,23}(?: (?:(?:de|da|do|dos|das|del|della|di|du|des|la|le|les|el|los|las|van|von|am|an|im|of|on|upon|sur|au|aux)|[A-Z][A-Za-z.'-]{0,23})){0,4},[ \t]{1,4}(?:[A-Z]{2}|[A-Z][A-Za-z.'-]{1,23}(?: [A-Za-z.'-]{1,23}){0,2}))(?![ \t]*,|\w)/,
  );
  const location = locMatch ? locMatch[1].trim() : undefined;

  // Extract name only from header lines preceding any known or explicit section heading
  let name;
  const preHeadingLines = [];
  for (const l of lines.slice(0, 5)) {
    if (stopsHeaderScan(l)) break;
    preHeadingLines.push(l);
  }
  const firstNonContact = preHeadingLines.find((l) => {
    const cleaned = l.replace(/^#+\s*/, "").replace(/^CV\s*--\s*/i, "").trim();
    const cleanedSingleSpaced = cleaned.replace(/[ \t]+/g, " ");
    const withoutTitle = cleanedSingleSpaced.replace(new RegExp(TITLE_REGEX.source, "gi"), "").replace(/[|•/\-,\s]+/g, "");
    return (
      Boolean(cleaned) &&
      !l.includes("@") &&
      !l.toLowerCase().includes("linkedin") &&
      !l.toLowerCase().includes("github") &&
      !l.toLowerCase().includes("curriculum vitae") &&
      !l.toLowerCase().includes("resume") &&
      !/^[-*•\d+\.]\s+/.test(l) &&
      !/^\*\*[^*]+:\*\*/.test(l) &&
      !/\.\s*$/.test(l) &&
      withoutTitle.length > 0 &&
      isLikelyPersonName(cleanedSingleSpaced) &&
      (!location || cleaned !== location) &&
      l.length < 60 &&
      !/^https?:\/\//i.test(l)
    );
  });
  if (firstNonContact) {
    name = firstNonContact.replace(/^#+\s*/, "").replace(/^CV\s*--\s*/i, "").trim() || undefined;
  }

  const potentialTitles = [];
  let match;
  const titleScanner = new RegExp(TITLE_REGEX.source, TITLE_REGEX.flags);
  const normalizedTitleText = rawText.replace(/[ \t]+/g, " ");
  while ((match = titleScanner.exec(normalizedTitleText)) !== null) {
    const t = match[0].trim();
    if (!potentialTitles.some((p) => p.toLowerCase() === t.toLowerCase()) && potentialTitles.length < 5) {
      potentialTitles.push(t);
    }
  }
  const title = potentialTitles[0];

  const foundSkills = [];
  const addFoundSkill = (skill) => {
    if (!foundSkills.includes(skill)) foundSkills.push(skill);
  };
  for (const s of COMMON_SKILLS) {
    if (s !== "Go" && matchSkill(rawText, s)) addFoundSkill(s);
  }

  const headerLines = [];
  const sections = [];
  let currentSection = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!currentSection && i === 0 && name && line.replace(/^#+\s*/, "").replace(/^CV\s*--\s*/i, "").trim() === name) {
      continue;
    }
    const headingInfo = identifySectionHeading(line);
    if (headingInfo.isHeading) {
      // Avoid treating a leading markdown `# Full Name` / `# CV -- Name` line as a section heading
      if (/^#\s+/.test(line) && !currentSection && name && headingInfo.title.replace(/^CV\s*--\s*/i, "") === name) {
        continue;
      }
      if (currentSection) sections.push(currentSection);
      let normTitle = headingInfo.title;
      if (headingInfo.category === "summary") normTitle = "Professional Summary";
      else if (headingInfo.category === "experience") normTitle = "Work Experience";
      else if (headingInfo.category === "education") normTitle = "Education";
      else if (headingInfo.category === "skills") normTitle = "Skills";

      currentSection = {
        title: headingInfo.title,
        normalizedTitle: normTitle,
        category: headingInfo.category || "other",
        lines: [],
      };
    } else if (currentSection) {
      currentSection.lines.push(line);
    } else {
      headerLines.push(line);
    }
  }
  if (currentSection) sections.push(currentSection);

  // Detect ambiguous terms such as "Go" only inside explicit skill lines or sections.
  for (const s of sections) {
    if (s.category === "skills") {
      const joined = s.lines.join("\n");
      if (matchSkill(joined, "Go")) addFoundSkill("Go");
    }
  }
  for (const line of lines) {
    const normalizedLabelLine = line.replace(/^[-*•]\s+/, "").replace(/[*_`]+/g, "").trim();
    if (/^(?:skills|tech\s*stack|core\s*stack|languages|technologies|stack)\s*:/i.test(normalizedLabelLine) && matchSkill(line, "Go")) {
      addFoundSkill("Go");
    }
  }

  const mdParts = [];
  mdParts.push(name ? `# CV -- ${name}\n` : "# CV\n");
  if (location) mdParts.push(`**Location:** ${location}`);
  if (emailMatch) mdParts.push(`**Email:** ${emailMatch[0]}`);
  if (phoneMatch) mdParts.push(`**Phone:** ${phoneMatch[0]}`);
  if (linkedinMatch) mdParts.push(`**LinkedIn:** ${linkedinMatch[0]}`);
  if (githubMatch) mdParts.push(`**GitHub:** ${githubMatch[0]}`);
  if (portfolioMatch) mdParts.push(`**Portfolio:** ${portfolioMatch[0]}`);

  const unheadedLines = headerLines.filter((l) => {
    if (name && l.replace(/^#+\s*/, "").trim() === name) return false;
    const stripped = l
      .replace(emailMatch ? emailMatch[0] : "", "")
      .replace(phoneMatch ? phoneMatch[0] : "", "")
      .replace(linkedinMatch ? linkedinMatch[0] : "", "")
      .replace(githubMatch ? githubMatch[0] : "", "")
      .replace(portfolioMatch ? portfolioMatch[0] : "", "")
      .replace(location || "", "")
      .replace(/[|•/\-,–\s]+/g, "");
    return stripped.length > 0;
  });

  const hasSummarySection = sections.some((s) => s.category === "summary");
  if (unheadedLines.length > 0) {
    if (!hasSummarySection && (unheadedLines.length > 1 || unheadedLines[0].length > 30)) {
      mdParts.push("\n## Professional Summary\n");
      mdParts.push(unheadedLines.join("\n") + "\n");
    } else {
      mdParts.push("\n" + unheadedLines.join("\n"));
    }
  }

  let renderedSkills = false;
  for (const s of sections) {
    const content = s.lines.join("\n").trim();
    if (s.category === "skills") {
      renderedSkills = true;
      mdParts.push(`\n## ${s.normalizedTitle}\n`);
      if (content) mdParts.push(content + "\n");
      else if (foundSkills.length > 0) mdParts.push(`- **Core Stack:** ${foundSkills.join(", ")}\n`);
    } else {
      mdParts.push(`\n## ${s.normalizedTitle}\n`);
      if (content) mdParts.push(content + "\n");
    }
  }

  if (!renderedSkills && foundSkills.length > 0) {
    mdParts.push("\n## Skills\n");
    mdParts.push(`- **Core Stack:** ${foundSkills.join(", ")}\n`);
  }

  return {
    rawText,
    markdown: mdParts.join("\n").trim() + "\n",
    candidate: {
      fullName: name,
      title,
      email: emailMatch ? emailMatch[0] : undefined,
      phone: phoneMatch ? phoneMatch[0] : undefined,
      location,
      linkedin: linkedinMatch ? linkedinMatch[0] : undefined,
      github: githubMatch ? githubMatch[0] : undefined,
      portfolio: portfolioMatch ? portfolioMatch[0] : undefined,
    },
    targetRoles: potentialTitles.length > 0 ? potentialTitles : title ? [title] : [],
    skills: foundSkills,
  };
}
