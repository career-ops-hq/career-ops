/**
 * kit-cv-payload.mjs: read an application kit's tailored CV (Markdown in
 * cv.md's own shape) into the build-cv-html.mjs JSON Input Schema payload
 * (#8918), so the kit PDF goes through the same template, fact gate, locked
 * sections and page budget as the Pipeline PDF.
 *
 * It copies text as written. Nothing is reworded, ranked or trimmed: an
 * over-budget CV is refused by generate-pdf.mjs, not shortened here. When the
 * Markdown is not in a shape this can read (no `# Name`, no Experience
 * section with `###` entries carrying a company and a role, or a section the
 * template has no place for), it returns the reason and the caller says so,
 * instead of guessing or leaving content out.
 *
 * cv.md's shape knowledge (Pandoc lines, headings, Experience section names,
 * `### Company -- Location` entries) lives in the core's lib/cv-markdown.mjs,
 * which the caller passes in, as cv-studio/base-cv.mjs does. The web app cannot
 * import core modules statically, and a second copy would drift from the
 * checks that use them.
 *
 * Two entry shapes are read:
 *   ### Company -- Location         (examples/cv-example.md)
 *   **Role**
 *   2020-2024
 * and
 *   ### Role | Company | Location | Dates
 *
 * @typedef {typeof import("../../../lib/cv-markdown.mjs")} CvMarkdown
 */

const NAME_PREFIX = /^(?:cv|r[eé]sum[eé]|curriculum vitae)\s*(?:—|–|-{1,3}|:)\s*/i;
const BULLET = /^\s*[-*+•]\s+(.*)$/;
const DATES = /\b(?:19|20)\d{2}\b|\bpresent\b|\bcurrent\b/i;
const YEAR = /\b(?:19|20)\d{2}\b/g;
const LINK = /\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const PHONE = /\+?\d[\d ().-]{7,}\d/;

// The builder's sections, keyed the way the core's cv-section-aliases.mjs keys
// a heading (it knows translated titles: "Educación", "Habilidades", ...).
const SECTION_KEY_MAP = new Map([
  ["summary", "summary"],
  ["skills", "skills"],
  ["competencies", "skills"],
  ["projects", "projects"],
  ["education", "education"],
  ["certifications", "certifications"],
  ["awards", "awards"],
]);

// English titles the alias table leaves out, as cv.md files use them.
const EXTRA_SECTION_KEYS = [
  ["skills", /skills|technologies/i],
  ["projects", /projects?|entrepreneur|ventures?/i],
];

function linksIn(text) {
  return [...String(text).matchAll(LINK)].map((m) => ({ label: m[1], url: m[2] }));
}

/**
 * @param {string} markdown
 * @param {CvMarkdown} cvMarkdown
 * @param {(title: string) => string|null} aliasSectionKey
 */
function readSections(markdown, cvMarkdown, aliasSectionKey) {
  const { normalizePandocLine, headingText, isExperienceHeading, toPlainText } = cvMarkdown;
  const doc = { name: "", preamble: [], sections: [], extraHeadings: [] };
  let current = null;
  // HTML comments (notes to the author, one line or many) are not CV text.
  // Stripped until nothing changes: one pass over "<!<!---->--" would leave a
  // new "<!--" behind. (build-cv-html.mjs escapes every value regardless.)
  let text = String(markdown ?? "");
  for (let prev = null; prev !== text;) {
    prev = text;
    text = text.replace(/<!--[\s\S]*?-->/g, "");
  }
  text = text.replace(/\r\n?/g, "\n");
  for (const raw of text.split("\n")) {
    const line = normalizePandocLine(raw).trimEnd();
    const h1 = headingText(line, 1);
    if (h1 !== null) {
      if (!doc.name) doc.name = toPlainText(h1).replace(NAME_PREFIX, "").trim();
      else doc.extraHeadings.push(toPlainText(h1).trim());
      continue;
    }
    const h2 = headingText(line, 2);
    if (h2 !== null) {
      const title = toPlainText(h2).trim();
      const key = isExperienceHeading(title)
        ? "experience"
        : SECTION_KEY_MAP.get(aliasSectionKey(title)) ?? EXTRA_SECTION_KEYS.find(([, re]) => re.test(title))?.[0] ?? null;
      current = { key, title, lines: [] };
      doc.sections.push(current);
      continue;
    }
    if (current) current.lines.push(line);
    else if (line.trim()) doc.preamble.push(line.trim());
  }
  return doc;
}

