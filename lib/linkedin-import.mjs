import { linkedInJobId } from './linkedin-url.mjs';

export const LINKEDIN_DOCTOR_LABEL =
  'LinkedIn jobs: paste an alert email on the dashboard, or run node linkedin-import.mjs. No Google account.';

export const LINKEDIN_SKIP_GOOGLE =
  'You can skip Google setup. Paste the LinkedIn alert email on the dashboard, or run node linkedin-import.mjs.';

export const LINKEDIN_IMPORT_MAX_CHARS = 2_000_000;

const EMPTY_MESSAGE = 'No LinkedIn jobs found. Open a job alert email, select all, copy, and paste it here.';
const TOO_LARGE_MESSAGE = 'That paste is too large. Paste one alert email.';

// A full URL, or a bare linkedin.com/jobs link that does not sit inside
// another URL. One pattern keeps the matches in text order.
const JOB_LINK = /https?:\/\/[^\s"'<>]+|(?<![\w.\-/%@:=&?#~+])(?:[a-z0-9-]+\.)?linkedin\.com\/(?:comm\/)?jobs\/[^\s"'<>]+/gi;

/**
 * @param {string} pluginId
 * @returns {string|null}
 */
export function linkedInPluginFix(pluginId) {
  if (pluginId !== 'gmail') return null;
  return `${pluginId}: ${LINKEDIN_SKIP_GOOGLE}`;
}

/**
 * @param {string} id
 * @returns {string}
 */
export function canonicalLinkedInJobUrl(id) {
  return `https://www.linkedin.com/jobs/view/${id}`;
}

function prepare(text) {
  // Unfold a soft break first, then turn a quoted-printable =3D into = and
  // =20 into a space, so the padding-only lines LinkedIn emits become blank
  // instead of looking like card content. A full =XX decode would also
  // rewrite bytes that are not an equals sign.
  return text.replace(/=\r?\n/g, '').replace(/=3D/gi, '=').replace(/=20/gi, ' ').replaceAll('&amp;', '&');
}

function stripTrail(url) {
  return url.replace(/[),.;!?\]]+$/g, '');
}

/**
 * @param {string} raw
 * @param {(id: string) => void} push
 * @param {number} depth
 */
function consider(raw, push, depth) {
  if (!raw || depth > 3) return;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  const id = linkedInJobId(url);
  if (id) push(id);
  for (const value of url.searchParams.values()) consider(value, push, depth + 1);
}

/**
 * Every LinkedIn posting in `text`, first-seen order.
 * The URL is always `https://www.linkedin.com/jobs/view/{id}`.
 *
 * @param {string} text
 * @returns {{id: string, url: string}[]}
 */
export function linkedInJobsFromText(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const body = prepare(text);
  /** @type {string[]} */
  const ids = [];
  const seen = new Set();
  const push = (id) => {
    if (!/^\d+$/.test(id) || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  for (const [match] of body.matchAll(JOB_LINK)) {
    const url = stripTrail(match);
    consider(/^https?:/i.test(url) ? url : `https://${url}`, push, 0);
  }
  return ids.map((id) => ({ id, url: canonicalLinkedInJobUrl(id) }));
}

/**
 * @param {{added: number, already: number, found: number, dryRun?: boolean}} counts
 * @returns {string}
 */
export function linkedInImportMessage({ added, already, found, dryRun = false }) {
  if (found === 0) return EMPTY_MESSAGE;
  if (dryRun && added > 0) {
    return added === 1
      ? '1 LinkedIn job found. Nothing was saved.'
      : `${added} LinkedIn jobs found. Nothing was saved.`;
  }
  if (added === 0) {
    return already === 1
      ? 'That LinkedIn job is already in your list.'
      : `Those ${already} LinkedIn jobs are already in your list.`;
  }
  const addedLine = added === 1
    ? '1 LinkedIn job added. Open Pipeline to review it.'
    : `${added} LinkedIn jobs added. Open Pipeline to review them.`;
  if (already === 0) return addedLine;
  const alreadyLine = already === 1 ? '1 was already in your list' : `${already} were already in your list`;
  return `${addedLine} ${alreadyLine}.`;
}

/**
 * @param {string} text Alert email, a list of URLs, or a saved .eml.
 * @param {string} seenText pipeline.md and applications.md, concatenated.
 * @param {{dryRun?: boolean}} [options]
 * @returns {{found: number, added: {id: string, url: string}[], already: {id: string, url: string}[], message: string, error?: string}}
 */
export function planLinkedInImport(text, seenText, { dryRun = false } = {}) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { found: 0, added: [], already: [], message: EMPTY_MESSAGE };
  }
  if (text.length > LINKEDIN_IMPORT_MAX_CHARS) {
    return { found: 0, added: [], already: [], error: 'too-large', message: TOO_LARGE_MESSAGE };
  }
  const jobs = linkedInJobsFromText(text);
  const seen = new Set(linkedInJobsFromText(typeof seenText === 'string' ? seenText : '').map((job) => job.id));
  const added = [];
  const already = [];
  for (const job of jobs) {
    if (seen.has(job.id)) already.push(job);
    else added.push(job);
  }
  return {
    found: jobs.length,
    added,
    already,
    message: linkedInImportMessage({
      added: added.length,
      already: already.length,
      found: jobs.length,
      dryRun,
    }),
  };
}

