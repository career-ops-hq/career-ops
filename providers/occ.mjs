// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// OCC Mundial provider — occ.com.mx, the dominant general job board in Mexico.
//
// Why this exists: a large share of Mexican employers (mid-size industrials,
// domestic groups like Xignux and Deacero) never appear on Greenhouse, Lever,
// Ashby, Workday or SuccessFactors. They post to OCC and Computrabajo. Without
// this provider the scanner's Mexico coverage has a structural hole no amount
// of ATS probing can close.
//
// There is no public JSON API: /api/* returns 403. The search pages are
// server-rendered HTML, so we parse the job cards out of the markup with the
// same tiny-tag-extractor approach used by providers/weworkremotely.mjs and
// providers/successfactors.mjs, rather than adding an HTML-parser dependency.
//
// URL shapes (both verified live 2026-09-03):
//   https://www.occ.com.mx/empleos/de-{keyword-slug}/
//   https://www.occ.com.mx/empleos/de-{keyword-slug}/en-{state-slug}/
// Pagination is a SLUG suffix, not a query parameter. `?page=2`, `?pagina=2`,
// `?start=20` and `/2/` all silently return page 1 — the only shape that
// actually advances is:
//   https://www.occ.com.mx/empleos/de-{keyword-slug}-pagina-{N}/
// Getting this wrong looks like success (HTTP 200, 20 cards) while re-reading
// page 1 forever. Each query/state walk ends only on proof its results are done
// (providers/_paginate.mjs): a page with no cards, or a page of postings that
// walk already read (OCC answers an out-of-range page with page 1). An entry
// `max_pages` is an explicit, reported sample; ctx.maxPages a silent probe bound.
//
// Card shape (one per posting):
//   <div class="card-job-offer ..." data-id='21319670' id="jobcard-21319670">
//     <h2 ...>TITLE</h2>
//     <span class="mr-2 text-grey-900 font-base font-light ...">$ 40,000 - $ 50,000 Mensual</span>
//     <div class="h-[21px] flex items-center gap-1"><span ...>COMPANY</span>
//     <div class="no-alter-loc-text ..."><span...></span><p ...>CITY, STATE</p></div>
//
// OCC has no detect(): it is a board-wide aggregator on one host, not a
// per-employer tenant, so it is only reachable through an explicit
// `provider: occ` entry.
//
// Wire in via a `job_boards:` entry with `provider: occ`:
//   - name: OCC Mundial
//     provider: occ
//     queries: ["automatizacion", "robotica"] # REQUIRED — see below
//     states: ["nuevo-leon", "jalisco"]       # optional; omit for nationwide
//
// `queries` is required and has no default. OCC is a keyword-search board with
// no browsable "all jobs" listing, so a built-in default would not be a board
// default at all — it would be one user's search profile silently applied to
// everyone else's scan. Same contract as wttj and builtin.
//
// Availability note — the Cloudflare challenge is GEO-SCOPED (measured
// 2026-09-04). From two non-Mexican egresses a reviewer got HTTP 403 with
// `cf-mitigated: challenge` on both the search paths and /robots.txt. From a
// Mexican residential egress (AS8151 Uninet, Nuevo Leon) the same four URLs
// answer HTTP 200 with no challenge: /robots.txt (699 B), page 1 (22 cards),
// -pagina-2 (20 cards) and a state-scoped path (21 cards).
//
// So the board is reachable for its intended audience — candidates in Mexico —
// and not reachable from a foreign CI runner. Node's fetch cannot clear a JS
// challenge, and a challenge page parses to zero cards, so a challenged run
// now THROWS (see the outage guard in fetch) rather than returning [], which
// would have read downstream as a healthy board that simply had no jobs.
//
// robots.txt (readable from Mexico, quoted 2026-09-04): `User-agent: *`
// disallows /Cuenta/, /Ayuda/, /Empleo/Guardar_Oferta/, /rest, /blog/wp-login
// and two /empresas/ paths. The /empleos/ search paths this provider reads are
// NOT disallowed, and no crawler is name-blocked except LinkedInBot. This
// provider requests only /empleos/ pages.