/**
 * Split a section's lines into blocks: `###` entries, each with its bullets
 * and other text lines. Lines before the first `###` form a block with no
 * heading. A soft-wrapped bullet (Pandoc wraps at 72 columns) is joined back.
 */
function readBlocks(lines, cvMarkdown) {
  const { headingText } = cvMarkdown;
  // `items` keeps the order bullets and text lines came in, which
  // splitRoles() needs to tell where a second role under one company starts.
  const blocks = [{ heading: null, headingLine: null, bullets: [], text: [], items: [] }];
  let open = null;
  for (const line of lines) {
    const h3 = headingText(line, 3);
    if (h3 !== null) {
      blocks.push({ heading: h3, headingLine: line, bullets: [], text: [], items: [] });
      open = null;
      continue;
    }
    const block = blocks[blocks.length - 1];
    if (!line.trim()) { open = null; continue; }
    const bullet = BULLET.exec(line);
    if (bullet) {
      block.bullets.push(bullet[1].trim());
      block.items.push({ kind: "bullet", index: block.bullets.length - 1 });
      open = "bullet";
    } else if (open === "bullet" && /^\s+/.test(line)) {
      block.bullets[block.bullets.length - 1] += ` ${line.trim()}`;
    } else if (open === "text") {
      block.text[block.text.length - 1] += ` ${line.trim()}`;
    } else {
      block.text.push(line.trim());
      block.items.push({ kind: "text", index: block.text.length - 1 });
      open = block.heading === null ? "text" : null;
    }
  }
  return blocks;
}

/**
 * A block's bullets and text lines in the order they were written. build-cv-
 * html.mjs lists them as given, so reading the two arrays one after the other
 * would move a paragraph written after a bullet ahead of it.
 */
function inOrder(block) {
  return block.items.map((item) => (item.kind === "bullet" ? block.bullets : block.text)[item.index]);
}

// A period spelled out in full ("Septiembre de 2019 hasta Septiembre de 2021")
// can be longer than 40 characters, and it is still the role's dates.
const isDateLine = (line, cvMarkdown) => {
  const plain = cvMarkdown.toPlainText(line).trim();
  return (DATES.test(plain) && plain.length <= 40) || isEmploymentPeriod(line, cvMarkdown);
};

// A whole line that is an employment period, and nothing else: "2020 - 2024",
// "Jan 2020 - Present", "09/2021 - Present". The same date syntax as
// CV_DATE_ONLY in scripts/export-ats-text.mjs. A line that only contains a
// year ("Won the 2023 team award") is not one, so it cannot start a role.
const DATE_POINT = String.raw`(?:\d{4}(?:[-/]\d{1,2}(?:[-/]\d{1,2})?)?\b|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{4}|\d{1,2}\/\d{4}\b)`;
const EMPLOYMENT_PERIOD = new RegExp(`^${DATE_POINT}(?:\\s*(?:[-–—]+|to)\\s*(?:${DATE_POINT}|present|current|now))?$`, "i");
// The same line in another language: "2022 - actualidad", "Ene 2022 - Dic 2023",
// "März 2022 – heute", "01.2019 bis 12.2021", "2019年4月 - 2021年3月". The month
// can be any word, so there is no list of months per language to keep, but only
// inside a range that ends in a date or in a word for "present". Prose with a
// year in it ("2023 recognition from the board") is still not a period.
const ANY_DATE_POINT = String.raw`(?:[\p{L}\p{M}]{2,12}\.?\s+(?:del?\s+)?)?(?:\d{1,2}[./ ])?(?:19|20)\d{2}(?:[-./]\d{1,2}|\s*[年년](?:\s*\d{1,2}\s*[月월])?)?(?:\s*[гр]\.)?`;
const RANGE_SEPARATOR = String.raw`(?:\s*(?:[-–—~～〜]+|至|到|から|부터)\s*|\s+(?:to|bis|a|à|hasta|até|al|tot|til|till|do|по|до)\s+)`;
// The languages of modes/, by script. A language that is missing here still
// reads when the period ends in a year.
const PRESENT_WORDS = [
  "present|current|now|today|présent|aujourd['’]hui|presente|(?:la\\s+)?actualidad|actual(?:mente)?|hoy|atual(?:mente)?|hoje",
  "heute|aktuell|oggi|attuale|in corso|heden|nu|nuværende|nåværende|nuvarande|i dag|obecnie|sekarang|saat ini|günümüz|halen|nay|hiện tại|hiện nay",
  "настоящее время|сейчас|зараз|нині|теперішній час|الآن|حتى الآن|الحاضر|वर्तमान|अब तक|至今|迄今|现在|現在|目前|현재",
].join("|");
const TRANSLATED_PERIOD = new RegExp(`^${ANY_DATE_POINT}(?:${RANGE_SEPARATOR}(?:${ANY_DATE_POINT}|${PRESENT_WORDS})|\\s*(?:至今|迄今))$`, "iu");
// Bold lines that head a part of a role, never a role of their own.
const ROLE_SUBHEADING = /^(?:highlights|key achievements|achievements|responsibilities|key responsibilities|selected work):?$/i;
const isEmploymentPeriod = (line, cvMarkdown) => {
  const plain = cvMarkdown.toPlainText(line).trim().replace(/^\((.*)\)$/, "$1").normalize("NFC");
  return EMPLOYMENT_PERIOD.test(plain) || TRANSLATED_PERIOD.test(plain);
};

