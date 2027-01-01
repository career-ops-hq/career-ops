/**
 * replies-domain.mjs — shared parsing, classification, and tracker matching rules
 * for /api/replies and reply-candidates.json (`reply-watch.mjs` schema).
 */

import { soleMarkdownLinkTarget } from "./posting-url.mjs";

const CJK_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

// Mirrors reply-matcher.mjs SHARED_DOMAINS + FILE_EXTENSIONS + DOMAIN_SHAPE so
// consumer mailboxes and shared ATS hosts never falsely attribute a message.
const SHARED_DOMAINS = [
  "greenhouse.io",
  "lever.co",
  "icims.com",
  "myworkday.com",
  "ashbyhq.com",
  "smartrecruiters.com",
  "taleo.net",
  "successfactors.com",
  "gmail.com",
  "outlook.com",
  "yahoo.com",
  "hotmail.com",
];
const DOMAIN_SHAPE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/;
const FILE_EXTENSIONS = [
  "pdf", "md", "doc", "docx", "txt", "html", "htm",
  "png", "jpg", "jpeg", "csv", "tsv", "json", "yaml", "yml", "mjs",
];

function extractSenderDomain(emailStr) {
  if (typeof emailStr !== "string" || !emailStr) return null;
  const match = emailStr.match(/@([\w.-]+)/);
  return match ? match[1].toLowerCase() : null;
}

function isUsableDomain(domain) {
  if (!DOMAIN_SHAPE.test(domain)) return false;
  if (FILE_EXTENSIONS.includes(domain.slice(domain.lastIndexOf(".") + 1))) return false;
  return !SHARED_DOMAINS.some((shared) => domain === shared || domain.endsWith(`.${shared}`));
}

function addDomain(domains, value) {
  const domain = String(value || "").toLowerCase();
  if (isUsableDomain(domain)) domains.add(domain);
}

/**
 * Derive candidate employer domains for an application (notes emails/hosts +
 * guessed `<normalized-company>.{com,co,io}`), mirroring `reply-matcher.mjs:getAppDomains`.
 *
 * @param {{ company?: string; notes?: string }} app
 * @returns {string[]}
 */
export function getApplicationDomains(app) {
  const domains = new Set();
  if (typeof app?.notes === "string" && app.notes) {
    const emails = app.notes.match(/[\w.-]+@[\w.-]+\.\w+/g) || [];
    for (const email of emails) {
      addDomain(domains, extractSenderDomain(email));
    }
    for (const w of app.notes.split(/\s+/)) {
      if (w.includes(".") && !w.includes("@")) {
        addDomain(domains, w.replace(/^[^A-Za-z0-9]+/, "").replace(/[^A-Za-z0-9]+$/, ""));
      }
    }
  }
  const cNorm = String(app?.company || "").toLowerCase().replace(/\s+/g, "");
  if (cNorm && cNorm !== "?") {
    addDomain(domains, `${cNorm}.com`);
    addDomain(domains, `${cNorm}.co`);
    addDomain(domains, `${cNorm}.io`);
  }
  return Array.from(domains);
}

function hasWordMaterial(value) {
  return /[\p{L}\p{N}]/u.test(value);
}

/**
 * Detect genuine Calendly scheduling links by parsing extracted HTTP(S) URLs
 * and checking the parsed hostname label boundary.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function hasCalendlyHost(text) {
  const matches = String(text || "").match(/https?:\/\/[^\s<>()"']+/gi);
  if (!matches) return false;
  for (const raw of matches) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      const host = parsed.hostname.toLowerCase();
      if (host === "calendly.com" || host.endsWith(".calendly.com")) {
        return true;
      }
    } catch {
      // Ignore malformed URL-like tokens.
    }
  }
  return false;
}

/**
 * Match a company name on whole-word boundaries (preventing e.g. "Meta"
 * from matching inside "metadata"), preserving substring matching for CJK
 * scripts written without word separators.
 *
 * @param {string} text
 * @param {string} company
 * @returns {boolean}
 */
