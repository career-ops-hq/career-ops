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

// A line that is base64 on its own: a full-width one, or a last one with padding.
// The lookahead picks between them, because an alternation overflows the stack
// on a line of several million characters.
const BASE64_AFTER_GAP = /^(?=[A-Za-z0-9+/]{40}|[^=]*=)[A-Za-z0-9+/]+={0,2}$/;

// Mail may put a header's value on the next line, after a space or a tab.
const FOLDED_BASE64_HEADER = /^(content-transfer-encoding:)[ \t]*\r?\n[ \t]+(?=base64[ \t]*$)/gim;

// A saved .eml or .mbox file, and the "Show original" view of an email, keep
// each MIME part in its transfer encoding, and a job link inside a base64 part
// is invisible until decoded. Spaces and tabs inside a base64 line are ignored,
// the way MIME requires. Decoding stops once the text handed to the planner is
// over the character limit, so a huge part is not expanded on every poll.
/**
 * @param {string} text
 * @param {number} [maxChars]
 * @returns {string} `text` with the lines of every base64 part replaced by what they decode to.
 */
export function decodeBase64Parts(text, maxChars = LINKEDIN_IMPORT_MAX_CHARS) {
  const limit = maxChars + 1;
  // An editor can save a byte order mark in front of the first header.
  const lines = text.replace(/^\uFEFF/, '').replace(FOLDED_BASE64_HEADER, '$1 ').split(/\r?\n/);
  let out = '';
  let pending = false;
  const push = (chunk) => {
    if (out.length >= limit) return;
    const room = limit - out.length;
    out += chunk.length > room ? chunk.slice(0, room) : chunk;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^content-transfer-encoding:\s*base64\s*$/i.test(line)) pending = true;
    push(i === 0 ? line : `\n${line}`);
    if (out.length >= limit) return out;
    if (!pending) continue;
    // Spaces can sit on the blank line under the headers. That line counts only
    // with base64 right below it: words there would decode to noise, and a line
    // that starts with a space still belongs to the header above.
    if (line !== '' && (line.trim() !== '' || !BASE64_AFTER_GAP.test(lines[i + 1]?.trimEnd() ?? ''))) continue;
    pending = false;
    let end = i + 1;
    const body = [];
    let encoded = 0;
    while (end < lines.length) {
      if (lines[end].trim() === '') {
        // A copied email can carry blank lines inside the part. Padding closes
        // the part, and a short line after the gap may be text, not base64.
        let next = end + 1;
        while (next < lines.length && lines[next].trim() === '') next += 1;
        if (body.at(-1)?.endsWith('=') || !BASE64_AFTER_GAP.test(lines[next]?.trim() ?? '')) break;
        end = next;
      }
      const compact = lines[end].replace(/[ \t]/g, '');
      if (compact.length === 0 || !/^[A-Za-z0-9+/=]+$/.test(compact)) break;
      // Four-byte UTF-8 is the smallest decoded character count this part can
      // produce. Past the limit, stop without building the decoded text.
      if (out.length + Math.floor((encoded + compact.length) * 3 / 16) >= limit) {
        return out + 'x'.repeat(limit - out.length);
      }
      body.push(compact);
      encoded += compact.length;
      end += 1;
    }
    if (body.length > 0) push(`\n${Buffer.from(body.join(''), 'base64').toString('utf8')}`);
    i = end - 1;
    if (out.length >= limit) return out;
  }
  return out;
}

function prepare(text) {
  // Unfold a soft break first, then turn a quoted-printable `=3D` into `=`.
  // A full `=XX` decode would also rewrite bytes that are not an equals sign.
  return text.replace(/=\r?\n/g, '').replace(/=3D/gi, '=').replaceAll('&amp;', '&');
}

// Marks a URL picks up when it ends a sentence, sits in brackets, or is wrapped
// in Markdown. A linear scan from the end keeps a long run from backtracking.
const URL_TRAILING_MARKS = new Set([')', ',', '.', ';', ':', '!', '?', ']', '}', '*', '`']);