/**
 * A `### Company` entry can hold more than one role, each a bold line with its
 * own dates and bullets (a promotion, or two stints). Split it into one block
 * per role, so each role keeps its own dates and bullets, as parseCvMarkdown()
 * in scripts/export-ats-text.mjs does. A later bold line starts a role only
 * when the next line holds an employment period and nothing else ("2020 -
 * 2022", "Ene 2020 - Dic 2021"). Any other bold line stays inside the role
 * above, and so does a subheading such as `**Highlights**` whatever follows it.
 * The first role needs less: a short line with a year in it under the title is
 * its dates, in any language, as parseCvMarkdown() takes a line that starts
 * with a year.
 * The one-line `### Role | Company | ...` shape names its role in the heading
 * and is left whole.
 */
function splitRoles(block, cvMarkdown) {
  const { toPlainText, boldLineText } = cvMarkdown;
  if (toPlainText(block.heading).split("|").map((p) => p.trim()).filter(Boolean).length >= 3) return [block];
  const roles = [];
  let current = null;
  const open = () => {
    current = { ...block, bullets: [], text: [] };
    roles.push(current);
  };
  open();
  let seenRole = false;
  block.items.forEach((item, i) => {
    if (item.kind === "bullet") {
      current.bullets.push(block.bullets[item.index]);
      return;
    }
    const line = block.text[item.index];
    const next = block.items[i + 1];
    const bold = boldLineText(line);
    const under = bold && !ROLE_SUBHEADING.test(bold.trim()) && next?.kind === "text" ? block.text[next.index] : null;
    if (under !== null) {
      if (seenRole && isEmploymentPeriod(under, cvMarkdown)) open();
      if (isDateLine(under, cvMarkdown)) seenRole = true;
    }
    current.text.push(line);
  });
  return roles;
}

function experienceEntry(block, cvMarkdown) {
  const { parseCompanyHeading, toPlainText, boldLineText } = cvMarkdown;
  const parts = toPlainText(block.heading).split("|").map((p) => p.trim()).filter(Boolean);
  const entry = { company: "", role: "", location: "", dates: "", bullets: block.bullets.map(cvMarkdown.stripMarkdownLinks) };
  if (parts.length >= 3) {
    entry.role = parts[0];
    entry.company = parts[1];
    if (DATES.test(parts[parts.length - 1])) entry.dates = parts.pop();
    entry.location = parts.slice(2).join(", ");
  } else {
    const parsed = parseCompanyHeading(block.headingLine);
    entry.company = toPlainText(parsed ? parsed.company : block.heading).trim();
    entry.location = parsed ? toPlainText(parsed.location).trim() : "";
  }
  const extra = [];
  for (const line of block.text) {
    const bold = boldLineText(line);
    // boldLineText() leaves out a trailing italic qualifier, and
    // `**Analyst** *(contract)*` must keep "(contract)" as
    // `**Analyst (contract)**` does (#8918 review).
    if (!entry.role && bold) {
      const qualifier = /\s+(?:\*([^*\s][^*]*)\*|_([^_\s][^_]*)_)\s*$/.exec(line);
      entry.role = qualifier ? `${bold} ${toPlainText(qualifier[1] ?? qualifier[2]).trim()}` : bold;
    }
    else if (!entry.dates && isDateLine(line, cvMarkdown)) entry.dates = toPlainText(line);
    else extra.push(toPlainText(line));
  }
  if (extra.length) entry.context = extra.join(" ");
  if (!entry.location) delete entry.location;
  return entry;
}

