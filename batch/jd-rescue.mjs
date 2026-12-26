#!/usr/bin/env node
/**
 * jd-rescue.mjs — recover a job description from a page whose *visible* text is
 * too thin to use, before the batch runner spends a worker on it.
 *
 * Usage:  node batch/jd-rescue.mjs <url> <raw-html-file> <out-file> [stripped-words] [final-url]
 * Output: "<words>\t<method>" on stdout; exit 0 on success, 1 on failure.
 *         On success <out-file> is overwritten with clean plain text.
 *
 * WHY THIS EXISTS
 *
 * The runner strips <script> and <style> blocks before counting visible words,
 * so a JS-rendered board scores near zero and the JD file is emptied — the
 * worker is then told to WebFetch, which hits the same wall from the same kind
 * of address and fails. Observed in one batch run: 14 of 24 offers
 * (58% of the run's spend) died as "JD file empty/boilerplate; WebFetch
 * returned only title/company", and the failures clustered by ATS vendor, not
 * randomly — 6/7 Ashby (jobs.ashbyhq.com/acme/...) and 6/9 Greenhouse-embedded
 * (careers.example.com/job?gh_jid=...), while 7/7 plain boards.greenhouse.io
 * postings in the same run succeeded.
 *
 * The decisive finding: for those pages the description was *already in the
 * bytes curl downloaded*, inside the very <script> blocks the strip discards.
 * The same Ashby posting that stripped down to 13 words ("Data Scientist @ Acme
 * You need to enable JavaScript to run this app.") carries 898 words of clean
 * JD in its application/ld+json JobPosting. Nothing needs to be re-fetched and
 * no browser needs to run — the data just has to be read out of the right place.
 *
 * Strategies run in order, cheapest first. 1 and 3 are pure offline parsing of
 * bytes already on disk; only 2 makes a network request, a single
 * unauthenticated JSON GET to the ATS's public API. All three are zero-LLM-token.
 *
 * WHEN A RESCUE IS ACCEPTED
 *
 * A thin page is not the only failure shape, and the word count alone does not
 * separate them. The embed pages stripped to 126 words — above the
 * runner's 80-word floor — so they were never flagged as thin; the worker was
 * handed 126 words of the company's own page chrome and correctly reported that
 * it had no job description. What actually distinguishes those pages is not how
 * much text they have but *where the JD lives*: the posting is served from
 * the ATS's own API, a different origin than the document curl fetched,
 * so no amount of parsing that document can produce it.
 *
 * Hence two accept conditions rather than one:
 *   - the stripped page is thin (< minWords), or
 *   - the rescued text is longer than the stripped page, meaning the visible
 *     text was demonstrably missing content the structured source has.
 * A structured JobPosting is high-precision, so "longer" here means "more JD",
 * not "more navigation". Where the stripped page already wins — a canonical
 * Greenhouse board posting renders its own JD server-side — the rescue is
 * rejected and the existing text is kept untouched, so pages that work today
 * cannot regress.
 */

import fs from 'node:fs';
import { isMainModule } from '../lib/is-main-module.mjs';
import { fromLdJson, fromEmbeddedDescription, ldJsonBlocks, wordCount, floorWordCount } from '../lib/jd-parse.mjs';
import { pageClosureEvidence, inspectPage, sameDocument } from '../lib/jd-page-fetch.mjs';
import { renameSyncWithRetry } from '../lib/rename-retry.mjs';

// Re-exported so existing importers of this module keep working.
export { fromLdJson, fromEmbeddedDescription, ldJsonBlocks, wordCount };

/* ---------------------------------------------------------------- strategy 2
 * The ATS's own public API, through upstream's fetchJdViaKnownApi().
 *
 * A company that embeds Greenhouse on its own careers domain
 * (careers.example.com/job?gh_jid=1234567) serves a host page with no JD text
 * in it, and the posting lives on another origin, so no amount of parsing the
 * downloaded document can produce it. browser-extract.mjs already knows how to
 * ask the right API for every ATS in JD_TEXT_API_ATS (the same dispatch
 * fetch-jd.mjs and the `jd` mode use), so this strategy calls it rather than
 * carrying a second copy of the per-ATS code. A URL it does not recognise
 * answers null without any network request.
 */