export function matchWholeCompany(text, company) {
  const haystack = String(text || "");
  const trimmed = String(company || "").trim();
  if (!haystack || !trimmed || !hasWordMaterial(trimmed) || trimmed.length > 200) {
    return false;
  }
  if (CJK_SCRIPT_RE.test(trimmed)) {
    return haystack.includes(trimmed);
  }
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`, "iu").test(haystack);
}

/**
 * Match reply text and optional sender email against tracker rows using whole-company
 * matching and sender-domain evidence (mirrors `reply-matcher.mjs`). Ties at the top
 * score are left unresolved rather than picking an arbitrary row.
 *
 * @param {Array<{ company?: string; n?: string; notes?: string; report?: string; status?: string }>} apps
 * @param {string} text
 * @param {{ from?: string }} [opts]
 * @returns {{ matchedCompany?: string; matchedAppNumber?: string; matchedAppReport?: string; matchedAppStatus?: string }}
 */
export function matchReplyApplication(apps, text, { from = "" } = {}) {
  if (!Array.isArray(apps)) return {};
  const haystack = String(text || "");
  const fromDomain = extractSenderDomain(from);
  if (!haystack && !fromDomain) return {};

  let highestScore = 0;
  let bestMatches = [];

  for (const app of apps) {
    if (!app || typeof app.company !== "string") continue;
    let score = 0;
    if (haystack && matchWholeCompany(haystack, app.company)) {
      score += 2;
    }
    if (fromDomain) {
      const appDomains = getApplicationDomains(app);
      if (appDomains.some((d) => fromDomain === d || fromDomain.endsWith(`.${d}`))) {
        score += 2;
      }
    }
    if (score <= 0) continue;

    const validReport = typeof app.report === "string" && soleMarkdownLinkTarget(app.report) ? app.report : undefined;
    const validStatus = typeof app.status === "string" && app.status.trim() ? app.status.trim() : undefined;
    const candidate = {
      matchedCompany: app.company,
      matchedAppNumber: app.n,
      ...(validReport ? { matchedAppReport: validReport } : {}),
      ...(validStatus ? { matchedAppStatus: validStatus } : {}),
    };
    if (score > highestScore) {
      highestScore = score;
      bestMatches = [candidate];
    } else if (score === highestScore) {
      bestMatches.push(candidate);
    }
  }
  return bestMatches.length === 1 ? bestMatches[0] : {};
}

const NOISE_PHRASES = [
  "邀请投递", "抢面试先机", "近期热招", "立即投递", "热招职位", "订阅职位", "职位推荐", "推荐职位",
  "job alert", "invitation to apply", "recommended jobs", "newsletter", "marketing digest", "job recommendation", "suggested jobs",
];

const REJECTION_PHRASES = [
  "pursuing other candidates",
  "not moving forward",
  "decided not to proceed",
  "position has been filled",
  "other candidates whose",
  "not to move forward",
  "will not be moving forward",
  "unable to offer you",
  "will not be offering",
  "offered the position to another",
  "decided to move forward with other",
  "decided to pursue other",
  "unfortunately, we will not",
  "unfortunately we will not",
  "unfortunately, we are not",
  "unfortunately we are not",
  "unfortunately, we have decided",
  "unfortunately we have decided",
  "unfortunately, at this time",
  "unfortunately at this time",
  "unfortunately, after careful",
  "unfortunately after careful",
  "wish you the best in your job search",
  "best of luck with your job search",
];

const OFFER_PHRASES = [
  "pleased to offer",
  "offer of employment",
  "formal offer",
  "extend an offer",
  "congratulations on your offer",
  "congratulations on the offer",
  "offer letter",
  "job offer",
  "employment agreement",
  "compensation details",
  "compensation package",
];

const INTERVIEW_PHRASES = [
  "interview",
  "chat with",
  "schedule a call",
  "availabilities",
  "phone screen",
];

const QUESTIONNAIRE_PHRASES = [
  "assessment",
  "hackerrank",
  "codesignal",
  "take-home",
  "questionnaire",
];

/**
 * Classify inbound message text. Explicit rejection phrases are checked first
 * so phrasing like "unable to offer you" never misclassifies as an offer.
 * Unclassified (`other`) replies leave `suggestedStatus` unset.
 *
 * @param {{ message: string; subject?: string; signal?: string | null }} input
 * @returns {{ classification: "interview" | "rejection" | "questionnaire" | "offer" | "other"; suggestedStatus?: string; confidence: number }}
 */
export function classifyReplyMessage({ message, subject = "", signal = null }) {
  const combined = `${message || ""} ${subject || ""}`;
  const lower = combined.toLowerCase();

  if (NOISE_PHRASES.some((p) => lower.includes(p))) {
    return { classification: "other", suggestedStatus: undefined, confidence: 0.7 };
  }
  if (signal === "rejection" || REJECTION_PHRASES.some((p) => lower.includes(p))) {
    return { classification: "rejection", suggestedStatus: "Rejected", confidence: 0.92 };
  }
  if (signal === "offer" || OFFER_PHRASES.some((p) => lower.includes(p))) {
    return { classification: "offer", suggestedStatus: "Offer", confidence: 0.95 };
  }
  if (signal === "interview_invite" || hasCalendlyHost(combined) || INTERVIEW_PHRASES.some((p) => lower.includes(p))) {
    return { classification: "interview", suggestedStatus: "Interview", confidence: 0.9 };
  }
  if (QUESTIONNAIRE_PHRASES.some((p) => lower.includes(p))) {
    return { classification: "questionnaire", suggestedStatus: "Assessment", confidence: 0.85 };
  }
  return { classification: "other", suggestedStatus: undefined, confidence: 0.7 };
}

/**
 * Validate an entry stored in `data/reply-candidates.json` (which belongs to
 * `reply-watch.mjs`). Throws on malformed entries so GET leaves the file intact.
 *
 * @param {unknown} raw
 * @param {number} index
 */
export function parseStoredReplyCandidate(raw, index) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Invalid entry at index ${index} in reply-candidates.json`);
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const idRaw = typeof obj.message_id === "string" ? obj.message_id : typeof obj.id === "string" ? obj.id : null;
  if (!idRaw || !idRaw.trim()) {
    throw new Error(`Missing valid message_id at index ${index} in reply-candidates.json`);
  }

  const bodyText =
    typeof obj.body_snippet === "string"
      ? obj.body_snippet
      : typeof obj.body === "string"
        ? obj.body
        : null;
  if (bodyText === null) {
    throw new Error(`Missing body_snippet at index ${index} in reply-candidates.json`);
  }

  const fromRaw = obj.from !== undefined ? obj.from : obj.sender;
  if (fromRaw !== undefined && fromRaw !== null && typeof fromRaw !== "string") {
    throw new Error(`Invalid sender at index ${index} in reply-candidates.json`);
  }
  if (obj.subject !== undefined && obj.subject !== null && typeof obj.subject !== "string") {
    throw new Error(`Invalid subject at index ${index} in reply-candidates.json`);
  }
  if (obj.signal !== undefined && obj.signal !== null && typeof obj.signal !== "string") {
    throw new Error(`Invalid signal at index ${index} in reply-candidates.json`);
  }
  if (obj.date !== undefined && obj.date !== null && typeof obj.date !== "string") {
    throw new Error(`Invalid date at index ${index} in reply-candidates.json`);
  }

  const from = typeof fromRaw === "string" && fromRaw.trim() ? fromRaw.trim() : undefined;
  const subject = typeof obj.subject === "string" && obj.subject.trim() ? obj.subject.trim() : undefined;
  const signal = typeof obj.signal === "string" ? obj.signal : null;
  const date = typeof obj.date === "string" && obj.date.trim() ? obj.date.trim() : undefined;

  return {
    message_id: idRaw.trim(),
    from,
    subject,
    body_snippet: bodyText,
    signal,
    date,
  };
}