// A place in a project heading: "Example City, EX", "Remote, USA", "Hybrid".
// "Python, SQL" and "Python, Go" are not: no upper-case two-letter region code
// ends them.
const isProjectPlace = (p) => /,\s*[A-Z]{2}$/.test(p) || /\b(?:remote|hybrid|on-?site)\b/i.test(p);

function projectFromHeading(block, cvMarkdown) {
  const { toPlainText } = cvMarkdown;
  const raw = block.heading.split("|").map((p) => p.trim()).filter(Boolean);
  const url = raw.flatMap(linksIn)[0]?.url;
  const dates = raw.slice(1).find((p) => DATES.test(p) && linksIn(p).length === 0);
  // The other parts of the heading are kept (#8918 review). A place
  // ("Example City, EX", "Remote") goes in brackets after the name with the
  // dates, as the builder has no project location. Anything else ("Python and
  // SQL" in `### Report Kit | Python and SQL | 2023`) is the project's stack,
  // which the builder shows as `tech`. A part that is only a link gave the URL.
  const isLinkOnly = (p) => linksIn(p).length > 0 && !p.replace(LINK, "").trim();
  const others = raw.slice(1).filter((p) => p !== dates && !isLinkOnly(p)).map((p) => toPlainText(p).trim()).filter(Boolean);
  const places = others.filter(isProjectPlace);
  const tech = others.filter((p) => !isProjectPlace(p));
  const note = [...places, ...(dates ? [toPlainText(dates)] : [])].join(", ");
  const name = `${toPlainText(raw[0])}${note ? ` (${note})` : ""}`;
  const project = { name, ...(url ? { url } : {}), ...(tech.length ? { tech: tech.join(", ") } : {}) };
  // The builder reads `description` OR `bullets`, never both, so with bullets a
  // paragraph goes in as one of them, in the place it was written.
  if (block.bullets.length) project.bullets = inOrder(block).map((t) => cvMarkdown.stripMarkdownLinks(block.bullets.includes(t) ? t : toPlainText(t)));
  else if (block.text.length) project.description = cvMarkdown.stripMarkdownLinks(block.text.map((t) => toPlainText(t)).join(" "));
  return project;
}

function projectFromBullet(text, cvMarkdown) {
  const { toPlainText } = cvMarkdown;
  const lead = /^\*\*(.+?)\*\*\s*(?:\(([^)]+)\))?\s*(?:—|–|-{1,3}|:)?\s*(.*)$/.exec(text)
    || /^\[([^\]]+)\]\(([^)\s]+)\)\s*(?:—|–|-{1,3}|:)\s*(.*)$/.exec(text);
  if (lead && text.startsWith("[")) {
    return { name: toPlainText(lead[1]), url: lead[2], ...(lead[3] ? { description: cvMarkdown.stripMarkdownLinks(lead[3]) } : {}) };
  }
  if (lead) {
    const link = linksIn(lead[1])[0];
    return {
      name: toPlainText(lead[1]),
      ...(link ? { url: link.url } : {}),
      ...(lead[2] ? { badge: toPlainText(lead[2]) } : {}),
      ...(lead[3] ? { description: cvMarkdown.stripMarkdownLinks(lead[3]) } : {}),
    };
  }
  const split = /^(.+?)(?:\s+(?:—|–|-{2,3})\s+|:\s+)(.+)$/.exec(text);
  if (split) {
    const link = linksIn(split[1])[0];
    return { name: toPlainText(split[1]), ...(link ? { url: link.url } : {}), description: cvMarkdown.stripMarkdownLinks(split[2]) };
  }
  return { name: toPlainText(text) };
}

/**
 * One Education line as one or more entries. With `|` separators the last part
 * is the institution (and its location after a comma) and each earlier part is
 * a credential from it: `PhD, Biology | Graduate Certificate | Some University,
 * City, ST`. A part that is only a year is that line's year.
 */