export async function fromKnownApi(url, fetchJd) {
  try {
    fetchJd ??= (await import('../browser-extract.mjs')).fetchJdViaKnownApi;
    const result = await fetchJd(url, 20_000, 15_000);
    // A delisted/closed posting is not a JD to rescue: report closure so the chain
    // stops and the runner skips the offer instead of scoring other text from the page.
    // Checked before the text: closedPosting() carries none.
    if (result?.closed) return { closed: true, evidence: result.evidence };
    if (!result?.text) return null;
    // compactText marks a cut with one trailing ellipsis past the cap. That text
    // is not the whole posting, and accepting it would beat the page's own full
    // JSON-LD description with a partial one, so it is a miss.
    if (result.text.length === 20_001 && result.text.endsWith('\u2026')) return null;
    const text = result.title ? `${result.title}\n\n${result.text}` : result.text;
    return { text, locationSource: result.text, method: `ats-api:${result.ats}`, ...apiHeaderFacts(result.header, text) };
  } catch {
    return null;
  }
}

/**
 * What the header lines a normalizer built say, read from the lines themselves: in the
 * text, a description opening `Work model: …` looks exactly like one. The word floor
 * judges an ATS result's description, so no header line counts toward `floorWords`. A normalizer may
 * leave a line out of a text near its cap: `unwritten` says the work model was.
 */
function apiHeaderFacts(header, text) {
  if (!Array.isArray(header)) return {};
  const facts = {};
  let headerWords = 0;
  // The normalizers collapse runs of spaces in the text, not in the header they hand over.
  const flat = (v) => v.replace(/\s+/g, ' ').trim();
  const flatText = flat(text);
  for (const line of header) {
    const written = flatText.includes(flat(line));
    if (written) headerWords += wordCount(line);
    if (line.startsWith('Work model: ')) {
      facts.workModel = line.slice('Work model: '.length).replace(/\s+/g, ' ').trim();
      if (!written) facts.unwritten = true;
    }
  }
  return { ...facts, floorWords: wordCount(text) - headerWords };
}

/**
 * Run the rescue strategies in order. A closed ATS posting ends the chain at once
 * (`{ closed, evidence }`), so text another source holds for the same page is never
 * rescued into a JD for a role the board has delisted. Otherwise the first candidate
 * that clears the word floor, and (for a non-thin page) beats the page's own text, wins.
 * @param {Array<() => Promise<any>|any>} runners
 */
export async function runRescueChain(runners, { minWords, strippedWords, thin }) {
  let found = null;
  let thinFound = null;
  let notBetter = null;
  for (const run of runners) {
    // One source that throws (a malformed JSON-LD value) must not hide the others.
    let candidate;
    try { candidate = await run(); } catch { continue; }
    if (!candidate) continue;
    if (candidate.closed) return { closed: true, evidence: candidate.evidence };
    const w = floorWordCount(candidate);
    if (w < minWords) { thinFound ??= candidate; continue; }
    // Never replace a page that already had more JD than the rescue found. The page's count
    // includes its chrome, so an ATS result is compared with its header lines counted too.
    const whole = candidate.method === 'ld+json' ? w : wordCount(candidate.text);
    if (!thin && whole <= strippedWords) { notBetter ??= candidate; continue; }
    found = candidate;
    break;
  }
  return { found, thinFound, notBetter };
}

/**
 * Decide the rescue for a downloaded page. Closure is checked first and is terminal: an
 * expired validThrough or closure banner on the page, then the ATS API (an Ashby delisting)
 * BEFORE any page text is accepted, so a closed role with a full JD on the page is never
 * handed to a worker. An open or missing ATS answer keeps the JSON-LD > API > embedded priority.
 * @param {{ fetchJd?: Function }} [opts]
 */