/**
 * @param {{id: string, url: string}[]} jobs
 * @returns {{url: string, company: string, title: string, location: string, source: string}[]}
 */
const MAIL_HEADER = /^(from|to|subject|date|reply-to|cc|bcc|mime-version|content-id|content-transfer-encoding|content-type)\s*:/i;

// Lines LinkedIn prints inside a job card that are neither title, company nor
// place. They sit between the card fields and the link, so a walk that counts
// them shifts every field. Dropped, not collected.
const CHIP_LINES = [
  /^\d+\s+(?:school|college|university)\s+alumni$/i,
  /^(?:fast growing|top applicant|easy apply|premium|be an early applicant|be among the first \d+ applicants|over \d+ applicants|no response insights|urgent hiring|no longer accepting applications|apply with resume\b.*|apply on (?:company site|linkedin))$/i,
  // Hiring-status lines, with and without LinkedIn's "This company is" prefix:
  // a single-job alert prints one directly above the link ("This company is
  // actively hiring"), where it would otherwise take one of the three card
  // slots and shift company and location.
  /^(?:this company is |we are |they are )?actively (?:hiring|recruiting)$/i,
  /^(?:this company is |we are )?(?:hiring|recruiting) (?:now|actively)$/i,
];
const SKIP_LINES = [
  ...CHIP_LINES,
  /^view job\b/i,
  /^see job\b/i,
  /^apply now$/i,
];

// A line that ends the card above a link: a separator, another posting's link,
// a mail header, or the alert preamble/footer.
const STOP_LINES = [
  /^[-=_]{5,}$/,
  /^https?:\/\//i,
  /linkedin\.com\/(?:comm\/)?jobs\//i,
  MAIL_HEADER,
  /^\d+\s+new jobs?\s+match\b/i,
  /^your job alert for\b/i,
  /^see all jobs\b/i,
];
const isSkipLine = (line) => SKIP_LINES.some((re) => re.test(line));
const isStopLine = (line) => STOP_LINES.some((re) => re.test(line));

