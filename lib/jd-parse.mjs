/**
 * jd-parse.mjs: pure HTML-to-JD parsers shared by batch/jd-rescue.mjs and
 * lib/jd-page-fetch.mjs. They live here, a system file in its own right, so the
 * page fetcher never depends on batch/jd-rescue.mjs, which the updater preserves
 * when the user has edited it. No I/O except reportBodyWords().
 */

import { writeFileSync } from 'node:fs';
import { decodeEntities } from '../providers/_html-entities.mjs';

/** Lowercase A-Z only. String#toLowerCase can change the length (e.g. U+0130), which would misalign indexOf offsets with the source. */
export const asciiLower = (s) => String(s).replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

// An entity-escaped tag: `&lt;p&gt;`, `&lt;/p&gt;`, `&lt;br /&gt;`, `&lt;a href=&quot;x&quot;&gt;`.
// Known tags only, and attributes must be name=value pairs (see htmlToText).
const ESCAPED_TAG_NAMES = 'p|br|hr|div|span|b|i|u|em|strong|ul|ol|li|h[1-6]|a|table|thead|tbody|tr|td|th|section|article|blockquote|font|sup|sub|pre|code|small|big';
// `&amp;` is the one entity that legitimately sits inside a quoted value (a URL's
// query string), so it is allowed there while any other `&` keeps the prose guard.
const ESCAPED_ATTR = String.raw`\s+[a-z_:][\w:.-]*=(?:"(?:[^"<>&]|&amp;)*"|'(?:[^'<>&]|&amp;)*'|&quot;(?:[^<>&]|&amp;)*?&quot;|[^\s"'<>&=]+)`;
const ESCAPED_TAG_RE = new RegExp(String.raw`&lt;(/?(?:${ESCAPED_TAG_NAMES}))((?:${ESCAPED_ATTR})*)\s*/?&gt;`, 'gi');

/** Strip HTML to visible text, matching the runner's own normalization. */
function htmlToText(html) {
  // Some boards (Phenom, observed on careers.roberthalf.com) ship the JobPosting
  // description as entity-ESCAPED markup (`&lt;div&gt;&lt;p&gt;…`). The tag strip
  // below cannot see those as tags, and the entity pass then turns them back into
  // literal `<div><p>` in the JD. Unescape the tags, and ONLY the tags: a global
  // `&lt;`/`&gt;` replace would also decode prose like `latency &lt; 50 ms`, and
  // the strip would then eat the prose up to the next `>`. A tag qualifies when
  // it is a known HTML tag whose attributes are all name="value" pairs, so
  // `&lt;b and c&gt;` stays text.
  const markup = String(html ?? '').replace(
    ESCAPED_TAG_RE,
    (_m, name, attrs) => `<${name}${String(attrs).replace(/&quot;/gi, '"')}>`,
  );
  return decodeEntities(stripMarkup(markup))
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
    .trim();
}

export const wordCount = (t) => t.split(/\s+/).filter(Boolean).length;

// The section titles a job description uses, as a line of their own.
const JD_HEADING_RE = /^(?:(?:key |your |main |core |primary |role |job )*(?:responsibilities|duties|requirements|qualifications|tasks)|(?:basic|minimum|required|preferred|desired) (?:qualifications?|requirements|skills|experience)|(?:what|who) (?:you|we|you['\u2019]ll|you will|we['\u2019]re|we are)\b.{0,50}|(?:about|in) (?:the|this) (?:role|job|position|opportunity).{0,20}|the role|job (?:description|summary)|position summary|skills (?:and|&) (?:experience|qualifications)|must[- ]haves?|nice[- ]to[- ]haves?|(?:deine|ihre) aufgaben|(?:dein|ihr) profil|(?:vos )?missions|profil recherch\u00e9|requisitos|responsabilidades)\s*(?:[:\-\u2013?]|include:?)?$/i;

/** Whether one line is a job description's section title. */
export const isJdHeading = (line) => line.length <= 90 && JD_HEADING_RE.test(line.trim());

/** Whether a text has a section a job description has. */
export const hasJdHeading = (text) => String(text).split('\n').some(isJdHeading);

/** Words a candidate counts toward a floor: its own figure where places were added to the text. */
export const floorWordCount = (candidate) => candidate.floorWords ?? wordCount(candidate.text);