/**
 * Convert a `reply-watch.mjs` candidate entry into the UI `ReplyCandidate` view model.
 *
 * @param {{ message_id: string; from?: string; subject?: string; body_snippet: string; signal?: string | null; date?: string }} entry
 * @param {Array<{ company?: string; n?: string }>} apps
 */
export function toReplyCandidateDto(entry, apps) {
  const text = `${entry.body_snippet || ""} ${entry.subject || ""}`;
  const classified = classifyReplyMessage({
    message: entry.body_snippet,
    subject: entry.subject,
    signal: entry.signal ?? null,
  });
  const match = matchReplyApplication(apps, text, { from: entry.from });
  const snippet =
    entry.body_snippet.slice(0, 300) + (entry.body_snippet.length > 300 ? "..." : "");

  return {
    id: entry.message_id,
    ...(entry.date ? { date: entry.date } : {}),
    ...(entry.from ? { sender: entry.from } : {}),
    ...(entry.subject ? { subject: entry.subject } : {}),
    snippet,
    classification: classified.classification,
    ...(match.matchedCompany ? { matchedCompany: match.matchedCompany } : {}),
    ...(match.matchedAppNumber ? { matchedAppNumber: match.matchedAppNumber } : {}),
    ...(match.matchedAppReport ? { matchedAppReport: match.matchedAppReport } : {}),
    ...(match.matchedAppStatus ? { matchedAppStatus: match.matchedAppStatus } : {}),
    ...(classified.suggestedStatus ? { suggestedStatus: classified.suggestedStatus } : {}),
    confidence: classified.confidence,
  };
}

/**
 * Prepend a newly saved reply candidate while deduplicating any entry with the
 * same ID (e.g., if an overlapping initial GET already loaded it from disk).
 *
 * @template {{ id: string }} T
 * @param {T[]} prev
 * @param {T} incoming
 * @returns {T[]}
 */
export function prependReplyCandidate(prev, incoming) {
  return [incoming, ...prev.filter((c) => c.id !== incoming.id)];
}

/**
 * Update `matchedAppStatus` on every candidate card targeting the same tracker
 * application after a status sync succeeds so subsequent syncs send the
 * current `expectStatus`.
 *
 * @template {{ matchedAppNumber?: string; matchedAppReport?: string; matchedAppStatus?: string; suggestedStatus?: string }} T
 * @param {T[]} prev
 * @param {T} updated
 * @returns {T[]}
 */
export function syncReplyCandidateStatus(prev, updated) {
  const nextStatus = updated?.suggestedStatus;
  if (!nextStatus || !updated?.matchedAppNumber) return prev;
  return prev.map((c) => {
    const sameApp =
      updated.matchedAppReport && c.matchedAppReport
        ? c.matchedAppReport === updated.matchedAppReport
        : c.matchedAppNumber === updated.matchedAppNumber;
    return sameApp ? { ...c, matchedAppStatus: nextStatus } : c;
  });
}