export async function rescueDecision(url, html, { minWords, strippedWords, thin, fetchJd, finalUrl }) {
  const pageClosed = pageClosureEvidence(html, url, finalUrl || url);
  if (pageClosed) return { closed: true, evidence: pageClosed };
  const api = await fromKnownApi(url, fetchJd);
  if (api?.closed) return { closed: true, evidence: api.evidence };
  // The download landed on a different page: nothing in its HTML belongs to this posting.
  // Only the ATS API (keyed by the requested URL) may still supply a JD.
  const offDocument = Boolean(finalUrl) && !sameDocument(url, finalUrl);
  // A page naming several postings or description payloads is ambiguous for the same reason.
  // A page too large to inspect whole cannot be checked for a second posting or description: unusable.
  const oversize = String(html).length > 3_000_000;
  const ambiguous = oversize || (!offDocument && inspectPage(String(html), Date.now(), url).ambiguous);
  const pageUsable = !offDocument && !ambiguous;
  // The visible text the runner already stripped is the same unusable page, so its word count
  // must not reject a valid API JD either.
  // A work model the ATS API states itself outranks the JSON-LD remote flag.
  const apiWorkModel = api?.workModel;
  let ld = null;
  const fromPage = () => {
    ld = pageUsable ? fromLdJson(html) : null;
    if (ld?.remote && apiWorkModel) ld = { ...ld, text: ld.text.replace(/^(\*\*Work model:\*\*) Remote$/m, (_, label) => `${label} ${apiWorkModel}`) };
    return ld;
  };
  const chain = await runRescueChain(
    [fromPage, () => api, () => (pageUsable ? fromEmbeddedDescription(html) : null)],
    pageUsable ? { minWords, strippedWords, thin } : { minWords, strippedWords: 0, thin: true },
  );
  // Set only when the page flags the role remote: the value to carry onto a JD
  // that does not come from the JSON-LD.
  const workModel = ld?.remote ? apiWorkModel ?? 'Remote' : undefined;
  return { ...chain, pageUnusable: !pageUsable, locationLines: structuredLocationLines([api, ld]), workModel };
}

/**
 * Every `Location:` line a structured source carries in its header block (the ATS API's
 * `Location: x` or JSON-LD's `**Location:** x`), as `Location: x`, in source order. Only the
 * header (the text before the first blank line) counts: a `Location:` line in the description
 * body is prose, not the posting's location.
 * @param {Array<{ text?: string, locationSource?: string } | null | undefined>} candidates
 * @returns {string[]}
 */