function stripTrail(url) {
  let end = url.length;
  while (end > 0 && URL_TRAILING_MARKS.has(url[end - 1])) end -= 1;
  return url.slice(0, end);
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
  if (typeof text === 'string' && text.length > LINKEDIN_IMPORT_MAX_CHARS) {
    return { found: 0, added: [], already: [], error: 'too-large', message: TOO_LARGE_MESSAGE };
  }
  if (typeof text !== 'string' || text.trim() === '') {
    return { found: 0, added: [], already: [], message: EMPTY_MESSAGE };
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
const MAIL_HEADER = /^(from|to|subject|date|reply-to|cc|bcc|mime-version|content-type|content-transfer-encoding)\s*:/i;
// A line that holds a job link: the line jobLineIndex files under that posting.
const JOB_LINK_LINE = /jobs\/view|currentJobId/i;
const BOILERPLATE = /^(view job|see job|see all jobs|easy apply|apply now)\b/i;
// The digest heading ("Your job alert for Product Manager in Berlin"). It can sit
// right above the first job with no blank line, so the walk stops there instead
// of taking it as the title. `für` ends in a non-word letter, so no \b after it.
// A Spanish alert puts a sentence there that opens with the company name.
const ALERT_HEADING = /^(?:your job alert(?:\s+for\s|$)|ihre jobbenachrichtigung(?:\s+für\s|$))|\bte lo enviamos a partir de tu alerta de\s/i;
const BADGE = new RegExp(
  [
    String.raw`apply with resume(?:\s*&\s*profile)?`,
    String.raw`this company is actively hiring`,
    String.raw`fast growing`,
    String.raw`\d[\d,]* (?:connections?|school alum(?:ni)?)`,
    String.raw`solicitar con perfil y cv`,
    String.raw`esta empresa busca personal activamente`,
    String.raw`\d[\d.]* (?:contactos?|antiguos? emplead[oa]s?)`,
    String.raw`\d[\d.]* personas? estudi(?:ó|aron) en la misma institución educativa que tú`,
    String.raw`[$€£][\d,.]+[kKmM]?\s*[-–—]\s*[$€£]?[\d,.]+[kKmM]?\s*\/\s*(?:year|yr|month|mo|hour|hr)`,
  ].map((alternative) => `^${alternative}$`).join('|'),
  'i',
);

// "Software Engineer, AI Platform" and "Example Corp, SA" also match the City, ST
// shape, so the caller sets `cityState` only on lines where a place can be.
function looksLikeLocation(line, cityState) {
  const text = line.trim();
  // "Remote Software Engineer" is a title. A place is the mode alone,
  // the mode plus a separator ("Remote, US"), or the mode plus one token
  // ("Remote US", "Remote Europe").
  if (/^(?:remote|hybrid|on-?site)(?:\s*$|\s*[-, (\/|·•]|\s+\S+$)/i.test(text)) return true;
  return cityState && /,\s*[A-Z]{2}\b/.test(text) && text.length < 80;
}

function titleFromSlug(body, id) {
  const match = body.match(new RegExp(String.raw`/jobs/view/([a-z0-9]+(?:-[a-z0-9]+)*)-${id}(?!\d)`, 'i'));
  if (!match) return null;
  const words = match[1].split('-').filter(Boolean);
  if (!words.length) return null;
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

function linesAboveIndex(lines, index) {
  if (index < 0) return [];
  const collected = [];
  for (let i = index - 1; i >= 0 && collected.length < 4; i--) {
    const line = lines[i].trim();
    if (!line) {
      if (collected.length) break;
      continue;
    }
    if (/^https?:\/\//i.test(line) || /linkedin\.com\/(?:comm\/)?jobs\//i.test(line) || JOB_LINK_LINE.test(line)) break;
    if (MAIL_HEADER.test(line) || ALERT_HEADING.test(line)) break;
    if (BOILERPLATE.test(line) || BADGE.test(line)) continue;
    collected.push(line);
  }
  return collected.reverse();
}

// First line whose own posting is this id. Callers were splitting and scanning
// the whole alert once per job, which is quadratic near the size cap. A tracking
// query can name another posting. Those digits do not claim the line.
function jobLineIndex(lines) {
  const index = new Map();
  for (let i = 0; i < lines.length; i++) {
    for (const id of postingsOnLine(lines[i])) {
      if (!index.has(id)) index.set(id, i);
    }
  }
  return index;
}

function postingsOnLine(line) {
  const ids = [];
  if (!JOB_LINK_LINE.test(line)) return ids;
  for (const match of line.matchAll(new RegExp(JOB_LINK.source, 'gi'))) {
    const raw = stripTrail(match[0]);
    let url;
    try {
      url = new URL(/^https?:/i.test(raw) ? raw : `https://${raw}`);
    } catch {
      continue;
    }
    const id = linkedInJobId(url);
    if (id) ids.push(id);
  }
  return ids;
}

// The text right before each of this posting's `<link>`s on the line. Only the
// `Label<link>` form names the posting. An action line such as "View job:" or
// "Jobangebot ansehen:" ends in a colon and leaves the title to the slug.
function labelsOfLinks(line, id) {
  const labels = [];
  let from = 0;
  for (const match of line.matchAll(new RegExp(JOB_LINK.source, 'gi'))) {
    const before = line.slice(from, match.index).replace(/^>/, '');
    from = match.index + match[0].length;
    if (!postingsOnLine(match[0]).includes(id)) continue;
    // A plain slice: a lazy regex here backtracks on a long run of spaces.
    const label = before.endsWith('<') ? before.slice(0, -1).trim() : '';
    if (label && !label.endsWith(':')) labels.push(label);
  }
  return labels;
}

// A recommendations email labels the links instead: `[Company]<link>` (the logo),
// then `Title<link>`, then a `Company · Place` line below. Read only this posting's
// run of link lines and the one line after it.
function fieldsFromLinkLines(lines, start, id) {
  let title = '';
  let company = '';
  let i = start;
  for (; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (!postingsOnLine(line).includes(id)) break;
    for (const label of labelsOfLinks(line, id)) {
      if (BOILERPLATE.test(label)) continue;
      const logo = label.match(/^\[(.+)\]$/);
      if (logo) company ||= logo[1].trim();
      else title ||= label;
    }
  }
  if (!title) return null;
  let location = '';
  const parts = companyAndPlace(lines[i] || '');
  if (parts) {
    company ||= parts[0];
    location = parts.slice(1).join(' · ');
  }
  return { title: bounded(title), company: bounded(company || 'LinkedIn'), location: bounded(location) };
}

// `Company · Place` as a recommendations email prints it under a posting.
function companyAndPlace(line) {
  const text = line.trim();
  const parts = text.split(/\s+·\s+/);
  return parts.length >= 2 && !JOB_LINK_LINE.test(text) ? parts : null;
}

// A pasted line can be a whole paragraph. A real title or company name is far
// shorter, so a longer line is cut before it reaches the pipeline row.
export const MAX_FIELD_LENGTH = 120;

function bounded(line) {
  return line.length > MAX_FIELD_LENGTH ? `${line.slice(0, MAX_FIELD_LENGTH - 1).trimEnd()}…` : line;
}

function fieldsFromAbove(body, lines, lineOf, id) {
  const useful = [];
  let location = '';
  const labelled = id && lineOf.has(id) ? fieldsFromLinkLines(lines, lineOf.get(id), id) : null;
  const above = linesAboveIndex(lines, id && lineOf.has(id) ? lineOf.get(id) : -1);
  // A card reads title, company, place. A shorter block may have no company
  // line, so its last line can still be the place.
  const firstPlace = Math.min(2, above.length - 1);
  for (const [i, line] of above.entries()) {
    if (looksLikeLocation(line, i >= firstPlace)) {
      location = line.trim();
      continue;
    }
    useful.push(bounded(line));
  }
  location = bounded(location);
  // A posting that names itself on its own link lines starts right after the
  // previous posting's `Company · Place` line, wherever that place is. A lone
  // line like that is the previous posting's. A full block above keeps its title.
  if (labelled && useful.length === 1 && companyAndPlace(useful[0])) useful.length = 0;
  if (useful.length >= 2) return { title: useful[0], company: useful[1], location };
  if (useful.length === 1) return { title: useful[0], company: 'LinkedIn', location };
  if (labelled) return { ...labelled, location: labelled.location || location };
  return { title: (id && titleFromSlug(body, id)) || 'Job alert', company: 'LinkedIn', location };
}

/**
 * Title, company, and location for one parsed job. The job list itself stays `{id, url}`.
 * A non-URL block above the link wins (title, then company). A Remote, Hybrid, or
 * On-site line is the location. So is a short City, ST line below the title and
 * the company, or on the last line of a shorter block.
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
