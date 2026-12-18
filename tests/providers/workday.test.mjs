// tests/providers/workday.test.mjs — moved verbatim from test-all.mjs (#1440).
import { pass, fail, warn, run, ROOT, captureConsoleErrors } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — workday');

// Expected jobs.workdayTruncated value, spelled out locally rather than
// imported from providers/workday.mjs — see the same constant in
// workday-facet-split.test.mjs for why.
const TRANSIENT = 'transient';

try {
  const workdayModule = await import(pathToFileURL(join(ROOT, 'providers/workday.mjs')).href);
  const workday = workdayModule.default;
  const { parseWorkdayResponse, workdayDedupKey, normalizeWorkdaySearchTerms, resolveWorkdaySearchTerms, deriveSearchTerms, isLocationCountPlaceholder } = workdayModule;

  // dedupKey (#3439) — one requisition served under several sites of the same
  // tenant must collapse to one key; different tenants/instances must not.
  if (workday.dedupKey === workdayDedupKey) {
    pass('workday.dedupKey is wired to the exported workdayDedupKey helper');
  } else {
    fail('workday.dedupKey is not the exported workdayDedupKey helper');
  }

  const crossSiteA = workdayDedupKey({ url: 'https://acme.wd5.myworkdayjobs.com/External/job/Remote/Staff-Engineer_JR00123' });
  const crossSiteB = workdayDedupKey({ url: 'https://acme.wd5.myworkdayjobs.com/Careers/job/Remote/Staff-Engineer_JR00123' });
  if (crossSiteA && crossSiteA === crossSiteB) {
    pass('workdayDedupKey() collapses the same requisition served under two sites of one tenant');
  } else {
    fail(`workdayDedupKey() cross-site collapse failed: ${JSON.stringify({ crossSiteA, crossSiteB })}`);
  }

  const tenantA = workdayDedupKey({ url: 'https://acme.wd5.myworkdayjobs.com/External/job/Remote/Staff-Engineer_JR00123' });
  const tenantB = workdayDedupKey({ url: 'https://other.wd5.myworkdayjobs.com/External/job/Remote/Staff-Engineer_JR00123' });
  if (tenantA && tenantB && tenantA !== tenantB) {
    pass('workdayDedupKey() scopes by tenant — an identical requisition ID string on a different tenant does not collapse');
  } else {
    fail(`workdayDedupKey() must not collapse across tenants: ${JSON.stringify({ tenantA, tenantB })}`);
  }

  const instanceA = workdayDedupKey({ url: 'https://acme.wd5.myworkdayjobs.com/External/job/Remote/Staff-Engineer_JR00123' });
  const instanceB = workdayDedupKey({ url: 'https://acme.wd1.myworkdayjobs.com/External/job/Remote/Staff-Engineer_JR00123' });
  if (instanceA && instanceB && instanceA !== instanceB) {
    pass('workdayDedupKey() scopes by instance too — same tenant name, different wd instance, does not collapse');
  } else {
    fail(`workdayDedupKey() must not collapse across instances: ${JSON.stringify({ instanceA, instanceB })}`);
  }

  const multiUnderscoreA = workdayDedupKey({ url: 'https://acme.wd5.myworkdayjobs.com/External/job/Remote/Staff-Engineer_JR_2024_00123' });
  const multiUnderscoreB = workdayDedupKey({ url: 'https://acme.wd5.myworkdayjobs.com/Careers/job/Remote/Staff-Engineer_JR_2024_00123' });
  if (multiUnderscoreA === 'workday:acme.wd5.myworkdayjobs.com:jr_2024_00123' && multiUnderscoreA === multiUnderscoreB) {
    pass('workdayDedupKey() keeps a multi-underscore requisition ID intact (splits on the FIRST underscore only)');
  } else {
    fail(`workdayDedupKey() mishandled a multi-underscore requisition ID: ${JSON.stringify({ multiUnderscoreA, multiUnderscoreB })}`);
  }

  const localeSegment = workdayDedupKey({ url: 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote-Germany/Staff-Engineer_JR00123' });
  if (localeSegment === 'workday:acme.wd5.myworkdayjobs.com:jr00123') {
    pass('workdayDedupKey() is unaffected by extra path segments (locale, location) before the last one');
  } else {
    fail(`workdayDedupKey() with a locale segment returned ${JSON.stringify(localeSegment)}`);
  }

  if (workdayDedupKey({ url: 'https://acme.wd5.myworkdayjobs.com/External/job/Remote/StaffEngineer' }) === null) {
    pass('workdayDedupKey() returns null when the last path segment has no requisition-ID separator');
  } else {
    fail('workdayDedupKey() should return null when it cannot find a requisition ID');
  }

  if (workdayDedupKey({ url: 'not a url' }) === null && workdayDedupKey({}) === null && workdayDedupKey(null) === null) {
    pass('workdayDedupKey() returns null (not throws) for a malformed/missing url');
  } else {
    fail('workdayDedupKey() should return null, not throw, for malformed input');
  }

  // The 5 cases below are adapted from ronanime-arch's independent PR #3446
  // implementation (same feature, different call sites — theirs covers
  // runSeedScan + the main sweep, not checkpoint-resume reseed). Their case
  // that caught a real bug here: Workday appends its own `-2`/`-3`
  // disambiguator to the requisition tail when a requisition is republished
  // on a second/third site, which this function didn't strip until now.

  // Real-world case from their commit message (measured 2026-08-13): one
  // requisition (agf R11312) served on three sites, Indeed/Glassdoor URLs
  // carrying the `-2`/`-3` disambiguator Workday adds for the extra copies.
  {
    const base = 'https://agf.wd3.myworkdayjobs.com';
    const keys = [
      `${base}/agf_careers/job/Toronto-ON/Executive-Assistant--CIO---CFO_R11312`,
      `${base}/indeed_careers/job/Toronto-ON/Executive-Assistant--CIO---CFO_R11312-3`,
      `${base}/glassdoor_careers/job/Toronto-ON/Executive-Assistant--CIO---CFO_R11312-2`,
    ].map(url => workdayDedupKey({ url }));
    if (new Set(keys).size === 1 && keys[0]) {
      pass('workdayDedupKey() strips the Indeed/Glassdoor `-N` disambiguator and collapses all 3 sites (ronanime-arch, PR #3446)');
    } else {
      fail(`workdayDedupKey() did not collapse the disambiguated sites: ${JSON.stringify(keys)}`);
    }
  }

  // A multi-underscore requisition ID (R26_05710) carrying a disambiguator
  // must keep the ID intact and still have the disambiguator stripped —
  // not truncate to "05710" (first-underscore split) and not leave a
  // dangling "-1" (missing disambiguator strip).
  {
    const k = workdayDedupKey({ url: 'https://agecare.wd10.myworkdayjobs.com/agecare_careers_external/job/Brooks-Alberta-Canada/Scheduler--Casual_R26_05710-1' });
    if (k === 'workday:agecare.wd10.myworkdayjobs.com:r26_05710') {
      pass('workdayDedupKey() keeps a multi-underscore requisition ID intact AND strips its disambiguator (ronanime-arch, PR #3446)');
    } else {
      fail(`workdayDedupKey() mishandled the multi-underscore + disambiguator case: ${k}`);
    }
  }

  // #3446 review (ronanime-arch): the trailing-"-N" strip must fire ONLY when
  // what precedes the hyphen is requisition-ID-shaped on its own (leading
  // digit, 2+ trailing digits, underscores allowed between). Otherwise the
  // hyphen-digits ARE the whole requisition ID and collapsing them merges every
  // distinct posting at that tenant into one key. Fixtures below are
  // ronanime's validated live cache.
  {
    const wd = (tail) =>
      workdayDedupKey({ url: `https://acme.wd5.myworkdayjobs.com/careers/job/City/Some-Role_${tail}` });
    const keyOf = (tail) => `workday:acme.wd5.myworkdayjobs.com:${tail.toLowerCase()}`;

    // Two distinct R-NNNNNNN reqs at one tenant must NOT collapse.
    if (wd('R-2593225') && wd('R-2592964') && wd('R-2593225') !== wd('R-2592964')) {
      pass('workdayDedupKey() keeps two distinct R-NNNNNNN reqs apart (Walmart R-2593225 vs R-2592964)');
    } else {
      fail(`workdayDedupKey() collapsed distinct R-NNNNNNN reqs: ${wd('R-2593225')} vs ${wd('R-2592964')}`);
    }

    // Two distinct JR26-NNNNN reqs must NOT collapse.
    if (wd('JR26-39350') && wd('JR26-42996') && wd('JR26-39350') !== wd('JR26-42996')) {
      pass('workdayDedupKey() keeps two distinct JR26-NNNNN reqs apart (JR26-39350 vs JR26-42996)');
    } else {
      fail(`workdayDedupKey() collapsed distinct JR26-NNNNN reqs: ${wd('JR26-39350')} vs ${wd('JR26-42996')}`);
    }

    // Regression-lock: each of these hyphen tails is the requisition ID itself
    // and must be left intact (no "-N" stripped).
    const mustNotStrip = ['R-058589', 'R-101976', 'R-4253', 'R-103502',
      'R2026-00707', 'R2026-01237', 'R2026-01334', 'R2026-01355'];
    const wronglyStripped = mustNotStrip.filter((t) => wd(t) !== keyOf(t));
    if (wronglyStripped.length === 0) {
      pass('workdayDedupKey() leaves a non-req-shaped hyphen tail intact (Red Hat, XPEL, Lytx, Job Duck, R2026 quad)');
    } else {
      fail(`workdayDedupKey() wrongly altered: ${wronglyStripped.join(', ')}`);
    }

    // The R2026-NNNNN quad must be four distinct keys.
    const quad = new Set(['R2026-00707', 'R2026-01237', 'R2026-01334', 'R2026-01355'].map(wd));
    if (quad.size === 4) {
      pass('workdayDedupKey() keeps the four R2026-NNNNN siblings distinct from each other');
    } else {
      fail(`workdayDedupKey() collapsed the R2026 quad to ${quad.size} key(s)`);
    }

    // Regression-lock the other half: a real disambiguator on a req-shaped base
    // must STILL be stripped so the cross-site copies collapse to one key.
    const mustCollapse = [
      ['R11312', ['R11312-2', 'R11312-3']],
      ['R260022205', ['R260022205-2']],
      ['R26007842', ['R26007842-1']],
      ['R266069', ['R266069-1']],
      ['R53113', ['R53113-2']],
      ['JR1126610', ['JR1126610-1']],
      ['R2000678390', ['R2000678390-1']],
    ];
    const notCollapsed = mustCollapse.filter(([base, variants]) => variants.some((v) => wd(v) !== wd(base)));
    if (notCollapsed.length === 0) {
      pass('workdayDedupKey() still strips a real disambiguator off a req-shaped base (R11312/-2/-3, R260022205-2, R26007842-1, R266069-1, R53113-2, JR1126610-1, R2000678390-1)');
    } else {
      fail(`workdayDedupKey() failed to collapse: ${notCollapsed.map(([b]) => b).join(', ')}`);
    }

    // R26_05710 splits on "_" not "-": the guard allows underscores in the
    // req-ID base, so the multi-underscore ID survives and the "-1" is dropped.
    if (wd('R26_05710-1') === keyOf('R26_05710') && wd('R26_05710') === keyOf('R26_05710')) {
      pass('workdayDedupKey() guard permits underscores in the req-ID base (R26_05710-1 → r26_05710, unchanged)');
    } else {
      fail(`workdayDedupKey() mishandled the underscore base: ${wd('R26_05710-1')} / ${wd('R26_05710')}`);
    }

    // #3882: a hyphenated base carrying Workday's "-N" collapses to the
    // un-suffixed base, as an unhyphenated one already did. Real pairs from
    // public tenants, sampled in #3882 (lambweston, unimelb).
    const hyphenatedPairs = [
      ['REQ-271559', ['REQ-271559-1']],
      ['JR-017459', ['JR-017459-1']],
      ['JR-016640', ['JR-016640-2']],
    ];
    const hyphenatedMissed = hyphenatedPairs.filter(([base, variants]) =>
      wd(base) !== keyOf(base) || variants.some((v) => wd(v) !== keyOf(base)));
    if (hyphenatedMissed.length === 0) {
      pass('workdayDedupKey() strips the disambiguator off a hyphenated base (REQ-271559-1, JR-017459-1, JR-016640-2)');
    } else {
      fail(`workdayDedupKey() did not collapse hyphenated bases: ${hyphenatedMissed.map(([b]) => b).join(', ')}`);
    }

    // The short form the base-shape check actually protects: "R-25" splits to
    // a base of "r", which has no digit, so the tail is the ID and stays.
    if (wd('R-25') === keyOf('R-25') && wd('R-26') === keyOf('R-26')) {
      pass('workdayDedupKey() keeps a short hyphen tail whole (R-25, R-26 — base "r" is not requisition-shaped)');
    } else {
      fail(`workdayDedupKey() stripped a short hyphen tail: ${wd('R-25')} / ${wd('R-26')}`);
    }

    // A tenant numbering its own IDs with a hyphenated, zero-padded counter
    // must not start folding: "-01".."-09" are padded and "-10".."-12" are two
    // digits, while Workday's disambiguator on a hyphenated base is one digit.
    const ownSeries = Array.from({ length: 12 }, (_, i) => `REQ-2026-${String(i + 1).padStart(2, '0')}`);
    const seriesChanged = ownSeries.filter((t) => wd(t) !== keyOf(t));
    if (seriesChanged.length === 0) {
      pass('workdayDedupKey() keeps a padded REQ-2026-01..-12 series as twelve distinct keys');
    } else {
      fail(`workdayDedupKey() folded a padded series: ${seriesChanged.join(', ')}`);
    }

    // #3882 acceptance: every key the fixtures above produced before the
    // hyphenated-base change, pinned literally. Scan history is re-keyed
    // through this function, so a key that moves would re-add a posting the
    // user has already seen.
    const pinned = [
      ['R11312', 'R11312'], ['R11312-2', 'R11312'], ['R11312-3', 'R11312'],
      ['R260022205', 'R260022205'], ['R260022205-2', 'R260022205'],
      ['R26007842', 'R26007842'], ['R26007842-1', 'R26007842'],
      ['R266069', 'R266069'], ['R266069-1', 'R266069'],
      ['R53113', 'R53113'], ['R53113-2', 'R53113'],
      ['JR1126610', 'JR1126610'], ['JR1126610-1', 'JR1126610'],
      ['R2000678390', 'R2000678390'], ['R2000678390-1', 'R2000678390'],
      ['R26_05710', 'R26_05710'], ['R26_05710-1', 'R26_05710'],
      ['R-2593225', 'R-2593225'], ['R-2592964', 'R-2592964'],
      ['JR26-39350', 'JR26-39350'], ['JR26-42996', 'JR26-42996'],
      ['R-058589', 'R-058589'], ['R-101976', 'R-101976'], ['R-4253', 'R-4253'], ['R-103502', 'R-103502'],
      ['R2026-00707', 'R2026-00707'], ['R2026-01237', 'R2026-01237'],
      ['R2026-01334', 'R2026-01334'], ['R2026-01355', 'R2026-01355'],
      ['JR00123', 'JR00123'], ['JR_2024_00123', 'JR_2024_00123'], ['R100', 'R100'],
    ];
    const moved = pinned.filter(([tail, reqId]) => wd(tail) !== keyOf(reqId));
    if (moved.length === 0) {
      pass(`workdayDedupKey() leaves all ${pinned.length} pre-existing fixture keys exactly where they were`);
    } else {
      fail(`workdayDedupKey() moved existing keys: ${moved.map(([t]) => `${t} → ${wd(t)}`).join(', ')}`);
    }
  }

  // Two different tenants reusing the same bare requisition number must not
  // collapse — direct coverage of ronanime-arch's tenant-scoping case
  // (already covered above by the JR00123 tenant/instance fixtures; kept as
  // its own assertion since it's the literal case from their PR).
  {
    const a = workdayDedupKey({ url: 'https://one.wd3.myworkdayjobs.com/careers/job/Toronto/Analyst_R100' });
    const b = workdayDedupKey({ url: 'https://two.wd3.myworkdayjobs.com/careers/job/Toronto/Analyst_R100' });
    if (a && b && a !== b) {
      pass('workdayDedupKey() does not collapse two tenants reusing the same requisition number (ronanime-arch, PR #3446)');
    } else {
      fail(`workdayDedupKey() incorrectly collapsed two tenants: ${JSON.stringify({ a, b })}`);
    }
  }

  // No requisition-looking tail in the path — falls back rather than risk
  // collapsing two different openings that happen to share a bare title.
  if (workdayDedupKey({ url: 'https://acme.wd3.myworkdayjobs.com/careers/job/Toronto/Warehouse-Supervisor' }) === null) {
    pass('workdayDedupKey() returns null for a bare title with no requisition ID (ronanime-arch, PR #3446)');
  } else {
    fail('workdayDedupKey() should return null for a bare-title path with no requisition ID');
  }

  // Non-Workday URLs are rejected by an explicit hostname check now (fixed
  // per CodeRabbit against this function): previously these returned null
  // only by coincidence, because their last path segment had no underscore.
  // The Lever/Greenhouse cases below have an underscore in that segment
  // specifically to prove the hostname check itself is doing the work, not
  // the coincidence.
  {
    const bad = [
      workdayDedupKey({ url: 'https://jobs.lever.co/achievers/abc-123' }),
      workdayDedupKey({ url: 'not a url' }),
      workdayDedupKey({}),
    ];
    if (bad.every(k => k === null)) {
      pass('workdayDedupKey() returns null for non-Workday and malformed input (ronanime-arch, PR #3446)');
    } else {
      fail(`workdayDedupKey() expected all null for non-Workday/malformed input, got: ${JSON.stringify(bad)}`);
    }
  }

  {
    const spoofed = [
      workdayDedupKey({ url: 'https://jobs.lever.co/acme/Role_R100' }),           // underscore in last segment, non-Workday host
      workdayDedupKey({ url: 'https://boards.greenhouse.io/acme/jobs/Some_Role_12345' }),
      workdayDedupKey({ url: 'https://evilmyworkdayjobs.com/job/Remote/Staff_JR1' }), // suffix without the leading dot
    ];
    if (spoofed.every(k => k === null)) {
      pass('workdayDedupKey() rejects a non-Workday host even when the last path segment contains an underscore');
    } else {
      fail(`workdayDedupKey() should reject non-Workday hosts regardless of path shape: ${JSON.stringify(spoofed)}`);
    }
  }

  // Shared mock ctx shape for workday.fetch() calls below — only fetchJson varies per test.
  // sleep is a no-op so retry-backoff delays don't slow the test suite down.
  const mkWorkdayCtx = (fetchJson, extra = {}) => ({
    transport: 'http',
    fetchText: async () => { throw new Error('fetchText should not be called'); },
    fetchJson,
    sleep: async () => {},
    ...extra,
  });

  if (workday.id === 'workday') pass('workday.id is "workday"');
  else fail(`workday.id is ${JSON.stringify(workday.id)}`);

  // detect() — valid Workday URLs
  const hitUs = workday.detect({ name: 'Acme', careers_url: 'https://acme.wd12.myworkdayjobs.com/en-US/acme-jobs' });
  if (hitUs && hitUs.url === 'https://acme.wd12.myworkdayjobs.com/wday/cxs/acme/acme-jobs/jobs') {
    pass('workday.detect() resolves wd12 URL to CXS API endpoint');
  } else {
    fail(`workday.detect(wd12) returned ${JSON.stringify(hitUs)}`);
  }

  const hitNoLocale = workday.detect({ name: 'Test', careers_url: 'https://test.wd5.myworkdayjobs.com/TestBoard' });
  if (hitNoLocale && hitNoLocale.url === 'https://test.wd5.myworkdayjobs.com/wday/cxs/test/TestBoard/jobs') {
    pass('workday.detect() works without locale segment in path');
  } else {
    fail(`workday.detect(no-locale) returned ${JSON.stringify(hitNoLocale)}`);
  }

  // myworkdaysite.com — same product, tenant in the path (/recruiting/{tenant}/{site}).
  const hitSite = workday.detect({ name: 'Guidewire', careers_url: 'https://wd5.myworkdaysite.com/recruiting/guidewire/external' });
  if (hitSite && hitSite.url === 'https://wd5.myworkdaysite.com/wday/cxs/guidewire/external/jobs') {
    pass('workday.detect() resolves a myworkdaysite.com board to its CXS endpoint');
  } else {
    fail(`workday.detect(myworkdaysite) returned ${JSON.stringify(hitSite)}`);
  }

  // One myworkdaysite host serves many tenants, so the dedup key carries the
  // path tenant: two tenants sharing a requisition ID stay apart, while one
  // tenant's cross-site reposts still collapse.
  {
    const posting = { jobPostings: [{ title: 'SRE', externalPath: '/job/Remote/SRE_R100' }] };
    const keyFor = (careers_url) => workday.dedupKey(parseWorkdayResponse(posting, { name: 'X', careers_url })[0]);
    const [acme, other, acmeOtherSite] = ['acme/careers', 'other/careers', 'acme/indeed']
      .map((path) => keyFor(`https://wd1.myworkdaysite.com/recruiting/${path}`));
    if (acme === 'workday:wd1.myworkdaysite.com/recruiting/acme:r100'
        && other === 'workday:wd1.myworkdaysite.com/recruiting/other:r100' && acmeOtherSite === acme) {
      pass('workdayDedupKey() scopes myworkdaysite.com by path tenant: two tenants on one host stay apart, one tenant\'s sites collapse');
    } else {
      fail(`workdayDedupKey() myworkdaysite tenant scope: ${JSON.stringify({ acme, other, acmeOtherSite })}`);
    }
  }

  // detect() — null cases
  if (workday.detect({ name: 'X', careers_url: 'https://example.com/careers' }) === null) {
    pass('workday.detect() returns null for non-Workday URL');
  } else {
    fail('workday.detect() should return null for non-Workday URL');
  }

  // entry.api precedence: a branded careers_url is kept while the Workday tenant
  // is pinned via api: (mirrors greenhouse/ashby).
  const hitApiWd = workday.detect({
    name: 'PTC',
    careers_url: 'https://www.ptc.com/en/careers',
    api: 'https://ptc.wd1.myworkdayjobs.com/PTC',
  });
  if (hitApiWd && hitApiWd.url === 'https://ptc.wd1.myworkdayjobs.com/wday/cxs/ptc/PTC/jobs') {
    pass('workday.detect() honors api: over a branded careers_url');
  } else {
    fail(`workday.detect(api-pinned) returned ${JSON.stringify(hitApiWd)}`);
  }

  // A non-Workday api: must not shadow a valid Workday careers_url — resolution
  // falls through to the next candidate instead of returning null.
  const hitFallthrough = workday.detect({
    name: 'Acme',
    api: 'https://acme.com/careers',
    careers_url: 'https://acme.wd12.myworkdayjobs.com/en-US/acme-jobs',
  });
  if (hitFallthrough && hitFallthrough.url === 'https://acme.wd12.myworkdayjobs.com/wday/cxs/acme/acme-jobs/jobs') {
    pass('workday.detect() falls through a non-Workday api: to a valid careers_url');
  } else {
    fail(`workday.detect(fallthrough) returned ${JSON.stringify(hitFallthrough)}`);
  }

  // A CXS-form api: is the *resolved* endpoint, not a careers page. It matches
  // the careers-page host shape too, so parsing it as one captured the literal
  // `wday` as the site and produced a nonexistent endpoint — a live board
  // reporting zero jobs and then reading as unreachable (#3498). The invariant:
  // a correct api: resolves to exactly what careers_url alone resolves to.
  const cxsCareers = 'https://crowdstrike.wd5.myworkdayjobs.com/crowdstrikecareers';
  const cxsApi = 'https://crowdstrike.wd5.myworkdayjobs.com/wday/cxs/crowdstrike/crowdstrikecareers/jobs';
  const withoutApi = workday.detect({ name: 'CrowdStrike', careers_url: cxsCareers });
  const withApi = workday.detect({ name: 'CrowdStrike', careers_url: cxsCareers, api: cxsApi });
  if (withApi && withoutApi && withApi.url === withoutApi.url && withApi.url === cxsApi) {
    pass('workday.detect() resolves a CXS-form api: to the same endpoint as careers_url alone');
  } else {
    fail(`workday.detect(cxs api) returned ${JSON.stringify(withApi)}, careers_url alone ${JSON.stringify(withoutApi)}`);
  }

  // Same shape given as careers_url (no api: at all) — the misparse was in the
  // shared pattern, not in the api: slot.
  const cxsAsCareers = workday.detect({ name: 'CrowdStrike', careers_url: cxsApi });
  if (cxsAsCareers && cxsAsCareers.url === cxsApi) {
    pass('workday.detect() accepts a CXS-form careers_url');
  } else {
    fail(`workday.detect(cxs careers_url) returned ${JSON.stringify(cxsAsCareers)}`);
  }

  // The trailing /jobs is optional — a CXS base URL names the same board.
  const cxsNoJobs = workday.detect({ name: 'CrowdStrike', api: 'https://crowdstrike.wd5.myworkdayjobs.com/wday/cxs/crowdstrike/crowdstrikecareers' });
  if (cxsNoJobs && cxsNoJobs.url === cxsApi) {
    pass('workday.detect() accepts a CXS api: without the trailing /jobs');
  } else {
    fail(`workday.detect(cxs no-/jobs) returned ${JSON.stringify(cxsNoJobs)}`);
  }

  // jobBase is derived from the CXS site too, so posting URLs stay on the
  // site path (an externalPath hung off the host root 404s).
  const cxsJobs = parseWorkdayResponse(
    { jobPostings: [{ title: 'SRE', externalPath: '/job/Austin/SRE_R1', locationsText: 'Austin, TX' }] },
    { name: 'CrowdStrike', careers_url: cxsCareers, api: cxsApi },
  );
  if (cxsJobs.length === 1 && cxsJobs[0].url === 'https://crowdstrike.wd5.myworkdayjobs.com/crowdstrikecareers/job/Austin/SRE_R1') {
    pass('parseWorkdayResponse builds site-relative posting URLs from a CXS-form api:');
  } else {
    fail(`parseWorkdayResponse(cxs api) row 0 = ${JSON.stringify(cxsJobs[0])}`);
  }

  // Path-spoofed URL: myworkdayjobs.com in path, not hostname
  if (workday.detect({ name: 'Spoof', careers_url: 'https://evil.example/test.wd5.myworkdayjobs.com/en-US/board' }) === null) {
    pass('workday.detect() rejects path-spoofed URL');
  } else {
    fail('workday.detect() must NOT detect path-spoofed URLs');
  }

  // Non-string careers_url
  if (workday.detect({ name: 'X', careers_url: null }) === null && workday.detect({ name: 'X' }) === null) {
    pass('workday.detect() returns null for null / missing careers_url');
  } else {
    fail('workday.detect() should return null for non-string careers_url');
  }

  // parseWorkdayResponse — normalization
  const sampleJson = {
    jobPostings: [
      { title: 'Senior QA Engineer', externalPath: '/job/board/Senior-QA-Engineer_JR001', locationsText: 'Berlin, Germany', postedOn: 'Posted 2 Days Ago' },
      { title: 'Lead Developer', externalPath: '/job/board/Lead-Developer_JR002', locationsText: 'Remote' },
      { title: '', externalPath: '/job/board/No-Title_JR003' },          // no title — skip
      { title: 'No Path Role', externalPath: '' },                        // no externalPath — skip
      { title: 'Also No Path' },                                          // undefined externalPath — skip
    ],
  };
  const entry = { name: 'Acme', careers_url: 'https://acme.wd12.myworkdayjobs.com/en-US/acme-jobs' };
  const parsed = parseWorkdayResponse(sampleJson, entry);

  if (parsed.length === 2) pass('parseWorkdayResponse extracts 2 valid jobs (skips missing title/path)');
  else fail(`parseWorkdayResponse returned ${parsed.length} jobs, expected 2`);

  if (parsed[0].title === 'Senior QA Engineer' && parsed[0].location === 'Berlin, Germany') {
    pass('parseWorkdayResponse maps title and location');
  } else {
    fail(`row 0 = ${JSON.stringify(parsed[0])}`);
  }

  if (parsed[0].url.includes('acme-jobs') && parsed[0].url.includes('/job/board/Senior-QA-Engineer_JR001')) {
    pass('parseWorkdayResponse builds URL from jobBase + externalPath');
  } else {
    fail(`row 0 url = ${JSON.stringify(parsed[0].url)}`);
  }

  if (parsed[0].company === 'Acme') pass('parseWorkdayResponse sets company from entry.name');
  else fail(`parseWorkdayResponse company = ${JSON.stringify(parsed[0].company)}`);

  // parseWorkdayResponse — location fallback from URL path
  const noLocEntry = { name: 'Globex', careers_url: 'https://globex.wd103.myworkdayjobs.com/globexcareers' };
  const noLocJson = {
    jobPostings: [
      { title: 'Quality Engineer', externalPath: '/job/Mumbai/Quality-Engineer_ATCI-123' },           // no locationsText
      { title: 'Test Lead', externalPath: '/job/Remote-Poland/Test-Lead_ATCI-456', locationsText: '' }, // empty locationsText
      { title: 'QA Analyst', externalPath: '/job/Remote-Hungary/QA-Analyst_ATCI-789', locationsText: 'Remote, Hungary' }, // has locationsText — use it
    ],
  };
  const noLocParsed = parseWorkdayResponse(noLocJson, noLocEntry);
  if (noLocParsed[0]?.location === 'Mumbai') pass('parseWorkdayResponse falls back to URL path location when locationsText absent');
  else fail(`parseWorkdayResponse path fallback: expected "Mumbai", got ${JSON.stringify(noLocParsed[0]?.location)}`);
  if (noLocParsed[1]?.location === 'Remote Poland') pass('parseWorkdayResponse falls back to URL path location when locationsText empty');
  else fail(`parseWorkdayResponse path fallback empty: expected "Remote Poland", got ${JSON.stringify(noLocParsed[1]?.location)}`);
  if (noLocParsed[2]?.location === 'Remote, Hungary') pass('parseWorkdayResponse prefers locationsText over URL path when present');
  else fail(`parseWorkdayResponse locationsText priority: expected "Remote, Hungary", got ${JSON.stringify(noLocParsed[2]?.location)}`);

  // "<City> Area" (Workday's wording for a town's catchment) names the town; the suffix is dropped
  // from the URL-path fallback ("Santiago-De-Quertaro_Area") and from locationsText ("Getafe Area"),
  // but a region that merely ends in "Area" ("San Francisco Bay Area") is left alone.
  const areaJson = {
    jobPostings: [
      { title: 'A', externalPath: '/job/Santiago-De-Quertaro_Area/A_JR1' },
      { title: 'B', externalPath: '/job/Kuala-Lumpur-Area/B_JR2', locationsText: 'Kuala Lumpur Area' },
      { title: 'C', externalPath: '/job/Getafe-Area/C_JR3', locationsText: 'Getafe Area' },
      { title: 'D', externalPath: '/job/San-Francisco-Bay-Area/D_JR4', locationsText: 'San Francisco Bay Area' },
      { title: 'E', externalPath: '/job/Greater-Boston-Area/E_JR5' },
    ],
  };
  const areaParsed = parseWorkdayResponse(areaJson, noLocEntry).map((j) => j.location);
  const areaWant = ['Santiago De Quertaro', 'Kuala Lumpur', 'Getafe', 'San Francisco Bay Area', 'Greater Boston Area'];
  if (JSON.stringify(areaParsed) === JSON.stringify(areaWant)) pass('parseWorkdayResponse reads "<City> Area" as the named place and keeps regions');
  else fail(`parseWorkdayResponse area suffix: expected ${JSON.stringify(areaWant)}, got ${JSON.stringify(areaParsed)}`);

  // Filters read job.location — the same field the suffix drop writes; there is no separate
  // display field to keep the raw wording in. Matching is substring-based, so a plain city
  // allow/block entry decides a "<City> Area" posting the same before and after the drop:
  // "Getafe" matched "Getafe Area" as a substring, and still matches "Getafe".
  {
    const { buildLocationFilter } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
    const getafe = parseWorkdayResponse(areaJson, noLocEntry)[2];
    const passes = (cfg) => buildLocationFilter(cfg)(getafe.location, getafe.url, getafe.title, getafe);
    if (passes({ allow: ['Getafe'] }) && !passes({ block: ['Getafe'] }) && passes({ block: ['Madrid'] })) pass('location_filter city entries decide a "<City> Area" posting the same after the Area-suffix drop');
    else fail(`location_filter on a "<City> Area" posting: allow Getafe / block Getafe / block Madrid -> ${passes({ allow: ['Getafe'] })}/${passes({ block: ['Getafe'] })}/${passes({ block: ['Madrid'] })}`);
  }

  // Underscore slugs name a region the same way as hyphenated ones, a hostile separator run is
  // scanned in linear time, and a non-string locationsText skips to the path instead of throwing.
  const weirdParsed = parseWorkdayResponse({
    jobPostings: [
      { title: 'F', externalPath: '/job/Greater_Boston_Area/F_JR6' },
      { title: 'G', externalPath: '/job/Getafe-Area/G_JR7', locationsText: { toString: null } },
      { title: 'H', externalPath: '/job/Getafe-Area/H_JR8', locationsText: 42 },
    ],
  }, noLocEntry).map((j) => j.location);
  if (JSON.stringify(weirdParsed) === JSON.stringify(['Greater Boston Area', 'Getafe', 'Getafe'])) pass('parseWorkdayResponse keeps an underscore region and falls back to the path on a non-string locationsText');
  else fail(`parseWorkdayResponse weird locations: got ${JSON.stringify(weirdParsed)}`);
  const sepT0 = Date.now();
  const sepRun = `City${' '.repeat(40000)}X`;
  const sepOut = workdayModule.stripAreaSuffix(sepRun) === sepRun && workdayModule.stripAreaSuffix(`City${' '.repeat(40000)}Area`) === 'City';
  if (sepOut && Date.now() - sepT0 < 500) pass('stripAreaSuffix is linear on a long separator run');
  else fail(`stripAreaSuffix separator run: ok=${sepOut} took ${Date.now() - sepT0}ms`);

  // parseWorkdayResponse — malformed percent-encoding in the URL path segment
  // must not throw (decodeURIComponent) and must not abort processing of
  // other job records in the same response.
  const malformedPathJson = {
    jobPostings: [
      { title: 'Broken Encoding', externalPath: '/job/%E0%A4%A/Broken-Encoding_JR1' },
      { title: 'Fine Job', externalPath: '/job/Berlin/Fine-Job_JR2' },
    ],
  };
  try {
    const malformedParsed = parseWorkdayResponse(malformedPathJson, entry);
    if (malformedParsed.length === 2 && malformedParsed[1].location === 'Berlin') {
      pass('parseWorkdayResponse tolerates malformed percent-encoding without dropping other records');
    } else {
      fail(`parseWorkdayResponse malformed encoding result = ${JSON.stringify(malformedParsed)}`);
    }
  } catch (e4) {
    fail(`parseWorkdayResponse should not throw on malformed percent-encoding: ${e4.message}`);
  }

  // parseWorkdayResponse — empty / malformed input
  if (parseWorkdayResponse({}, entry).length === 0) pass('parseWorkdayResponse({}) → empty result');
  else fail('parseWorkdayResponse({}) should be empty');

  if (parseWorkdayResponse({ jobPostings: null }, entry).length === 0) {
    pass('parseWorkdayResponse handles null jobPostings');
  } else {
    fail('parseWorkdayResponse null jobPostings should be empty');
  }

  // fetch() with mock ctx — uses total field to bound sequential pagination
  let postRequests = 0;
  const capturedRedirects = [];
  const fetchedJobs = await workday.fetch(entry, mkWorkdayCtx(async (_url, opts) => {
    postRequests++;
    capturedRedirects.push(opts?.redirect);
    const body = JSON.parse(opts.body);
    if (body.offset === 0) {
      return { total: 30, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Job P1-${i}`, externalPath: `/job/board/p1-${i}` })) };
    }
    return { total: 30, jobPostings: Array.from({ length: 10 }, (_, i) => ({ title: `Job P2-${i}`, externalPath: `/job/board/p2-${i}` })) };
  }));
  if (postRequests === 2 && fetchedJobs.length === 30) {
    pass('workday.fetch() uses total field to fetch exact pages sequentially (20+10=30)');
  } else {
    fail(`fetch pagination: requests=${postRequests}, total=${fetchedJobs.length} (expected 2 requests / 30 jobs)`);
  }

  if (capturedRedirects.length === 2 && capturedRedirects.every(r => r === 'error')) {
    pass('workday.fetch() passes redirect:"error" on every page (SSRF guard)');
  } else {
    fail(`workday.fetch() redirect opts across pages = ${JSON.stringify(capturedRedirects)}`);
  }

  // parseWorkdayResponse — null/undefined entries in jobPostings must be
  // skipped, not crash
  const sparseWorkday = { jobPostings: [null, undefined, { title: 'Real Job', externalPath: '/job/board/real-job' }] };
  try {
    const parsedSparseWorkday = parseWorkdayResponse(sparseWorkday, entry);
    if (parsedSparseWorkday.length === 1 && parsedSparseWorkday[0].title === 'Real Job') {
      pass('parseWorkdayResponse skips null/undefined entries without crashing');
    } else {
      fail(`parseWorkdayResponse sparse result = ${JSON.stringify(parsedSparseWorkday)}`);
    }
  } catch (e2) {
    fail(`parseWorkdayResponse should not throw on null/undefined entries: ${e2.message}`);
  }

  // fetch() pagination cap — an inflated `total` must not trigger unbounded
  // requests (DEFAULT_MAX_PAGES = 100 in providers/workday.mjs), and hitting
  // the cap must be visible (console.error), not silent — real tenants
  // (Dollar Tree, total=23,609; CVS Health, total=16,974) already exceed the
  // 100-page/2000-job default.
  let hugeWorkdayRequests = 0;
  const { result: fetchedHugeWorkday, errors: capturedWarnings } = await captureConsoleErrors(() =>
    workday.fetch(entry, mkWorkdayCtx(async () => {
      hugeWorkdayRequests++;
      return { total: 1_000_000, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Job ${i}`, externalPath: `/job/board/${i}` })) };
    })));
  if (hugeWorkdayRequests === 100 && fetchedHugeWorkday.length === 2000) {
    pass('workday.fetch() caps pagination at DEFAULT_MAX_PAGES despite an inflated total');
  } else {
    fail(`workday fetch pagination cap: requests=${hugeWorkdayRequests}, total=${fetchedHugeWorkday.length} (expected 100/2000)`);
  }
  if (capturedWarnings.some(w => /truncated at max_pages=\d+/.test(w))) {
    pass('workday.fetch() warns (console.error) when the cap truncates real results');
  } else {
    fail(`workday fetch cap: expected a truncation warning, got ${JSON.stringify(capturedWarnings)}`);
  }
  if (fetchedHugeWorkday.truncated?.reason === 'page-cap' && fetchedHugeWorkday.truncated?.fetched === 2000
    && fetchedHugeWorkday.truncated?.total === 1_000_000 && fetchedHugeWorkday.workdayTruncated === undefined) {
    pass('workday.fetch() marks a page-capped board with jobs.truncated, leaving workdayTruncated (retry hint) unset');
  } else {
    fail(`workday cap flag: truncated=${JSON.stringify(fetchedHugeWorkday.truncated)} workdayTruncated=${fetchedHugeWorkday.workdayTruncated}`);
  }
  {
    const page = () => ({ total: 1_000_000, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Job ${i}`, externalPath: `/job/board/${i}` })) });
    const { result: probed, errors: probeWarnings } = await captureConsoleErrors(() =>
      workday.fetch({ ...entry, max_pages: 1 }, { ...mkWorkdayCtx(async () => page()), maxPages: 1 }));
    !probed.truncated && !probeWarnings.some((w) => /truncated at/.test(w))
      ? pass('workday.fetch() neither flags nor warns on a probe when entry and probe caps are both 1')
      : fail(`workday probe with max_pages 1: truncated=${JSON.stringify(probed.truncated)} warnings=${JSON.stringify(probeWarnings)}`);
    // No total and a short first page under max_pages: 1 is the natural end.
    const { result: short, errors: shortWarnings } = await captureConsoleErrors(() =>
      workday.fetch({ ...entry, max_pages: 1 }, mkWorkdayCtx(async () => ({ jobPostings: Array.from({ length: 5 }, (_, i) => ({ title: `Job ${i}`, externalPath: `/job/board/${i}` })) }))));
    short.length === 5 && !short.truncated && !shortWarnings.some((w) => /truncated at/.test(w))
      ? pass('workday.fetch() treats a short last page as complete even at max_pages (no flag, no warning)')
      : fail(`workday short page at cap: ${short.length} jobs, truncated=${JSON.stringify(short.truncated)} warnings=${JSON.stringify(shortWarnings)}`);
    const { result: exact } = await captureConsoleErrors(() =>
      workday.fetch({ ...entry, max_pages: 2 }, mkWorkdayCtx(async () => ({ ...page(), total: 40 }))));
    // total === max_pages x 20 is what Workday's server clamp reports, so a
    // full walk to it cannot be told from a clamped one: it stays marked.
    exact.length === 40 && exact.truncated?.reason === 'page-cap' && exact.truncated?.total === 40
      ? pass('workday.fetch() keeps a board whose total equals max_pages x 20 marked (indistinguishable from a server clamp)')
      : fail(`workday exact-cap board: ${exact.length} jobs, truncated=${JSON.stringify(exact.truncated)}`);
  }

  // Which cap warning fires is keyed on ENTRY PROVENANCE, not on the date
  // bound (#2495). "raise max_pages on this entry for more" is only actionable
  // when the caller has a real portals.yml tracked_companies entry to edit;
  // scan-ats-full.mjs synthesizes its entries from an external dataset and has
  // nothing to point at, so it gets the terser line.
  //
  // `sinceMs === null` used to stand in for that distinction because
  // scan-ats-full.mjs was the only caller setting it. Since #2418 `scan.mjs
  // --since` sets ctx.sinceMs too, so the proxy silently mislabels a tracked
  // entry as synthesized. These three cases pin the two messages to provenance
  // so the next caller to start setting sinceMs cannot re-couple them.
  const capEntry = { name: 'CappedCo', careers_url: 'https://cappedco.wd5.myworkdayjobs.com/careers', max_pages: 3 };
  // total=200 → 10 pages available, capped at 3. Every posting is "Posted
  // Today" so the --since early-stop never pre-empts the cap.
  const capPage = () => ({
    total: 200,
    jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Job ${i}`, externalPath: `/job/board/${i}`, postedOn: 'Posted Today' })),
  });
  const runCapCase = async (ctxExtra) => {
    const { errors } = await captureConsoleErrors(() =>
      workday.fetch(capEntry, mkWorkdayCtx(async () => capPage(), ctxExtra)));
    return errors.map(String);
  };
  const ADVICE = /raise max_pages on this entry for more/;
  const sevenDaysAgo = Date.now() - 7 * 86_400_000;

  // scan.mjs without --since — the case that always worked.
  const capFullRun = await runCapCase({});
  if (capFullRun.some(w => ADVICE.test(w))) {
    pass('workday.fetch() cap warning: a full scan.mjs run gets the "raise max_pages" advice');
  } else {
    fail(`workday cap warning (full run): expected the raise-max_pages advice, got ${JSON.stringify(capFullRun)}`);
  }

  // scan.mjs --since — same tracked entry, same cap; only the date bound differs.
  const capSinceRun = await runCapCase({ sinceMs: sevenDaysAgo, includeUndated: true });
  if (capSinceRun.some(w => ADVICE.test(w))) {
    pass('workday.fetch() cap warning: a scan.mjs --since run keeps the "raise max_pages" advice');
  } else {
    fail(`workday cap warning (--since run): expected the raise-max_pages advice, got ${JSON.stringify(capSinceRun)}`);
  }

  // scan-ats-full.mjs — synthesized entries, nothing for the user to edit.
  const capReverseScan = await runCapCase({ sinceMs: sevenDaysAgo, syntheticEntries: true });
  if (capReverseScan.some(w => /truncated at 3 pages/.test(w)) && !capReverseScan.some(w => ADVICE.test(w))) {
    pass('workday.fetch() cap warning: a reverse scan (synthesized entries) stays terse, no advice');
  } else {
    fail(`workday cap warning (reverse scan): expected the terse line without advice, got ${JSON.stringify(capReverseScan)}`);
  }

  // The "total may be Workday-capped" tag rides on the terse line and is about
  // the tenant's total, not about provenance — it must survive the rekey.
  const suspectEntry = { name: 'SuspectCo', careers_url: 'https://suspectco.wd5.myworkdayjobs.com/careers', max_pages: 3 };
  const { errors: suspectWarnings } = await captureConsoleErrors(() =>
    workday.fetch(suspectEntry, mkWorkdayCtx(async () => ({
      total: 60, // exactly max_pages * PAGE_SIZE → the suspicious shape
      jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Job ${i}`, externalPath: `/job/board/${i}`, postedOn: 'Posted Today' })),
    }), { sinceMs: sevenDaysAgo, syntheticEntries: true })));
  if (suspectWarnings.some(w => /total may be Workday-capped, not real/.test(String(w)))) {
    pass('workday.fetch() cap warning: the Workday-capped-total tag survives on the reverse-scan line');
  } else {
    fail(`workday cap warning (suspect total): expected the capped-total tag, got ${JSON.stringify(suspectWarnings)}`);
  }

  // fetch() pagination cap — entry.max_pages raises the cap for a genuinely
  // large tenant (e.g. Deutsche Bank-scale postings)
  let overriddenWorkdayRequests = 0;
  const bigWorkdayEntry = { name: 'BigCo', careers_url: 'https://bigco.wd5.myworkdayjobs.com/careers', max_pages: 80 };
  const fetchedOverriddenWorkday = await workday.fetch(bigWorkdayEntry, mkWorkdayCtx(async () => {
    overriddenWorkdayRequests++;
    return { total: 1_000_000, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Job ${i}`, externalPath: `/job/board/${i}` })) };
  }));
  if (overriddenWorkdayRequests === 80 && fetchedOverriddenWorkday.length === 1600) {
    pass('workday.fetch() honors entry.max_pages to raise the cap above the default');
  } else {
    fail(`workday fetch max_pages override: requests=${overriddenWorkdayRequests}, total=${fetchedOverriddenWorkday.length} (expected 80/1600)`);
  }

  // entry.max_pages is itself capped (MAX_PAGES_CAP = 1500) — an absurd
  // override can't turn this into an unbounded scan either.
  let absurdWorkdayRequests = 0;
  const absurdWorkdayEntry = { name: 'AbsurdCo', careers_url: 'https://absurdco.wd5.myworkdayjobs.com/careers', max_pages: 100_000 };
  const fetchedAbsurdWorkday = await workday.fetch(absurdWorkdayEntry, mkWorkdayCtx(async () => {
    absurdWorkdayRequests++;
    return { total: 10_000_000, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Job ${i}`, externalPath: `/job/board/${i}` })) };
  }));
  if (absurdWorkdayRequests === 1500 && fetchedAbsurdWorkday.length === 30_000) {
    pass('workday.fetch() caps an absurd entry.max_pages at MAX_PAGES_CAP');
  } else {
    fail(`workday fetch max_pages hard cap: requests=${absurdWorkdayRequests}, total=${fetchedAbsurdWorkday.length} (expected 1500/30000)`);
  }

  // Invalid max_pages values (negative, zero, non-numeric) fall back to
  // DEFAULT_MAX_PAGES, same as omitting max_pages entirely.
  for (const invalidMaxPages of [-5, 0, 'abc', NaN, null]) {
    let invalidRequests = 0;
    const invalidEntry = { name: 'InvalidCo', careers_url: 'https://invalidco.wd5.myworkdayjobs.com/careers', max_pages: invalidMaxPages };
    const fetchedInvalid = await workday.fetch(invalidEntry, mkWorkdayCtx(async () => {
      invalidRequests++;
      return { total: 1_000_000, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Job ${i}`, externalPath: `/job/board/${i}` })) };
    }));
    // Number.isNaN(NaN) is true but JSON.stringify(NaN) === 'null', which would
    // be indistinguishable from the literal `null` case in the log below.
    const label = Number.isNaN(invalidMaxPages) ? 'NaN' : JSON.stringify(invalidMaxPages);
    if (invalidRequests === 100 && fetchedInvalid.length === 2000) {
      pass(`workday.fetch() falls back to DEFAULT_MAX_PAGES for invalid max_pages=${label}`);
    } else {
      fail(`workday fetch invalid max_pages=${label}: requests=${invalidRequests}, total=${fetchedInvalid.length} (expected 100/2000)`);
    }
  }

  // fetch() pagination — a failure that persists across every retry attempt
  // on a later page returns the jobs gathered so far instead of discarding
  // everything (sequential, not Promise.all), retries MAX_RETRIES+1=4 times
  // on that page before giving up, and the failure itself is visible
  // (console.error), not silent. The truncation ("raise max_pages") warning
  // must NOT also fire — that knob does nothing for a rate-limited tenant.
  let flakyWorkdayRequests = 0;
  const { result: flakyWorkdayJobs, errors: flakyWarnings } = await captureConsoleErrors(() =>
    workday.fetch(entry, mkWorkdayCtx(async (_url, opts) => {
      flakyWorkdayRequests++;
      const body = JSON.parse(opts.body);
      const page = body.offset / 20; // PAGE_SIZE in providers/workday.mjs
      if (page === 2) { const err = new Error('HTTP 503'); err.status = 503; throw err; }
      return { total: 80, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Job p${page}-${i}`, externalPath: `/job/board/p${page}-${i}` })) };
    })));
  if (flakyWorkdayRequests === 6 && flakyWorkdayJobs.length === 40) {
    pass('workday.fetch() retries a failing page 4x then returns partial results');
  } else {
    fail(`workday fetch partial failure: requests=${flakyWorkdayRequests}, total=${flakyWorkdayJobs.length} (expected 6/40)`);
  }
  if (flakyWarnings.some(w => /truncated at \d+ of \d+ pages after 4 attempts/.test(w))) {
    pass('workday.fetch() warns (console.error) when a page fetch fails after exhausting retries, with the attempt count');
  } else {
    fail(`workday fetch page failure: expected a fetch-failed warning, got ${JSON.stringify(flakyWarnings)}`);
  }
  // The failure message must show scale — which page out of how many were
  // planned, and how many jobs came back out of the tenant's real total —
  // not just "page 3, 40 jobs" with no sense of how much was actually lost.
  // Same "truncated at ... (N of M jobs)" shape as the cap-hit warning below,
  // so the two read consistently.
  if (flakyWarnings.some(w => /truncated at 3 of 4 pages after 4 attempts \(40 of 80 jobs\): HTTP 503/.test(w))) {
    pass('workday.fetch() fetch-failure warning reports scale (page X of Y, N of total jobs)');
  } else {
    fail(`workday fetch-failure warning missing scale context: ${JSON.stringify(flakyWarnings)}`);
  }
  if (!flakyWarnings.some(w => /raise max_pages/.test(w))) {
    pass('workday.fetch() does NOT fire the "raise max_pages" warning on a fetch-error stop');
  } else {
    fail(`workday fetch-error stop should not also warn about max_pages: ${JSON.stringify(flakyWarnings)}`);
  }

  // fetch-error truncation must TAG the returned array so scan-ats-full.mjs
  // can queue the tenant for a calm sequential retry (the workdayNoDateSkip
  // pattern — no per-tenant logging beyond the existing truncation warning).
  {
    const entry = { name: 'TagCo', careers_url: 'https://tagco.wd1.myworkdayjobs.com/jobs' };
    const page0 = {
      total: 60,
      jobPostings: Array.from({ length: 20 }, (_, i) => ({
        title: `Role ${i}`, externalPath: `/job/City/role-${i}`, postedOn: 'Posted Today',
      })),
    };
    let calls = 0;
    const ctx = mkWorkdayCtx(async () => {
      calls++;
      if (calls === 1) return page0;
      throw new Error('fetch failed'); // every page-2 attempt dies
    });
    const { result: jobs } = await captureConsoleErrors(() => workday.fetch(entry, ctx));
    if (jobs.workdayTruncated === TRANSIENT && jobs.length === 20) {
      pass(`fetch-error truncation tags jobs.workdayTruncated='${TRANSIENT}'`);
    } else {
      fail(`expected workdayTruncated='${TRANSIENT}' tag on 20 partial jobs, got tag=${jobs.workdayTruncated} len=${jobs.length}`);
    }
  }

  // A clean complete fetch must NOT carry the tag.
  {
    const entry = { name: 'CleanCo', careers_url: 'https://cleanco.wd1.myworkdayjobs.com/jobs' };
    const ctx = mkWorkdayCtx(async () => ({
      total: 2,
      jobPostings: [
        { title: 'A', externalPath: '/job/X/a', postedOn: 'Posted Today' },
        { title: 'B', externalPath: '/job/X/b', postedOn: 'Posted Today' },
      ],
    }));
    const jobs = await workday.fetch(entry, ctx);
    if (jobs.workdayTruncated === undefined) pass('complete fetch carries no workdayTruncated tag');
    else fail('workdayTruncated set on a complete fetch');
  }

  // fetch() retry — a 429 that succeeds on a later attempt is transparent to
  // the caller (no jobs lost, no error surfaced) and respects Retry-After.
  let retrySleepCalls = [];
  let retryAttempts = 0;
  const retryEntry = { name: 'RetryCo', careers_url: 'https://retryco.wd5.myworkdayjobs.com/careers' };
  const retryJobs = await workday.fetch(retryEntry, mkWorkdayCtx(async () => {
    retryAttempts++;
    if (retryAttempts === 1) { const err = new Error('HTTP 429'); err.status = 429; err.retryAfter = '1'; throw err; }
    return { total: 1, jobPostings: [{ title: 'Recovered Job', externalPath: '/job/board/recovered' }] };
  }, { sleep: async (ms) => { retrySleepCalls.push(ms); } }));
  if (retryAttempts === 2 && retryJobs.length === 1 && retryJobs[0].title === 'Recovered Job') {
    pass('workday.fetch() retries a 429 and recovers transparently');
  } else {
    fail(`workday 429 retry: attempts=${retryAttempts}, jobs=${JSON.stringify(retryJobs)}`);
  }
  if (retrySleepCalls[0] === 1000) {
    pass('workday.fetch() honors Retry-After header for backoff delay');
  } else {
    fail(`workday retry-after: expected first backoff delay 1000ms, got ${JSON.stringify(retrySleepCalls)}`);
  }

  // fetch() retry — a hostile or misconfigured Retry-After (e.g. 86400s = a
  // full day) must not be honored verbatim: a 429 is clamped to the rate-limit
  // ladder's maxDelayMs * 2 (60s) so a single bad header can't stall a
  // tenant's fetch indefinitely, defeating the point of a bounded backoff.
  let hostileRetrySleepCalls = [];
  let hostileRetryAttempts = 0;
  const hostileRetryEntry = { name: 'HostileRetryCo', careers_url: 'https://hostileretryco.wd5.myworkdayjobs.com/careers' };
  await workday.fetch(hostileRetryEntry, mkWorkdayCtx(async () => {
    hostileRetryAttempts++;
    if (hostileRetryAttempts === 1) { const err = new Error('HTTP 429'); err.status = 429; err.retryAfter = '86400'; throw err; }
    return { total: 0, jobPostings: [] };
  }, { sleep: async (ms) => { hostileRetrySleepCalls.push(ms); } }));
  if (hostileRetrySleepCalls[0] === 60_000) {
    pass('workday.fetch() clamps an oversized 429 Retry-After to 60 s');
  } else {
    fail(`workday retry-after clamp: expected 60000ms, got ${JSON.stringify(hostileRetrySleepCalls)}`);
  }

  // A burst of 429s without Retry-After walks the slower rate-limit ladder
  // (6 retries, 2 s doubling, 30 s cap) instead of giving up after 4 quick tries.
  {
    const sleeps = [];
    let attempts = 0;
    const entry = { name: 'BurstCo', careers_url: 'https://burstco.wd1.myworkdayjobs.com/careers' };
    const jobs = await workday.fetch(entry, mkWorkdayCtx(async () => {
      attempts++;
      if (attempts <= 6) { const err = new Error('HTTP 429'); err.status = 429; throw err; }
      return { total: 1, jobPostings: [{ title: 'After Burst', externalPath: '/job/board/after-burst' }] };
    }, { sleep: async (ms) => { sleeps.push(ms); } }));
    const backoffs = sleeps.filter((ms) => ms >= 1000);
    const doubling = backoffs.length === 6 && backoffs.every((ms, i) => ms >= Math.min(2000 * 2 ** i, 29_750) && ms <= Math.min(2000 * 2 ** i, 29_750) + 250);
    if (attempts === 7 && jobs.length === 1 && doubling) {
      pass('workday.fetch() rides out six 429s with exponential backoff (2 s doubling to a 30 s cap)');
    } else {
      fail(`workday 429 ladder: attempts=${attempts}, jobs=${jobs.length}, sleeps=${JSON.stringify(sleeps)}`);
    }
  }

  // Two boards on the same tenant never have requests in flight together, and
  // a request backing off after a 429 keeps the tenant's other requests waiting.
  {
    let inFlight = 0;
    let peak = 0;
    const order = [];
    const ctx = mkWorkdayCtx(async (_url, opts) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      const body = JSON.parse(opts.body);
      order.push(body.searchText || 'all');
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return { total: 1, jobPostings: [{ title: `Job ${order.length}`, externalPath: `/job/board/j${order.length}` }] };
    });
    const a = { name: 'SameTenant A', careers_url: 'https://sametenant.wd1.myworkdayjobs.com/careers' };
    const b = { name: 'SameTenant B', careers_url: 'https://sametenant.wd1.myworkdayjobs.com/careers' };
    await Promise.all([workday.fetch(a, ctx), workday.fetch(b, ctx)]);
    if (peak === 1) pass('workday.fetch() keeps one request in flight per tenant across concurrent boards');
    else fail(`per-tenant concurrency: peak ${peak} concurrent requests to one tenant`);
  }

  // fetch() retry — a non-retryable 4xx (e.g. malformed request) breaks
  // immediately, without wasting retry attempts.
  let non429Attempts = 0;
  const { result: non429Jobs, errors: non429Warnings } = await captureConsoleErrors(() =>
    workday.fetch(entry, mkWorkdayCtx(async (_url, opts) => {
      non429Attempts++;
      const body = JSON.parse(opts.body);
      if (body.offset === 0) return { total: 40, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Job ${i}`, externalPath: `/job/board/${i}` })) };
      const err = new Error('HTTP 400: bad request'); err.status = 400; throw err;
    })));
  if (non429Attempts === 2 && non429Jobs.length === 20) {
    pass('workday.fetch() does not retry a non-retryable 4xx error');
  } else {
    fail(`workday non-retryable 4xx: attempts=${non429Attempts}, jobs=${non429Jobs.length} (expected 2/20)`);
  }
  // The truncation warning must report the REAL attempt count (1 — the error
  // isn't retryable, so fetchJsonWithRetry gives up immediately), not the
  // RETRY_POLICY-derived upper bound (4) that only applies when retries are
  // actually exhausted.
  if (non429Warnings.some(w => /truncated at 2 of \d+ pages after 1 attempts/.test(w))) {
    pass('workday.fetch() truncation warning reports the real attempt count for a non-retryable failure (1, not the retry-cap upper bound)');
  } else {
    fail(`workday non-retryable 4xx warning: expected "after 1 attempts", got ${JSON.stringify(non429Warnings)}`);
  }

  // fetch() dead-tenant detection — a page-0 422 followed by a careers page
  // carrying Workday's maintenance marker is relabeled as a synthetic 404, so
  // dead-boards.mjs's existing 404 path (shared with every other provider)
  // picks it up with no separate counter or threshold.
  const deadEntry = { name: 'DeadCo', careers_url: 'https://deadco.wd5.myworkdayjobs.com/careers' };
  let deadFetchTextOpts;
  try {
    await workday.fetch(deadEntry, mkWorkdayCtx(
      async () => { const err = new Error('HTTP 422'); err.status = 422; throw err; },
      { fetchText: async (_url, opts) => { deadFetchTextOpts = opts; const err = new Error('HTTP 500'); err.status = 500; err.body = '<script>window.location.href = "https://community.workday.com/maintenance-page";</script>'; throw err; } },
    ));
    fail('workday.fetch() should have thrown for a confirmed-dead tenant');
  } catch (err) {
    if (err.status === 404) pass('workday.fetch() relabels a 422 + maintenance-page careers body as a synthetic 404');
    else fail(`workday dead-tenant relabel: expected status 404, got ${JSON.stringify(err.status)}`);
  }
  if (deadFetchTextOpts?.redirect === 'manual') pass('workday.fetch() passes redirect:"manual" on the careers-page confirmation fetch (inspects Location, never follows it — SSRF guard)');
  else fail(`workday dead-tenant confirmation fetch: expected redirect:"manual", got ${JSON.stringify(deadFetchTextOpts)}`);

  // The keyword path keeps the same dead-board relabel: the first keyword's
  // failure must still confirm the careers page, not surface a raw 422.
  try {
    await workday.fetch({ ...entry, keywords: ['Engineer', 'Data'] }, mkWorkdayCtx(
      async () => { const err = new Error('HTTP 422'); err.status = 422; throw err; },
      { fetchText: async () => '<script>window.location.href = "https://community.workday.com/maintenance-page";</script>' },
    ));
    fail('workday.fetch() should have thrown for a confirmed-dead tenant on the keyword path');
  } catch (err) {
    if (err.status === 404) pass('workday.fetch() relabels a dead tenant as a synthetic 404 on the keyword path too');
    else fail(`workday keyword dead-tenant relabel: expected status 404, got ${JSON.stringify(err.status)}`);
  }

  // fetch() dead-board detection — a page-0 401/403 followed by a careers
  // page redirecting to Workday's own outage page is also relabeled as a
  // synthetic 404 (a per-board signal: a restricted/retired board redirects
  // here even while other boards on the same tenant answer normally).
  const outageEntry = { name: 'OutageCo', careers_url: 'https://outageco.wd105.myworkdayjobs.com/careers' };
  try {
    await workday.fetch(outageEntry, mkWorkdayCtx(
      async () => { const err = new Error('HTTP 403'); err.status = 403; throw err; },
      { fetchText: async () => { const err = new Error('HTTP 302'); err.status = 302; err.location = 'https://wd105.myworkday.com/wday/drs/outage?t=outageco&s=careers'; throw err; } },
    ));
    fail('workday.fetch() should have thrown for a confirmed-dead board');
  } catch (err) {
    if (err.status === 404) pass('workday.fetch() relabels a 403 + outage-page redirect as a synthetic 404');
    else fail(`workday outage-redirect relabel: expected status 404, got ${JSON.stringify(err.status)}`);
  }

  // A redirect to anywhere else (e.g. a tenant rename) must not be mistaken
  // for the outage page.
  const renamedEntry = { name: 'RenamedCo', careers_url: 'https://renamedco.wd5.myworkdayjobs.com/careers' };
  try {
    await workday.fetch(renamedEntry, mkWorkdayCtx(
      async () => { const err = new Error('HTTP 401'); err.status = 401; throw err; },
      { fetchText: async () => { const err = new Error('HTTP 302'); err.status = 302; err.location = 'https://renamedco.wd5.myworkdayjobs.com/NewSiteName'; throw err; } },
    ));
    fail('workday.fetch() should have thrown the original 401 for an unrelated redirect');
  } catch (err) {
    if (err.status === 401) pass('workday.fetch() leaves a 401 with a non-outage redirect unrelabeled');
    else fail(`workday non-outage redirect: expected status 401, got ${JSON.stringify(err.status)}`);
  }

  // A 200 careers page whose body still carries the maintenance marker is
  // also relabeled — every confirmed case so far reaches the marker through
  // a non-2xx status, but a 200-status variant is worth covering since the
  // marker is safe to check unconditionally (confirmed live: a known-alive
  // tenant's 200 body does NOT carry this string, unlike the outage-page URL,
  // which is boilerplate present on every Workday page regardless of health).
  const dead200Entry = { name: 'Dead200Co', careers_url: 'https://dead200co.wd5.myworkdayjobs.com/careers' };
  try {
    await workday.fetch(dead200Entry, mkWorkdayCtx(
      async () => { const err = new Error('HTTP 422'); err.status = 422; throw err; },
      { fetchText: async () => '<script>window.location.href = "https://community.workday.com/maintenance-page";</script>' },
    ));
    fail('workday.fetch() should have thrown for a confirmed-dead tenant on a 200 careers page');
  } catch (err) {
    if (err.status === 404) pass('workday.fetch() relabels a 422 + maintenance-page marker on a 200 careers body as a synthetic 404');
    else fail(`workday dead-tenant relabel (200 body): expected status 404, got ${JSON.stringify(err.status)}`);
  }

  // Same 422, but the careers page is clean (no maintenance marker) — the
  // original 422 must propagate unchanged, not get swept into "dead" on the
  // status code alone (measured live: 2 of 614 raw-422 tenants were like this).
  const flakyEntry = { name: 'FlakyCo', careers_url: 'https://flakyco.wd5.myworkdayjobs.com/careers' };
  try {
    await workday.fetch(flakyEntry, mkWorkdayCtx(
      async () => { const err = new Error('HTTP 422'); err.status = 422; throw err; },
      { fetchText: async () => '<html><body><div id="root">FlakyCo careers</div></body></html>' },
    ));
    fail('workday.fetch() should have thrown the original 422 for a live tenant');
  } catch (err) {
    if (err.status === 422) pass('workday.fetch() leaves a 422 with a clean careers page unrelabeled');
    else fail(`workday flaky-422: expected status 422, got ${JSON.stringify(err.status)}`);
  }

  // fetch() early-stop — once a page's postings are all clearly past
  // ctx.sinceMs, pagination stops without hitting max_pages, and the
  // "raise max_pages" warning does NOT fire (this isn't a cap hit).
  const SINCE_DAYS = 3; // mirrors scan-ats-full.mjs's --since default
  const nowMs = Date.now();
  const sinceMs = nowMs - SINCE_DAYS * 86_400_000;
  let earlyStopRequests = 0;
  const { result: earlyStopJobs, errors: earlyStopWarnings } = await captureConsoleErrors(() =>
    workday.fetch(entry, mkWorkdayCtx(async (_url, opts) => {
      earlyStopRequests++;
      const body = JSON.parse(opts.body);
      const page = body.offset / 20;
      if (page === 0) {
        // Page 0: fresh postings, well within the window.
        return { total: 1_000_000, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Fresh ${i}`, externalPath: `/job/board/fresh-${i}`, postedOn: 'Posted Today' })) };
      }
      // Every later page: clearly stale (well past sinceMs - margin) — if
      // early-stop didn't work, this mock would be asked for 100 pages.
      return { total: 1_000_000, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Stale ${i}`, externalPath: `/job/board/stale-${i}`, postedOn: 'Posted 20 Days Ago' })) };
    }, { sinceMs })));
  if (earlyStopRequests === 2 && earlyStopJobs.length === 40) {
    pass('workday.fetch() stops paginating once a page is past --since (early-stop)');
  } else {
    fail(`workday early-stop: requests=${earlyStopRequests}, jobs=${earlyStopJobs.length} (expected 2/40)`);
  }
  if (!earlyStopWarnings.some(w => /truncated at/.test(w))) {
    pass('workday.fetch() does NOT warn about max_pages when it stopped early on --since');
  } else {
    fail(`workday early-stop should not warn about max_pages: ${JSON.stringify(earlyStopWarnings)}`);
  }

  // fetch() early-stop — a wide --since window (>= 30 days) never triggers
  // early-stop off the unbounded "30+ Days Ago" bucket; pagination still
  // proceeds until max_pages/total, as before. includeUndated: true isolates
  // this from the no-date-skip optimization tested separately below — every
  // posting here is undated ("30+"), which would otherwise short-circuit
  // after page 1 regardless of --since width.
  const WIDE_SINCE_DAYS = 90; // >= 30 — past the "30+ Days Ago" bucket's ambiguity threshold
  const wideSinceMs = nowMs - WIDE_SINCE_DAYS * 86_400_000;
  let wideRequests = 0;
  const wideJobs = await workday.fetch(entry, mkWorkdayCtx(async (_url, opts) => {
    wideRequests++;
    const body = JSON.parse(opts.body);
    if (body.offset === 0) {
      return { total: 40, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Old ${i}`, externalPath: `/job/board/old-${i}`, postedOn: 'Posted 30+ Days Ago' })) };
    }
    return { total: 40, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Old2 ${i}`, externalPath: `/job/board/old2-${i}`, postedOn: 'Posted 30+ Days Ago' })) };
  }, { sinceMs: wideSinceMs, includeUndated: true }));
  if (wideRequests === 2 && wideJobs.length === 40) {
    pass('workday.fetch() never early-stops off the unbounded "30+ Days Ago" bucket');
  } else {
    fail(`workday wide-since: requests=${wideRequests}, jobs=${wideJobs.length} (expected 2/40)`);
  }

  // fetch() cap-hit warning — reverse-scan context (ctx.syntheticEntries set,
  // as scan-ats-full.mjs does) where entries are synthesized from an
  // external dataset, not portals.yml: there's no portal entry to edit, and
  // — per the "no fixed cap can guarantee full coverage" conclusion — no
  // fix to advise at all, so the message is just the short fact, with
  // neither "raise max_pages" nor a portals.yml edit suggested.
  // includeUndated: true forces this past the no-date-skip short-circuit
  // (tested separately below) so the fetch actually reaches the cap.
  const noDateSinceMs = nowMs - SINCE_DAYS * 86_400_000;
  const { errors: noDateWarnings } = await captureConsoleErrors(() =>
    workday.fetch(entry, mkWorkdayCtx(async () => ({
      total: 1_000_000,
      jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `NoDate ${i}`, externalPath: `/job/board/nodate-${i}` })), // no postedOn
    }), { sinceMs: noDateSinceMs, includeUndated: true, syntheticEntries: true })));
  if (noDateWarnings.some(w => /truncated at \d+ pages/.test(w))) {
    pass('workday.fetch() cap-hit warning fires in reverse-scan context (tenant has no dates, includeUndated on)');
  } else {
    fail(`workday no-date cap warning missing: ${JSON.stringify(noDateWarnings)}`);
  }
  if (!noDateWarnings.some(w => /raise max_pages|portal entry|portals\.yml/.test(w))) {
    pass('workday.fetch() reverse-scan cap warning gives no inactionable advice (no portal entry to edit)');
  } else {
    fail(`workday reverse-scan cap warning should not suggest editing a portal entry: ${JSON.stringify(noDateWarnings)}`);
  }

  // fetch() no-date-skip — the default case (includeUndated NOT set, as
  // scan-ats-full.mjs leaves it by default): a tenant whose first page has
  // zero dated postings stops right there instead of grinding through up to
  // maxPages requests whose results would all be dropped as 'undated'
  // downstream anyway. Only 1 request should fire, not maxPages (100).
  const skipSinceMs = nowMs - SINCE_DAYS * 86_400_000;
  let skipRequests = 0;
  const { result: skipJobs, errors: skipWarnings } = await captureConsoleErrors(() =>
    workday.fetch(entry, mkWorkdayCtx(async () => {
      skipRequests++;
      return {
        total: 1_000_000,
        jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `NoDate ${i}`, externalPath: `/job/board/skip-${i}` })), // no postedOn
      };
    }, { sinceMs: skipSinceMs }))); // includeUndated intentionally omitted — the default, falsy case
  if (skipRequests === 1 && skipJobs.length === 20) {
    pass('workday.fetch() skips pagination after page 1 when includeUndated is off and the tenant has no dated postings');
  } else {
    fail(`workday no-date-skip: requests=${skipRequests}, jobs=${skipJobs.length} (expected 1/20)`);
  }
  // A full-directory scan hits this on a large fraction of tenants — a
  // console.error per occurrence would just be the same line thousands of
  // times, so the signal is a tag on the returned array instead (aggregated
  // by scan-ats-full.mjs into one summary line at the end of the run).
  if (skipJobs.workdayNoDateSkip === true) {
    pass('workday.fetch() tags the returned jobs array for no-date-skip aggregation');
  } else {
    fail(`workday no-date-skip tag missing: jobs.workdayNoDateSkip = ${JSON.stringify(skipJobs.workdayNoDateSkip)}`);
  }
  if (skipWarnings.length === 0) {
    pass('workday.fetch() does not console.error per-company on a no-date-skip (aggregated instead)');
  } else {
    fail(`workday no-date-skip should not log anything directly: ${JSON.stringify(skipWarnings)}`);
  }

  // fetch() no-date-skip — does NOT trigger when includeUndated is true (the
  // "hit the cap while genuinely undated" scenario above already covers that
  // the fetch continues in that case); this just re-confirms the gate.
  let noSkipWithIncludeUndatedRequests = 0;
  const noSkipJobs = await workday.fetch(entry, mkWorkdayCtx(async (_url, opts) => {
    noSkipWithIncludeUndatedRequests++;
    const body = JSON.parse(opts.body);
    if (body.offset === 0) return { total: 40, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `ND ${i}`, externalPath: `/job/board/nd-${i}` })) };
    return { total: 40, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `ND2 ${i}`, externalPath: `/job/board/nd2-${i}` })) };
  }, { sinceMs: skipSinceMs, includeUndated: true }));
  if (noSkipWithIncludeUndatedRequests === 2 && noSkipJobs.length === 40) {
    pass('workday.fetch() does not no-date-skip when includeUndated is true');
  } else {
    fail(`workday no-date-skip gate: requests=${noSkipWithIncludeUndatedRequests}, jobs=${noSkipJobs.length} (expected 2/40)`);
  }

  // fetch() cap-hit warning — reverse-scan context, tenant genuinely has
  // more within --since than the cap allows (total far above the window,
  // e.g. cvshealth-scale): short line, no suspect-cap tag.
  const datedCapSinceMs = nowMs - SINCE_DAYS * 86_400_000;
  const { errors: datedCapWarnings } = await captureConsoleErrors(() =>
    workday.fetch(entry, mkWorkdayCtx(async () => ({
      total: 1_000_000,
      jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Fresh ${i}`, externalPath: `/job/board/fresh-${i}`, postedOn: 'Posted Today' })),
    }), { sinceMs: datedCapSinceMs, syntheticEntries: true })));
  if (datedCapWarnings.some(w => /truncated at \d+ pages \(2000 of 1000000 jobs\)/.test(w))) {
    pass('workday.fetch() cap-hit warning reports the short "truncated at N pages" form');
  } else {
    fail(`workday dated cap-hit warning mismatch: ${JSON.stringify(datedCapWarnings)}`);
  }
  if (!datedCapWarnings.some(w => /Workday-capped/.test(w))) {
    pass('workday.fetch() cap-hit warning omits the suspected-Workday-cap tag when total is far above the window');
  } else {
    fail(`workday cap-hit warning should not suspect a Workday-side cap here (total=1,000,000, window=2,000): ${JSON.stringify(datedCapWarnings)}`);
  }

  // fetch() cap-hit warning — Workday's own CXS backend has been observed
  // reporting `total` as exactly maxPages*PAGE_SIZE even when the real count
  // is far higher (verified live: dickssportinggoods reported total=2000 but
  // its public careers page listed 7,120 openings, and offset=2000/4000
  // requests returned the same first posting as offset=0 instead of new
  // results). This exact-match case must carry a distinct, short tag.
  const suspectCapSinceMs = nowMs - SINCE_DAYS * 86_400_000;
  const { errors: suspectCapWarnings } = await captureConsoleErrors(() =>
    workday.fetch(entry, mkWorkdayCtx(async () => ({
      total: 2000, // === DEFAULT_MAX_PAGES (100) * PAGE_SIZE (20)
      jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Suspect ${i}`, externalPath: `/job/board/suspect-${i}`, postedOn: 'Posted Today' })),
    }), { sinceMs: suspectCapSinceMs, syntheticEntries: true })));
  if (suspectCapWarnings.some(w => /\(total may be Workday-capped, not real\)/.test(w))) {
    pass('workday.fetch() cap-hit warning flags a suspected Workday-side total cap when total === maxPages*PAGE_SIZE');
  } else {
    fail(`workday suspected-cap tag missing: ${JSON.stringify(suspectCapWarnings)}`);
  }

  // Verify POST method was used
  let capturedMethod = null;
  await workday.fetch(entry, mkWorkdayCtx(async (_url, opts) => { capturedMethod = opts?.method; return { total: 0, jobPostings: [] }; }));
  if (capturedMethod === 'POST') pass('workday.fetch() uses POST method');
  else fail(`workday.fetch() method is ${JSON.stringify(capturedMethod)}, expected POST`);

  // Fallback: no total field — paginate sequentially until short page
  let fallbackRequests = 0;
  const fallbackJobs = await workday.fetch(entry, mkWorkdayCtx(async (_url, opts) => {
    fallbackRequests++;
    const body = JSON.parse(opts.body);
    if (body.offset === 0) return { jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `FB P1-${i}`, externalPath: `/job/board/fb-${i}` })) };
    return { jobPostings: Array.from({ length: 5 }, (_, i) => ({ title: `FB P2-${i}`, externalPath: `/job/board/fb2-${i}` })) };
  }));
  if (fallbackRequests === 2 && fallbackJobs.length === 25) {
    pass('workday.fetch() fallback (no total): paginates sequentially, stops on short page (20+5=25)');
  } else {
    fail(`fallback pagination: requests=${fallbackRequests}, jobs=${fallbackJobs.length} (expected 2/25)`);
  }

  // fetch() honors ctx.maxPages — verify-portals' liveness probe sets maxPages:1.
  // It must stop after the first page and NOT request page 2, which would trip
  // the probe's second-request sentinel; fetchPageWithRetry treats that abort as
  // transient and retries it MAX_RETRIES times (4 requests) plus a truncation
  // warning. Even though total=173 implies 9 pages, the cap must win at 1.
  let probeRequests = 0;
  const probeWarnings = [];
  const probeErr = console.error;
  console.error = (m) => probeWarnings.push(m);
  let probeJobs;
  try {
    probeJobs = await workday.fetch(entry, mkWorkdayCtx(async (_url, opts) => {
      probeRequests++;
      // Simulate the probe sentinel: any request past the first throws.
      if (JSON.parse(opts.body).offset > 0) throw new Error('probe budget: no second page');
      return { total: 173, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Job ${i}`, externalPath: `/job/board/${i}` })) };
    }, { maxPages: 1 }));
  } finally {
    console.error = probeErr;
  }
  if (probeRequests === 1 && probeJobs.length === 20) {
    pass('workday.fetch() honors ctx.maxPages=1 — one request, no second-page retry storm');
  } else {
    fail(`workday probe cap: requests=${probeRequests} (expected 1), jobs=${probeJobs?.length} (expected 20)`);
  }
  if (!probeWarnings.some((w) => /truncated/.test(String(w)))) {
    pass('workday.fetch() stays silent (no truncation warning) under the liveness probe cap');
  } else {
    fail(`workday probe should emit no warning, got: ${JSON.stringify(probeWarnings)}`);
  }

  // isLocationCountPlaceholder — the search-endpoint rollup shape that hides
  // the real multi-location list (verified live: a multi-state bank posting).
  const placeholderCases = [
    ['6 Locations', true],
    ['1 Location', true],
    ['2 locations', true],
    ['  3  Locations ', true],
    ['Chicago, IL', false],
    ['Green Bay, WI; Chicago, IL', false],
    ['', false],
    [undefined, false],
    [null, false],
    ['Locations', false], // no leading count — not the rollup shape
  ];
  let placeholderFails = 0;
  for (const [input, expected] of placeholderCases) {
    const got = isLocationCountPlaceholder(input);
    if (got !== expected) {
      placeholderFails++;
      fail(`isLocationCountPlaceholder(${JSON.stringify(input)}) = ${got}, expected ${expected}`);
    }
  }
  if (placeholderFails === 0) pass('isLocationCountPlaceholder classifies all cases correctly');

  // enrichLocation — the multi-location rollup case (a multi-state bank posting shape).
  // Detail endpoint = origin + /wday/cxs/{tenant}/{site} + externalPath, GET,
  // jobPostingInfo.location + jobPostingInfo.additionalLocations.
  const rollupJob = {
    title: 'Risk Manager - Example Team',
    url: 'https://examplebank.wd1.myworkdayjobs.com/external_careers/job/WI-Green-Bay/Risk-Manager---Example-Team_JR100001',
    company: 'Example Bank',
    location: '6 Locations',
  };
  let enrichRequests = 0;
  let enrichRequestedUrl = null;
  await workday.enrichLocation(rollupJob, mkWorkdayCtx(async (url) => {
    enrichRequests++;
    enrichRequestedUrl = url;
    return {
      jobPostingInfo: {
        location: 'WI Green Bay',
        additionalLocations: ['MN Minneapolis', 'NE Omaha', 'WI Milwaukee', 'IL Chicago', 'WI Stevens Point'],
      },
    };
  }));
  if (enrichRequests === 1 && enrichRequestedUrl === 'https://examplebank.wd1.myworkdayjobs.com/wday/cxs/examplebank/external_careers/job/WI-Green-Bay/Risk-Manager---Example-Team_JR100001') {
    pass('workday.enrichLocation() fetches the CXS detail endpoint derived from job.url');
  } else {
    fail(`enrichLocation detail request: requests=${enrichRequests}, url=${JSON.stringify(enrichRequestedUrl)}`);
  }
  if (rollupJob.location === 'WI Green Bay · MN Minneapolis · NE Omaha · WI Milwaukee · IL Chicago · WI Stevens Point'
      && rollupJob.location.includes('IL Chicago')) {
    pass('workday.enrichLocation() replaces the "N Locations" placeholder with the real joined list, including Chicago');
  } else {
    fail(`enrichLocation result location = ${JSON.stringify(rollupJob.location)}`);
  }

  // enrichLocation — a job that already has a real (non-placeholder) single
  // location must NOT trigger a detail-page fetch at all.
  const singleLocJob = {
    title: 'Software Engineer',
    url: 'https://acme.wd12.myworkdayjobs.com/acme-jobs/job/Austin-TX/Software-Engineer_JR999',
    company: 'Acme',
    location: 'Austin, TX',
  };
  let singleLocRequests = 0;
  await workday.enrichLocation(singleLocJob, mkWorkdayCtx(async () => {
    singleLocRequests++;
    return { jobPostingInfo: { location: 'Austin, TX', additionalLocations: [] } };
  }));
  if (singleLocRequests === 0 && singleLocJob.location === 'Austin, TX') {
    pass('workday.enrichLocation() no-ops (no detail fetch) for a job that already has a real location');
  } else {
    fail(`enrichLocation should skip a real location: requests=${singleLocRequests}, location=${JSON.stringify(singleLocJob.location)}`);
  }

  // enrichLocation — a detail-page failure leaves the placeholder location
  // unchanged (the caller's try/catch policy; this pins that a rejection
  // propagates rather than being silently swallowed inside the provider).
  const failJob = { title: 'X', url: 'https://acme.wd12.myworkdayjobs.com/acme-jobs/job/Multi/X_JR1', location: '3 Locations' };
  let enrichThrew = false;
  const failLog = await captureConsoleErrors(async () => {
    try {
      const err = new Error('forbidden');
      err.status = 403;
      await workday.enrichLocation(failJob, mkWorkdayCtx(async () => { throw err; }));
    } catch {
      enrichThrew = true;
    }
  });
  if (!enrichThrew && failJob.location === '3 Locations' && failJob.locationUnresolved === true
      && failLog.errors.some((line) => line.includes('status 403'))) {
    pass('workday.enrichLocation() logs the status, flags the posting unresolved, and leaves the placeholder unchanged');
  } else {
    fail(`enrichLocation failure handling: threw=${enrichThrew}, location=${JSON.stringify(failJob.location)}, flag=${failJob.locationUnresolved}, log=${JSON.stringify(failLog.errors)}`);
  }

  // A multi-location posting that is already flagged costs no second request.
  let flaggedRequests = 0;
  await workday.enrichLocation({ ...failJob, locationUnresolved: true }, mkWorkdayCtx(async () => { flaggedRequests++; return {}; }));
  if (flaggedRequests === 0) pass('workday.enrichLocation() spends no extra request on an already-unresolved posting');
  else fail(`enrichLocation re-fetched an unresolved posting: ${flaggedRequests}`);

  // enrichLocation — a health probe (ctx.maxPages) spends no detail request.
  const enrichProbeJob = { title: 'Z', url: 'https://acme.wd12.myworkdayjobs.com/acme-jobs/job/Multi/Z_JR2', location: '4 Locations' };
  let enrichProbeRequests = 0;
  await workday.enrichLocation(enrichProbeJob, mkWorkdayCtx(async () => { enrichProbeRequests++; return {}; }, { maxPages: 1 }));
  if (enrichProbeRequests === 0 && enrichProbeJob.location === '4 Locations' && enrichProbeJob.locationUnresolved === undefined) {
    pass('workday.enrichLocation() makes no detail request during a health probe');
  } else {
    fail(`enrichLocation during a probe: requests=${enrichProbeRequests}, location=${JSON.stringify(enrichProbeJob.location)}, flag=${enrichProbeJob.locationUnresolved}`);
  }

  // enrichLocation — a job.url that doesn't match the Workday CXS shape (e.g.
  // a malformed or non-Workday URL) must no-op rather than throw.
  const badUrlJob = { title: 'Y', url: 'not-a-url', location: '2 Locations' };
  let badUrlThrew = false;
  try {
    await workday.enrichLocation(badUrlJob, mkWorkdayCtx(async () => { throw new Error('should not be called'); }));
  } catch {
    badUrlThrew = true;
  }
  if (!badUrlThrew && badUrlJob.location === '2 Locations') {
    pass('workday.enrichLocation() no-ops on an unresolvable job.url instead of throwing');
  } else {
    fail(`enrichLocation bad-url handling: threw=${badUrlThrew}, location=${JSON.stringify(badUrlJob.location)}`);
  }

  // Per-tenant retry budget: a tenant that keeps answering 429 is skipped for
  // the run once its backoff budget is spent, with one warning, and later
  // calls for it make no requests.
  {
    workdayModule.resetWorkdayRetryBudgets();
    const budgetEntry = { name: 'BudgetCo', careers_url: 'https://budgetco.wd5.myworkdayjobs.com/careers' };
    let budgetCalls = 0;
    const slept = [];
    const always429 = async () => { budgetCalls++; const err = new Error('HTTP 429'); err.status = 429; err.retryAfter = '60'; throw err; };
    const ctxBudget = mkWorkdayCtx(always429, { sleep: async (ms) => { slept.push(ms); } });
    const { errors } = await captureConsoleErrors(async () => {
      for (let i = 0; i < 3; i++) {
        try { await workday.fetch(budgetEntry, ctxBudget); } catch { /* terminal failure is fine */ }
      }
    });
    const spent = slept.reduce((a, b) => a + b, 0);
    const callsAfterFirst = budgetCalls;
    if (spent <= workdayModule.WORKDAY_TENANT_RETRY_BUDGET_MS && spent > 0) pass('workday retry backoff stays within the per-tenant budget');
    else fail(`workday retry budget: slept ${spent} ms, budget ${workdayModule.WORKDAY_TENANT_RETRY_BUDGET_MS}`);
    if (errors.filter(w => /budgetco\.wd5\.myworkdayjobs\.com skipped for the rest of this run/.test(w)).length === 1) {
      pass('workday logs one skip warning when a tenant exhausts its retry budget');
    } else {
      fail(`workday skip warning: ${JSON.stringify(errors)}`);
    }
    try { await workday.fetch(budgetEntry, ctxBudget); } catch { /* skipped tenant */ }
    if (budgetCalls === callsAfterFirst) pass('workday makes no further requests to a tenant skipped for the run');
    else fail(`workday skipped tenant still fetched: ${budgetCalls - callsAfterFirst} extra calls`);
    workdayModule.resetWorkdayRetryBudgets();
  }

  // Explicit keyword search (#8477): each keyword is one CXS searchText query,
  // the union is deduped on the posting URL, and the result declares the
  // query scope so scan.mjs can report it as keyword-scoped.
  {
    const normalized = normalizeWorkdaySearchTerms([' Engineer ', 'engineer', '', 42, 'Data']);
    if (JSON.stringify(normalized) === JSON.stringify(['Engineer', 'Data'])) {
      pass('normalizeWorkdaySearchTerms() trims, drops non-strings/empty, and dedupes case-insensitively');
    } else {
      fail(`normalizeWorkdaySearchTerms() = ${JSON.stringify(normalized)}`);
    }
    if (JSON.stringify(resolveWorkdaySearchTerms({ keywords: ['Engineer', 'ENGINEER', 'Data'] })) === JSON.stringify(['Engineer', 'Data'])) {
      pass('resolveWorkdaySearchTerms() reads and normalizes entry.keywords');
    } else {
      fail('resolveWorkdaySearchTerms() did not normalize entry.keywords');
    }

    const bodies = [];
    const keywordJobs = await workday.fetch({ ...entry, keywords: ['Engineer', 'Data'] }, mkWorkdayCtx(async (_url, opts) => {
      bodies.push(JSON.parse(opts.body));
      return {
        total: 2,
        jobPostings: [
          { title: 'Platform Engineer', externalPath: '/job/USA/Platform-Engineer_R1' },
          { title: 'Data Engineer', externalPath: '/job/USA/Data-Engineer_R2' },
        ],
      };
    }));
    const sent = bodies.map((body) => body.searchText);
    if (JSON.stringify(sent) === JSON.stringify(['Engineer', 'Data']) && keywordJobs.length === 2) {
      pass('workday.fetch() sends one searchText query per keyword and dedupes overlapping results');
    } else {
      fail(`keyword search: searchText=${JSON.stringify(sent)}, jobs=${keywordJobs.length}`);
    }
    if (JSON.stringify(keywordJobs.queryScope) === JSON.stringify({ config: 'keywords', queries: ['Engineer', 'Data'] })) {
      pass('workday.fetch() marks keyword results with queryScope keywords');
    } else {
      fail(`keyword queryScope: ${JSON.stringify(keywordJobs.queryScope)}`);
    }

    const noKeywordBodies = [];
    await workday.fetch({ ...entry, keywords: [] }, mkWorkdayCtx(async (_url, opts) => {
      noKeywordBodies.push(JSON.parse(opts.body));
      return { total: 1, jobPostings: [{ title: 'Engineer', externalPath: '/job/USA/Engineer_R3' }] };
    }));
    if (noKeywordBodies.length === 1 && noKeywordBodies[0].searchText === '') {
      pass('workday.fetch() keeps the blind whole-board walk when keywords is empty');
    } else {
      fail(`empty keywords body: ${JSON.stringify(noKeywordBodies.map((b) => b.searchText))}`);
    }

    let probeBodies = 0;
    const probeKeywordJobs = await workday.fetch({ ...entry, keywords: ['Engineer', 'Data'] }, mkWorkdayCtx(async (_url, opts) => {
      probeBodies++;
      if (JSON.parse(opts.body).offset > 0) throw new Error('probe budget: no second page');
      return { total: 100, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Engineer ${i}`, externalPath: `/job/USA/Engineer_${i}` })) };
    }, { maxPages: 1 }));
    if (probeBodies === 1 && probeKeywordJobs.length === 20 && probeKeywordJobs.queryScope === undefined) {
      pass('workday.fetch() does not fan out keywords under ctx.maxPages=1');
    } else {
      fail(`keyword probe: requests=${probeBodies}, jobs=${probeKeywordJobs?.length}, scope=${JSON.stringify(probeKeywordJobs?.queryScope)}`);
    }

    // Fork: the scan's title_filter.positive feeds the same keyword search.
    const derived = deriveSearchTerms(['word:Fraud', 'stem:Invest', 'Risk + Director', ' fraud ', '', 7]);
    if (JSON.stringify(derived) === JSON.stringify(['Fraud', 'Invest', 'Risk Director'])) {
      pass('deriveSearchTerms() strips word:/stem:, joins an AND group, and dedupes');
    } else {
      fail(`deriveSearchTerms() = ${JSON.stringify(derived)}`);
    }
    const titleBodies = [];
    const titleJobs = await workday.fetch(entry, mkWorkdayCtx(async (_url, opts) => {
      titleBodies.push(JSON.parse(opts.body));
      return { total: 1, jobPostings: [{ title: 'Fraud Analyst', externalPath: '/job/USA/Fraud-Analyst_R9' }] };
    }, { titleFilterPositive: ['Fraud', 'Risk + Director'] }));
    if (JSON.stringify(titleBodies.map((b) => b.searchText)) === JSON.stringify(['Fraud', 'Risk Director'])
      && JSON.stringify(titleJobs.queryScope?.config) === JSON.stringify('keywords')) {
      pass('workday.fetch() searches the scan title_filter.positive terms when the entry has no keywords');
    } else {
      fail(`title_filter search: ${JSON.stringify(titleBodies.map((b) => b.searchText))}`);
    }
    const prefixedParts = deriveSearchTerms(['Risk + word:Director', 'WORD:Fraud', 'Stem:Invest']);
    if (JSON.stringify(prefixedParts) === JSON.stringify(['Risk Director', 'Fraud', 'Invest'])) {
      pass('deriveSearchTerms() strips word:/stem: from each AND component, ignoring case');
    } else {
      fail(`deriveSearchTerms() per-component prefixes = ${JSON.stringify(prefixedParts)}`);
    }
    const pacedEvents = [];
    await workday.fetch(entry, mkWorkdayCtx(async (_url, opts) => {
      pacedEvents.push(`req:${JSON.parse(opts.body).searchText}`);
      return { total: 1, jobPostings: [] };
    }, { titleFilterPositive: ['Fraud', 'Risk', 'Audit'], sleep: async (ms) => { pacedEvents.push(`sleep:${ms}`); } }));
    if (JSON.stringify(pacedEvents) === JSON.stringify(['req:Fraud', 'sleep:150', 'req:Risk', 'sleep:150', 'req:Audit'])) {
      pass('workday.fetch() paces derived-term queries, first request immediate');
    } else {
      fail(`derived-term pacing: ${JSON.stringify(pacedEvents)}`);
    }
    const manyTerms = Array.from({ length: 61 }, (_, i) => `Term${i}`);
    const cappedJobs = await workday.fetch(entry, mkWorkdayCtx(async () => ({ total: 0, jobPostings: [] }), { titleFilterPositive: manyTerms }));
    const exactJobs = await workday.fetch(entry, mkWorkdayCtx(async () => ({ total: 0, jobPostings: [] }), { titleFilterPositive: manyTerms.slice(0, 60) }));
    if (cappedJobs.truncated?.reason === 'search-terms-capped' && !exactJobs.truncated) {
      pass('workday.fetch() marks the board partial when derived terms exceed the cap, not at exactly 60');
    } else {
      fail(`term cap marker: capped=${JSON.stringify(cappedJobs.truncated)} exact=${JSON.stringify(exactJobs.truncated)}`);
    }
    const optOutBodies = [];
    await workday.fetch({ ...entry, workday_search: false }, mkWorkdayCtx(async (_url, opts) => {
      optOutBodies.push(JSON.parse(opts.body));
      return { total: 1, jobPostings: [{ title: 'Engineer', externalPath: '/job/USA/Engineer_R3' }] };
    }, { titleFilterPositive: ['Fraud'] }));
    if (optOutBodies.length === 1 && optOutBodies[0].searchText === '') {
      pass('workday.fetch() keeps the blind walk when the entry sets workday_search: false');
    } else {
      fail(`workday_search false: ${JSON.stringify(optOutBodies.map((b) => b.searchText))}`);
    }
    const ownBodies = [];
    await workday.fetch({ ...entry, keywords: ['Data'] }, mkWorkdayCtx(async (_url, opts) => {
      ownBodies.push(JSON.parse(opts.body));
      return { total: 1, jobPostings: [{ title: 'Data Engineer', externalPath: '/job/USA/Data-Engineer_R2' }] };
    }, { titleFilterPositive: ['Fraud'] }));
    if (JSON.stringify(ownBodies.map((b) => b.searchText)) === JSON.stringify(['Data'])) {
      pass('workday.fetch() lets the entry keywords win over the scan title_filter');
    } else {
      fail(`entry keywords precedence: ${JSON.stringify(ownBodies.map((b) => b.searchText))}`);
    }

    let keywordCalls = 0;
    const { result: partialKeywordJobs, errors: keywordWarnings } = await captureConsoleErrors(() =>
      workday.fetch({ ...entry, keywords: ['Engineer', 'Data'] }, mkWorkdayCtx(async () => {
        keywordCalls++;
        if (keywordCalls === 2) {
          const err = new Error('keyword query failed');
          err.status = 400; // non-retryable, so fetchJsonWithRetry does not turn it into a success
          throw err;
        }
        return { total: 1, jobPostings: [{ title: 'Platform Engineer', externalPath: '/job/USA/Platform-Engineer_R4' }] };
      })));
    if (partialKeywordJobs.length === 1 && partialKeywordJobs.truncated?.reason === 'fetch-error'
      && JSON.stringify(partialKeywordJobs.queryScope) === JSON.stringify({ config: 'keywords', queries: ['Engineer'] })
      && keywordWarnings.some((w) => /keyword "Data" failed/.test(String(w)))) {
      pass('workday.fetch() keeps earlier keyword results and marks a later keyword failure partial');
    } else {
      fail(`partial keyword fetch: jobs=${partialKeywordJobs.length}, truncated=${JSON.stringify(partialKeywordJobs.truncated)}, scope=${JSON.stringify(partialKeywordJobs.queryScope)}`);
    }

    const singleTermBodies = [];
    const singleTermJobs = await workday.fetch({ ...entry, keywords: ['Engineer'] }, mkWorkdayCtx(async (_url, opts) => {
      singleTermBodies.push(JSON.parse(opts.body));
      return { total: 1, jobPostings: [{ title: 'Engineer', externalPath: '/job/USA/Engineer_R4' }] };
    }));
    if (JSON.stringify(singleTermBodies.map((body) => body.searchText)) === JSON.stringify(['Engineer'])
      && JSON.stringify(singleTermJobs.queryScope) === JSON.stringify({ config: 'keywords', queries: ['Engineer'] })) {
      pass('workday.fetch() sends a single keyword through the existing split path and still marks queryScope');
    } else {
      fail(`single keyword: searchText=${JSON.stringify(singleTermBodies.map((body) => body.searchText))}, scope=${JSON.stringify(singleTermJobs.queryScope)}`);
    }

    let capBodies = 0;
    const { result: capJobs, errors: capWarnings } = await captureConsoleErrors(() =>
      workday.fetch({ ...entry, keywords: ['Engineer', 'Data'], max_pages: 1 }, mkWorkdayCtx(async (_url, opts) => {
        capBodies++;
        const searchText = JSON.parse(opts.body).searchText;
        return {
          total: 40,
          jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `${searchText} ${i}`, externalPath: `/job/USA/${searchText}-${i}` })),
        };
      })));
    if (capBodies === 2 && capJobs.truncated?.reason === 'page-cap' && capJobs.length === 40
      && capJobs.queryScope?.queries.length === 2
      && capWarnings.some((w) => /keyword "Engineer" truncated at max_pages=1/.test(String(w)))) {
      pass('workday.fetch() marks a multi-keyword page cap partial and keeps every keyword result');
    } else {
      fail(`multi-keyword cap: calls=${capBodies}, jobs=${capJobs.length}, truncated=${JSON.stringify(capJobs.truncated)}, warnings=${JSON.stringify(capWarnings)}`);
    }

    const sixTerms = ['a', 'b', 'c', 'd', 'e', 'f'];
    let budgetCalls = 0;
    const budgetJobs = await workday.fetch({ ...entry, keywords: sixTerms, max_pages: 1 }, mkWorkdayCtx(async () => {
      budgetCalls++;
      return { total: 1, jobPostings: [{ title: 'Engineer', externalPath: '/job/USA/Engineer_R5' }] };
    }));
    if (budgetCalls === 5 && budgetJobs.truncated?.reason === 'page-budget'
      && budgetJobs.queryScope?.queries.length === 5
      && budgetJobs.workdayTruncated === 'structural') {
      pass('workday.fetch() shares pageBudget across keywords and marks the unqueried tail');
    } else {
      fail(`keyword page budget: calls=${budgetCalls}, truncated=${JSON.stringify(budgetJobs.truncated)}, scope=${JSON.stringify(budgetJobs.queryScope)}, workdayTruncated=${budgetJobs.workdayTruncated}`);
    }
  }

} catch (e) {
  fail(`workday provider tests crashed: ${e.message}`);
}
