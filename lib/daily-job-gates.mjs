const HOUR_MS = 60 * 60 * 1000;

/** Build a fail-closed rolling freshness gate for daily search listings. */
export function buildRollingPostingDateFilter(config, now = Date.now()) {
  if (config == null || config.enabled === false) return () => true;
  const hours = Number(config.max_age_hours);
  if (!Number.isInteger(hours) || hours <= 0 || !Number.isFinite(now)) {
    throw new Error('posting_date_filter.max_age_hours must be a positive integer');
  }
  const cutoff = now - hours * HOUR_MS;
  const filter = (job) => {
    const postedAt = job?.postedAt;
    // The scanner's canonical, verified timestamp is epoch milliseconds. Date
    // strings, date-only values, provider age labels and missing values cannot
    // establish a rolling-hour boundary and fail closed.
    if (typeof postedAt !== 'number' || !Number.isFinite(postedAt)) return false;
    if (postedAt < cutoff || postedAt > now) return false;
    if (Number.isFinite(job?.minAgeDays) && job.minAgeDays * 24 > hours) return false;
    return true;
  };
  filter.cutoff = cutoff;
  return filter;
}

const CSE_PATTERN = /\b(?:computer\s+science\s*(?:and|&)\s*engineering|cse)\b/i;
const BTECH_PATTERN = /\b(?:b\s*\.?\s*tech\.?|bachelor\s+of\s+technology)\b/i;
const DEGREE_NEGATION = /\b(?:not\s+(?:open|eligible|accepted)\s+to\s+.*\bcse|cse\s+(?:candidates?\s+)?(?:are\s+)?(?:not\s+(?:open|eligible|accepted)|excluded)|excluding\s+cse|not\s+accepting\s+cse)\b/i;

function acceptsBtechCse(text) {
  const normalized = text.replace(/\bB\.\s*Tech\.?/gi, 'B Tech').replace(/\bB\.\s*E\.?/gi, 'B E');
  if (DEGREE_NEGATION.test(normalized)) return false;
  return (BTECH_PATTERN.test(normalized) && CSE_PATTERN.test(normalized))
    && (new RegExp(`${BTECH_PATTERN.source}[^.!?;]{0,120}${CSE_PATTERN.source}`, 'i').test(normalized)
      || new RegExp(`${CSE_PATTERN.source}[^.!?;]{0,120}${BTECH_PATTERN.source}`, 'i').test(normalized));
}

function acceptsGraduationYear(text, year) {
  const yearText = String(year);
  const eligibilityWord = String.raw`\b(?:batch|graduat(?:e|es|ing|ion)|pass(?:ing)?\s*out|degree\s*completion)\b`;
  const mentioned = new RegExp(String.raw`${eligibilityWord}[^.!?;]{0,120}\b${yearText}\b|\b${yearText}\b[^.!?;]{0,120}${eligibilityWord}`, 'i').test(text);
  const excluded = new RegExp(String.raw`\b${yearText}\b[^.!?;]{0,120}\b(?:not\s+(?:eligible|accepted|considered)|excluded)\b|\b(?:not\s+(?:eligible|accepted|considered)|excluded)\b[^.!?;]{0,120}\b${yearText}\b`, 'i').test(text);
  return mentioned && !excluded;
}

function acceptsZeroExperience(text) {
  if (/\b(?:no\s+freshers?|freshers?\s+(?:are\s+)?not\s+(?:eligible|accepted|considered)|not\s+accepting\s+freshers?)\b/i.test(text)) return false;
  const fresher = /\bfreshers?\b|\bno\s+(?:(?:prior|previous)\s+)?(?:full[- ]time\s+)?(?:professional\s+)?experience\s+(?:required|needed|necessary)\b|\bwithout\s+(?:any\s+)?(?:full[- ]time\s+)?experience\b/i.test(text);
  const zeroYears = /\b0\s*(?:-|–|to)\s*\d+\s*(?:years?|yrs?)\b|\b0\s*(?:years?|yrs?)\s+(?:of\s+)?(?:full[- ]time\s+)?(?:professional\s+)?experience\b|\b(?:experience|professional experience)\s*[:=-]\s*0\s*(?:years?|yrs?)\b/i.test(text);
  const mandatoryPositive = /\b(?:minimum|at\s+least|requires?|must\s+have)\s*(?:of\s+)?[1-9]\d*\s*\+?\s*years?\s+(?:of\s+)?(?:full[- ]time\s+)?(?:professional\s+)?experience\b|\b[1-9]\d*\s*\+\s*years?\s+(?:of\s+)?(?:full[- ]time\s+)?(?:professional\s+)?experience\s+(?:required|mandatory)\b|\b[1-9]\d*\s+years?\s+(?:of\s+)?(?:full[- ]time\s+)?(?:professional\s+)?experience\s+(?:is\s+)?(?:required|mandatory)\b/i.test(text);
  return (fresher || zeroYears) && !mandatoryPositive;
}

/**
 * A posting is eligible only when all three facts are explicit in the text
 * supplied by the employer. Missing or unclear text returns false per field.
 */
export function assessCandidateEligibility(job, config) {
  if (!config || typeof config !== 'object') throw new Error('candidate_eligibility_filter must be an object');
  const degree = String(config.degree ?? '').trim();
  const graduationYear = Number(config.graduation_year);
  const experienceYears = Number(config.full_time_experience_years);
  if (!degree || !Number.isInteger(graduationYear) || !Number.isFinite(experienceYears) || experienceYears !== 0) {
    throw new Error('candidate_eligibility_filter requires degree, graduation_year, and full_time_experience_years: 0');
  }
  const text = [job?.description, job?.eligibilityText]
    .filter((value) => typeof value === 'string' && value.trim())
    .join('\n');
  const checks = {
    degree: /computer science/i.test(degree) && /b\.?\s*tech/i.test(degree) && acceptsBtechCse(text),
    graduation_year: acceptsGraduationYear(text, graduationYear),
    zero_full_time_experience: acceptsZeroExperience(text),
  };
  return { eligible: Object.values(checks).every(Boolean), checks };
}

export function buildCandidateEligibilityFilter(config) {
  if (config == null || config.enabled === false) return () => true;
  assessCandidateEligibility({}, config);
  return (job) => assessCandidateEligibility(job, config).eligible;
}
