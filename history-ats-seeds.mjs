import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { atsVendorOf } from './ats-vendor.mjs';
import { forEachScanHistoryLine, forEachScanHistoryTextLine, scanHistoryCell } from './lib/scan-history-columns.mjs';
import { resolveColumns, extractCellUrl, isHeaderRow, isSeparatorRow, linkedReportNumbers, reportUrlForNumbers as reportUrlFromReports } from './tracker-parse.mjs';
import { getCareerOpsRoot, resolveTrackerPath } from './path-resolver.mjs';
import { resolveSite as resolveAdpMyjobsSite } from './providers/adp-myjobs.mjs';
import { boardPermalinkOf as careerPuckPermalinkOf } from './providers/careerpuck.mjs';
import { parseComeetCareersPage } from './providers/comeet.mjs';
import { resolveConfig as resolveCsodConfig } from './providers/csod.mjs';
import { resolveBoard as resolveDarwinboxBoard } from './providers/darwinbox.mjs';
import deel from './providers/deel.mjs';
import greenhouse from './providers/greenhouse.mjs';
import { hireHiveTenantOf } from './providers/hirehive.mjs';
import { resolveHibobTenant } from './providers/hibob.mjs';
import { resolveHomerunFeedUrl } from './providers/homerun.mjs';
import kula from './providers/kula.mjs';
import manatal from './providers/manatal.mjs';
import { resolveSite as resolveOracleSite } from './providers/oraclecloud.mjs';
import { resolvePaycomClientKey } from './providers/paycom.mjs';
import { resolveBoardUrl as resolvePaylocityBoardUrl } from './providers/paylocity.mjs';
import { ripplingBoardSlug } from './providers/_rippling-board.mjs';
import { resolveBoard as resolveTalentlinkBoard } from './providers/talentlink.mjs';
import { extractClient as extractTrakstarClient } from './providers/trakstar.mjs';
import { resolveWidgetUrl as resolveSoftgardenWidgetUrl } from './providers/softgarden.mjs';
import { resolveConfig as resolveSfClassicConfig } from './providers/successfactors-classic.mjs';
import { resolveWorkspaceRoot } from './tracker-utils.mjs';

const WEB_URL_RE = /https?:\/\/[^\s|)>]+/i;

// Vendors whose provider reads only HTTPS boards. Every one serves its boards
// over HTTPS, so an http:// posting link is upgraded instead of becoming a seed
// detect() refuses after it has taken a --limit slot.
const HTTPS_VENDORS = new Set([
  'adp-workforcenow', 'applicantpro', 'breezy', 'careerpuck', 'comeet', 'csod', 'darwinbox', 'deel', 'gem', 'homerun',
  'inhire', 'inrecruiting', 'jazzhr', 'jobvite', 'join', 'keka', 'kula', 'manatal', 'mokahr','oraclecloud', 'paycom',
  'paylocity', 'peopleforce', 'personio', 'pinpoint', 'polymer',
  'prevueaps', 'recruitee', 'rippling', 'schoolspring', 'taleez', 'teamtailor',
  'trakstar', 'turbohire', 'varbi', 'velorahr', 'workable', 'zoho-recruit',
]);

// Vendors whose provider reads the board from the tenant subdomain alone, so
// every posting on one board reduces to the same origin.
const TENANT_ORIGIN_VENDORS = new Set([
  'applicantpro', 'bamboohr', 'breezy', 'icims', 'inhire', 'inrecruiting', 'jazzhr', 'keka', 'peopleforce', 'personio',
  'pinpoint', 'prevueaps', 'recruitee', 'schoolspring', 'taleez', 'teamtailor',
  'turbohire', 'varbi', 'zoho-recruit',
]);

// Vendors whose provider reads the board slug from the first path segment.
// A first segment in the set is a platform route, not a board (Workable's
// `/j/<shortcode>` feed links name no company).
const FIRST_SEGMENT_VENDORS = new Map([
  ['ashby', new Set()],
  ['jobvite', new Set(['api'])],
  ['lever', new Set()],
  ['smartrecruiters', new Set()],
  ['velorahr', new Set()],
  ['workable', new Set(['api', 'j'])],
]);

// Vendors with exactly one board host: a URL on the vendor's other (API) host
// carries no board slug in its path.
const BOARD_HOST_OF = { gem: 'jobs.gem.com', polymer: 'jobs.polymer.co' };

function webUrlFrom(value) {
  const match = String(value ?? '').match(WEB_URL_RE);
  return match?.[0] ?? null;
}