/**
 * For the batch runner's word floors: write how many words of the printed text
 * are description, leaving out the header its ATS reader added, to the file named
 * in the environment. The runner counts the text itself when nothing is written.
 * @param {{ header?: string, text?: string }} result
 * @param {string} [printed] the text as written to stdout
 */
export function reportBodyWords(result, printed = result?.text) {
  const file = process.env.CAREER_OPS_JD_WORDS_FILE;
  if (!file || !result?.header) return;
  // A header cut by the text cap is longer than what was printed.
  const words = Math.max(0, wordCount(String(printed)) - wordCount(result.header));
  try { writeFileSync(file, String(words)); } catch { /* the runner counts the text */ }
}

const BLOCK_END_TAG = /^\/(p|div|li|h[1-6]|tr|section|article)$/;

/**
 * Remove `<script>`/`<style>` elements and every tag, in one forward pass.
 * Block-closing tags and `<br>` become line breaks so requirement lists do not
 * run together into one paragraph for the worker. Each step moves forward with
 * indexOf, so hostile input (many unclosed `<script`, or `<` with no `>`) stays
 * linear where the lazy-regex form rescanned the remainder per start.
 *
 * @param {string} markup
 * @param {{unclosedPayloadIsText?: boolean}} [options] - `unclosedPayloadIsText`:
 *   read the payload of a script/style element that never closes as text
 *   instead of discarding it. The default is the JD path's rule (that payload
 *   is not visible text); himalayas-posting asks for the other reading so its
 *   description-length check keeps the classification it had before.
 * @returns {string}
 */
export function stripMarkup(markup, { unclosedPayloadIsText = false } = {}) {
  const src = String(markup);
  const lower = asciiLower(src);
  const out = [];
  let i = 0;
  let noMoreGt = false;
  // A name whose closer does not occur anywhere ahead of the current position
  // never will, so one failed search retires it for the rest of the string.
  const noCloser = new Set();
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) { out.push(src.slice(i)); break; }
    out.push(src.slice(i, lt));
    const gt = noMoreGt ? -1 : src.indexOf('>', lt + 1);
    if (gt === -1) { noMoreGt = true; out.push(src.slice(lt)); break; }
    // A custom element such as `<style-guide>` opens with a known element's
    // name; keeping the hyphen in the class keeps it out of the branch below.
    const name = /^\/?[a-z][a-z0-9-]*|^br(?=[\s/])/.exec(lower.slice(lt + 1, lt + 12))?.[0] ?? '';
    if (name === 'script' || name === 'style') {
      // A closer has to end the element's name where the name ends: the `>`
      // after `</scripture>` closes nothing, while `</SCRIPT >` does. Same line
      // _html-to-text.mjs draws with `\b` and `\s*>`, here without a regex so
      // the search stays linear on a description full of near-miss closers.
      const opener = `</${name}`;
      let close = -1;
      if (!noCloser.has(name)) {
        for (let at = lower.indexOf(opener, gt + 1); at !== -1; at = lower.indexOf(opener, at + 1)) {
          const after = lower[at + opener.length];
          if (after === '>' || after === '/' || after === ' ' || after === '\t'
              || after === '\n' || after === '\r' || after === '\f') { close = at; break; }
        }
        if (close === -1) noCloser.add(name);
      }
      const closeGt = close === -1 ? -1 : src.indexOf('>', close);
      if (closeGt === -1) {
        // Unclosed: by default the rest is script/style payload, not text.
        if (!unclosedPayloadIsText) { out.push(' '); break; }
        // A closer with no `>` after it will never close anything either, and
        // nothing later can: retire the name so the next opener does not
        // rescan to the end for the same malformed closer.
        noCloser.add(name);
        // The opener is markup; what follows it is the caller's call to read.
        i = gt + 1;
        continue;
      }
      out.push(' ');
      i = closeGt + 1;
      continue;
    }
    out.push(name === 'br' || BLOCK_END_TAG.test(name) ? '\n' : ' ');
    i = gt + 1;
  }
  return out.join('');
}

/**
 * End of an opening tag, skipping any `>` inside a quoted attribute value. Bounded
 * to 4 KB so an unmatched quote cannot make every later `<script` rescan the page.
 */
