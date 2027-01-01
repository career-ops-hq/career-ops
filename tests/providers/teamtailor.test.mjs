// tests/providers/teamtailor.test.mjs — moved verbatim from test-all.mjs (#1440).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — teamtailor');

try {
  const teamtailorModule = await import(pathToFileURL(join(ROOT, 'providers/teamtailor.mjs')).href);
  const teamtailor = teamtailorModule.default;
  const { parseTeamtailorFeed } = teamtailorModule;

  if (teamtailor.id === 'teamtailor') pass('teamtailor.id is "teamtailor"');
  else fail(`teamtailor.id is ${JSON.stringify(teamtailor.id)}`);

  // detect() — auto-detection from a <slug>.teamtailor.com careers_url, with
  // any path normalized to /jobs.rss.
  const hit = teamtailor.detect({ name: 'Podimo', careers_url: 'https://podimo.teamtailor.com/jobs' });
  if (hit && hit.url === 'https://podimo.teamtailor.com/jobs.rss') {
    pass('teamtailor.detect() resolves <slug>.teamtailor.com → /jobs.rss feed');
  } else {
    fail(`teamtailor.detect() returned ${JSON.stringify(hit)}`);
  }

  if (teamtailor.detect({ name: 'X', careers_url: 'https://example.com/careers' }) === null) {
    pass('teamtailor.detect() returns null for non-teamtailor URLs');
  } else {
    fail('teamtailor.detect() should return null for non-teamtailor URLs');
  }

  // Vendor login shells (app. / tt. / www.) are not tenants: app.teamtailor.com/jobs.rss answers 200 with
  // an HTML page, so a careers page's "employee login" link must not become a board. A real tenant
  // named "career" (a live RSS feed) is still claimed.
  {
    const shells = ['app', 'tt', 'www', 'login', 'sso'].filter((h) => teamtailor.detect({ name: 'X', careers_url: `https://${h}.teamtailor.com/login` }) !== null);
    if (shells.length === 0 && teamtailor.detect({ name: 'X', careers_url: 'https://career.teamtailor.com/jobs' })?.url === 'https://career.teamtailor.com/jobs.rss') {
      pass('teamtailor.detect() skips vendor login-shell hosts and still claims a tenant named "career"');
    } else {
      fail(`teamtailor.detect() claimed vendor shell hosts: ${shells.join(', ') || '(none; tenant "career" lost)'}`);
    }
  }

  // non-string careers_url → detect() returns null without crashing
  if (teamtailor.detect({ name: 'X', careers_url: null }) === null && teamtailor.detect({ name: 'X', careers_url: 7 }) === null) {
    pass('teamtailor.detect() returns null for non-string careers_url (null and 7)');
  } else {
    fail('teamtailor.detect() should treat non-string careers_url as missing');
  }

  // SSRF: teamtailor.com in the PATH (not host) must not be detected.
  if (teamtailor.detect({ name: 'Spoof', careers_url: 'https://evil.example/podimo.teamtailor.com/jobs' }) === null) {
    pass('teamtailor.detect() rejects path-spoofed URLs');
  } else {
    fail('teamtailor.detect() must NOT misdetect path-spoofed URLs');
  }

  // non-https careers_url is rejected
  if (teamtailor.detect({ name: 'X', careers_url: 'http://podimo.teamtailor.com/jobs' }) === null) {
    pass('teamtailor.detect() rejects non-https careers_url');
  } else {
    fail('teamtailor.detect() should reject non-https careers_url');
  }

  // parseTeamtailorFeed — RSS with tt: locations block and branded job link
  const sampleXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:tt="https://teamtailor.com/locations"><channel>',
    '<title>Podimo</title>',
    '<item>',
    '  <title>Sales Director &amp; Lead</title>',
    '  <link>https://careers.podimo.com/jobs/7950030-sales-director</link>',
    '  <pubDate>Mon, 22 Jun 2026 13:45:57 +0200</pubDate>',
    '  <remoteStatus>hybrid</remoteStatus>',
    '  <tt:locations><tt:location><tt:city>Oslo</tt:city><tt:country>Norway</tt:country></tt:location></tt:locations>',
    '</item>',
    '<item>',
    '  <title>Remote Engineer</title>',
    '  <link>https://podimo.teamtailor.com/jobs/123-remote-engineer</link>',
    '  <remoteStatus>fully</remoteStatus>',
    '</item>',
    '</channel></rss>',
  ].join('\n');

  const jobs = parseTeamtailorFeed(sampleXml, 'Podimo');
  if (jobs.length === 2) pass('parseTeamtailorFeed extracts 2 jobs from 2-item feed');
  else fail(`parseTeamtailorFeed returned ${jobs.length} jobs, expected 2`);

  if (jobs[0]?.title === 'Sales Director & Lead' && jobs[0]?.company === 'Podimo' && jobs[0]?.url === 'https://careers.podimo.com/jobs/7950030-sales-director') {
    pass('parseTeamtailorFeed decodes title entities, sets company, keeps branded-domain link');
  } else {
    fail(`row 0 = ${JSON.stringify(jobs[0])}`);
  }

  if (jobs[0]?.location === 'Oslo, Norway') {
    pass('parseTeamtailorFeed builds location from tt:city + tt:country');
  } else {
    fail(`row 0 location = ${JSON.stringify(jobs[0]?.location)}, expected "Oslo, Norway"`);
  }

  if (jobs[0]?.postedAt === Date.parse('Mon, 22 Jun 2026 13:45:57 +0200')) {
    pass('parseTeamtailorFeed parses pubDate → postedAt epoch ms');
  } else {
    fail(`row 0 postedAt = ${JSON.stringify(jobs[0]?.postedAt)}`);
  }

  if (jobs[1]?.location === 'Remote' && jobs[1]?.postedAt === undefined) {
    pass('parseTeamtailorFeed falls back to "Remote" for fully-remote item with no place/date');
  } else {
    fail(`row 1 = ${JSON.stringify(jobs[1])}`);
  }

  // Postings as live feeds list them (2026-11-23): one <tt:location> per place
  // in the <tt:locations> block, an empty tag written self-closing, and a remote
  // posting that names a place too. Reading only the item's first <tt:city> and
  // <tt:country> kept one place of a multi-place posting, and "Remote" was used
  // only when there was no place.
  {
    const place = (city, country) => '<tt:location>'
      + (city ? `<tt:city>${city}</tt:city>` : '<tt:city/>')
      + (country ? `<tt:country>${country}</tt:country>` : '<tt:country/>')
      + '</tt:location>';
    const item = (id, remoteStatus, ...places) => `<item><title>Role ${id}</title>`
      + `<link>https://acme.teamtailor.com/jobs/${id}-role</link>`
      + `<remoteStatus>${remoteStatus}</remoteStatus><tt:locations>${places.join('')}</tt:locations></item>`;
    const [multi, remote, temporary, noCity, remotePlace, remoteInName] = parseTeamtailorFeed([
      '<rss version="2.0" xmlns:tt="https://teamtailor.com/locations"><channel>',
      item(1, 'hybrid', place('København', 'Denmark'), place('Berlin', 'Germany'), place('Eindhoven', 'Netherlands')),
      item(2, 'fully', place('Stockholm', 'Sweden'), place('Stockholm', 'Sweden')),
      item(3, 'temporary', place('Oslo', 'Norway')),
      item(4, 'onsite', place('', 'Norway'), place('', ''), place('Berlin', 'Germany')),
      item(5, 'fully', place('Remote', '')),
      item(6, 'fully', place('Remoteville', 'Canada')),
      '</channel></rss>',
    ].join('\n'), 'Acme');

    if (multi?.location === 'København, Denmark · Berlin, Germany · Eindhoven, Netherlands'
      && JSON.stringify(multi?.locations) === '["København, Denmark","Berlin, Germany","Eindhoven, Netherlands"]') {
      pass('parseTeamtailorFeed keeps every <tt:location> of a posting, in feed order, joined with " · " and as Job.locations');
    } else {
      fail(`multi-place posting: location ${JSON.stringify(multi?.location)}, locations ${JSON.stringify(multi?.locations)}`);
    }

    if (remote?.location === 'Stockholm, Sweden · Remote' && JSON.stringify(remote?.locations) === '["Stockholm, Sweden"]') {
      pass('parseTeamtailorFeed appends "Remote" after the places of a fully remote posting, each place once');
    } else {
      fail(`fully remote posting: location ${JSON.stringify(remote?.location)}, locations ${JSON.stringify(remote?.locations)}`);
    }

    if (temporary?.location === 'Oslo, Norway · Remote') pass('parseTeamtailorFeed appends "Remote" for remoteStatus temporary too');
    else fail(`temporarily remote posting: location ${JSON.stringify(temporary?.location)}, expected "Oslo, Norway · Remote"`);

    if (noCity?.location === 'Norway · Berlin, Germany' && JSON.stringify(noCity?.locations) === '["Norway","Berlin, Germany"]') {
      pass('parseTeamtailorFeed pairs each city with the country of its own <tt:location> and skips one with neither');
    } else {
      fail(`places without a city: location ${JSON.stringify(noCity?.location)}, locations ${JSON.stringify(noCity?.locations)}`);
    }

    if (remotePlace?.location === 'Remote' && remotePlace?.locations === undefined) {
      pass('parseTeamtailorFeed does not append "Remote" to a place that says it, nor list a work model as a place');
    } else {
      fail(`place "Remote": location ${JSON.stringify(remotePlace?.location)}, locations ${JSON.stringify(remotePlace?.locations)}`);
    }

    if (remoteInName?.location === 'Remoteville, Canada · Remote') {
      pass('parseTeamtailorFeed still appends "Remote" when a place name only contains the word');
    } else {
      fail(`place "Remoteville": location ${JSON.stringify(remoteInName?.location)}, expected "Remoteville, Canada · Remote"`);
    }

    const { buildLocationFilter } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
    if (buildLocationFilter({ allow: ['Berlin'] })(multi?.location, multi?.url, multi?.title, multi)) {
      pass('location_filter allow: [Berlin] keeps a posting whose second place is Berlin');
    } else {
      fail(`location_filter allow: [Berlin] dropped ${JSON.stringify(multi?.location)}`);
    }
    if (buildLocationFilter({ allow: ['Remote'] })(remote?.location, remote?.url, remote?.title, remote)) {
      pass('location_filter allow: [Remote] keeps a fully remote posting that names a place');
    } else {
      fail(`location_filter allow: [Remote] dropped ${JSON.stringify(remote?.location)}`);
    }
  }

  // Robustness
  if (parseTeamtailorFeed('', 'X').length === 0) pass('empty input → empty result');
  else fail('empty input should yield empty result');

  if (parseTeamtailorFeed(null, 'X').length === 0) pass('null input → empty result (no crash)');
  else fail('null input should yield empty result without crashing');

  // A well-formed item with no <link> is skipped, not emitted with a blank URL.
  const noLink = parseTeamtailorFeed('<item><title>Ghost</title></item>', 'X');
  if (noLink.length === 0) pass('item without <link> is dropped');
  else fail(`item without <link> should be dropped, got ${JSON.stringify(noLink)}`);

  // fetch() pins the request to the teamtailor.com host on the happy path and
  // must pass redirect:'error' (asserting the SSRF guard, not just the URL).
  const fetchJobs = await teamtailor.fetch(
    { name: 'Podimo', careers_url: 'https://podimo.teamtailor.com/jobs' },
    {
      transport: 'http',
      fetchText: async (url, options) => {
        if (url !== 'https://podimo.teamtailor.com/jobs.rss') {
          throw new Error(`fetchText called with unexpected URL: ${url}`);
        }
        if (options?.redirect !== 'error') {
          throw new Error(`fetchText called without redirect:'error': ${JSON.stringify(options)}`);
        }
        return sampleXml;
      },
      fetchJson: async () => { throw new Error('fetchJson should not be called'); },
    },
  );
  if (fetchJobs.length === 2) pass('teamtailor.fetch() hits /jobs.rss with redirect:error and returns parsed jobs');
  else fail(`teamtailor.fetch() returned ${fetchJobs.length} jobs, expected 2`);

  // Branded careers domain: auto-detection must NOT claim it (stays pinned to
  // *.teamtailor.com), but an explicit `provider: teamtailor` entry may fetch
  // the same /jobs.rss off the branded host the user configured.
  if (teamtailor.detect({ name: 'Podimo', careers_url: 'https://careers.podimo.com/jobs' }) === null) {
    pass('teamtailor.detect() does NOT auto-claim a branded (non-teamtailor.com) host');
  } else {
    fail('teamtailor.detect() must not auto-detect branded hosts');
  }

  const brandedJobs = await teamtailor.fetch(
    { name: 'Podimo', provider: 'teamtailor', careers_url: 'https://careers.podimo.com/jobs' },
    {
      transport: 'http',
      fetchText: async (url, options) => {
        if (url !== 'https://careers.podimo.com/jobs.rss') {
          throw new Error(`fetchText called with unexpected URL: ${url}`);
        }
        if (options?.redirect !== 'error') {
          throw new Error(`fetchText called without redirect:'error': ${JSON.stringify(options)}`);
        }
        return sampleXml;
      },
      fetchJson: async () => { throw new Error('fetchJson should not be called'); },
    },
  );
  if (brandedJobs.length === 2) pass('explicit provider:teamtailor fetches /jobs.rss off a branded careers host');
  else fail(`branded-host fetch returned ${brandedJobs.length} jobs, expected 2`);

  // A branded host WITHOUT the explicit provider opt-in must still be refused by fetch().
  let brandedRefused = false;
  try {
    await teamtailor.fetch(
      { name: 'Podimo', careers_url: 'https://careers.podimo.com/jobs' },
      {
        transport: 'http',
        fetchText: async () => { throw new Error('fetchText should not be reached'); },
        fetchJson: async () => { throw new Error('fetchJson should not be called'); },
      },
    );
  } catch {
    brandedRefused = true;
  }
  if (brandedRefused) pass('teamtailor.fetch() refuses a branded host without explicit provider:teamtailor');
  else fail('teamtailor.fetch() should refuse a branded host when not explicitly configured');

  // Pagination. The feed serves 100 items per request; ?offset= walks past
  // them (observed live: ?page= is ignored, a short page marks the end).
  const feedOf = (from, count) => [
    '<?xml version="1.0"?><rss version="2.0"><channel><title>Acme</title>',
    ...Array.from({ length: count }, (_, i) =>
      `<item><title>Role ${from + i}</title><link>https://acme.example.com/jobs/${from + i}</link></item>`),
    '</channel></rss>',
  ].join('\n');
  const TOTAL = 250;
  const acme = { name: 'Acme', careers_url: 'https://acme.teamtailor.com/jobs' };
  const offsetOf = (url) => Number(new URL(url).searchParams.get('offset') || 0);
  const serve = (total, log) => async (url, options) => {
    log.push({ url, redirect: options?.redirect });
    const offset = offsetOf(url);
    return feedOf(offset, Math.max(0, Math.min(100, total - offset)));
  };
  const mkCtx = (fetchText, extra = {}) => ({
    transport: 'http',
    fetchText,
    fetchJson: async () => { throw new Error('fetchJson should not be called'); },
    sleep: async () => {},
    ...extra,
  });
  // Run fn with console.error captured; returns { out, warnings }.
  const quietly = async (fn) => {
    const warnings = [];
    const orig = console.error;
    console.error = (...a) => warnings.push(a.join(' '));
    try { return { out: await fn(), warnings }; } finally { console.error = orig; }
  };

  {
    const log = [];
    const out = await teamtailor.fetch(acme, mkCtx(serve(TOTAL, log)));
    if (out.length === TOTAL && !out.truncated) pass('teamtailor.fetch() walks ?offset= pages to the end (250 items, not marked truncated)');
    else fail(`pagination returned ${out.length} jobs, truncated=${JSON.stringify(out.truncated)}`);
    const urls = log.map((r) => r.url);
    if (urls.join(' ') === 'https://acme.teamtailor.com/jobs.rss https://acme.teamtailor.com/jobs.rss?offset=100 https://acme.teamtailor.com/jobs.rss?offset=200') {
      pass('teamtailor.fetch() asks for the bare feed, offset 100, offset 200 and stops on the short page');
    } else fail(`requests: ${urls.join(' ')}`);
    if (log.every((r) => r.redirect === 'error')) pass("teamtailor.fetch() passes redirect:'error' on every page request");
    else fail(`a page request lacked redirect:'error': ${JSON.stringify(log)}`);
  }

  {
    // An exact multiple of the page size: the empty page after it ends the walk.
    const log = [];
    const out = await teamtailor.fetch(acme, mkCtx(serve(200, log)));
    if (out.length === 200 && log.length === 3 && !out.truncated) pass('teamtailor.fetch() ends on an empty page after a full one (200 items, 3 requests)');
    else fail(`200-item board: ${out.length} jobs, ${log.length} requests`);
  }

  {
    // The short page wins over the ceiling: max_pages 3 on a 250-item board.
    const log = [];
    const out = await teamtailor.fetch({ ...acme, max_pages: 3 }, mkCtx(serve(TOTAL, log)));
    if (out.length === TOTAL && !out.truncated && log.length === 3) pass('teamtailor.fetch() short last page wins over max_pages (no truncation marker)');
    else fail(`short page at the ceiling: ${out.length} jobs, truncated=${JSON.stringify(out.truncated)}`);
  }

  {
    const log = [];
    const { out, warnings } = await quietly(() => teamtailor.fetch({ ...acme, max_pages: 2 }, mkCtx(serve(TOTAL, log))));
    if (out.length === 200 && log.length === 2 && out.truncated?.reason === 'page-cap' && out.truncated?.fetched === 200) {
      pass('teamtailor.fetch() marks page-cap truncation when max_pages stops a full page');
    } else fail(`max_pages 2: ${out.length} jobs, truncated=${JSON.stringify(out.truncated)}`);
    if (warnings.some((w) => /raise max_pages/.test(w))) pass('teamtailor.fetch() warns to raise max_pages on a ceiling stop');
    else fail(`no raise-max_pages warning: ${JSON.stringify(warnings)}`);
  }

  {
    // ctx.maxPages: the health probe makes exactly one request, no marker, no warning.
    const log = [];
    const { out, warnings } = await quietly(() => teamtailor.fetch(acme, mkCtx(serve(TOTAL, log), { maxPages: 1 })));
    if (log.length === 1 && out.length === 100 && !out.truncated && warnings.length === 0) {
      pass('teamtailor.fetch() under ctx.maxPages:1 makes exactly one request, unmarked and silent');
    } else fail(`probe: ${log.length} requests, ${out.length} jobs, truncated=${JSON.stringify(out.truncated)}, warnings=${warnings.length}`);
  }

  {
    // max_pages is clamped by the provider's own hard cap, whatever the entry says.
    let requests = 0;
    const { out } = await quietly(() => teamtailor.fetch({ ...acme, max_pages: 100000 }, mkCtx(async (url) => {
      requests++;
      return feedOf(offsetOf(url), 100); // a board that never ends
    })));
    if (requests === 100 && out.truncated?.reason === 'page-cap') pass('teamtailor.fetch() never exceeds its hard page cap on a feed that never ends');
    else fail(`endless feed: ${requests} requests, truncated=${JSON.stringify(out.truncated)}`);
  }

  {
    // The hard ceiling is not something the operator can raise: the warning says so.
    const { warnings } = await quietly(() => teamtailor.fetch({ ...acme, max_pages: 100 }, mkCtx(async (url) => feedOf(offsetOf(url), 100))));
    if (warnings.length === 1 && !/raise max_pages/.test(warnings[0]) && /hard ceiling/.test(warnings[0])) pass('teamtailor.fetch() does not advise raising max_pages at the hard cap');
    else fail(`hard-cap warnings: ${JSON.stringify(warnings)}`);
  }

  {
    // A probe cap equal to the entry's max_pages is the probe's budget, not a truncation.
    const log = [];
    const { out, warnings } = await quietly(() => teamtailor.fetch({ ...acme, max_pages: 1 }, mkCtx(serve(TOTAL, log), { maxPages: 1 })));
    if (log.length === 1 && !out.truncated && warnings.length === 0) pass('teamtailor.fetch() gives the probe budget precedence when it ties with max_pages');
    else fail(`tie: ${log.length} requests, truncated=${JSON.stringify(out.truncated)}, warnings=${warnings.length}`);
  }

  {
    // The sweep discards a board that outlives its 5-minute watchdog, so the walk stops
    // on its own clock first and returns the pages already read, marked partial.
    const realNow = Date.now;
    let clock = 0;
    Date.now = () => clock;
    try {
      let requests = 0;
      const { out, warnings } = await quietly(() => teamtailor.fetch({ ...acme, max_pages: 50 }, mkCtx(async (url) => {
        requests++;
        clock += 100_000; // a slow board: 100 s per page
        return feedOf(offsetOf(url), 100);
      })));
      if (out.length === 300 && requests === 3 && out.truncated?.reason === 'time-budget' && out.truncated?.fetched === 300) {
        pass('teamtailor.fetch() keeps the pages read and marks time-budget when its walk budget runs out');
      } else fail(`time budget: ${out.length} jobs, ${requests} requests, truncated=${JSON.stringify(out.truncated)}`);
      if (warnings.length === 1 && !/raise max_pages/.test(warnings[0])) pass('teamtailor.fetch() time-budget stop does not claim the ceiling truncated the board');
      else fail(`time-budget warnings: ${JSON.stringify(warnings)}`);
    } finally {
      Date.now = realNow;
    }
  }

  {
    // Late in the budget a page gets one attempt: two 429s with a long Retry-After
    // would otherwise keep it waiting past the sweep's watchdog.
    const realNow = Date.now;
    let clock = 0;
    Date.now = () => clock;
    try {
      let lateCalls = 0;
      const { out } = await quietly(() => teamtailor.fetch({ ...acme, max_pages: 50 }, mkCtx(async (url) => {
        if (offsetOf(url) === 0) { clock = 200_000; return feedOf(0, 100); } // page 1 ends 200 s in
        lateCalls++;
        throw Object.assign(new Error('HTTP 429 Too Many Requests'), { status: 429, retryAfter: '32' });
      })));
      if (lateCalls === 1 && out.length === 100 && out.truncated?.reason === 'fetch-error') pass('teamtailor.fetch() does not retry a page in the last stretch of its walk budget');
      else fail(`last stretch: ${lateCalls} attempts on page 2, ${out.length} jobs, truncated=${JSON.stringify(out.truncated)}`);
    } finally {
      Date.now = realNow;
    }
  }

  {
    // A raised CAREER_OPS_HTTP_TIMEOUT_MS (60 s) shrinks both limits: from about 6 s in
    // a page gets a single attempt, and no page starts after 190 s, so the last one
    // still ends before the sweep's watchdog.
    const realNow = Date.now;
    const prevTimeout = process.env.CAREER_OPS_HTTP_TIMEOUT_MS;
    let clock = 0;
    Date.now = () => clock;
    process.env.CAREER_OPS_HTTP_TIMEOUT_MS = '60000';
    try {
      let calls = 0;
      const failing = await quietly(() => teamtailor.fetch({ ...acme, max_pages: 50 }, mkCtx(async (url) => {
        if (offsetOf(url) === 0) { clock = 100_000; return feedOf(0, 100); } // page 1 ends 100 s in
        calls++;
        throw Object.assign(new Error('HTTP 429 Too Many Requests'), { status: 429, retryAfter: '32' });
      })));
      if (calls === 1 && failing.out.truncated?.reason === 'fetch-error') pass('teamtailor.fetch() scales the single-attempt window to the configured request timeout');
      else fail(`60 s timeout, page 2 at 100 s: ${calls} attempts, truncated=${JSON.stringify(failing.out.truncated)}`);
      clock = 0;
      let requests = 0;
      const slow = await quietly(() => teamtailor.fetch({ ...acme, max_pages: 50 }, mkCtx(async (url) => {
        requests++;
        clock += 100_000;
        return feedOf(offsetOf(url), 100);
      })));
      if (requests === 2 && slow.out.length === 200 && slow.out.truncated?.reason === 'time-budget') pass('teamtailor.fetch() shortens its time budget to the configured request timeout');
      else fail(`60 s timeout, 100 s pages: ${requests} requests, ${slow.out.length} jobs, truncated=${JSON.stringify(slow.out.truncated)}`);
    } finally {
      Date.now = realNow;
      if (prevTimeout === undefined) delete process.env.CAREER_OPS_HTTP_TIMEOUT_MS;
      else process.env.CAREER_OPS_HTTP_TIMEOUT_MS = prevTimeout;
    }
  }

  {
    // An empty <item/> still counts toward a full page: 99 usable items plus one empty one
    // is a full page, so the next offset is requested.
    const log = [];
    const pages = [feedOf(0, 99).replace('</channel>', '<item/></channel>'), feedOf(100, 5)];
    const out = await teamtailor.fetch(acme, mkCtx(async (url) => { log.push(url); return pages[log.length - 1]; }));
    if (log.length === 2 && out.length === 104 && !out.truncated) pass('teamtailor.fetch() counts an empty <item/> toward a full page');
    else fail(`empty item: ${log.length} requests, ${out.length} jobs, truncated=${JSON.stringify(out.truncated)}`);
  }

  {
    // A full page whose rows the parser drops (no link) is not a repeat: the walk goes on.
    const linkless = '<?xml version="1.0"?><rss><channel>' + Array.from({ length: 100 }, (_, i) => `<item><title>No link ${i}</title></item>`).join('') + '</channel></rss>';
    const pages = [feedOf(0, 100), linkless, feedOf(200, 7)];
    let n = 0;
    const { out } = await quietly(() => teamtailor.fetch(acme, mkCtx(async () => pages[n++])));
    if (out.length === 107 && n === 3 && !out.truncated) pass('teamtailor.fetch() does not report offset-ignored for a page of unusable rows');
    else fail(`unusable page: ${out.length} jobs, ${n} requests, truncated=${JSON.stringify(out.truncated)}`);
  }

  {
    // The feed shifts while it is walked: a posting repeated on the next page is kept once.
    const pages = [feedOf(0, 100), feedOf(99, 51)]; // item 99 appears on both pages
    let n = 0;
    const out = await teamtailor.fetch(acme, mkCtx(async () => pages[n++]));
    if (out.length === 150 && new Set(out.map((j) => j.url)).size === 150) pass('teamtailor.fetch() dedups postings repeated across pages by URL');
    else fail(`dedup: ${out.length} jobs`);
  }

  {
    // A server that ignores ?offset= and returns the same 100 items ends the
    // walk, and the board is marked partial: the rest of it was not reached.
    let n = 0;
    const { out, warnings } = await quietly(() => teamtailor.fetch(acme, mkCtx(async () => { n++; return feedOf(0, 100); })));
    if (out.length === 100 && n === 2 && out.truncated?.reason === 'offset-ignored') pass('teamtailor.fetch() stops when a page adds nothing new and marks the board partial (offset ignored)');
    else fail(`ignored offset: ${out.length} jobs, ${n} requests, truncated=${JSON.stringify(out.truncated)}`);
    if (warnings.length === 1 && /ignored \?offset=/.test(warnings[0]) && !/raise max_pages/.test(warnings[0])) pass('teamtailor.fetch() warns that the offset was ignored, not to raise max_pages');
    else fail(`ignored-offset warnings: ${JSON.stringify(warnings)}`);
  }

  {
    // Transient failure on page 2: retried through fetchTextWithRetry.
    let failures = 0;
    const out = await teamtailor.fetch(acme, mkCtx(async (url) => {
      const offset = offsetOf(url);
      if (offset === 100 && failures++ === 0) throw Object.assign(new Error('HTTP 503'), { status: 503 });
      return feedOf(offset, Math.max(0, Math.min(100, TOTAL - offset)));
    }));
    if (out.length === TOTAL && !out.truncated && failures === 2) pass('teamtailor.fetch() retries a transient page-2 failure and completes');
    else fail(`transient page 2: ${out.length} jobs, failures=${failures}, truncated=${JSON.stringify(out.truncated)}`);
  }

  {
    // Page 2 keeps failing: keep page 1, warn, mark fetch-error, no "raise max_pages".
    const { out, warnings } = await quietly(() => teamtailor.fetch(acme, mkCtx(async (url) => {
      if (url.includes('offset=')) throw new Error('HTTP 403 Forbidden');
      return feedOf(0, 100);
    })));
    if (out.length === 100 && out.truncated?.reason === 'fetch-error') pass('teamtailor.fetch() keeps earlier pages and marks fetch-error when a later page fails');
    else fail(`failing page 2: ${out.length} jobs, truncated=${JSON.stringify(out.truncated)}`);
    if (warnings.length === 1 && !/raise max_pages/.test(warnings[0])) pass('teamtailor.fetch() fetch-error stop does not claim the ceiling truncated the board');
    else fail(`fetch-error warnings: ${JSON.stringify(warnings)}`);
  }

  {
    // The first page failing is a broken board: it throws.
    let threw = false;
    try { await teamtailor.fetch(acme, mkCtx(async () => { throw new Error('HTTP 403 Forbidden'); })); } catch { threw = true; }
    if (threw) pass('teamtailor.fetch() throws when the first page fails');
    else fail('teamtailor.fetch() swallowed a first-page failure');
  }

  {
    // A body that is not an RSS channel is a failed page, not the end of the feed:
    // on the first page the board is broken, on a later one it is read in part.
    let threw = false;
    try { await teamtailor.fetch(acme, mkCtx(async () => '<html>not a feed</html>')); } catch { threw = true; }
    if (threw) pass('teamtailor.fetch() throws when the first page is not an RSS feed');
    else fail('teamtailor.fetch() read a non-RSS first page as an empty board');
    const pages = [feedOf(0, 100), '<html>down for maintenance</html>'];
    let n = 0;
    const { out, warnings } = await quietly(() => teamtailor.fetch(acme, mkCtx(async () => pages[n++])));
    if (out.length === 100 && out.truncated?.reason === 'fetch-error' && warnings.length === 1) pass('teamtailor.fetch() marks a non-RSS later page fetch-error instead of ending the walk');
    else fail(`non-RSS page 2: ${out.length} jobs, truncated=${JSON.stringify(out.truncated)}, warnings=${warnings.length}`);
    // A later page cut off inside its channel is a failed page too; a self-closing
    // empty channel still ends the walk normally.
    const cut = [feedOf(0, 100), '<?xml version="1.0"?><rss version="2.0"><channel><title>Acme</title>'];
    let c = 0;
    const cutRun = await quietly(() => teamtailor.fetch(acme, mkCtx(async () => cut[c++])));
    if (cutRun.out.length === 100 && cutRun.out.truncated?.reason === 'fetch-error') pass('teamtailor.fetch() marks a later page cut off before </channel> fetch-error');
    else fail(`cut-off page 2: ${cutRun.out.length} jobs, truncated=${JSON.stringify(cutRun.out.truncated)}`);
    const closed = [feedOf(0, 100), '<?xml version="1.0"?><rss version="2.0"><channel/></rss>'];
    let s = 0;
    const closedOut = await teamtailor.fetch(acme, mkCtx(async () => closed[s++]));
    if (closedOut.length === 100 && !closedOut.truncated && s === 2) pass('teamtailor.fetch() ends the walk on a self-closing empty <channel/>');
    else fail(`self-closing channel: ${closedOut.length} jobs, ${s} requests, truncated=${JSON.stringify(closedOut.truncated)}`);
  }

  {
    // remoteStatus → workplaceType (#10482). `none` may only mean the employer
    // left the field unset, so it states no type.
    const item = (id, status) => `<item><title>Role ${id}</title><link>https://acme.teamtailor.com/jobs/${id}</link>`
      + `${status === null ? '' : `<remoteStatus>${status}</remoteStatus>`}</item>`;
    const cases = [['hybrid', 'hybrid'], ['onsite', 'onsite'], ['fully', 'remote'], ['Hybrid', 'hybrid'],
      ['none', undefined], ['temporary', undefined], ['constructor', undefined], ['', undefined], [null, undefined]];
    const jobs = parseTeamtailorFeed(`<rss><channel>${cases.map(([status], i) => item(i, status)).join('')}</channel></rss>`, 'Acme');
    cases.forEach(([status, expected], i) => {
      const got = jobs[i]?.workplaceType;
      const ok = jobs.length === cases.length && got === expected && (expected !== undefined || !('workplaceType' in jobs[i]));
      const label = `parseTeamtailorFeed maps remoteStatus ${JSON.stringify(status)} to workplaceType ${expected ?? '(unset)'}`;
      if (ok) pass(label);
      else fail(`${label}: got ${JSON.stringify(got)}`);
    });
  }

} catch (e) {
  fail(`teamtailor provider tests crashed: ${e.message}`);
}

