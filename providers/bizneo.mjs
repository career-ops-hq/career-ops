// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Bizneo HR provider — career sites built with Bizneo's ATS (Spanish vendor,
// https://www.bizneo.com). Target list: `tracked_companies:`, one entry per
// employer. Bizneo boards live on the employer's own domain
// (`empleo.<company>.com`, `jobs.<company>.com`), so there is no vendor host to
// recognise and `detect()` is omitted: the entry names the provider itself,
//
//   - name: Example Bizneo Co
//     careers_url: https://empleo.exampleco.com/jobs
//     provider: bizneo
//
// `*.bizneohr.com` is Bizneo's HR application (it redirects to a sign-in
// page, checked 2026-11-18), not a careers site, so it is not claimed either.
//
// The board is server-rendered HTML with one card per posting, anchored on the
// `job-card` class of the `<a>` that wraps it:
//
//   <a class="job-card" href="https://empleo.exampleco.com/jobs/<slug>">
//     <div class="title">…</div>
//     <div class="details"><span>Madrid</span><span>Presencial</span></div>
//   </a>
//
// The first `<span>` is the place; a second one carries the work model
// (Presencial / Híbrido / Teletrabajo/Remoto). The card holds no company name,
// date or id (the slug in the URL is not a stable id), so `company` is the
// entry name and `postedAt` / `listingIdentity` are omitted.
//
// Pagination is `/jobs?page=N`. The boards checked on 2026-11-18 hold 1 to 3
// postings, so the page size is not known; a page past the end answers 200
// with no cards, which is where the walk stops (as does a page that serves
// the same postings as any page before it, in case a board ignores `page`).
// The stop is decided from what the page returned, never from how many of its
// postings are new (the page number counts as progress next to the posting
// urls, so a page of only already-seen postings does not end the walk). There
// is no page count (providers/_paginate.mjs): an entry `max_pages`/`max_jobs`
// is an explicit, reported sample, and a source that never ends hits the
// helper's reported safety ceiling. Every page must look like a Bizneo career site
// (`career-site` body class; a page past the end still carries it): one that
// does not, such as an error or maintenance page answered with 200, is a failed
// page (page 1 throws; a later page is a reported 'malformed-page' partial read),
// never the end of the board. On every page, cards of which none parse, or
// `/jobs/<slug>` links with no card at all, mean the markup changed: also a
// failed page, never an empty board.
//
// `careers_url` must be a public named https host (no credentials, port, IP
// address or local name; checked on the hostname only, before any request).
// Private resolved addresses are blocked by the shared DNS guard, which
// `CAREER_OPS_NO_DNS_CACHE=1` disables.

import { BROWSER_LIKE_USER_AGENT, fetchTextWithRetry } from './_http.mjs';
import { visibleText } from './_html-to-text.mjs';
import { paginate, reportWalks, malformedPage, pageRepeats, rowKey } from './_paginate.mjs';

const INTER_PAGE_DELAY_MS = 250;
// Key of the one progress row that carries a page's own number.
const PAGE_MARK = Symbol('bizneo.page');

/** Any link to a single posting page (`/jobs/<slug>`), a card or not. */
const POSTING_LINK_RE = /\bhref="(?:https?:\/\/[^\/"]+)?\/jobs\/[^\/"?#][^"]*"/i;

/** An opening `<a>` whose class list contains `job-card`, and everything up to its `</a>`. */
const CARD_RE = /<a\b([^>]*\bclass="[^"]*\bjob-card\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi;
const HREF_RE = /\bhref="([^"]*)"/i;
/** A raw card's own link as its walk id, apart from the page marker's; null without one. @param {string} card */
const cardHref = (card) => { const href = HREF_RE.exec(card)?.[1]; return href ? `href:${href}` : null; };
const TITLE_RE = /<div\b[^>]*\bclass="[^"]*\btitle\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i;
const DETAILS_RE = /<div\b[^>]*\bclass="[^"]*\bdetails\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i;
const SPAN_RE = /<span\b[^>]*>([\s\S]*?)<\/span>/gi;
const CAREER_SITE_RE = /<body\b[^>]*\bclass="[^"]*\bcareer-site\b/i;

/** Work-model labels a card can carry, matched whole so a place is never taken for one. */
const WORK_MODELS = /** @type {const} */ ([
  [/^(?:teletrabajo(?:\s*\/\s*remoto)?|remoto|remote)$/i, 'remote'],
  [/^(?:h[ií]brido|hybrid)$/i, 'hybrid'],
  [/^(?:presencial|on-?site)$/i, 'onsite'],
]);

/**
 * Hostname of a careers URL, validated before any request: a public named
 * https host, with no credentials, port, bare IP (any spelling), IPv6 literal
 * or localhost/.internal-style name. The origin is rebuilt from the hostname,
 * so a path in the entry never reaches the request. The check does not
 * resolve DNS: private resolved addresses are blocked by the shared DNS guard,
 * which `CAREER_OPS_NO_DNS_CACHE=1` disables.
 * @param {string | undefined} raw
 */