function scriptTagEnd(src, start) {
  let quote = '';
  const stop = Math.min(src.length, start + 4096);
  for (let i = start; i < stop; i += 1) {
    const ch = src[i];
    if (quote) { if (ch === quote) quote = ''; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return i;
  }
  return -1;
}

/**
 * Contents of every `<script type="application/ld+json">` block, found with
 * forward indexOf scans only. A lazy `[^>]*`/`[\s\S]*?` regex rescans to the end
 * of the page for each unclosed `<script`, which is quadratic on hostile input.
 *
 * @param {string} html
 * @returns {string[]}
 */
export function ldJsonBlocks(html) {
  const src = String(html ?? '');
  const lower = asciiLower(src);
  const blocks = [];
  let i = 0;
  let nextGt = -2;
  for (;;) {
    const start = lower.indexOf('<script', i);
    if (start === -1) break;
    if (nextGt < start) nextGt = src.indexOf('>', start);
    if (nextGt === -1) break; // no later '>' exists
    // A tag whose first '>' is far away is not worth a quote-aware scan; this
    // also keeps a run of unclosed `<script` starts from rescanning the page.
    const gt = nextGt - start > 4096 ? -1 : scriptTagEnd(src, start);
    if (gt === -1) { i = start + 7; continue; }
    const tag = lower.slice(start, gt);
    i = gt + 1;
    if (!/type\s*=\s*["']application\/ld\+json["']/.test(tag)) continue;
    const close = lower.indexOf('</script', i);
    if (close === -1) break;
    blocks.push(src.slice(i, close));
    const closeGt = src.indexOf('>', close);
    if (closeGt === -1) break;
    i = closeGt + 1;
  }
  return blocks;
}

/** Assemble a JD document from the structured fields an ATS exposes. */
function composeJd({ title, company, location, description, employmentType }) {
  const head = [
    title && `# ${title}`,
    company && `**Company:** ${company}`,
    location && `**Location:** ${location}`,
    employmentType && `**Employment type:** ${employmentType}`,
  ].filter(Boolean).join('\n');
  const body = htmlToText(description);
  return [head, body].filter(Boolean).join('\n\n').trim();
}

// A header of dozens of offices would use up the text cap and bury the description,
// so only the first few are written out.
const MAX_PLACES = 5;

/**
 * The places in a JobPosting's `jobLocation` (one Place or a list of them). `first` is the
 * first one in full; `all` is the Location line: the first in full, then each other city once.
 */
function jobLocationLines(jobLocation) {
  let first = '';
  const places = new Map();
  [jobLocation].flat().forEach((node, i) => {
    // schema.org lets a Place's address be plain text ("Austin, TX") and
    // jobLocation itself may be a bare string. Reading streetAddress and the
    // rest off a string found nothing and dropped the location from the header.
    const text = typeof node === 'string' ? node : (typeof node?.address === 'string' ? node.address : null);
    if (text !== null) {
      const shown = (i === 0 ? text : decodeEntities(text)).replace(/\s+/g, ' ').trim();
      if (i === 0) first = shown;
      const key = decodeEntities(shown).toLowerCase();
      if (key && !places.has(key)) places.set(key, i === 0 ? shown : shown.replace(/;/g, ','));
      return;
    }
    const addr = node?.address ?? node;
    const [street, ...rest] = [addr?.streetAddress, addr?.addressLocality, addr?.addressRegion, addr?.addressCountry]
      .map((v) => (typeof v === 'object' ? v?.name : v))
      // A street can carry a line break ("251 E. Huron\nSuite 100"). The Location line is read
      // back as one line, so a break inside a part would cut off the city after it.
      // Later places are decoded here; the first stays exactly as it has always been written.
      .map((v) => (i === 0 ? String(v ?? '') : decodeEntities(String(v ?? ''))).replace(/\s+/g, ' ').trim());
    const area = rest.filter(Boolean).join(', ');
    const full = [street, area].filter(Boolean).join(', ');
    if (i === 0) first = full;
    // Keyed without the street, so one city is listed once. `;` separates places.
    const key = decodeEntities(area || street).toLowerCase();
    if (key && !places.has(key)) places.set(key, i === 0 ? full : (area || street).replace(/;/g, ','));
  });
  const listed = [...places.values()].slice(0, MAX_PLACES);
  if (places.size > MAX_PLACES) listed.push(`+${places.size - MAX_PLACES} more`);
  return { first, all: listed.join('; ') };
}

/* ---------------------------------------------------------------- strategy 1
 * schema.org JobPosting in <script type="application/ld+json">.
 *
 * This is the broadest single win available: Ashby, Lever, SmartRecruiters,
 * Workable, Recruitee and many bespoke career sites all emit it for Google Jobs
 * indexing, which means they emit it whether or not their UI needs JavaScript.
 * A page can carry several ld+json blocks (BreadcrumbList, Organization), and
 * a block may itself be an array or an @graph wrapper, so every shape is walked
 * and only JobPosting nodes are kept.
 */
export function fromLdJson(html) {
  // Collect every distinct JobPosting on the page. A listing page can carry
  // several, and taking the first would hand the worker some other job's JD, so
  // a rescue is only offered when exactly one posting qualifies.
  const candidates = new Map();
  for (const block of ldJsonBlocks(html)) {
    let parsed;
    // A malformed block is normal (trailing commas, HTML comments wrapping the
    // JSON). Skip it and keep looking rather than aborting the whole strategy.
    try { parsed = JSON.parse(block.trim()); } catch { continue; }

    const queue = [parsed];
    for (let qi = 0; qi < queue.length; qi += 1) {
      const node = queue[qi];
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) { for (const child of node) queue.push(child); continue; }
      if (Array.isArray(node['@graph'])) for (const child of node['@graph']) queue.push(child);

      const type = node['@type'];
      const isJobPosting = Array.isArray(type)
        ? type.includes('JobPosting')
        : type === 'JobPosting';
      if (!isJobPosting || !node.description) continue;

      const { first, all } = jobLocationLines(node.jobLocation);
      const fields = {
        title: node.title,
        company: node.hiringOrganization?.name ?? node.hiringOrganization,
        location: first || undefined,
        description: node.description,
        employmentType: Array.isArray(node.employmentType)
          ? node.employmentType.join(', ') : node.employmentType,
      };
      // `bareText` names the first place only. It identifies the posting, and it is what the
      // word floors count, so added places never make a stub look like a description.
      const bareText = composeJd(fields);
      if (wordCount(bareText) === 0) continue;
      const text = composeJd({ ...fields, location: all || undefined });
      candidates.set(bareText, { text, method: 'ld+json', ...(text !== bareText && { bareText, floorWords: wordCount(bareText) }) });
    }
  }
  return candidates.size === 1 ? [...candidates.values()][0] : null;
}

/* ---------------------------------------------------------------- strategy 3
 * Ashby's hydration payload.
 *
 * Fallback for the case where Ashby ships window.__appData but no ld+json.
 * Rather than parse the whole bootstrap object (its shape is not contractual),
 * pull the descriptionHtml/descriptionPlainText/jobDescriptionHtml string values
 * directly (a bare `description` key is too generic: it also labels unrelated
 * page content) and take the longest — the JD is by a wide margin the biggest such field on the page.
 */
/**
 * Decoded values of the description-like JSON string fields in a page. Linear: the key
 * regex has no nested quantifier, and each string is scanned once by hand, so repeated
 * unterminated `"descriptionHtml":"` starts cannot make the scan quadratic. An unterminated
 * string runs to the end of the page, so nothing after it can start a new value.
 * @returns {string[]}
 */
export function embeddedDescriptionStrings(html, { lenient = false } = {}) {
  const out = [];
  const keyRe = /"(?:descriptionHtml|descriptionPlainText|jobDescriptionHtml)"\s*:\s*"/g;
  const src = String(html);
  let m;
  while ((m = keyRe.exec(src)) !== null) {
    const start = keyRe.lastIndex;
    let i = start;
    while (i < src.length && src[i] !== '"') i += src[i] === '\\' ? 2 : 1;
    if (i >= src.length) break;
    keyRe.lastIndex = i + 1;
    const rawStr = src.slice(start, i);
    try { out.push(JSON.parse(`"${rawStr}"`)); } catch {
      // Malformed (e.g. a raw control character). Never extracted as text, but a caller counting
      // description-sized fields (lenient) still sees it, so it cannot hide a second posting.
      // Escape the raw control characters and parse again, so valid escapes survive and a copy
      // that differs only in whitespace compares equal to its valid twin.
      if (!lenient) continue;
      const fixed = rawStr.replace(/[\u0000-\u001f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
      try { out.push(JSON.parse(`"${fixed}"`)); } catch { out.push(rawStr.replace(/\\./g, ' ').replace(/[\u0000-\u001f]/g, ' ')); }
    }
  }
  return out;
}

export function fromEmbeddedDescription(html) {
  let best = '';
  for (const raw of embeddedDescriptionStrings(html)) {
    const text = htmlToText(raw);
    if (text.length > best.length) best = text;
  }
  if (!best) return null;
  return { text: best, method: 'embedded-description' };
}