function educationEntries(text, cvMarkdown) {
  const { toPlainText } = cvMarkdown;
  const plain = toPlainText(text);
  const years = plain.match(YEAR);
  // A part that is only a range ("2019 - 2021", "2023 - Present") is the
  // line's dates, kept whole as educationFromHeading() keeps one, and never
  // the institution (#8918 review). A part that is only a year is its year.
  const DATE_PART = /^\(?\s*(?:19|20)\d{2}(?:\s*(?:[-–—]+|to)\s*(?:(?:19|20)\d{2}|present|current|now))?\s*\)?$/i;
  const all = plain.split("|").map((p) => p.trim());
  const range = all.find((p) => DATE_PART.test(p) && /[-–—]|\bto\b/i.test(p));
  const year = range ? range.replace(/^\(\s*|\s*\)$/g, "") : years ? years[years.length - 1] : "";
  const withYear = (entry) => (year ? { ...entry, year } : entry);
  const parts = all.filter((p) => p && !DATE_PART.test(p));
  if (parts.length >= 2) {
    const [org, ...where] = parts.pop().split(",").map((p) => p.trim());
    return parts.map((title) => withYear({ title, org, ...(where.length ? { location: where.join(", ") } : {}) }));
  }
  const bare = (parts[0] || "").replace(/\s*\(\s*(?:19|20)\d{2}\s*\)\s*$/, "").trim();
  const comma = bare.lastIndexOf(",");
  return [withYear(comma > 0 ? { title: bare.slice(0, comma).trim(), org: bare.slice(comma + 1).trim() } : { title: bare })];
}

/**
 * An Education entry written as its own block: `### MS Statistics`, then the
 * institution on the next line, and optionally the year and a description.
 */
function educationFromHeading(block, cvMarkdown) {
  const { toPlainText } = cvMarkdown;
  const lines = inOrder(block).map((t) => toPlainText(t)).filter(Boolean);
  const entry = { title: toPlainText(block.heading).trim() };
  const rest = [];
  for (const line of lines) {
    const year = line.match(YEAR);
    const yearOnly = /^\(?\s*(?:19|20)\d{2}(?:\s*[-–]\s*(?:(?:19|20)\d{2}|present))?\s*\)?$/i.test(line);
    // A range ("2023 - Present") is kept whole: cutting it to its first year
    // would turn an ongoing degree into a finished one.
    if (yearOnly) {
      const value = line.replace(/^\(\s*|\s*\)$/g, "");
      // The builder shows one year per entry: a second one would be lost.
      if (entry.year !== undefined && entry.year !== value) {
        return { reason: `"${entry.title}" has two dates, ${entry.year} and ${value}, and the template shows one. Write them as one range, such as "${entry.year} - ${value}".` };
      }
      entry.year = value;
    }
    else if (!entry.org) {
      const [org, ...where] = line.replace(/\s*\(\s*(?:19|20)\d{2}\s*\)\s*$/, "").split(",").map((p) => p.trim());
      entry.org = org;
      if (where.length) entry.location = where.join(", ");
      if (year && !entry.year) entry.year = year[year.length - 1];
    } else rest.push(line);
  }
  if (rest.length) entry.description = rest.join(" ");
  return { entry };
}

function skillLine(text, cvMarkdown) {
  const { toPlainText } = cvMarkdown;
  const m = /^\*\*(.+?):\*\*\s*(.+)$/.exec(text) || /^\*\*(.+?)\*\*\s*:\s*(.+)$/.exec(text);
  if (m) return { category: toPlainText(m[1]), items: toPlainText(m[2]) };
  const items = toPlainText(text);
  return items ? { items } : null;
}

// A city, a region or a work mode: "Example City, EX", "Remote", "Hybrid".
const looksLikePlace = (text) => /,|\b(?:remote|hybrid|on-?site)\b/i.test(text);