function boardHost(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw ?? ''));
  } catch {
    throw new Error(`bizneo: invalid careers_url: ${raw}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`bizneo: careers_url must use HTTPS: ${raw}`);
  const h = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (
    parsed.username || parsed.password || parsed.port ||
    !h.includes('.') || h.startsWith('[') ||
    /^\d+(?:\.\d+){0,3}$/.test(h) || /^0x[0-9a-f]+$/i.test(h) ||
    /(^|\.)(localhost|local|internal|localdomain|home\.arpa|lan)$/.test(h)
  ) {
    throw new Error(`bizneo: careers_url must be a public named https host (no credentials, port, IP address or local name): ${raw}`);
  }
  return parsed.hostname;
}

/**
 * Parse one listing page. Cards without a title or a same-host https link are
 * dropped; the rest of the board stands.
 *
 * @param {string} html
 * @param {string} host - Board hostname; cards linking elsewhere are not postings of this board.
 * @param {string} company
 * @returns {{ jobs: any[], cards: number, blocks: string[] }} `cards` counts the cards seen, parsed or not; `blocks` is each card's markup.
 */
export function parseListingPage(html, host, company) {
  const source = String(html ?? '');
  /** @type {any[]} */
  const jobs = [];
  let cards = 0;
  /** @type {string[]} */
  const blocks = [];
  CARD_RE.lastIndex = 0;
  let m;
  while ((m = CARD_RE.exec(source)) !== null) {
    cards++;
    blocks.push(m[0]);
    const href = HREF_RE.exec(m[1]);
    const titleHtml = TITLE_RE.exec(m[2]);
    if (!href || !titleHtml) continue;
    const hrefText = visibleText(href[1]);
    if (!hrefText) continue; // a blank href would resolve to the board's own page
    const title = visibleText(titleHtml[1]);
    let url;
    try {
      const u = new URL(hrefText, `https://${host}/`);
      if (u.protocol !== 'https:' || u.hostname !== host) continue;
      u.hash = '';
      url = u.href;
    } catch {
      continue;
    }
    if (!title) continue;

    /** @type {string[]} */
    const places = [];
    /** @type {'remote' | 'hybrid' | 'onsite' | undefined} */
    let workplaceType;
    const details = DETAILS_RE.exec(m[2]);
    if (details) {
      SPAN_RE.lastIndex = 0;
      let s;
      while ((s = SPAN_RE.exec(details[1])) !== null) {
        const text = visibleText(s[1]);
        if (!text) continue;
        const model = WORK_MODELS.find(([re]) => re.test(text));
        if (model) workplaceType = workplaceType ?? model[1];
        else places.push(text);
      }
    }
    const base = places.join(', ');
    const location = workplaceType === 'remote' ? [base, 'Remote'].filter(Boolean).join(', ') : base;
    jobs.push({
      title,
      url,
      company,
      location,
      ...(places.length ? { locations: places } : {}),
      ...(workplaceType ? { workplaceType } : {}),
    });
  }
  return { jobs, cards, blocks };
}

/** @type {Provider} */
export default {
  id: 'bizneo',

  async fetch(entry, ctx) {
    const host = boardHost(entry?.careers_url);
    const company = String(entry?.name ?? '');
    const repeats = pageRepeats();

    /** @param {number} page */
    const fetchPage = async (page) => {
      const url = `https://${host}/jobs${page > 1 ? `?page=${page}` : ''}`;
      const html = await fetchTextWithRetry(ctx, url, {
        headers: { 'User-Agent': BROWSER_LIKE_USER_AGENT, 'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8' },
        redirect: 'error',
      });

      // Every page is checked: an error page answered with 200 has no cards either,
      // and must not read as the end of the board.
      if (!CAREER_SITE_RE.test(html)) {
        throw malformedPage(`bizneo: ${url} does not look like a Bizneo career site (no career-site page)`);
      }
      const { jobs: parsed, cards, blocks } = parseListingPage(html, host, company);
      // A markup change can start on a later page too.
      if (cards > 0 && parsed.length === 0) {
        throw malformedPage(`bizneo: ${url} has job cards but none could be parsed — the listing markup changed`);
      }
      if (cards === 0) {
        if (POSTING_LINK_RE.test(html)) {
          throw malformedPage(`bizneo: ${url} links to postings but has no job cards — the listing markup changed`);
        }
        return { rows: [], items: [], next: null }; // a page past the end
      }
      // A board that ignores `page` serves a list it already served: that page is the end.
      // Judged on every card, parsed or not; the walk then ends it by its own rule.
      const repeat = repeats(blocks.map((b) => rowKey(cardHref(b), b))) > 0;
      return {
        // The page number is progress next to the raw cards (see the header): a
        // page of only already-seen postings does not end the walk, a repeat does.
        rows: repeat ? blocks : [{ [PAGE_MARK]: page }, ...blocks],
        items: parsed,
        next: page + 1,
      };
    };
    const walk = await paginate(ctx, entry, {
      start: 1, fetchPage, idOf: (job) => job.url, delayMs: INTER_PAGE_DELAY_MS,
      rowId: (/** @type {any} */ row) => (typeof row === 'string' ? cardHref(row) : `page:${row?.[PAGE_MARK]}`),
    });
    return reportWalks(walk.items, 'bizneo', entry?.name || host, [walk.truncated]);
  },
};