/**
 * Convert a historical posting URL into the board-shaped URL expected by the
 * corresponding provider. Unknown vendors keep the original URL: they remain
 * visible in the derived seed set and become scannable automatically once a
 * provider with the same id exists.
 */
export function atsBoardUrlOf(rawUrl, vendor = atsVendorOf(rawUrl)) {
  let u;
  try { u = new URL(rawUrl); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  u.hostname = u.hostname.replace(/\.$/, '');
  if (HTTPS_VENDORS.has(vendor)) u.protocol = 'https:';

  const parts = u.pathname.split('/').filter(Boolean);
  if (vendor === 'greenhouse') {
    // Older Greenhouse postings use boards.greenhouse.io, but the current
    // provider detects the public boards API at job-boards.greenhouse.io.
    if (u.hostname.toLowerCase() === 'boards.greenhouse.io') {
      u.hostname = 'job-boards.greenhouse.io';
    }
    if (parts[0]?.toLowerCase() === 'embed') {
      // An embed link (/embed/job_app?for=acme&token=…) names its board in
      // ?for=, which the provider reads the same way; "embed" is the route.
      // A link the provider refuses gives no seed: one with no board would
      // become a dead /embed seed shared by every such link, and one whose
      // board breaks the provider's slug rules (for=acme%2Fother) would read
      // as the board its first segment names.
      if (!greenhouse.detect({ careers_url: u.href })) return null;
      u.pathname = `/${u.searchParams.get('for').trim()}`;
    } else if (parts[0]) u.pathname = `/${parts[0]}`;
  } else if (FIRST_SEGMENT_VENDORS.has(vendor)) {
    // The Jobvite provider reads a board from jobs.jobvite.com/<slug> only; an
    // app.jobvite.com feed URL works as `api:`, never as a careers_url.
    if (vendor === 'jobvite' && u.hostname.toLowerCase() !== 'jobs.jobvite.com') return null;
    // A bare host names no board; the provider would refuse it.
    if (!parts[0] || FIRST_SEGMENT_VENDORS.get(vendor).has(parts[0].toLowerCase())) return null;
    u.pathname = `/${parts[0]}`;
  } else if (vendor === 'rippling') {
    // A board is served under /<slug>, /<locale>/<slug>, /embed/<slug> and
    // /<locale>/embed/<slug>. The provider reads all four through
    // ripplingBoardSlug, so the seed names the board by its slug; a path that
    // names no board (the API, a bare host) gives no seed.
    const slug = ripplingBoardSlug(u.pathname);
    if (!slug) return null;
    u.pathname = `/${slug}`;
  } else if (Object.hasOwn(BOARD_HOST_OF, vendor)) {
    if (u.hostname.toLowerCase() !== BOARD_HOST_OF[vendor] || !parts[0]) return null;
    u.pathname = `/${parts[0]}`;
  } else if (vendor === 'manatal') {
    // careers-page.com and www.careers-page.com name one board. Seeds are
    // sampled under --limit before detect() runs, so a URL the provider refuses
    // (port, credentials, bad slug) is dropped here.
    if (!manatal.detect({ careers_url: u.href })) return null;
    u.hostname = 'www.careers-page.com';
    u.pathname = `/${parts[0]}`;
  } else if (vendor === 'join') {
    if (parts[0] !== 'companies' || !parts[1]) return null;
    u.pathname = `/companies/${parts[1]}`;
  } else if (vendor === 'homerun') {
    // <slug>.homerun.co and feed.homerun.co/<slug> are one board; the provider
    // maps both to the feed URL, so the seed uses that one spelling.
    return resolveHomerunFeedUrl({ careers_url: u.href });
  } else if (vendor === 'mokahr') {
    // The board is /<kind>/<orgId>/<siteId>; the posting itself sits in the hash.
    if (parts.length < 3) return null;
    u.pathname = `/${parts.slice(0, 3).join('/')}`;
  } else if (vendor === 'deel' || vendor === 'kula') {
    // A posting (jobs.deel.com/<slug>/job-details/<id>/overview,
    // careers.kula.ai/<slug>/<id>) sits under the tenant board, which the
    // provider reads from the first path segment alone; a link it refuses
    // gives no seed. Kula's detect() names the board's feed, so the seed is
    // the board page that feed belongs to.
    const detected = (vendor === 'deel' ? deel : kula).detect({ careers_url: u.href });
    if (!detected) return null;
    return vendor === 'deel' ? detected.url : detected.url.replace(/\/feed$/, '');
  } else if (vendor === 'softgarden') {
    // A posting ({tenant}.softgarden.io/job/<id>/<slug>) belongs to the
    // tenant's jobs widget, which lists every posting: the provider reads any
    // softgarden URL as that widget, so the seed is the widget URL itself.
    return resolveSoftgardenWidgetUrl({ careers_url: u.href });
  } else if (vendor === 'darwinbox') {
    // Every posting (…/ms/candidatev2/<companyId>/careers/jobDetails/<id>)
    // belongs to the company's allJobs board, the URL the provider reads.
    const board = resolveDarwinboxBoard({ careers_url: u.href });
    return board ? `${board.origin}/ms/candidatev2/${board.companyId}/careers/allJobs` : null;
  } else if (vendor === 'paycom') {
    // A posting (…/portal/<clientKey>/jobs/<id>) names the client key; the
    // provider reads that tenant's career page, so the seed is that page.
    const key = resolvePaycomClientKey({ careers_url: u.href });
    return key ? `https://www.paycomonline.net/v4/ats/web.php/portal/${key}/career-page` : null;
  } else if (vendor === 'careerpuck') {
    // A posting (/job-board/<permalink>/job/<id>) belongs to the board at
    // /job-board/<permalink>; the provider reads only the permalink.
    const permalink = careerPuckPermalinkOf(u.href);
    return permalink ? `https://app.careerpuck.com/job-board/${permalink}` : null;
  } else if (vendor === 'paylocity') {
    // Only a board URL names the company GUID; a posting URL carries a job id.
    // The provider rebuilds the board from a valid GUID in its own spelling,
    // so letter case cannot split a board and a malformed GUID gives no seed.
    return resolvePaylocityBoardUrl({ careers_url: u.href });
  } else if (vendor === 'adp-workforcenow') {
    // The tenant lives in the query (cid, ccId, lang), which the generic
    // cleanup below would drop; keep those three and nothing else.
    const cid = u.searchParams.get('cid');
    const ccId = u.searchParams.get('ccId');
    if (!cid || !ccId) return null;
    const lang = u.searchParams.get('lang');
    const board = new URL(`${u.origin}/mascsr/default/mdf/recruitment/recruitment.html`);
    board.searchParams.set('cid', cid);
    board.searchParams.set('ccId', ccId);
    if (lang) board.searchParams.set('lang', lang);
    return board.href;
  } else if (vendor === 'adp-myjobs') {
    // Every posting of a career site (/<site>/cx/job-details?reqId=<id>) is one
    // board: the provider reads the site from the first path segment of an
    // HTTPS URL and lists all its requisitions. A route that names no site
    // (/public/…) gives no seed.
    u.protocol = 'https:';
    const site = resolveAdpMyjobsSite({ careers_url: u.href });
    return site ? `https://myjobs.adp.com/${site}/cx/job-listing` : null;
  } else if (vendor === 'comeet') {
    // A posting (www.comeet.com/jobs/<slug>/<uid>/<title>/<posting uid>) sits
    // under the tenant's careers page, which the provider reads the
    // careers-api token from. A careers-api URL gives no seed: it is not a
    // page anyone browses, and a scan-history row never holds one.
    u.protocol = 'https:';
    const tenant = parseComeetCareersPage(u.href);
    return tenant ? `https://www.comeet.com/jobs/${tenant.slug}/${tenant.uid}` : null;
  } else if (vendor === 'workday') {
    // The provider reads three board forms (providers/workday.mjs):
    //   {tenant}.{wdN}.myworkdayjobs.com[/{locale}]/{site}
    //   {host}.{wdN}.myworkdayjobs.com/wday/cxs/{tenant}/{site}, the CXS API,
    //     whose first segment is the route, not the site (#3498)
    //   {wdN}.myworkdaysite.com/recruiting/{tenant}/{site}, the tenant in the path
    // A posting link keeps the board form it came from. A link copied from the
    // browser starts with a locale (/en-US/recruiting/...), which the seed
    // drops so every seed for the same board is spelled one way — the board
    // form the entry names, which providers/workday.mjs reads with or without
    // the locale (#9544).
    const segments = /^[a-z]{2}-[A-Z]{2}$/.test(parts[0] || '') ? parts.slice(1) : parts;
    if (u.hostname.toLowerCase().endsWith('.myworkdaysite.com')) {
      if (segments[0] !== 'recruiting' || !/^[\w-]+$/.test(segments[1] || '') || !segments[2]) return null;
      u.pathname = `/recruiting/${segments[1]}/${segments[2]}`;
    } else if (segments[0] === 'wday' && segments[1] === 'cxs') {
      if (!/^[\w-]+$/.test(segments[2] || '') || !segments[3]) return null;
      u.pathname = `/wday/cxs/${segments[2]}/${segments[3]}`;
    } else if (segments[0]) {
      u.pathname = `/${segments[0]}`;
    }
  } else if (vendor === 'successfactors') {
    // A classic career site (career<N>.successfactors.eu/career?company=<id>)
    // names its board in ?company=, which the cleanup below would drop, so
    // every company on one SAP host became one origin seed that the RMK
    // provider answers with a 404. successfactors-classic reads that board;
    // seedOf gives the seed its vendor. A /career link on a SAP host the
    // classic provider refuses (no company id) gives no seed.
    const host = u.hostname.toLowerCase();
    const sapHost = ['successfactors.eu', 'successfactors.com'].some((d) => host === d || host.endsWith(`.${d}`));
    if (sapHost && u.pathname.replace(/\/+$/, '').toLowerCase() === '/career') {
      u.protocol = 'https:';
      const classic = resolveSfClassicConfig({ careers_url: u.href });
      return classic ? `${classic.origin}/career?company=${encodeURIComponent(classic.company)}` : null;
    }
    const endpointAt = parts.findIndex((part) => /^(?:job|search|tile-search-results|services)$/i.test(part));
    u.pathname = endpointAt > 0 ? `/${parts.slice(0, endpointAt).join('/')}` : '/';
  } else if (vendor === 'oraclecloud') {
    // Every posting of a site (…/sites/<site>/job/<id>) is one board: the
    // provider fetches the site's requisition list, never a single job.
    const site = resolveOracleSite({ careers_url: u.href });
    return site ? `https://${site.host}/hcmUI/CandidateExperience/${site.lang}/sites/${site.siteNumber}` : null;
  } else if (vendor === 'csod') {
    // A posting (…/careersite/<id>/home/requisition/<n>?c=<corp>) names its
    // career site; the provider's home URL keeps the corp name, which the
    // generic cleanup below would drop with the query.
    return resolveCsodConfig({ careers_url: u.href })?.homeUrl ?? null;
  } else if (vendor === 'trakstar') {
    // <client>.hire.trakstar.com, the legacy <client>.recruiterbox.com and the
    // openings API's ?client_name= all name one board. The provider's parser
    // applies its path, slug and reserved-label rules; the seed uses the
    // current tenant host.
    const client = extractTrakstarClient(u.href);
    return client ? `https://${client}.hire.trakstar.com` : null;
  } else if (TENANT_ORIGIN_VENDORS.has(vendor)) {
    // www.applicantpro.com/openings/<tenant>/… is an alias of the tenant host.
    if (vendor === 'applicantpro' && u.hostname.toLowerCase() === 'www.applicantpro.com') {
      const tenant = parts[0]?.toLowerCase() === 'openings' ? parts[1]?.toLowerCase() : '';
      if (!tenant || !/^[a-z0-9][a-z0-9-]*$/.test(tenant)) return null;
      u.hostname = `${tenant}.applicantpro.com`;
    }
    u.pathname = '/';
  } else if (vendor === 'hibob') {
    // Seeds are sampled under --limit before detect() runs, so a host the
    // provider refuses is dropped here instead of taking a real board's slot.
    if (!resolveHibobTenant(u.href)) return null;
    u.pathname = '/';
  } else if (vendor === 'hirehive') {
    // Seeds are sampled under --limit before detect() runs, so a host the
    // provider refuses is dropped here instead of taking a real board's slot.
    if (u.protocol !== 'https:' || !hireHiveTenantOf(u.hostname)) return null;
    u.pathname = '/';
  } else if (vendor === 'talentlink') {
    // The site path (`/internal`, `/FO/<code>/components`) is part of the
    // board; only the page file (`details.html`, `index.html`) is dropped.
    // Seeds are sampled under --limit before detect() runs, so a URL the
    // provider refuses is dropped here instead of taking a real board's slot.
    const board = resolveTalentlinkBoard(u.href);
    if (!board) return null;
    u = new URL(board.boardDir);
  }
  u.search = '';
  u.hash = '';
  return u.href.replace(/\/$/, '');
}

function seedOf(company, rawUrl, source) {
  const url = webUrlFrom(rawUrl);
  let vendor = atsVendorOf(url);
  if (!url || !vendor) return null;
  const careersUrl = atsBoardUrlOf(url, vendor);
  if (!careersUrl) return null;
  // The scan routes a seed to the provider whose id is its vendor.
  if (vendor === 'successfactors' && resolveSfClassicConfig({ careers_url: careersUrl })) vendor = 'successfactors-classic';
  let host;
  try { host = new URL(careersUrl).hostname; } catch { return null; }
  return {
    company: String(company ?? '').trim() || host,
    vendor,
    careersUrl,
    source,
  };
}

export function reportUrlForNumbers(reportNumbers, reportsRoot, accept = atsVendorOf) {
  return reportUrlFromReports(reportNumbers, reportsRoot, accept);
}

export function parseTrackerAtsSeeds(text, { reportsRoot } = {}) {
  if (typeof text !== 'string' || !text) return [];
  const lines = text.split(/\r?\n/);
  // resolveColumns(), not detectColumns(): a headerless tracker whose rows come
  // before a headed archive used to borrow that archive's labels. Detection now
  // refuses to adopt a later table (a summary table under the tracker is not the
  // tracker's header), so the rows before it fall back to the legacy order -
  // which is what a headerless tracker is read with everywhere else. Returning
  // [] here instead would drop every board those rows' report links name.
  const columns = resolveColumns(lines);
  if (columns.company == null) return [];
  const seeds = [];
  for (const line of lines) {
    if (!line.startsWith('|') || isHeaderRow(line) || isSeparatorRow(line)) continue;
    const cells = line.split('|').map((cell) => cell.trim());
    // The canonical nine-column tracker has no URL column. Its Report cell
    // links to the evaluation report that owns the posting's **URL:** field.
    // Custom trackers may carry URL directly; prefer it but never scrape an
    // arbitrary Notes URL, which may be unrelated evidence.
    // The URL cell may be a markdown link (#3516): read its HREF through the
    // shared extractor rather than relying on WEB_URL_RE happening to stop
    // at the link's closing paren — the same contract every tracker reader
    // follows, and one regex edit away from breaking if left implicit.
    const directUrl = columns.url == null ? null : extractCellUrl(cells[columns.url]);
    const reportNumbers = linkedReportNumbers(
      columns.report == null ? '' : cells[columns.report],
      columns.notes == null ? '' : cells[columns.notes],
    );
    const url = webUrlFrom(directUrl) || reportUrlForNumbers(reportNumbers, reportsRoot);
    const seed = seedOf(cells[columns.company], url, 'tracker');
    if (seed) seeds.push(seed);
  }
  return seeds;
}

export function parseScanHistoryAtsSeeds(text) {
  if (typeof text !== 'string' || !text) return [];
  const seeds = [];
  eachScanHistorySeed((fn) => forEachScanHistoryTextLine(text, fn), (seed) => seeds.push(seed));
  return seeds;
}

// The seed of each history line, in file order. Reads the two cells it needs
// without parsing the rest of the row.
function eachScanHistorySeed(eachLine, onSeed) {
  eachLine((line) => {
    if (!line.trim()) return;
    const url = scanHistoryCell(line, 'url');
    if (url.trim().toLowerCase() === 'url') return;
    const seed = seedOf(scanHistoryCell(line, 'company'), url, 'scan-history');
    if (seed) onSeed(seed);
  });
}

function readIfPresent(file) {
  if (!file || !existsSync(file)) return '';
  try { return readFileSync(file, 'utf-8'); } catch { return ''; }
}

/**
 * Read the user's tracker and scan history without writing either one.
 * Duplicate postings from the same board collapse to one provider fetch.
 */
export function loadHistoryAtsSeeds({
  dataRoot = getCareerOpsRoot(),
  trackerPath = resolveTrackerPath(dataRoot),
  scanHistoryPath = process.env.CAREER_OPS_SCAN_HISTORY || path.join(dataRoot, 'data/scan-history.tsv'),
} = {}) {
  const reportsRoot = path.join(resolveWorkspaceRoot(trackerPath), 'reports');
  const unique = new Map();
  const keep = (seed) => {
    const key = `${seed.vendor}\t${seed.careersUrl}`;
    if (!unique.has(key)) unique.set(key, seed);
  };
  for (const seed of parseTrackerAtsSeeds(readIfPresent(trackerPath), { reportsRoot })) keep(seed);
  // Streamed and deduplicated as it is read: the history can hold millions of
  // rows, and the old whole-file read plus a seed per row cost gigabytes. An
  // unreadable history gives no seed, as readIfPresent's '' did.
  try {
    eachScanHistorySeed((fn) => forEachScanHistoryLine(scanHistoryPath, fn), keep);
  } catch { /* no history seeds */ }
  return [...unique.values()];
}
