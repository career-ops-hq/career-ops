#!/usr/bin/env node
/**
 * fetch-jd.mjs — read a job description from its ATS's public API instead of
 * the rendered page (#2582).
 *
 * A headless caller that wants a JD today has one option: fetch the posting
 * page and strip HTML. That is 10-30k tokens of nav and markup on a
 * server-rendered board, and on a JS-rendered one (Ashby, Greenhouse's
 * embedded boards) it returns an unrendered shell — correctly detected as thin
 * and discarded — so the caller falls through to WebFetch, which hits the same
 * shell and fails the same way. Meanwhile the ATS's own public JSON endpoint,
 * the one liveness checks already use, ships the full JD body for free.
 *
 *   node fetch-jd.mjs <url>
 *
 * JD text on stdout, exit 0, when a known ATS answers with real content.
 * Exit 3 with `CLOSED_POSTING <evidence>` on stdout when the posting's own source
 * says it is closed: an ATS API flag (Workday canApply: false, SmartRecruiters
 * active: false, Zoho Recruit's filled state, UKG OpportunityIsClosed), closure
 * text in the API's own description, a JobPosting past its validThrough date,
 * closure text in the visible page, or a page that answers HTTP 404 or 410.
 * Exit 4 with `AMBIGUOUS_POSTING` on stdout, only with --visible, when the page lists several
 * postings, so a caller does not read the same listing in a browser as one JD.
 * Exit 1 with empty stdout and no stderr noise otherwise — a miss is the
 * expected "fall back to the browser path" case, not an error condition, and
 * a visible miss is the whole point: never a fabricated JD. With --browser that
 * fallback runs here, last, and a miss says why on stderr (lib/read-jd.mjs).
 *
 * Coverage is JD_TEXT_API_ATS (liveness-api.mjs), including company careers
 * pages that carry only a Greenhouse `?gh_jid=`, and canonical/share-link
 * Workable postings (description, requirements and benefits).
 * When no API covers the host, the page's own schema.org JobPosting (JSON-LD)
 * is read next (lib/jd-page-fetch.mjs, behind the same egress guard). Phenom and
 * bespoke career sites render the JD from script data, so their visible HTML is
 * a shell that any text conversion, WebFetch included, reports as empty.
 * Every API fetch runs through fetchJdViaKnownApi() in browser-extract.mjs
 * — the same dispatch its own `jd` mode uses — so this script and the
 * interactive extractor cannot drift on which ATS is API-fetchable.
 */

import { join } from 'node:path';
import { fetchJdViaKnownApi } from './browser-extract.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { fetchJdFromPage, markCappedAtsText } from './lib/jd-page-fetch.mjs';
import { reportBodyWords } from './lib/jd-parse.mjs';

const TEXT_CAP = 20_000; // a batch report reads the whole JD; no token-budget reason to cap tighter
const TIMEOUT_MS = 15_000;