function candidateFrom(name, preamble, cvMarkdown) {
  const { toPlainText } = cvMarkdown;
  const candidate = { name };
  const tokens = [];
  for (const raw of preamble) {
    const parts = raw.split(/\s+\|\s+|\s+·\s+/);
    for (const part of parts) {
      const labelled = /^\*\*([^*:]+):\*\*\s*(.+)$/.exec(part.trim());
      const token = labelled ? { label: labelled[1].trim(), value: labelled[2].trim() } : { label: "", value: part.trim() };
      tokens.push({ ...token, alone: parts.length === 1 });
    }
  }
  const asLink = (value, display) => {
    const link = linksIn(value)[0];
    const url = link ? link.url : toPlainText(value);
    return { url: /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`, display: link ? display ?? link.label : toPlainText(value) };
  };
  let contactSeen = false;
  let lone = null;
  // The builder shows one value per field. A second, different email, phone or
  // link, or header text that fits no field, would be left out of the PDF, so
  // the read fails with the reason instead (#8918 review).
  let reason = null;
  const shown = (v) => (typeof v === "string" ? v : v.display || v.url);
  const put = (key, value, what) => {
    const prev = candidate[key];
    if (prev === undefined) candidate[key] = value;
    else if (JSON.stringify(prev) !== JSON.stringify(value)) {
      reason ??= `The header has two ${what} values, "${shown(prev)}" and "${shown(value)}", and the template shows one.`;
    }
  };
  for (const { label, value, alone } of tokens) {
    if (!value) continue;
    const before = Object.keys(candidate).length;
    const plain = toPlainText(value);
    const hay = `${label} ${value}`;
    if (/linkedin/i.test(hay)) put("linkedin", asLink(value), "LinkedIn");
    else if (/github/i.test(hay)) put("github", asLink(value), "GitHub");
    else if (/e-?mail/i.test(label) || (EMAIL.test(plain) && !linksIn(value).length)) put("email", EMAIL.exec(plain)?.[0] ?? plain, "email");
    else if (/phone|tel/i.test(label) || (!label && PHONE.test(plain) && plain.replace(PHONE, "").trim() === "")) put("phone", plain, "phone");
    else if (/location|address|city/i.test(label)) put("location", plain, "location");
    else if (/portfolio|website|web|site|scholar/i.test(label) || linksIn(value).length) put("portfolio", asLink(value), "website");
    else if (!label && alone && !contactSeen && lone === null && !looksLikePlace(plain)) {
      // A line of its own above the contact details: "Senior Data Engineer"
      // (a headline) or "London" (a city). Decided after the loop.
      lone = plain;
      continue;
    }
    else if (!label && !/\d{3}/.test(plain)) put("location", plain, "location");
    else reason ??= label
      ? `The header field "${label}" has no place in the CV template.`
      : `The header text "${plain}" has no place in the CV template.`;
    if (Object.keys(candidate).length > before) contactSeen = true;
  }
  if (reason) return { reason };
  if (lone !== null) {
    // With the location written elsewhere, the line is the headline under the
    // name, which the builder shows as candidate.title (#8918 review). With no
    // location anywhere, the text alone cannot tell "Senior Data Engineer"
    // from "London", so the read fails rather than guess.
    if (candidate.location === undefined) {
      return {
        reason: `The line "${lone}" under the name could be a headline or the location. Write the location as \`**Location:** ...\` or on the contact line, and the line is read as the headline.`,
      };
    }
    candidate.title = lone;
  }
  return { candidate };
}

const fail = (reason) => ({ ok: false, reason });
const hasContent = (block) => block.bullets.length > 0 || block.text.length > 0;

/**
 * @param {string} markdown The kit's tailoredCvMarkdown.
 * @param {CvMarkdown} cvMarkdown The core's lib/cv-markdown.mjs.
 * @param {(title: string) => string|null} aliasSectionKey The core's
 *   cv-section-aliases.mjs aliasSectionKey.
 * @returns {{ok: true, payload: object} | {ok: false, reason: string}} The
 *   build-cv-html.mjs payload, or why the Markdown cannot be read without
 *   leaving something out. Content is never dropped silently: a section or
 *   block the builder has no place for fails the read.
 */