export function structuredLocationLines(candidates) {
  const lines = [];
  for (const c of candidates) {
    // A titled API result prepends the title block to its text; its own header is the untitled text.
    const source = typeof c?.locationSource === 'string' ? c.locationSource : c?.text;
    if (typeof source !== 'string') continue;
    const header = source.split(/\r?\n[ \t]*\r?\n/, 1)[0];
    const m = /^(?:\*\*Location:\*\*|Location:)[ \t]*(\S.*)$/m.exec(header);
    const line = m ? `Location: ${m[1].trim()}` : null;
    if (line && !lines.includes(line)) lines.push(line);
  }
  return lines;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`Usage:
  node batch/jd-rescue.mjs <url> <raw-html-file> <out-file> [stripped-words]
  node batch/jd-rescue.mjs --help

Recover a JD from a page's structured data (JSON-LD, ATS API, embedded payload)
when its visible text is too thin. Prints "<words>\\t<method>"; exit 0 on success.

Options:
  --help, -h  Print this usage block and exit`);
    process.exit(0);
  }
  const [url, rawFile, outFile, strippedArg, finalUrl] = args;
  const minWords = Number(process.env.JD_RESCUE_MIN_WORDS || 80);
  const strippedWords = Number.isFinite(Number(strippedArg)) ? Number(strippedArg) : 0;
  const thin = strippedWords < minWords;

  if (!url || !rawFile || !outFile) {
    process.stdout.write('0\tusage\n');
    process.exit(1);
  }

  let html = '';
  try { html = fs.readFileSync(rawFile, 'utf-8'); } catch {
    process.stdout.write('0\tno-raw-file\n');
    process.exit(1);
  }

  const chain = await rescueDecision(url, html, { minWords, strippedWords, thin, finalUrl });
  if (chain.closed) {
    // Terminal: exit 3 with the evidence on one line, whatever the other sources hold.
    process.stdout.write(`0\tclosed:${String(chain.evidence ?? '').replace(/\s+/g, ' ').slice(0, 160)}\n`);
    process.exit(3);
  }
  const { found, thinFound, notBetter } = chain;
  if (!found && chain.pageUnusable) {
    // Off-document or ambiguous page and no JD from the API: the runner must not keep the page's text.
    process.stdout.write('0\tpage-unusable\n');
    process.exit(4);
  }

  if (!found && !thin && (chain.locationLines.length || chain.workModel)) {
    // The page's own text is kept, but a server-rendered page can hold its address only in
    // attributes or structured data the strip drops (SmartRecruiters' header). Put the
    // structured Location line on top so the worker can check the commute, and the work
    // model of a role the JSON-LD flags remote.
    let kept = '';
    try { kept = fs.readFileSync(outFile, 'utf-8'); } catch { /* no kept text */ }
    // Of the sources whose place the kept text does not already show, prefer the one that
    // spells out the others (a street address over its city), then the one with most places.
    const place = (line) => line.slice('Location: '.length);
    const has = (p) => new RegExp(`(?<![\\p{L}\\p{N}])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(kept);
    // A "+N more" tail never matches, so a capped line is kept: the page cannot show it all.
    const shown = (line) => place(line).split('; ').every(has);
    // JSON-LD separates places with `;`, the ATS normalizers with `|`, `/` or `·`.
    const places = (line) => place(line).split(/; | [|/·] /);
    const eligible = chain.locationLines.filter((line) => !shown(line));
    const locationLine = eligible.find((line) => eligible.every((o) => place(line).includes(place(o)))) ?? [...eligible].sort((a, b) => places(b).length - places(a).length)[0];
    const stated = chain.workModel && `Work model: ${chain.workModel}`;
    const workLine = stated && !kept.toLowerCase().includes(stated.toLowerCase()) ? stated : undefined;
    const header = [locationLine, workLine].filter(Boolean).join('\n');
    if (kept.trim() && header) {
      const text = `${header}\n\n${kept}`;
      const tmp = `${outFile}.rescue-${process.pid}`;
      try {
        fs.writeFileSync(tmp, text);
        renameSyncWithRetry(tmp, outFile);
      } catch (err) {
        try { fs.unlinkSync(tmp); } catch { /* nothing to clean */ }
        throw err;
      }
      // The count is the page's own: the lines added above must not lift it over a floor.
      process.stdout.write(`${wordCount(kept)}\tlocation\n`);
      return;
    }
  }

  if (!found) {
    // A rescue that yields another thin page is not a rescue. Reporting it as
    // one would put the worker back in exactly the position this module exists
    // to avoid, so it is a failure and the caller routes the offer to Playwright.
    if (notBetter) process.stdout.write(`${floorWordCount(notBetter)}\t${notBetter.method}:not-better\n`);
    else if (thinFound) process.stdout.write(`${floorWordCount(thinFound)}\t${thinFound.method}:thin\n`);
    else process.stdout.write('0\tnone\n');
    process.exit(1);
  }

  // An API or embedded result can win over a thin JSON-LD posting that alone says the role
  // is remote: keep the flag, unless the API result states a work model itself.
  const addWorkModel = chain.workModel && found.method !== 'ld+json' && (!found.workModel || found.unwritten);
  const jd = addWorkModel ? `Work model: ${chain.workModel}\n\n${found.text}` : found.text;
  // The same count the floor was applied to: added places and the work-model line do not raise it.
  const words = floorWordCount(found);
  // Write beside the target and rename, so a failed write leaves the existing
  // JD file intact for the fallbacks that follow.
  const tmp = `${outFile}.rescue-${process.pid}`;
  try {
    fs.writeFileSync(tmp, jd);
    renameSyncWithRetry(tmp, outFile);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* nothing to clean */ }
    throw err;
  }
  process.stdout.write(`${words}\t${found.method}\n`);
}

// Importable for fetch-jd.mjs's page tier, so the parsers have one copy. The CLI
// tail runs only when this file is the process entry.
if (isMainModule(import.meta.url)) {
  main().catch(() => {
    process.stdout.write('0\terror\n');
    process.exit(1);
  });
}