// Tier 3, only with --browser: the same reader prefetch-jds.mjs ends with.
async function readInBrowser(url, pageOnly, oneTry) {
  const { loadBrowserRetry, readJdsInBrowser } = await import('./lib/read-jd.mjs');
  const { snapshotBrowserProcessEnv } = await import('./lib/browser-launch.mjs');
  const { getDataRoot } = await import('./path-resolver.mjs');
  const dataRoot = getDataRoot();
  const log = (line) => console.error(`fetch-jd: ${line}`);
  let read;
  await readJdsInBrowser([{ url, oneTry }], {
    policy: loadBrowserRetry(process.env.CAREER_OPS_PORTALS || join(dataRoot, 'portals.yml'), log),
    launchProbe: { projectRoot: dataRoot, processEnv: snapshotBrowserProcessEnv() },
    textCap: TEXT_CAP,
    pageOnly,
    log,
    onResult: (_job, result) => { read = result; },
  });
  if (read.ok) return read;
  if (read.code === 'closed') return { closed: true, evidence: read.reason };
  log(`${read.code}: ${read.reason}`);
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`Usage:
  node fetch-jd.mjs <url> [--page-only] [--visible] [--browser]
  node fetch-jd.mjs --help

Options:
  --page-only  Skip the ATS API after a caller already tried it
  --visible    After the API and JSON-LD tiers miss, accept the page's visible text
               when it is posting-sized (for callers whose own WebFetch is blocked)
  --browser    After those tiers miss, read the page in a headless browser. A refusal
               is waited out and tried again (portals.yml browser_retry), which can
               take minutes; after a Cloudflare challenge it gets one try. A miss
               prints its reason on stderr. Never opens LinkedIn, a site that does
               not allow automated access, or a page that already asked for a CAPTCHA
  --help, -h   Print this usage block and exit`);
    process.exit(0);
  }

  // A mistyped flag used to be read as part of the positional arguments (or
  // silently dropped after the URL), so `fetch-jd.mjs --page-only <url>` probed
  // "--page-only" as the URL and `fetch-jd.mjs <url> --pageonyl` fetched with
  // the API path the caller meant to skip — each reported as a plain miss at
  // exit 1, indistinguishable from "the posting is not there".
  const unknown = args.filter((arg) => arg.startsWith('-') && !['--page-only', '--visible', '--browser'].includes(arg));
  if (unknown.length) {
    console.error(`fetch-jd: unknown option(s): ${unknown.join(', ')}`);
    console.error('usage: node fetch-jd.mjs <url> [--page-only] [--visible] [--browser]');
    process.exit(1);
  }
  const positional = args.filter((arg) => !arg.startsWith('-'));
  if (positional.length > 1) {
    console.error(`fetch-jd: expected exactly one URL, got ${positional.length} arguments`);
    console.error('usage: node fetch-jd.mjs <url> [--page-only] [--visible] [--browser]');
    process.exit(1);
  }
  const url = positional[0];
  const visible = args.includes('--visible');

  if (!url) {
    console.error('usage: node fetch-jd.mjs <url> [--page-only] [--visible] [--browser]');
    process.exit(1);
  }

  // Tier 1: the ATS's public API. Tier 2: the page's own JSON-LD JobPosting, for
  // template-driven boards no API covers (Phenom, bespoke sites) whose visible
  // HTML carries no JD at all.
  const browser = args.includes('--browser');
  let stop = null;
  let challenged = false;
  const onFailure = (err) => {
    if (err?.captcha || (err?.code === 'automation_refused' && !stop)) stop = err;
    if (err?.code === 'bot_challenge') challenged = true;
  };
  let result = (args.includes('--page-only') ? null : await fetchJdViaKnownApi(url, TEXT_CAP, TIMEOUT_MS, { onFailure }))
    ?? (await fetchJdFromPage(url, TEXT_CAP, TIMEOUT_MS, { visibleFallback: visible, onFailure }));
  // Only a person can pass a CAPTCHA, so the browser is not sent to one, nor to a
  // site that does not allow automated access.
  if (!result && browser && stop) console.error(`fetch-jd: ${stop.code}: ${stop.message}`);
  else if (!result && browser) result = await readInBrowser(url, args.includes('--page-only'), challenged);
  // No stderr, by design: the caller's browser/WebFetch fallback is the
  // intended next step, and warning on every non-covered host would make the
  // normal path look broken.
  // Signal the miss via exitCode, not process.exit(1). On Windows, Node 24
  // aborts when process.exit() runs right after a request (nodejs/node#56645):
  // it prints a libuv assertion and exits with a crash code instead of 1.
  // Measured 2026-11-04 on Node 24.14.1: misses on Greenhouse, Workable,
  // SmartRecruiters and Workday aborted 4 times out of 4. Returning lets the
  // process exit 1 once the event loop drains, right after the answer.
  if (!result) {
    process.exitCode = 1;
    return;
  }

  // The posting's own data says it is closed: an ATS API flag such as Workday's
  // canApply: false, the page's JobPosting, or its visible text. Say so with a
  // distinct exit code instead of a plain miss, so a caller does not fall back
  // to a fetch that could return the JD from the visible page and score it.
  if (result.closed) {
    process.stdout.write(`CLOSED_POSTING ${result.evidence}`);
    process.exitCode = 3;
    return;
  }

  // The page lists several postings (only asked for with --visible): not one JD, and not a miss
  // either, since a browser read of the same page would be the same listing.
  if (result.ambiguous) {
    process.stdout.write('AMBIGUOUS_POSTING');
    process.exitCode = 4;
    return;
  }

  // The structured-page reader already includes the posting title in its text.
  const header = result.title && result.method !== 'ld+json' ? `${result.title}\n\n` : '';
  const printed = header + markCappedAtsText(result.text, TEXT_CAP);
  reportBodyWords(result, printed);
  process.stdout.write(printed);
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`fetch-jd: unexpected error — ${err?.message || err}`);
    process.exitCode = 1; // not process.exit(1), for the reason given at the miss
  });
}
