// tests/providers/successfactors.test.mjs — moved verbatim from test-all.mjs (#1440).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — successfactors (SAP RMK tile parser)');


try {
  const successfactorsModule = await import(pathToFileURL(join(ROOT, 'providers/successfactors.mjs')).href);
  const sf = successfactorsModule.default;
  const { parseTiles, cityFromSlug, resolveConfig } = successfactorsModule;

  if (sf.id === 'successfactors') pass('successfactors.id is "successfactors"');
  else fail(`successfactors.id is ${JSON.stringify(sf.id)}`);

  // resolveConfig — multi-brand RMK tenants (#2010): a brand/tenant path
  // segment in the configured URL (careers.nemetschek.com/Bluebeam/) must
  // survive into tileApi/jobsApi/searchPage, not collapse to the shared
  // origin (which would silently return the parent brand's postings).
  const single = resolveConfig({ name: 'ZF', careers_url: 'https://jobs.zf.com' });
  if (single.base === 'https://jobs.zf.com' && single.tileApi === 'https://jobs.zf.com/tile-search-results/') {
    pass('resolveConfig: single-domain tenant is unaffected (base === origin, #2010)');
  } else {
    fail(`resolveConfig single-domain wrong: base=${single.base} tileApi=${single.tileApi}`);
  }

  const brandSearch = resolveConfig({ name: 'Bluebeam', api: 'https://careers.nemetschek.com/Bluebeam/search/' });
  if (
    brandSearch.base === 'https://careers.nemetschek.com/Bluebeam' &&
    brandSearch.tileApi === 'https://careers.nemetschek.com/Bluebeam/tile-search-results/' &&
    brandSearch.jobsApi === 'https://careers.nemetschek.com/Bluebeam/services/recruiting/v1/jobs' &&
    brandSearch.searchPage === 'https://careers.nemetschek.com/Bluebeam/search/'
  ) {
    pass('resolveConfig: multi-brand tenant keeps the brand path in tileApi/jobsApi/searchPage (#2010)');
  } else {
    fail(`resolveConfig multi-brand wrong: ${JSON.stringify(brandSearch)}`);
  }
  // jobBase deliberately stays origin-only: live RMK data-url paths for a
  // brand-scoped tenant already carry the brand segment (confirmed against
  // Nemetschek's own /Bluebeam/tile-search-results/ output), so prefixing
  // base there would double it up.
  if (brandSearch.jobBase === 'https://careers.nemetschek.com') {
    pass('resolveConfig: jobBase stays origin-only for a brand-scoped tenant (#2010)');
  } else {
    fail(`resolveConfig jobBase wrong: ${brandSearch.jobBase}`);
  }

  const brandNoSearch = resolveConfig({ name: 'Bluebeam', careers_url: 'https://careers.nemetschek.com/Bluebeam/' });
  if (brandNoSearch.base === 'https://careers.nemetschek.com/Bluebeam') {
    pass('resolveConfig: a brand path without a trailing /search/ segment still resolves correctly (#2010)');
  } else {
    fail(`resolveConfig brand-no-search wrong: base=${brandNoSearch.base}`);
  }

  if (resolveConfig({ name: 'X', careers_url: 'not a url' }) === null) {
    pass('resolveConfig: returns null for an unparseable URL');
  } else {
    fail('resolveConfig should return null for an unparseable URL');
  }

  // An `api:` override pointing straight at one of the endpoints this module
  // itself builds (rather than at the brand root or /search/) must not
  // double the segment onto the derived base (e.g. …/tile-search-results/
  // tile-search-results/).
  const brandTileEndpoint = resolveConfig({ name: 'Bluebeam', api: 'https://careers.nemetschek.com/Bluebeam/tile-search-results/' });
  if (brandTileEndpoint.base === 'https://careers.nemetschek.com/Bluebeam' && brandTileEndpoint.tileApi === 'https://careers.nemetschek.com/Bluebeam/tile-search-results/') {
    pass('resolveConfig: api: pointing at tile-search-results/ directly does not double the segment (#2010)');
  } else {
    fail(`resolveConfig tile-endpoint-as-api wrong: base=${brandTileEndpoint.base} tileApi=${brandTileEndpoint.tileApi}`);
  }
  const brandJobsEndpoint = resolveConfig({ name: 'Bluebeam', api: 'https://careers.nemetschek.com/Bluebeam/services/recruiting/v1/jobs' });
  if (brandJobsEndpoint.base === 'https://careers.nemetschek.com/Bluebeam' && brandJobsEndpoint.jobsApi === 'https://careers.nemetschek.com/Bluebeam/services/recruiting/v1/jobs') {
    pass('resolveConfig: api: pointing at services/recruiting/v1/jobs directly does not double the segment (#2010)');
  } else {
    fail(`resolveConfig jobs-endpoint-as-api wrong: base=${brandJobsEndpoint.base} jobsApi=${brandJobsEndpoint.jobsApi}`);
  }

  // A /go/<Category>/<id>/ saved-search page copied from a careers site is not a
  // brand prefix: it must resolve to the tenant root, where the tile endpoint
  // answers, not to .../go/<Category>/<id>/tile-search-results/ (200, zero tiles).
  const goRoot = 'https://jobs.canadalife.com';
  for (const [label, url] of [
    ['category page', `${goRoot}/go/All-Jobs/9170201/`],
    ['category page with a locale query', `${goRoot}/go/All-Jobs/9170201/?locale=en_US`],
    ['paginated category page', `${goRoot}/go/All-Jobs/9170201/25/`],
    ['category page without a trailing slash', `${goRoot}/go/All-Jobs/9170201`],
  ]) {
    const go = resolveConfig({ name: 'Canada Life', careers_url: url });
    if (go.base === goRoot && go.tileApi === `${goRoot}/tile-search-results/` && go.jobsApi === `${goRoot}/services/recruiting/v1/jobs`) {
      pass(`resolveConfig: /go/<Category>/<id>/ ${label} resolves to the tenant root`);
    } else {
      fail(`resolveConfig /go/ ${label} wrong: base=${go.base} tileApi=${go.tileApi}`);
    }
  }
  const brandGo = resolveConfig({ name: 'Bluebeam', careers_url: 'https://careers.nemetschek.com/Bluebeam/go/Sales/123/' });
  if (brandGo.base === 'https://careers.nemetschek.com/Bluebeam' && brandGo.tileApi === 'https://careers.nemetschek.com/Bluebeam/tile-search-results/') {
    pass('resolveConfig: a brand segment in front of /go/<Category>/<id>/ is kept');
  } else {
    fail(`resolveConfig brand + /go/ wrong: base=${brandGo.base} tileApi=${brandGo.tileApi}`);
  }
  // A posting page copied as careers_url resolves to the tenant root too: RMK's
  // /job/<Title>/<id>/ and CSB's /job/<Title>/<id>-<locale> (the shape the
  // SAP-hosted *.jobs.hr.cloud.sap sites serve), with a brand segment kept.
  const sapRoot = 'https://acme.jobs.hr.cloud.sap';
  for (const [label, url, want] of [
    ['CSB posting page', `${sapRoot}/job/Berlin-Engineer/9752-de_DE`, sapRoot],
    ['RMK posting page', `${goRoot}/job/Toronto-Analyst-ON/1234567/`, goRoot],
    ['brand posting page', 'https://careers.nemetschek.com/Bluebeam/job/Sales-Rep/123/', 'https://careers.nemetschek.com/Bluebeam'],
  ]) {
    const job = resolveConfig({ name: 'X', careers_url: url });
    if (job.base === want && job.tileApi === `${want}/tile-search-results/`) {
      pass(`resolveConfig: ${label} resolves to the board root`);
    } else {
      fail(`resolveConfig ${label} wrong: base=${job.base} tileApi=${job.tileApi}`);
    }
  }
  // A path that only names a job section, with no posting id, is left alone.
  const jobSection = resolveConfig({ name: 'X', careers_url: 'https://careers.example.com/Brand/job/' });
  if (jobSection.base === 'https://careers.example.com/Brand/job') {
    pass('resolveConfig: a /job/ path without a posting id is kept');
  } else {
    fail(`resolveConfig /job/ section wrong: base=${jobSection.base}`);
  }
  // Only a /go/ page is stripped: a brand whose own name is "go", or a path that
  // merely contains /go/, must be left alone.
  const goBrand = resolveConfig({ name: 'X', careers_url: 'https://careers.example.com/go/' });
  const goDeep = resolveConfig({ name: 'X', careers_url: 'https://careers.example.com/Brand/go/jobs/' });
  if (goBrand.base === 'https://careers.example.com/go' && goDeep.base === 'https://careers.example.com/Brand/go/jobs') {
    pass('resolveConfig: a path that is not /go/<Category>/<numeric id>/ is left alone');
  } else {
    fail(`resolveConfig over-stripped a non-category /go/ path: ${goBrand.base} | ${goDeep.base}`);
  }

  // detect() — literal SF hosts auto-claim; branded RMK hosts (jobs.zf.com) do
  // NOT (they carry no "successfactors" string and rely on explicit provider:).
  if (sf.detect({ name: 'X', careers_url: 'https://acme.successfactors.eu/careers' })) {
    pass('successfactors.detect() claims a *.successfactors.eu URL');
  } else {
    fail('successfactors.detect() should claim *.successfactors.eu');
  }
  if (sf.detect({ name: 'X', api: 'https://company.jobs2web.com/x' })) {
    pass('successfactors.detect() claims a jobs2web.com URL');
  } else {
    fail('successfactors.detect() should claim jobs2web.com');
  }
  if (sf.detect({ name: 'ZF', careers_url: 'https://jobs.zf.com' }) === null) {
    pass('successfactors.detect() returns null for a branded RMK host (needs explicit provider:)');
  } else {
    fail('successfactors.detect() must not auto-claim branded hosts');
  }
  // SAP-hosted RMK sites: <tenant>.jobs.hr.cloud.sap, one tenant label, same host guard.
  const sapHosted = [
    [{ careers_url: 'https://acme.jobs.hr.cloud.sap/' }, true],
    [{ careers_url: 'https://ACME.Jobs.HR.Cloud.SAP/search/?q=engineer' }, true],
    [{ careers_url: 'https://acme.jobs.hr.cloud.sap./' }, true],
    [{ api: 'https://acme.jobs.hr.cloud.sap/search/' }, true],
    [{ careers_url: 'https://bücher.jobs.hr.cloud.sap/' }, true],
    [{ careers_url: 'https://acme.jobs.hr.cloud.sap:443/' }, true],
    [{ api: 'https://jobs.zf.com', careers_url: 'https://acme.jobs.hr.cloud.sap/' }, false],
    [{ careers_url: 'https://-acme.jobs.hr.cloud.sap/' }, false],
    [{ careers_url: 'https://jobs.hr.cloud.sap/' }, false],
    [{ careers_url: 'https://a.acme.jobs.hr.cloud.sap/' }, false],
    [{ careers_url: 'https://acme-jobs.hr.cloud.sap/' }, false],
    [{ careers_url: 'https://acme.jobs.hr.cloud.sap.evil.example/' }, false],
    [{ careers_url: 'https://evil.example/acme.jobs.hr.cloud.sap/' }, false],
    [{ careers_url: 'http://acme.jobs.hr.cloud.sap/' }, false],
    [{ careers_url: 'https://user:pw@acme.jobs.hr.cloud.sap/' }, false],
    [{ careers_url: 'https://acme.jobs.hr.cloud.sap:8443/' }, false],
  ];
  const sapWrong = sapHosted.filter(([e, want]) => (sf.detect({ name: 'X', ...e }) !== null) !== want);
  if (sapWrong.length === 0) {
    pass('successfactors.detect() claims <tenant>.jobs.hr.cloud.sap and refuses nested, bare, lookalike, http, credential and non-default port URLs');
  } else {
    fail(`successfactors.detect() wrong for: ${sapWrong.map(([e]) => e.careers_url || e.api).join(', ')}`);
  }
  const sapHit = sf.detect({ name: 'X', careers_url: '  https://acme.jobs.hr.cloud.sap/  ' });
  const sapDot = sf.detect({ name: 'X', careers_url: 'https://acme.jobs.hr.cloud.sap./' });
  if (sapHit?.url === 'https://acme.jobs.hr.cloud.sap/' && sapDot?.url === 'https://acme.jobs.hr.cloud.sap./') {
    pass('successfactors.detect() returns the jobs.hr.cloud.sap URL trimmed, otherwise as given');
  } else {
    fail(`successfactors.detect() jobs.hr.cloud.sap url wrong: ${JSON.stringify(sapHit)}`);
  }

  // cityFromSlug — recover the city prefix from an RMK /job/{City}-{Title}-{code}/ slug.
  if (cityFromSlug('/job/Hyderabad-Specialist-Low-Level-Driver-Development-TG-500032/1399717233/', 'Specialist -Low Level Driver Development') === 'Hyderabad') {
    pass('cityFromSlug extracts a single-word city');
  } else {
    fail(`cityFromSlug single-word wrong: ${cityFromSlug('/job/Hyderabad-Specialist-Low-Level-Driver-Development-TG-500032/1399717233/', 'Specialist -Low Level Driver Development')}`);
  }
  // Multi-word city (Levallois-Perret) — anchoring on the title's first two
  // words means the full city prefix survives, not just the first token.
  if (cityFromSlug('/job/Levallois-Perret-Data-Management-Engagement-Architect-92300/1400945133/', 'Data Management Engagement Architect') === 'Levallois Perret') {
    pass('cityFromSlug extracts a multi-word city');
  } else {
    fail(`cityFromSlug multi-word wrong: ${cityFromSlug('/job/Levallois-Perret-Data-Management-Engagement-Architect-92300/1400945133/', 'Data Management Engagement Architect')}`);
  }
  // Accented title (Ingénieur) — unicode word matching keeps the anchor intact.
  // The title starts on a whole slug word, not on letters inside the city; its end can run on where the slug drops a "/".
  for (const [slugPath, title, want] of [
    ['/job/Detroit-IT/123/', 'IT', 'Detroit'],
    ['/job/Detroit-IT-Manager-MI-48201/123/', 'IT Manager', 'Detroit'],
    ['/job/London-SAP-S4HANA-Programme-Test-Manager/123/', 'SAP S/4HANA Programme Test Manager', 'London'],
  ]) {
    const got = cityFromSlug(slugPath, title);
    if (got === want) pass(`cityFromSlug starts on a whole word: ${slugPath}`);
    else fail(`cityFromSlug whole word start: ${slugPath} gave ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }

  if (cityFromSlug('/job/Massy-Ing%C3%A9nieur-Commercial-91743/1351400755/', 'Ingénieur Commercial') === 'Massy') {
    pass('cityFromSlug handles accented (unicode) titles');
  } else {
    fail(`cityFromSlug accented wrong: ${cityFromSlug('/job/Massy-Ing%C3%A9nieur-Commercial-91743/1351400755/', 'Ingénieur Commercial')}`);
  }

  // parseTiles — a compact fragment covering the three things that bit during
  // development: the city-value div (not its "City" label), an &amp; in the
  // data-url path, a slug fallback when no city div is rendered, an entity in
  // the title, desktop/mobile duplication collapsed to one <li>, and a
  // title-less tile that must be dropped.
  const jobBase = 'https://jobs.example.com';
  const fragment = `
    <ul>
      <li class="job-tile job-id-111 job-row-index-1" data-url="/job/Schweinfurt-Ferienarbeiter-97421/111/">
        <a class="jobTitle-link fontcolorx" href="/job/Schweinfurt-Ferienarbeiter-97421/111/">Ferienarbeiter (m&#47;w&#47;d)</a>
        <div id="job-111-desktop-section-city" class="section-field city">
          <span id="job-111-desktop-section-city-label" aria-describedby="job-111-desktop-section-city-value" class="section-label sr-only">City</span>
          <div id="job-111-desktop-section-city-value">Schweinfurt                 </div>
        </div>
      </li>
      <li class="job-tile job-id-222 job-row-index-2" data-url="/job/Palo-Alto-Program-&amp;-Release-Manager-CA-94304/222/">
        <a class="jobTitle-link fontcolorx" href="/x">Program &amp; Release Manager</a>
      </li>
      <li class="job-tile job-id-333 job-row-index-3" data-url="/job/no-title/333/">
      </li>
    </ul>`;
  const parsed = parseTiles(fragment, jobBase);

  if (parsed.length === 2) pass('parseTiles returns 2 jobs (title-less tile dropped)');
  else fail(`parseTiles returned ${parsed.length} jobs, expected 2`);

  const j1 = parsed.find((j) => j.url.includes('/111/'));
  if (j1 && j1.title === 'Ferienarbeiter (m/w/d)') pass('parseTiles decodes entity in title');
  else fail(`parseTiles title wrong: ${JSON.stringify(j1 && j1.title)}`);
  if (j1 && j1.location === 'Schweinfurt') pass('parseTiles reads the city-value div, not the "City" label');
  else fail(`parseTiles city wrong: ${JSON.stringify(j1 && j1.location)}`);
  if (j1 && j1.url === 'https://jobs.example.com/job/Schweinfurt-Ferienarbeiter-97421/111/') pass('parseTiles builds an absolute URL from data-url');
  else fail(`parseTiles url wrong: ${JSON.stringify(j1 && j1.url)}`);

  const j2 = parsed.find((j) => j.url.includes('/222/'));
  if (j2 && j2.url === 'https://jobs.example.com/job/Palo-Alto-Program-&-Release-Manager-CA-94304/222/') {
    pass('parseTiles decodes &amp; in the data-url path');
  } else {
    fail(`parseTiles &amp; url wrong: ${JSON.stringify(j2 && j2.url)}`);
  }
  if (j2 && j2.location === 'Palo Alto') pass('parseTiles falls back to slug city when no city div is present');
  else fail(`parseTiles slug-fallback city wrong: ${JSON.stringify(j2 && j2.location)}`);

  // Empty fragment (MTU's zero-req case) → no jobs, no throw.
  if (parseTiles('<!DOCTYPE html>', jobBase).length === 0) pass('parseTiles returns [] for an empty fragment');
  else fail('parseTiles should return [] for an empty fragment');

  // ── CSB (Career Site Builder) strategy — JSON jobs API ────────────────────
  const { extractLocales, parseCsbDate, cleanCsbLocation, parseCsbJobs } = successfactorsModule;

  // extractLocales — pull the language-switcher locales from a /search/ page,
  // deduped and priority-ordered (de_DE, en_US first; then alphabetical).
  const switcherHtml =
    '<a href="/search/?q=&amp;startrow=0&amp;locale=fr_FR">FR</a>' +
    '<a href="/search/?q=&amp;startrow=0&amp;locale=en_US">EN</a>' +
    '<a href="/search/?q=&amp;startrow=0&amp;locale=de_DE">DE</a>' +
    '<a href="/search/?q=&amp;startrow=0&amp;locale=de_DE">DE dup</a>';
  const locs = extractLocales(switcherHtml);
  if (JSON.stringify(locs) === JSON.stringify(['de_DE', 'en_US', 'fr_FR'])) {
    pass('extractLocales dedups and priority-orders (de_DE, en_US, then alpha)');
  } else {
    fail(`extractLocales wrong: ${JSON.stringify(locs)}`);
  }
  if (extractLocales('<p>no locales here</p>').length === 0) pass('extractLocales returns [] when the page carries none');
  else fail('extractLocales should return [] for a page with no locale links');

  // The date format follows the query locale: BMW's fr_FR and pt_BR pages send
  // D/M/YYYY with slashes, and hu_HU sends "YYYY. MM. DD.".
  {
    const rec = (id, d) => ({ response: { id, unifiedStandardTitle: `Role ${id}`, unifiedStandardStart: d } });
    const posted = (d, locale) => parseCsbJobs({ jobSearchResult: [rec('1', d)] }, { origin: 'https://jobs.example.com' }, locale)[0].postedAt;
    const got = [
      posted('05/10/2026', 'fr_FR'),
      posted('13/10/2026', 'pt_BR'),
      posted('2025. 07. 03.', 'hu_HU'),
      posted('6/18/26', 'en_US'),
    ];
    const want = [Date.UTC(2026, 9, 5), Date.UTC(2026, 9, 13), Date.UTC(2025, 6, 3), Date.UTC(2026, 5, 18)];
    if (JSON.stringify(got) === JSON.stringify(want)) pass('parseCsbJobs reads the posting date in the query locale order');
    else fail(`parseCsbJobs locale dates wrong: ${JSON.stringify(got.map((t) => (t ? new Date(t).toISOString().slice(0, 10) : t)))}`);
  }
  // parseCsbDate — locale-dependent short date; separator infers field order.
  if (parseCsbDate('6/18/26') === Date.UTC(2026, 5, 18)) pass('parseCsbDate reads US M/D/YY');
  else fail(`parseCsbDate US wrong: ${parseCsbDate('6/18/26')}`);
  if (parseCsbDate('20.11.23') === Date.UTC(2023, 10, 20)) pass('parseCsbDate reads European D.M.YY (dots)');
  else fail(`parseCsbDate DE wrong: ${parseCsbDate('20.11.23')}`);
  if (parseCsbDate('garbage') === undefined && parseCsbDate('13/40/99') === undefined && parseCsbDate('') === undefined) {
    pass('parseCsbDate returns undefined for junk / out-of-range / empty');
  } else {
    fail('parseCsbDate should reject junk, out-of-range, and empty input');
  }

  // cleanCsbLocation — array of "City, CC, ZIP<br/>" strings → joined, stripped.
  if (cleanCsbLocation(['Karlovy Vary, CZE, 36004<br/>']) === 'Karlovy Vary, CZE, 36004') pass('cleanCsbLocation strips trailing <br/>');
  else fail(`cleanCsbLocation single wrong: ${JSON.stringify(cleanCsbLocation(['Karlovy Vary, CZE, 36004<br/>']))}`);
  if (cleanCsbLocation(['Munich<br/>', 'Berlin<br/>']) === 'Munich / Berlin') pass('cleanCsbLocation joins multiple locations with " / "');
  else fail(`cleanCsbLocation multi wrong: ${JSON.stringify(cleanCsbLocation(['Munich<br/>', 'Berlin<br/>']))}`);
  if (cleanCsbLocation(undefined) === '' && cleanCsbLocation([]) === '') pass('cleanCsbLocation tolerates missing/empty location');
  else fail('cleanCsbLocation should return "" for missing/empty input');

  // The jobs API appends a trailing comma ("City, Region, Country, ").
  // clean() alone would keep it, so cleanCsbLocation trims it after clean().
  // Interior commas and a trailing postal code stay.
  const commaCases = [
    [['Karlovy Vary, CZE, 36004,'], 'Karlovy Vary, CZE, 36004'],
    [['Bend, OR, USA, '], 'Bend, OR, USA'],
    [['Oslo, NOR,'], 'Oslo, NOR'],
    [['Columbus, OH, USA,<br/>'], 'Columbus, OH, USA'],
    [['Bend, OR, USA, ', 'Oslo, NOR,'], 'Bend, OR, USA / Oslo, NOR'],
  ];
  const commaBad = commaCases.filter(([raw, want]) => cleanCsbLocation(raw) !== want)
    .map(([raw, want]) => `${JSON.stringify(raw)} => ${JSON.stringify(cleanCsbLocation(raw))} (wanted ${JSON.stringify(want)})`);
  if (commaBad.length === 0) pass('cleanCsbLocation strips a trailing comma and keeps interior commas');
  else fail(`cleanCsbLocation trailing comma: ${commaBad.join('; ')}`);

  // parseCsbJobs — map the {response:{…}} records; build {id}-{locale} URLs and
  // sanitize the cosmetic slug (HTML entities, URL-structural chars).
  const csbJson = {
    totalJobs: 3,
    jobSearchResult: [
      { response: { id: '31099', unifiedStandardTitle: 'Analytical Lab Technician', unifiedUrlTitle: 'Analytical-Lab-Technician', jobLocationShort: ['Anyang, KOR, 14058<br/>'], unifiedStandardStart: '6/18/26' } },
      { response: { id: '1283', unifiedStandardTitle: 'Senior Expert Mergers & Acquisitions (m/f/d)', unifiedUrlTitle: 'Senior-Expert-Mergers-&amp;-Acquisitions-%28mfd%29', jobLocationShort: ['Munich<br/>'], unifiedStandardStart: '4/21/26' } },
      { response: { id: '', unifiedStandardTitle: 'No ID — dropped', unifiedUrlTitle: 'x' } },
      { response: { id: '999', unifiedStandardTitle: '', unifiedUrlTitle: 'no-title-dropped' } },
    ],
  };
  const csbCfg = { origin: 'https://jobs.example.com' };
  const csbJobs = parseCsbJobs(csbJson, csbCfg, 'en_US');
  if (csbJobs.length === 2) pass('parseCsbJobs drops records missing id or title');
  else fail(`parseCsbJobs returned ${csbJobs.length}, expected 2`);
  const c1 = csbJobs[0];
  if (c1 && c1.url === 'https://jobs.example.com/job/Analytical-Lab-Technician/31099-en_US') pass('parseCsbJobs builds {origin}/job/{slug}/{id}-{locale}');
  else fail(`parseCsbJobs url wrong: ${JSON.stringify(c1 && c1.url)}`);
  if (c1 && c1.location === 'Anyang, KOR, 14058') pass('parseCsbJobs cleans jobLocationShort');
  else fail(`parseCsbJobs location wrong: ${JSON.stringify(c1 && c1.location)}`);
  // A trailing comma is a location artifact. A title can end in a comma for
  // real, and titles get only clean(), so the comma trim in cleanCsbLocation
  // must not reach them.
  const commaParsed = parseCsbJobs({
    jobSearchResult: [{
      response: {
        id: '9001',
        unifiedStandardTitle: 'Ops Lead,',
        unifiedUrlTitle: 'Ops-Lead',
        jobLocationShort: ['Bend, OR, USA, '],
        unifiedStandardStart: '10/1/26',
      },
    }],
  }, csbCfg, 'en_US');
  if (commaParsed[0]?.location === 'Bend, OR, USA' && commaParsed[0]?.title === 'Ops Lead,') {
    pass('parseCsbJobs strips a trailing location comma and leaves a title comma');
  } else {
    fail(`parseCsbJobs comma row: ${JSON.stringify(commaParsed[0])}`);
  }
  if (c1 && c1.postedAt === Date.UTC(2026, 5, 18)) pass('parseCsbJobs sets postedAt from unifiedStandardStart');
  else fail(`parseCsbJobs postedAt wrong: ${JSON.stringify(c1 && c1.postedAt)}`);
  const c2 = csbJobs[1];
  if (c2 && !/[?#&]|&amp;/.test(new URL(c2.url).pathname)) pass('parseCsbJobs sanitizes &amp; / URL-structural chars out of the slug');
  else fail(`parseCsbJobs slug not sanitized: ${JSON.stringify(c2 && c2.url)}`);

  // parseCsbJobs (#2010): a brand-scoped cfg.base (from resolveConfig) must
  // flow into the built job URL, for a hypothetical multi-brand CSB tenant.
  const csbBrandCfg = { origin: 'https://careers.example.com', base: 'https://careers.example.com/Acme' };
  const csbBrandJobs = parseCsbJobs(csbJson, csbBrandCfg, 'en_US');
  if (csbBrandJobs[0]?.url === 'https://careers.example.com/Acme/job/Analytical-Lab-Technician/31099-en_US') {
    pass('parseCsbJobs uses cfg.base (brand-scoped) when present (#2010)');
  } else {
    fail(`parseCsbJobs did not honor cfg.base: ${JSON.stringify(csbBrandJobs[0]?.url)}`);
  }

  // Regression (#1639 lineage) — a numeric entity above U+10FFFF must not throw
  // RangeError out of the whole parse. The local decodeEntities copy guarded
  // only with Number.isFinite (no `<= 0x10FFFF` / surrogate check), so ONE
  // adversarial/malformed entity (&#99999999;, &#xFFFFFFFF;) crashed the entire
  // provider parse and scan.mjs's per-company catch dropped EVERY posting for
  // that run. parseTiles now routes through the shared guarded decoder, which
  // degrades an out-of-range or lone-surrogate entity to literal text while
  // still decoding valid ones (&amp;).
  {
    const badFrag2 = `<ul>
      <li class="job-tile job-id-9001" data-url="/job/City-Bad-Entity/9001/">
        <a class="jobTitle-link fontcolorx" href="/x">Overflow &#99999999; &amp; Hex &#xFFFFFFFF; Surrogate &#xD800;</a>
      </li>
    </ul>`;
    let badTiles, badThrew = null;
    try { badTiles = parseTiles(badFrag2, 'https://jobs.example.com'); } catch (e) { badThrew = e; }
    if (badThrew) fail(`successfactors.parseTiles() threw ${badThrew.name} on an out-of-range numeric entity (unguarded String.fromCodePoint): ${badThrew.message}`);
    else if (badTiles.length === 1 && badTiles[0].title === 'Overflow &#99999999; & Hex &#xFFFFFFFF; Surrogate &#xD800;') pass('successfactors.parseTiles() tolerates out-of-range / surrogate entities, degrading them to literal text while still decoding &amp; (no RangeError crash)');
    else fail(`successfactors.parseTiles() out-of-range entity wrong: ${JSON.stringify(badTiles)}`);
  }
  // CSB: when every locale fails without one successful jobs-API request, the
  // board is unreachable, not empty. fetch() must throw so scan/portal-health
  // record a failure instead of "live but empty".
  {
    let csbErr = null;
    let csbCalls = 0;
    try {
      await sf.fetch(
        { name: 'DeadCo', careers_url: 'https://careers.deadco.example', sfVariant: 'csb' },
        {
          sleep: async () => {},
          fetchText: async () => { throw new Error('discovery down'); }, // locale discovery is best-effort
          // Each locale fails with a DISTINCT message so the assertion below
          // pins WHICH failure fetch() surfaces, not merely THAT it throws.
          fetchJson: async () => { csbCalls++; throw new Error(`jobs api down (call ${csbCalls})`); },
        },
      );
    } catch (err) {
      csbErr = err;
    }
    // Discovery is down, so both default locales (de_DE, en_US) are tried and
    // fail → 2+ calls; the surfaced error must be the FIRST locale's, pinning
    // the deterministic firstErr retention.
    if (csbErr?.message === 'jobs api down (call 1)' && csbCalls >= 2) {
      pass('successfactors CSB fetch() throws the FIRST locale failure when every locale fails (dead board ≠ empty board, deterministic error)');
    } else {
      fail(`successfactors CSB fetch() wrong: ${csbErr ? `threw "${csbErr.message}"` : 'swallowed an all-locales failure into []'} after ${csbCalls} jobs-API calls`);
    }
  }
  // Dispatcher default path (NO sfVariant): a healthy RMK tenant with zero
  // postings triggers the post-RMK CSB probe. The probe failing on every
  // locale must NOT throw — RMK already answered, so the board is reachable
  // and legitimately empty, not a dead slug.
  {
    let probeErr = null;
    let probeJobs = null;
    let probeCalls = 0;
    try {
      probeJobs = await sf.fetch(
        { name: 'EmptyCo', careers_url: 'https://jobs.emptyco.example' },
        {
          sleep: async () => {},
          // Serves both the RMK tile endpoint (healthy 200, zero tiles) and
          // the best-effort /search/ locale discovery.
          fetchText: async () => '<!DOCTYPE html>',
          fetchJson: async () => { probeCalls++; throw new Error('no CSB endpoint on this tenant'); },
        },
      );
    } catch (err) {
      probeErr = err;
    }
    // probeCalls >= 1 pins that the CSB probe actually RAN — an empty array
    // straight off the RMK path would otherwise pass this test vacuously.
    if (!probeErr && Array.isArray(probeJobs) && probeJobs.length === 0 && probeCalls >= 1) {
      pass('successfactors fetch() without sfVariant: empty RMK + failing CSB probe returns [] (healthy empty board ≠ dead slug)');
    } else {
      fail(`successfactors fetch() empty-RMK CSB-probe wrong: ${probeErr ? `threw "${probeErr.message}"` : JSON.stringify(probeJobs)} after ${probeCalls} jobs-API calls`);
    }
  }
  // CSB paging against a server whose default sort reshuffles ties on every
  // request (BMW's live behavior): every posting must still come back.
  {
    const ids = Array.from({ length: 25 }, (_, i) => String(1000 + i));
    const rec = (id) => ({ response: { id, unifiedStandardTitle: `Role ${id}`, unifiedUrlTitle: `Role-${id}` } });
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    let dateCalls = 0;
    const jobs = await sf.fetch(
      { name: 'ShuffleCo', careers_url: 'https://jobs.shuffleco.example', sfVariant: 'csb' },
      {
        sleep: async () => {},
        fetchText: async () => '<a href="/search/?locale=en_US">en</a>',
        fetchJson: async (_url, opts) => {
          const { pageNumber, sortBy } = JSON.parse(opts.body);
          let order;
          if (sortBy === 'date') {
            dateCalls++;
            order = [...ids];
            if (dateCalls <= 3 && pageNumber === 1) order[10] = order[9];
          } else {
            order = [...ids].sort(() => rand() - 0.5);
          }
          return { totalJobs: ids.length, jobSearchResult: order.slice(pageNumber * 10, pageNumber * 10 + 10).map(rec) };
        },
      },
    );
    const got = new Set(jobs.map((j) => j.url.split('/').pop().split('-')[0]));
    if (got.size === 25 && jobs.length === 25) pass('successfactors CSB returns every posting when the server reshuffles page order');
    else fail(`successfactors CSB lost postings under unstable paging: ${got.size} of 25`);
  }
  {
    let inFlight = 0;
    let peak = 0;
    const pagesAsked = [];
    const jobs = await sf.fetch(
      { name: 'ParallelCo', careers_url: 'https://careers.parallelco.example', sfVariant: 'csb' },
      {
        sleep: async () => {},
        fetchText: async () => '<a href="/search/?q=&startrow=0&locale=de_DE">de</a>',
        fetchJson: async (_url, opts) => {
          const { pageNumber } = JSON.parse(opts.body);
          pagesAsked.push(pageNumber);
          inFlight++;
          peak = Math.max(peak, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 5));
          inFlight--;
          const count = Math.max(0, Math.min(10, 125 - pageNumber * 10));
          return {
            totalJobs: 125,
            jobSearchResult: Array.from({ length: count }, (_, i) => ({ response: { id: String(pageNumber * 10 + i), unifiedStandardTitle: `Role ${pageNumber * 10 + i}`, unifiedUrlTitle: 'Role' } })),
          };
        },
      },
    );
    if (jobs.length === 125 && pagesAsked.length === 13 && peak === 6 && jobs[0].title === 'Role 0' && jobs[124].title === 'Role 124') {
      pass('successfactors CSB fetch() asks for the pages after page 0 six at a time and keeps board order');
    } else {
      fail(`successfactors CSB parallel pages: ${jobs.length} jobs, ${pagesAsked.length} requests, peak ${peak} in flight, first=${jobs[0]?.title} last=${jobs.at(-1)?.title}`);
    }
  }
  // Host guard: supported branded hosts pass; unsafe hosts are rejected before any request.
  {
    const ok = ['https://jobs.sap.com', 'https://jobs.zf.com/search/', 'https://jobs.schaeffler.com', 'https://jobs.hensoldt.net', 'https://careers.te.com/search/', 'https://career5.successfactors.eu/careers', 'https://careers.nemetschek.com/Bluebeam/'];
    const bad = ['http://jobs.zf.com', 'https://localhost', 'https://127.0.0.1', 'https://10.0.0.5', 'https://169.254.169.254/latest', 'https://2130706433', 'https://[::1]', 'https://intranet', 'https://jobs.corp.internal', 'https://user:pw@jobs.zf.com', 'https://jobs.zf.com:8443'];
    const okFail = ok.filter((u) => !successfactorsModule.resolveConfig({ name: 'T', careers_url: u }));
    const badFail = bad.filter((u) => successfactorsModule.resolveConfig({ name: 'T', careers_url: u }));
    let requests = 0;
    let threw = 0;
    for (const u of bad) {
      try { await sf.fetch({ name: 'T', careers_url: u }, { sleep: async () => {}, fetchText: async () => { requests++; return ''; }, fetchJson: async () => { requests++; return {}; } }); } catch { threw++; }
    }
    if (okFail.length === 0 && badFail.length === 0 && requests === 0 && threw === bad.length) pass('successfactors host guard accepts the supported branded hosts and rejects unsafe hosts before any request');
    else fail(`successfactors host guard wrong: okRejected=${okFail}, badAccepted=${badFail}, requests=${requests}, threw=${threw}/${bad.length}`);
  }
  // Pagination ends only on proof of the board's end (providers/_paginate.mjs):
  // no page or job cap. Every fake board below is bigger than the old caps
  // (RMK 40 pages / 1000 jobs, CSB 100 pages per locale).
  {
    const warns = [];
    const origErr = console.error;
    console.error = (...a) => warns.push(a.join(' '));
    const rec = (id) => ({ response: { id, unifiedStandardTitle: `Role ${id}`, unifiedUrlTitle: 'Role' } });
    const csbBoard = (TOTAL, calls, { reportTotal = true } = {}) => ({
      sleep: async () => {},
      fetchText: async (u) => (/tile-search/.test(u) ? '<!DOCTYPE html>' : '<a href="/search/?locale=en_US">en</a>'),
      fetchJson: async (_u, opts) => {
        const { pageNumber } = JSON.parse(opts.body);
        calls.n++;
        const n = Math.max(0, Math.min(10, TOTAL - pageNumber * 10));
        return { ...(reportTotal ? { totalJobs: TOTAL } : {}), jobSearchResult: Array.from({ length: n }, (_, i) => rec(String(pageNumber * 10 + i))) };
      },
    });
    const tilePage = (startrow, n = 25) => Array.from({ length: n }, (_, i) => `<li class="job-tile job-id-${startrow + i}"><a data-url="/job/x/${startrow + i}/" class="jobTitle-link" href="#">Role ${startrow + i}</a></li>`).join('');
    const rmkBoard = (TOTAL, calls, { wrap = false } = {}) => ({
      sleep: async () => {},
      fetchText: async (u) => {
        calls.n++;
        if (!/tile-search/.test(u)) return ''; // the /search/ page, which lists no locale here
        let r = Number(new URL(u).searchParams.get('startrow'));
        if (r >= TOTAL) { if (!wrap) return ''; r %= TOTAL; }
        return tilePage(r, Math.min(25, TOTAL - r));
      },
    });
    try {
      // CSB: 5,000 postings (old default stopped at 1,000) read whole, no warning.
      let calls = { n: 0 };
      let jobs = await sf.fetch({ name: 'BigCsb', careers_url: 'https://careers.bigcsb.example', sfVariant: 'csb' }, csbBoard(5000, calls));
      if (jobs.length === 5000 && new Set(jobs.map((j) => j.url)).size === 5000 && calls.n === 501 && warns.length === 0 && !boardTruncation(jobs)) pass('successfactors CSB reads a 5,000-posting board whole (ends on the empty page past it), no warning');
      else fail(`successfactors CSB big board wrong: ${jobs.length} jobs, ${calls.n} calls, warns=${JSON.stringify(warns)}`);
      // CSB with no total: ends on the short last page.
      warns.length = 0; calls = { n: 0 };
      jobs = await sf.fetch({ name: 'NoTotal', careers_url: 'https://careers.nototal.example', sfVariant: 'csb' }, csbBoard(2345, calls, { reportTotal: false }));
      if (jobs.length === 2345 && warns.length === 0 && !boardTruncation(jobs)) pass('successfactors CSB without a total ends on the short last page, whole board');
      else fail(`successfactors CSB no-total wrong: ${jobs.length} jobs, warns=${JSON.stringify(warns)}`);

      // RMK: 5,000 tiles (old cap 40 pages = 1,000) read whole; the walk ends on the empty page.
      warns.length = 0; calls = { n: 0 };
      jobs = await sf.fetch({ name: 'BigRmk', careers_url: 'https://jobs.bigrmk.example' }, rmkBoard(5000, calls));
      if (jobs.length === 5000 && calls.n === 202 && warns.length === 0 && !boardTruncation(jobs)) pass('successfactors RMK reads a 5,000-posting board whole and ends on the empty page');
      else fail(`successfactors RMK big board wrong: ${jobs.length} jobs, ${calls.n} calls, warns=${JSON.stringify(warns)}`);
      // RMK board that wraps around past its end: ends on a page of seen ids.
      warns.length = 0; calls = { n: 0 };
      jobs = await sf.fetch({ name: 'WrapRmk', careers_url: 'https://jobs.wraprmk.example' }, rmkBoard(1300, calls, { wrap: true }));
      if (jobs.length === 1300 && calls.n === 54 && warns.length === 0) pass('successfactors RMK board that wraps past its end stops on a page of already-seen ids');
      else fail(`successfactors RMK wrap wrong: ${jobs.length} jobs, ${calls.n} calls, warns=${JSON.stringify(warns)}`);
      // RMK asks for the total order (sortColumn=id): the default order overlaps pages.
      const urls = [];
      await sf.fetch({ name: 'Sorted', careers_url: 'https://jobs.sorted.example' }, { sleep: async () => {}, fetchText: async (u) => { urls.push(u); return ''; }, fetchJson: async () => ({ totalJobs: 0, jobSearchResult: [] }) });
      const tileUrl = new URL(urls.find((u) => /tile-search/.test(u)));
      if (tileUrl.searchParams.get('sortColumn') === 'id' && tileUrl.searchParams.get('sortDirection') === 'asc') pass('successfactors RMK requests the stable sortColumn=id order');
      else fail(`successfactors RMK sort missing: ${tileUrl}`);

      // max_pages / max_jobs on the entry are an explicit sample: honoured, and reported as a partial read.
      warns.length = 0; calls = { n: 0 };
      jobs = await sf.fetch({ name: 'Sampled', careers_url: 'https://jobs.sampled.example', max_pages: 3 }, rmkBoard(5000, calls));
      const t = boardTruncation(jobs);
      if (jobs.length === 75 && calls.n === 4 && t?.reason === 'entry-limit' && warns.length === 1 && /Sampled partly read \(entry-limit/.test(warns[0])) pass('successfactors entry max_pages is a reported partial read (entry-limit), never a silent one');
      else fail(`successfactors entry limit wrong: ${jobs.length} jobs, ${calls.n} calls, t=${JSON.stringify(t)}, warns=${JSON.stringify(warns)}`);
      warns.length = 0; calls = { n: 0 };
      jobs = await sf.fetch({ name: 'SampledJobs', careers_url: 'https://careers.sj.example', sfVariant: 'csb', max_jobs: 500 }, csbBoard(5000, calls));
      if (jobs.length === 500 && boardTruncation(jobs)?.reason === 'entry-limit' && warns.length === 1) pass('successfactors entry max_jobs is a reported partial read');
      else fail(`successfactors entry max_jobs wrong: ${jobs.length} jobs, warns=${JSON.stringify(warns)}`);
      // A health probe (ctx.maxPages) reads one page, silently.
      warns.length = 0; calls = { n: 0 };
      jobs = await sf.fetch({ name: 'Probe', careers_url: 'https://jobs.probe.example' }, { ...rmkBoard(5000, calls), maxPages: 1 });
      if (jobs.length === 25 && calls.n === 1 && warns.length === 0 && !boardTruncation(jobs)) pass('successfactors RMK probe honors ctx.maxPages without a warning');
      else fail(`successfactors RMK probe wrong: ${jobs.length} jobs, ${calls.n} calls, warns=${JSON.stringify(warns)}`);

      // The CSB probe after an empty RMK board warns nothing on an empty board, and reads a CSB board whole.
      warns.length = 0;
      jobs = await sf.fetch({ name: 'EmptyRmk', careers_url: 'https://jobs.emptyrmk.example' }, { sleep: async () => {}, fetchText: async () => '<!DOCTYPE html>', fetchJson: async () => ({ totalJobs: 0, jobSearchResult: [] }) });
      if (jobs.length === 0 && warns.length === 0) pass('successfactors CSB probe after an empty RMK board warns nothing');
      else fail(`successfactors CSB probe warned: warns=${JSON.stringify(warns)}`);
      warns.length = 0; calls = { n: 0 };
      jobs = await sf.fetch({ name: 'AutoCsb', careers_url: 'https://careers.autocsb.example' }, csbBoard(1234, calls));
      if (jobs.length === 1234 && warns.length === 0 && calls.n === 124) pass('successfactors unflagged CSB entry (empty RMK) is read whole in one pass, no second read');
      else fail(`successfactors auto-CSB wrong: ${jobs.length} jobs, ${calls.n} calls, warns=${JSON.stringify(warns)}`);
      // Short last page and an overstated total are the board's own end, not a partial read.
      warns.length = 0;
      jobs = await sf.fetch({ name: 'Over', careers_url: 'https://careers.over.example', sfVariant: 'csb' }, { sleep: async () => {}, fetchText: async () => '', fetchJson: async (_u, o) => { const pn = JSON.parse(o.body).pageNumber; return { totalJobs: 5000, jobSearchResult: pn === 0 ? Array.from({ length: 4 }, (_, i) => rec(String(i))) : [] }; } });
      if (jobs.length === 4 && warns.length === 0 && !boardTruncation(jobs)) pass('successfactors CSB: a short page ends the read despite an overstated total');
      else fail(`successfactors CSB overstated total wrong: ${jobs.length} jobs, warns=${JSON.stringify(warns)}`);
      // A page that fails mid-walk keeps what was read and reports it as partial.
      warns.length = 0;
      let n = 0;
      jobs = await sf.fetch({ name: 'Flaky', careers_url: 'https://careers.flaky.example', sfVariant: 'csb' }, { sleep: async () => {}, fetchText: async () => '', fetchJson: async (_u, o) => { n++; const pn = JSON.parse(o.body).pageNumber; if (pn === 2) throw new Error('boom'); return { totalJobs: 100, jobSearchResult: Array.from({ length: 10 }, (_, i) => rec(String(pn * 10 + i))) }; } });
      // Page 2 fails; pages 0-1 and the in-flight siblings 3-6 are kept.
      if (jobs.length === 60 && boardTruncation(jobs)?.reason === 'fetch-error' && warns.length === 1) pass('successfactors a mid-walk failure keeps the pages read (and their fetched siblings) and reports fetch-error');
      else fail(`successfactors mid-walk failure wrong: ${jobs.length} jobs, t=${JSON.stringify(boardTruncation(jobs))}, warns=${JSON.stringify(warns)}`);
      // The same CSB id under two locales is one posting.
      let m = 0;
      jobs = await sf.fetch({ name: 'SameId', careers_url: 'https://careers.sameid.example', sfVariant: 'csb' }, { sleep: async () => {}, fetchText: async () => '<a href="/search/?locale=en_US">en</a><a href="/search/?locale=de_DE">de</a>', fetchJson: async (_u, o) => { m++; const loc = JSON.parse(o.body).locale; return { totalJobs: 1, jobSearchResult: [{ response: { id: '7', unifiedStandardTitle: loc === 'de_DE' ? 'Rolle 7' : 'Role 7', unifiedUrlTitle: 'Slug' } }] }; } });
      if (jobs.length === 1) pass('successfactors dedups a CSB id across locales');
      else fail(`successfactors CSB locale dedup wrong: ${jobs.length} jobs`);
      // RMK walks by source rows: a malformed tile neither ends the walk nor shifts the next offset.
      const asked = [];
      const bad2 = (id) => `<li class="job-tile job-id-${id}"><a data-url="/job/x/${id}/" href="#"></a></li>`;
      jobs = await sf.fetch({ name: 'Malformed', careers_url: 'https://jobs.malformed.example' }, { sleep: async () => {}, fetchText: async (u) => { if (!/tile-search/.test(u)) return ''; const r = Number(new URL(u).searchParams.get('startrow')); asked.push(r); if (r === 0) return bad2(9001) + bad2(9002); if (r === 2) return tilePage(100).split('</li>').slice(0, 5).join('</li>') + '</li>'; return ''; } });
      if (asked.join() === '0,2,7' && jobs.length === 5) pass('successfactors RMK advances by source rows and walks past a page of malformed tiles');
      else fail(`successfactors RMK malformed-tile walk wrong: asked=${asked.join()} jobs=${jobs.length}`);

      // An entry-limit sample stays marked even when the page read happens to
      // match the reported total: a total is not proof of completion.
      warns.length = 0;
      jobs = await sf.fetch({ name: 'TotalMet', careers_url: 'https://careers.totalmet.example', sfVariant: 'csb', max_pages: 1 }, { sleep: async () => {}, fetchText: async () => '<a href="/search/?locale=en_US">en</a>', fetchJson: async (_u, o) => { const pn = JSON.parse(o.body).pageNumber; return { totalJobs: 10, jobSearchResult: Array.from({ length: 10 }, (_, i) => rec(String(pn * 10 + i))) }; } });
      if (jobs.length === 10 && boardTruncation(jobs)?.reason === 'entry-limit' && warns.some((w) => /TotalMet partly read \(entry-limit/.test(w))) pass('successfactors keeps the entry-limit mark even when the reported total looks covered');
      else fail(`successfactors entry-limit with total met: ${jobs.length} jobs, t=${JSON.stringify(boardTruncation(jobs))}, warns=${JSON.stringify(warns)}`);

      // A partial RMK read (here: tiles without titles, then a failing page)
      // is returned with its mark, never replaced by an unmarked CSB answer.
      warns.length = 0;
      let csbAsked = 0;
      jobs = await sf.fetch({ name: 'PartialRmk', careers_url: 'https://jobs.partialrmk.example' }, {
        sleep: async () => {},
        fetchText: async (u) => {
          if (!/tile-search/.test(u)) return '';
          const r = Number(new URL(u).searchParams.get('startrow'));
          if (r === 0) return bad2(9101) + bad2(9102);
          throw Object.assign(new Error('HTTP 503'), { status: 503 });
        },
        fetchJson: async () => { csbAsked++; throw new Error('no CSB here'); },
      }).catch((e) => e);
      // Nothing was kept, so the failure itself is the answer (providers/_paginate.mjs).
      if (jobs instanceof Error && jobs.status === 503 && csbAsked === 0) pass('successfactors surfaces a failed RMK read instead of falling back to CSB as if RMK were empty');
      else fail(`successfactors failed RMK read: ${jobs instanceof Error ? jobs.message : `${jobs.length} jobs`}, csbAsked=${csbAsked}`);
      // An RMK sample (entry-limit) that kept no postings is returned with its
      // mark, never replaced by an unmarked CSB answer.
      warns.length = 0;
      csbAsked = 0;
      jobs = await sf.fetch({ name: 'SampledRmk', careers_url: 'https://jobs.sampledrmk.example', max_pages: 1 }, {
        sleep: async () => {},
        fetchText: async (u) => (/tile-search/.test(u) ? bad2(9201) + bad2(9202) : ''),
        fetchJson: async () => { csbAsked++; return { totalJobs: 0, jobSearchResult: [] }; },
      });
      if (jobs.length === 0 && boardTruncation(jobs)?.reason === 'entry-limit' && csbAsked === 0) pass('successfactors returns a partial (sampled) empty RMK read with its mark, no CSB fallback');
      else fail(`successfactors sampled empty RMK: ${jobs.length} jobs, t=${JSON.stringify(boardTruncation(jobs))}, csbAsked=${csbAsked}`);

      // A health probe propagates a CSB request error unchanged, also when CSB
      // is reached through the RMK fallback, and stops after one sweep.
      const budget = new Error('probe budget');
      let probeErr = null;
      try {
        await sf.fetch({ name: 'ProbeCsb', careers_url: 'https://careers.probecsb.example' }, { maxPages: 1, sleep: async () => {}, fetchText: async () => '', fetchJson: async () => { throw budget; } });
      } catch (e) { probeErr = e; }
      if (probeErr === budget) pass('successfactors health probe propagates a CSB fallback error unwrapped');
      else fail(`successfactors health probe CSB error: ${probeErr ? probeErr.message : 'no throw'}`);
      let probeCalls = 0;
      warns.length = 0;
      jobs = await sf.fetch({ name: 'ProbeSweep', careers_url: 'https://careers.probesweep.example', sfVariant: 'csb' }, { maxPages: 1, sleep: async () => {}, fetchText: async () => '<a href="/search/?locale=en_US">en</a>', fetchJson: async (_u, o) => { probeCalls++; const pn = JSON.parse(o.body).pageNumber; return { totalJobs: 500, jobSearchResult: Array.from({ length: 10 }, (_, i) => rec(String(pn * 10 + i))) }; } });
      if (probeCalls === 1 && warns.length === 0 && !boardTruncation(jobs)) pass('successfactors health probe ends the CSB sweep after its one page');
      else fail(`successfactors probe sweep: ${probeCalls} calls, warns=${JSON.stringify(warns)}`);

      // RMK locales: the default read returns only the default-locale set, so every
      // locale the /search/ switcher lists is read too, and postings are deduped by id.
      // `sets` maps a locale (or '' for no locale param) to the tile ids it lists.
      const idTiles = (ids) => ids.map((id) => `<li class="job-tile job-id-${id}"><a data-url="/job/x/${id}/" class="jobTitle-link" href="#">Role ${id}</a></li>`).join('');
      const range = (from, n) => Array.from({ length: n }, (_, i) => from + i);
      const localeCtx = (sets, switcher, log, { failLocale = null } = {}) => ({
        sleep: async () => {},
        fetchText: async (u) => {
          log.push(u);
          if (!/tile-search/.test(u)) {
            if (switcher === null) throw new Error('search page down');
            return switcher.map((l) => `<a href="/search/?q=&amp;startrow=0&amp;locale=${l}">${l}</a>`).join('');
          }
          const p = new URL(u).searchParams;
          const loc = p.get('locale') || '';
          if (loc && loc === failLocale) throw new Error('locale down');
          const ids = sets[loc] || [];
          const r = Number(p.get('startrow'));
          return idTiles(ids.slice(r, r + 25));
        },
      });
      const tileReads = (log, loc) => log.filter((u) => /tile-search/.test(u) && (new URL(u).searchParams.get('locale') || '') === loc).length;

      // Partitioned tenant: the default set equals en_US, and de_DE and fr_FR list other postings.
      warns.length = 0;
      let log = [];
      const partitioned = { '': range(1, 30), en_US: range(1, 30), de_DE: range(101, 10), fr_FR: range(201, 3) };
      jobs = await sf.fetch({ name: 'Partitioned', careers_url: 'https://jobs.partitioned.example' }, localeCtx(partitioned, ['fr_FR', 'en_US', 'de_DE'], log));
      const jobUrls = jobs.map((j) => j.url);
      if (jobs.length === 43 && new Set(jobUrls).size === 43 && jobUrls.every((u) => !/locale=/.test(u)) && jobUrls[0] === 'https://jobs.partitioned.example/job/x/1/' && warns.length === 0
        && log.some((u) => /\/search\/$/.test(u)) && tileReads(log, 'de_DE') > 0 && tileReads(log, 'fr_FR') > 0) pass('successfactors RMK reads every advertised locale and adds the postings missing from the default set');
      else fail(`successfactors RMK partitioned locales wrong: ${jobs.length} jobs, warns=${JSON.stringify(warns)}, log=${log.join(' ')}`);

      // Shared tenant: every locale lists the same postings, so nothing is added and nothing warns.
      warns.length = 0; log = [];
      const shared = { '': range(1, 30), de_DE: range(1, 30), en_US: range(1, 30) };
      jobs = await sf.fetch({ name: 'Shared', careers_url: 'https://jobs.shared.example' }, localeCtx(shared, ['de_DE', 'en_US'], log));
      if (jobs.length === 30 && warns.length === 0 && !jobs.truncated) pass('successfactors RMK adds nothing on a tenant whose locales list the same postings');
      else fail(`successfactors RMK shared locales wrong: ${jobs.length} jobs, warns=${JSON.stringify(warns)}`);

      // Locale discovery fails: the default set is returned, marked partial, with a warning.
      warns.length = 0; log = [];
      jobs = await sf.fetch({ name: 'NoSwitcher', careers_url: 'https://jobs.noswitcher.example' }, localeCtx(partitioned, null, log));
      if (jobs.length === 30 && jobs.truncated?.reason === 'fetch-error' && warns.length === 1 && /locale list not read/.test(warns[0]) && log.filter((u) => /locale=/.test(u)).length === 0) pass('successfactors RMK returns the default set marked partial when locale discovery fails');
      else fail(`successfactors RMK discovery failure wrong: ${jobs.length} jobs, truncated=${JSON.stringify(jobs.truncated)}, warns=${JSON.stringify(warns)}`);

      // One locale read fails: the postings read so far stay, the next locales are still read, and the result is marked partial.
      warns.length = 0; log = [];
      jobs = await sf.fetch({ name: 'OneDown', careers_url: 'https://jobs.onedown.example' }, localeCtx(partitioned, ['de_DE', 'fr_FR'], log, { failLocale: 'de_DE' }));
      if (jobs.length === 33 && jobs.truncated?.reason === 'fetch-error' && warns.length === 1 && /de_DE failed/.test(warns[0])) pass('successfactors RMK keeps the other locales when one locale read fails, warns and marks the result partial');
      else fail(`successfactors RMK failing locale wrong: ${jobs.length} jobs, truncated=${JSON.stringify(jobs.truncated)}, warns=${JSON.stringify(warns)}`);

      // A sample and a failed locale in one run: the failure sets the marker, a sample never hides it.
      warns.length = 0; log = [];
      jobs = await sf.fetch({ name: 'SampleAndFail', careers_url: 'https://jobs.sampleandfail.example', max_jobs: 32 }, localeCtx(partitioned, ['fr_FR', 'de_DE'], log, { failLocale: 'de_DE' }));
      if (jobs.length === 32 && warns.length === 1 && /de_DE failed/.test(warns[0]) && jobs.truncated?.reason === 'fetch-error') pass('successfactors RMK reports a failed locale over an entry sample');
      else fail(`successfactors RMK sample plus failure wrong: ${jobs.length} jobs, truncated=${JSON.stringify(jobs.truncated)}, warns=${JSON.stringify(warns)}`);

      // More locales than the 16-locale limit: the first 16 are read, and the rest are named and mark the result partial.
      warns.length = 0; log = [];
      const many = Array.from({ length: 18 }, (_, i) => `x${String.fromCharCode(97 + i)}_XX`);
      jobs = await sf.fetch({ name: 'ManyLocales', careers_url: 'https://jobs.manylocales.example' }, localeCtx({ '': range(1, 5) }, many, log));
      const localeReads = new Set(log.map((u) => new URL(u).searchParams.get('locale')).filter(Boolean));
      if (localeReads.size === 16 && jobs.truncated?.reason === 'fetch-error' && warns.length === 1 && /over the 16-locale limit: xq_XX, xr_XX/.test(warns[0])) pass('successfactors RMK names the locales over the 16-locale limit and marks the result partial');
      else fail(`successfactors RMK locale limit wrong: ${localeReads.size} locales read, truncated=${JSON.stringify(jobs.truncated)}, warns=${JSON.stringify(warns)}`);

      // max_jobs bounds the whole board: once reached, later locales are not read, and the warning names them.
      warns.length = 0; log = [];
      jobs = await sf.fetch({ name: 'JobCap', careers_url: 'https://jobs.jobcap.example', max_jobs: 35 }, localeCtx(partitioned, ['de_DE', 'fr_FR'], log));
      if (jobs.length === 35 && tileReads(log, 'fr_FR') === 0 && warns.length === 1 && /locales not read: fr_FR/.test(warns[0]) && jobs.truncated?.reason === 'entry-limit') pass('successfactors RMK stops at max_jobs across locales and names the locales it did not read');
      else fail(`successfactors RMK cross-locale job cap wrong: ${jobs.length} jobs, warns=${JSON.stringify(warns)}, log=${log.join(' ')}`);

      // A default read that ends exactly at max_jobs on a short page reads no locale, but names the locales it skipped.
      warns.length = 0; log = [];
      jobs = await sf.fetch({ name: 'FullDefault', careers_url: 'https://jobs.fulldefault.example', max_jobs: 30 }, localeCtx(partitioned, ['de_DE'], log));
      if (jobs.length === 30 && tileReads(log, 'de_DE') === 0 && warns.length === 1 && /locales not read: de_DE/.test(warns[0]) && jobs.truncated?.reason === 'entry-limit') pass('successfactors RMK names the locales it skipped when the default read reaches max_jobs');
      else fail(`successfactors RMK default at max_jobs wrong: ${jobs.length} jobs, truncated=${JSON.stringify(jobs.truncated)}, warns=${JSON.stringify(warns)}`);

      // No cap on a locale read: a locale bigger than the old 40-page cap is read whole.
      warns.length = 0; log = [];
      jobs = await sf.fetch({ name: 'BigLocale', careers_url: 'https://jobs.biglocale.example' }, localeCtx({ '': range(1, 30), de_DE: range(2001, 1300) }, ['de_DE'], log));
      if (jobs.length === 1330 && warns.length === 0 && !jobs.truncated) pass('successfactors RMK reads a 1,300-posting locale whole');
      else fail(`successfactors RMK big locale wrong: ${jobs.length} jobs, truncated=${JSON.stringify(jobs.truncated)}, warns=${JSON.stringify(warns)}`);

      // A bounded probe reads one page and no locale.
      log = [];
      await sf.fetch({ name: 'Probe', careers_url: 'https://jobs.probe.example' }, { ...localeCtx(partitioned, ['de_DE'], log), maxPages: 1 });
      if (log.length === 1) pass('successfactors RMK probe reads no locale');
      else fail(`successfactors RMK probe read locales: ${log.join(' ')}`);
    } finally {
      console.error = origErr;
    }
  }
} catch (err) {
  fail(`successfactors provider test threw: ${err.message}`);
}