import { BROWSER_LIKE_USER_AGENT, fetchTextWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const ORIGIN = 'https://www.occ.com.mx';

/** Pacing between page requests, matching the parser providers (jobbankca, careerviet). */
const INTER_REQUEST_DELAY_MS = 750;

/** Strip tags, decode entities, collapse whitespace. */
function text(html) {
  return decodeEntities(String(html).replace(/<([^>]*)(>?)/g, (tag, body, close) => (close && body ? ' ' : tag))).replace(/\s+/g, ' ').trim();
}

/**
 * Slugify a user-supplied query into the shape OCC's path expects.
 * Accents are folded because OCC's own slugs are unaccented
 * ("automatizacion", not "automatización").
 */
function slugify(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Build one search URL. Page 1 has no suffix; later pages take `-pagina-N`
 * on the KEYWORD segment (see the URL-shape note above).
 */
export function buildSearchUrl(query, state, page) {
  const q = slugify(query);
  const kw = page > 1 ? `de-${q}-pagina-${page}` : `de-${q}`;
  const st = state ? `${slugify(state)}/` : '';
  return `${ORIGIN}/empleos/${kw}/${st ? 'en-' + st : ''}`;
}

/**
 * OCC's own "this search matched nothing" copy.
 *
 * Needed because a zero-card parse is ambiguous: a legitimately empty search, a
 * Cloudflare challenge (HTTP 200 is not guaranteed to mean HTML we can read)
 * and a markup change all produce the same `[]`. Treating them alike is how a
 * broken scraper reads as a healthy board with no jobs — the same failure mode
 * the outage guard in fetch() exists to prevent, arriving through a 200 instead
 * of a rejection. Entities are decoded (`&nbsp;`) and accents folded so a copy
 * tweak on "busqueda" cannot break the match.
 *
 * @param {string} html
 * @returns {boolean}
 */
export function isEmptyResultPage(html) {
  const plain = text(html).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return /no hay empleos que coincidan/i.test(plain);
}

/**
 * The raw job cards of one rendered search page (the page's source rows).
 * @param {string} html
 * @returns {string[]}
 */
export function rawCards(html) {
  // Split on the card class rather than regex-matching the whole card: the
  // markup nests divs several levels deep and a greedy match would swallow
  // the next card.
  return String(html).split('class="card-job-offer').slice(1);
}

/**
 * A raw card's posting id (its `data-id`), for walk progress.
 * @param {string} chunk
 * @returns {string | undefined}
 */
export function rawCardId(chunk) {
  return String(chunk).match(/data-id='(\d+)'/)?.[1];
}

/**
 * Parse the job cards out of one rendered search page, dropping a card
 * without an id or title.
 * @param {string} html
 * @returns {Array<{title:string,url:string,company:string,location:string,id:string}>}
 */
export function parseCards(html) {
  const out = [];
  for (const chunk of rawCards(html)) {
    const idM = chunk.match(/data-id='(\d+)'/);
    if (!idM) continue;
    const id = idM[1];

    const titleM = chunk.match(/<h2[^>]*>([\s\S]*?)<\/h2>/);
    const title = titleM ? text(titleM[1]) : '';
    if (!title) continue;

    // Company sits in the first span inside the h-[21px] row.
    const compM = chunk.match(/h-\[21px\][^>]*>\s*<span[^>]*>([\s\S]*?)<\/span>/);
    const company = compM ? text(compM[1]) : '';

    // Location is the <p> inside .no-alter-loc-text.
    const locM = chunk.match(/no-alter-loc-text[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/);
    const location = locM ? text(locM[1]) : '';

    out.push({
      id,
      title,
      url: `${ORIGIN}/empleo/oferta/${id}/`,
      // "Empresa confidencial" is OCC's own placeholder, not a company name.
      // Normalize it to the locale-invariant marker the tracker expects (#1596)
      // instead of letting the Spanish string leak into reports.
      company: /^empresa confidencial$/i.test(company) ? '?' : company,
      location,
    });
  }
  return out;
}

/** @type {Provider} */
export default {
  id: 'occ',

  async fetch(entry, ctx) {
    // No default queries: OCC is a keyword-search board with no browsable
    // "all jobs" listing, so a built-in list would be one profile's search
    // silently applied to every user. Fail loudly instead (cf. wttj, builtin).
    const queries = Array.isArray(entry.queries)
      ? entry.queries.map((q) => String(q).trim()).filter(Boolean)
      : [];
    if (!queries.length) {
      throw new Error(
        `occ: entry "${entry.name || 'OCC'}" requires a non-empty queries: [...] list `
        + '(e.g. queries: ["automatizacion", "robotica"]) — OCC is a keyword-search '
        + 'board and has no default listing to scan.',
      );
    }

    const states = Array.isArray(entry.states) && entry.states.length
      ? entry.states : [null];

    // verify-portals.mjs's health probe sets ctx.maxPages (1): it only needs the
    // first page to tell a live board from a broken one; paginate() reads it.
    const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;

    const seen = new Set();
    const jobs = [];
    const errors = [];
    /** @type {Array<import('./_paginate.mjs').WalkTruncation | null>} */
    const walks = [];
    let succeeded = 0; // query/state pairs whose first request the board answered

    for (const query of queries) {
      for (const state of states) {
        const label = `"${query}"${state ? `/${state}` : ''}`;
        let walk;
        try {
          walk = await paginate(ctx, entry, {
            start: 1,
            idOf: (job) => job.url,
            // Progress is every card the page carried, dropped ones included.
            rowId: rawCardId,
            delayMs: INTER_REQUEST_DELAY_MS,
            fetchPage: async (page) => {
              // Later pages are paced by paginate(); a query's first page here.
              if (page === 1) await sleep(INTER_REQUEST_DELAY_MS, ctx);
              const url = buildSearchUrl(query, state, page);
              const html = await fetchTextWithRetry(ctx, url, {
                headers: { 'User-Agent': BROWSER_LIKE_USER_AGENT },
                redirect: 'error',
              // isRetryableError() treats a status-less rejection as retryable, and
              // verify-portals.mjs's budget sentinel is status-less: retrying it
              // would burn the probe's remaining budget re-raising the same stop
              // signal. The probe wants one page, so it gets one request.
              }, probing ? { retries: 0 } : {});
              const rows = rawCards(html);
              if (!rows.length) {
                // A page with no cards is only "no matches" when the board says
                // so, on any page. Anything else — a challenge interstitial, an
                // error page, a markup change — is a scraper break: on page 1 it
                // must not count as a page the board answered (outage guard
                // below), and on a later page it is a failed page (partial),
                // never the end of the search.
                if (!isEmptyResultPage(html)) {
                  if (page === 1) throw new Error(`page 1 parsed to zero cards and is not OCC's empty-result page (challenge or markup change) — ${url}`);
                  return { rows: null, items: [] };
                }
                return { rows, items: [], next: null };
              }
              const cards = parseCards(html);
              const items = cards.map((c) => ({
                title: c.title,
                url: c.url,
                // Never substitute the board's own name for a missing employer:
                // source-policy rule 1. parseCards already emits the '?' marker
                // for OCC's "Empresa confidencial" placeholder; an unparsed row
                // gets the same marker rather than a fabricated company.
                company: c.company || '?',
                location: c.location,
              }));
              // No short-page rule: OCC's page size varies. An out-of-range page
              // re-serves page 1, which reads as "no new ids" and ends the walk.
              return { rows, items, next: page + 1 };
            },
          });
        } catch (err) {
          // While probing, propagate unwrapped so verify-portals.mjs's
          // error-identity checks (e.g. ProbePageBudgetReached) still work —
          // flattening it here would turn the sentinel into an empty board.
          if (probing) throw err;
          // Otherwise recall-first: one bad keyword/state must not kill the
          // whole board, but record it for the outage guard below. paginate()
          // throws only on a first-page failure.
          errors.push(`${label}: ${(err && err.message) || err}`);
          walks.push({ reason: 'fetch-error', fetched: 0 });
          continue;
        }
        succeeded++;
        walks.push(walk.truncated);
        for (const job of walk.items) {
          if (seen.has(job.url)) continue;
          seen.add(job.url);
          jobs.push(job);
        }
      }
    }

    // Total outage: every query/state pair's first request failed. A Cloudflare
    // challenge answers every request with 403, and returning [] here would read
    // downstream as a live board that simply has no matching jobs.
    if (succeeded === 0 && errors.length) {
      throw new Error(`occ: all ${errors.length} search request(s) failed — ${errors[0]}`);
    }

    // Part of the board was never read: a query/state pair failed or served an
    // unreadable page 1 while another answered, a later page failed, or an entry
    // max_pages cut a walk. scan.mjs takes a board's health from the returned
    // array, so the result says so; unmarked, the board is logged reachable as if
    // fully read.
    return reportWalks(jobs, 'occ', entry.name || 'OCC', walks);
  },
};