function looksLikeLocation(line) {
  const text = line.trim();
  // "Remote Software Engineer" is a title. A place is the mode alone,
  // the mode plus a separator ("Remote, US"), or the mode plus one token
  // ("Remote US", "Remote Europe").
  if (/^(?:remote|hybrid|on-?site)(?:\s*$|\s*[-,(\/|·•]|\s+\S+$)/i.test(text)) return true;
  return /,\s*[A-Z]{2}\b/.test(text) && text.length < 80;
}

// A bare place name ("Amsterdam", "'s-Hertogenbosch", "Den Haag").
// looksLikeLocation covers "Remote US" and "City, ST"; a digest card prints
// the city on its own line, and without this the row carries no location at
// all, so the commute rule can never fire on it. Deliberately narrow: digits,
// long sentences and the chip vocabulary are not places, and "Gemeente …" /
// "Municipality of …" is a company name in this layout, not the place line.
function looksLikeCity(line) {
  const text = line.trim();
  if (text.length < 2 || text.length > 32) return false;
  if (/\d/.test(text)) return false;
  if (!/^[A-Za-zÀ-ÿ'’.\-() ]+$/.test(text)) return false;
  if (text.split(/\s+/).length > 3) return false;
  if (/^(?:gemeente|municipality of|apply|view)\b/i.test(text)) return false;
  if (/\b(?:alumni|applicants?|recruiting|growing|apply|premium|easy)\b/i.test(text)) return false;
  return true;
}

function titleFromSlug(body, id) {
  const match = body.match(new RegExp(String.raw`/jobs/view/([a-z0-9]+(?:-[a-z0-9]+)*)-${id}(?!\d)`, 'i'));
  if (!match) return null;
  const words = match[1].split('-').filter(Boolean);
  if (!words.length) return null;
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

// The card block above a job's link, in reading order. Blank lines are
// skipped, not treated as the end of the card: LinkedIn puts one between the
// location and the alumni chip, and stopping there left the chip as the only
// collected line. The walk ends at a card separator, another posting's link,
// a mail header or the alert preamble; chip lines are dropped. At most three
// lines are collected — a card is title, company and place — because
// single-job alerts print their preamble directly above the title with no
// separator, and a wider walk would swallow it into the fields.
function linesAboveIndex(lines, index) {
  if (index < 0) return [];
  const collected = [];
  for (let i = index - 1; i >= 0 && collected.length < 3; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    if (isStopLine(line)) break;
    if (isSkipLine(line)) continue;
    collected.push(bounded(line));
  }
  return collected.reverse();
}

// First line whose own posting is this id. Callers were splitting and scanning
// the whole alert once per job, which is quadratic near the size cap. A tracking
// query can name another posting. Those digits do not claim the line.
function jobLineIndex(lines) {
  const index = new Map();
  const link = new RegExp(JOB_LINK.source, 'gi');
  for (let i = 0; i < lines.length; i++) {
    if (!/jobs\/view|currentJobId/i.test(lines[i])) continue;
    link.lastIndex = 0;
    for (const match of lines[i].matchAll(link)) {
      const raw = stripTrail(match[0]);
      let url;
      try {
        url = new URL(/^https?:/i.test(raw) ? raw : `https://${raw}`);
      } catch {
        continue;
      }
      const id = linkedInJobId(url);
      if (id && !index.has(id)) index.set(id, i);
    }
  }
  return index;
}

// A pasted line can be a whole paragraph. A real title or company name is far
// shorter, so a longer line is cut before it reaches the pipeline row.
export const MAX_FIELD_LENGTH = 120;

function bounded(line) {
  return line.length > MAX_FIELD_LENGTH ? `${line.slice(0, MAX_FIELD_LENGTH - 1).trimEnd()}…` : line;
}

function fieldsFromAbove(body, lines, lineOf, id) {
  const block = linesAboveIndex(lines, id && lineOf.has(id) ? lineOf.get(id) : -1);
  const useful = [];
  let location = '';
  for (let i = 0; i < block.length; i++) {
    const line = block[i];
    // A bare city is only recognised from the third line down: the second
    // line is the company, and a company can look exactly like a city
    // ("Utrecht University"). Remote/Hybrid/On-site wording is a place at
    // any position.
    const isPlace = looksLikeLocation(line) || (i >= 2 && looksLikeCity(line));
    if (isPlace) {
      if (!location) location = line;
      continue;
    }
    useful.push(line);
  }
  if (useful.length >= 2) return { title: useful[0], company: useful[1], location };
  if (useful.length === 1) return { title: useful[0], company: 'LinkedIn', location };
  return { title: (id && titleFromSlug(body, id)) || 'Job alert', company: 'LinkedIn', location };
}

/**
 * Title, company, and location for one parsed job. The job list itself stays `{id, url}`.
 * A non-URL block above the link wins (title, then company). A Remote, Hybrid,
 * On-site, or short City, ST line is the location, not the title or the company.
 * Otherwise the words in `/jobs/view/{words}-{id}` become the title.
 *
 * @param {string} text
 * @param {{id?: string}} job
 * @returns {{title: string, company: string, location: string}}
 */
export function linkedInOfferFields(text, job) {
  const body = typeof text === 'string' ? prepare(text) : '';
  const lines = body.split(/\r?\n/);
  const id = job?.id && /^\d+$/.test(job.id) ? job.id : '';
  return fieldsFromAbove(body, lines, jobLineIndex(lines), id);
}

export function linkedInOffers(jobs, text = '') {
  const body = typeof text === 'string' ? prepare(text) : '';
  const lines = body.split(/\r?\n/);
  const lineOf = jobLineIndex(lines);
  return jobs.map((job) => {
    const id = job?.id && /^\d+$/.test(job.id) ? job.id : '';
    const fields = fieldsFromAbove(body, lines, lineOf, id);
    return {
      url: job.url,
      company: fields.company,
      title: fields.title,
      location: fields.location,
      source: 'linkedin-import',
    };
  });
}