export function kitMarkdownToPayload(markdown, cvMarkdown, aliasSectionKey) {
  const doc = readSections(markdown, cvMarkdown, aliasSectionKey);
  if (!doc.name) return fail("It has no `# Name` heading.");
  if (doc.extraHeadings.length) return fail(`It has a second \`#\` heading, "${doc.extraHeadings[0]}", and the template has a place for one only: the name.`);
  const experienceSections = doc.sections.filter((s) => s.key === "experience");
  if (experienceSections.length === 0) return fail("It has no Experience section.");

  for (const section of doc.sections) {
    if (section.key) continue;
    if (readBlocks(section.lines, cvMarkdown).some((b) => b.heading !== null || hasContent(b))) {
      return fail(`The section "${section.title}" has no place in the CV template.`);
    }
  }

  const experience = [];
  for (const section of experienceSections) {
    const [lead, ...entries] = readBlocks(section.lines, cvMarkdown);
    if (hasContent(lead)) return fail(`"${section.title}" has text before its first \`###\` entry.`);
    experience.push(...entries.flatMap((b) => splitRoles(b, cvMarkdown)).map((b) => experienceEntry(b, cvMarkdown)));
  }
  if (experience.length === 0) return fail("Its Experience section has no `###` entries.");
  if (experience.some((e) => !e.company || !e.role)) return fail("An Experience entry has no company or no role.");

  const header = candidateFrom(doc.name, doc.preamble, cvMarkdown);
  if (header.reason) return fail(header.reason);
  const payload = {
    lang: "en",
    candidate: header.candidate,
    sections: { experience: experienceSections[0].title },
    experience,
  };

  const one = (key) => {
    const found = doc.sections.filter((s) => s.key === key);
    return found.length > 1 ? { error: fail(`It has more than one "${found[0].title}" section.`) } : { section: found[0] };
  };

  const summary = one("summary");
  if (summary.error) return summary.error;
  if (summary.section) {
    const [lead, ...rest] = readBlocks(summary.section.lines, cvMarkdown);
    if (rest.length) return fail(`"${summary.section.title}" has \`###\` entries.`);
    const text = cvMarkdown.stripMarkdownLinks(
      inOrder(lead).join(" "),
    ).trim();
    if (text) {
      payload.summary = text;
      payload.sections.summary = summary.section.title;
    }
  }

  const projectSections = doc.sections.filter((s) => s.key === "projects");
  const projects = projectSections.flatMap((s) => readBlocks(s.lines, cvMarkdown).flatMap((b) => (
    b.heading === null
      ? inOrder(b).map((t) => projectFromBullet(t, cvMarkdown))
      : [projectFromHeading(b, cvMarkdown)]
  ))).filter((p) => p.name);
  if (projects.length) {
    payload.projects = projects;
    payload.sections.projects = projectSections.map((s) => s.title).join(" and ");
  }

  const education = one("education");
  if (education.error) return education.error;
  if (education.section) {
    const [lead, ...blocks] = readBlocks(education.section.lines, cvMarkdown);
    const headed = blocks.map((b) => educationFromHeading(b, cvMarkdown));
    const unreadable = headed.find((h) => h.reason);
    if (unreadable) return fail(unreadable.reason);
    const entries = [
      ...inOrder(lead).flatMap((t) => educationEntries(t, cvMarkdown)),
      ...headed.map((h) => h.entry),
    ].filter((e) => e.title);
    if (entries.length) {
      payload.education = entries;
      payload.sections.education = education.section.title;
    }
  }

  for (const key of ["certifications", "awards"]) {
    const found = one(key);
    if (found.error) return found.error;
    if (!found.section) continue;
    const [lead, ...blocks] = readBlocks(found.section.lines, cvMarkdown);
    const headed = blocks.map((b) => educationFromHeading(b, cvMarkdown));
    const unreadable = headed.find((h) => h.reason);
    if (unreadable) return fail(unreadable.reason);
    const entries = [
      ...inOrder(lead).flatMap((t) => educationEntries(t, cvMarkdown)),
      ...headed.map((h) => h.entry),
    ].filter((e) => e.title);
    // The builder renders a certification or award as title, org and year only.
    const extra = entries.find((e) => e.location || e.description);
    if (extra) return fail(`"${extra.title}" in "${found.section.title}" has text beyond a title, an issuer and a year, which the template cannot show.`);
    if (entries.length) {
      payload[key] = entries;
      payload.sections[key] = found.section.title;
    }
  }

  const skillSections = doc.sections.filter((s) => s.key === "skills");
  const skills = skillSections.flatMap((s) => readBlocks(s.lines, cvMarkdown).flatMap((b) => (
    b.heading === null
      ? inOrder(b).map((t) => skillLine(t, cvMarkdown))
      : [hasContent(b)
        ? { category: cvMarkdown.toPlainText(b.heading), items: inOrder(b).map((t) => cvMarkdown.toPlainText(t)).join(", ") }
        : { items: cvMarkdown.toPlainText(b.heading) }]
  ))).filter((line) => line && line.items);
  if (skills.length) {
    payload.skills = skills;
    payload.sections.skills = skillSections[0].title;
  }

  return { ok: true, payload };
}
