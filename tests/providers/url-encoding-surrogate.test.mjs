// Cross-provider behaviour: each JSON-API provider that builds a job URL from a
// host-controlled id/slug must survive a lone UTF-16 surrogate in that field.
// encodeURIComponent throws URIError on a lone surrogate and a JSON string can
// carry one, so without a guard one malformed posting aborts the whole page's
// parse loop. Each provider routes the value through providers/_safe-url.mjs and
// drops just that posting on a null return.
//
// The helper itself is covered in _safe-url.test.mjs.
import { pass, fail, ROOT } from '../helpers.mjs';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProviders — job-URL encoding tolerates a lone surrogate (drops the one posting, not the page)');

const load = (f) => import(pathToFileURL(join(ROOT, 'providers/' + f)).href);

// A lone high surrogate: what encodeURIComponent rejects, and what a JSON
// string can hold (JSON.parse('"\\uD800x"') keeps it).
const LONE = '\uD800';

// ── Per-provider behaviour ──
// Each case: a batch/record with one lone-surrogate id and one clean one. The
// parse must not throw, must keep the clean job, and must drop the bad one.

/**
 * @param {string} label
 * @param {() => any} run  returns the parsed job list (or throws)
 * @param {(jobs: any[]) => boolean} ok  true when the clean job survived and the bad one is gone
 */
function check(label, run, ok) {
  let jobs;
  try {
    jobs = run();
  } catch (e) {
    fail(`${label}: threw on a lone-surrogate id (${e.constructor.name}: ${e.message})`);
    return;
  }
  if (ok(jobs)) pass(`${label}: drops the lone-surrogate posting, keeps the rest`);
  else fail(`${label}: unexpected result ${JSON.stringify(jobs)}`);
}

try {
  // arbeitsagentur.normalizeJob — refnr is the dedup key; a bad one must yield null.
  const { normalizeJob: aaNormalize } = await load('arbeitsagentur.mjs');
  check(
    'arbeitsagentur.normalizeJob',
    () => [
      aaNormalize({ referenznummer: `${LONE}-bad`, stellenangebotsTitel: 'Bad Refnr' }),
      aaNormalize({ referenznummer: 'ok-123', stellenangebotsTitel: 'Good' }),
    ],
    ([bad, good]) => bad === null && good !== null && good.url.includes('ok-123'),
  );

  // goldman.toJob — role URL built from externalSource.sourceId.
  const { toJob: goldmanToJob } = await load('goldman.mjs');
  check(
    'goldman.toJob',
    () => [
      goldmanToJob({ jobTitle: 'Bad', externalSource: { sourceId: `${LONE}bad` } }, 'Acme'),
      goldmanToJob({ jobTitle: 'Good', externalSource: { sourceId: 'g-1' } }, 'Acme'),
    ],
    ([bad, good]) => bad === null && good !== null && good.url.endsWith('/roles/g-1'),
  );

  // deel.parseDeelBoard — .map() over the board's jobPostings array.
  const { parseDeelBoard } = await load('deel.mjs');
  const deelPage = (rows) => `<script>self.__next_f.push([1,${JSON.stringify(`2:{"jobPostings":${JSON.stringify(rows)}}\n`)}])</script>`;
  check(
    'deel.parseDeelBoard',
    () => parseDeelBoard(
      deelPage([{ id: `${LONE}bad`, title: 'Bad Id' }, { id: 'ok-5', title: 'Good Id' }]),
      { slug: 'x', company: 'X' },
    ),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://jobs.deel.com/x/job-details/ok-5/overview',
  );

  // bamboohr.parseBambooHRResponse — .map() over one page.
  const { parseBambooHRResponse } = await load('bamboohr.mjs');
  check(
    'bamboohr.parseBambooHRResponse',
    () => parseBambooHRResponse(
      { result: [{ id: `${LONE}bad`, jobOpeningName: 'Bad Id' }, { id: 5, jobOpeningName: 'Good Id' }] },
      'X', 'https://x.bamboohr.com',
    ),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://x.bamboohr.com/careers/5',
  );

  // emply.parseEmplyPage — slug and short id of a vacancy feed the posting URL.
  const { parseEmplyPage } = await load('emply.mjs');
  check(
    'emply.parseEmplyPage',
    () => parseEmplyPage(
      `proceedBatch({ vacancies : JSON.parse('${JSON.stringify([
        { title: 'Bad Slug', titleAsUrl: `${LONE}bad`, shortId: 'a1' },
        { title: 'Bad Short Id', titleAsUrl: 'ok', shortId: `${LONE}x` },
        { title: 'Good', titleAsUrl: 'good-job', shortId: 'b2' },
      ]).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}') })`,
      'acme', 'X',
    ),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://acme.career.emply.com/ad/good-job/b2',
  );

  // cvwarehouse.parseJobPage — the job-link slug comes from the page.
  const { parseJobPage: parseCvwarehouse } = await load('cvwarehouse.mjs');
  const cvwBlock = (id, slug, title) => `<div data-item-collection="c-${id}" data-filter-city="X" data-filter-keywordsearchtitle="${title}" class=""><a class="jobLink" data-jobid="${id}" data-titleslug="${slug}" href="x">`;
  check(
    'cvwarehouse.parseJobPage',
    () => parseCvwarehouse(
      `<div id="no-jobs-on-filter"></div>${cvwBlock(1, `${LONE}bad`, 'Bad Slug')}${cvwBlock(2, 'good-slug', 'Good Slug')}`,
      '00000000-0000-0000-0000-000000000000', 'X',
    ),
    (jobs) => jobs.length === 1 && jobs[0].url.includes('&job=2&q=good-slug'),
  );

  // appone.parseAppOneResponse — for…of over jobPosts[]; jobPostId feeds the posting URL.
  const { parseAppOneResponse } = await load('appone.mjs');
  check(
    'appone.parseAppOneResponse',
    () => parseAppOneResponse(
      { jobPosts: [{ jobPostId: `${LONE}bad`, jobTitle: 'Bad Id' }, { jobPostId: 'ok5', jobTitle: 'Good Id' }] },
      'x', 'X',
    ),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://apply.appone.com/job/ok5',
  );

  // inhire.parseInhireResponse — for…of over jobsPage[]; jobId feeds the posting URL.
  const { parseInhireResponse } = await load('inhire.mjs');
  check(
    'inhire.parseInhireResponse',
    () => parseInhireResponse(
      { jobsPage: [
        { jobId: `${LONE}bad`, displayName: 'Bad Id', status: 'published' },
        { jobId: 'ok-5', displayName: 'Good Id', status: 'published' },
      ] },
      'X', 'x',
    ),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://x.inhire.app/vagas/ok-5/good-id',
  );

  // taleez.parseTaleezResponse — for…of over the site's jobs[]; slug feeds the posting URL.
  const { parseTaleezResponse } = await load('taleez.mjs');
  check(
    'taleez.parseTaleezResponse',
    () => parseTaleezResponse(
      { jobs: [{ id: 1, label: 'Bad Slug', slug: `${LONE}bad` }, { id: 2, label: 'Good Slug', slug: 'ok-2' }] },
      'X', 'x',
    ),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://taleez.com/apply/ok-2',
  );

  // hibob.parseHibobJobAds — for…of over jobAdDetails; id feeds the posting URL.
  const { parseHibobJobAds } = await load('hibob.mjs');
  check(
    'hibob.parseHibobJobAds',
    () => parseHibobJobAds(
      { jobAdDetails: [{ id: `${LONE}bad`, title: 'Bad Id' }, { id: 'a5', title: 'Good Id' }] },
      'https://x.careers.hibob.com', 'X',
    ),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://x.careers.hibob.com/jobs/a5',
  );

  // keka.parseKekaResponse — for…of over the top-level jobs array.
  const { parseKekaResponse } = await load('keka.mjs');
  check(
    'keka.parseKekaResponse',
    () => parseKekaResponse(
      [{ id: `${LONE}bad`, title: 'Bad Id' }, { id: 5, title: 'Good Id' }],
      'X', 'https://x.keka.com',
    ),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://x.keka.com/careers/jobdetails/5',
  );

  // darwinbox.parseDarwinboxResponse — for…of over the data array.
  const { parseDarwinboxResponse } = await load('darwinbox.mjs');
  check(
    'darwinbox.parseDarwinboxResponse',
    () => parseDarwinboxResponse(
      { status: 'success', data: [{ id: `${LONE}bad`, title: 'Bad Id' }, { id: 'a5', title: 'Good Id' }] },
      'X', { origin: 'https://x.darwinbox.in', companyId: 'main' },
    ),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://x.darwinbox.in/ms/candidatev2/main/careers/jobDetails/a5',
  );

  // turbohire.parseTurbohireResponse — for…of over the Result array.
  const { parseTurbohireResponse } = await load('turbohire.mjs');
  check(
    'turbohire.parseTurbohireResponse',
    () => parseTurbohireResponse(
      { Total: 2, Result: [{ JobIdObfuscated: `${LONE}bad`, JobTitle: 'Bad Id' }, { JobIdObfuscated: 'a5', JobTitle: 'Good Id' }] },
      'X', { tenant: 'x', origin: 'https://x.turbohire.co' },
    ),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://x.turbohire.co/job/publicjobs/a5',
  );

  // jibeapply.parseJibeapplyResponse — .map().filter(Boolean) over one page.
  const { parseJibeapplyResponse } = await load('jibeapply.mjs');
  const jibeEntry = { name: 'Acme', careers_url: 'https://acme.jibeapply.com/jobs' };
  check(
    'jibeapply.parseJibeapplyResponse',
    () => parseJibeapplyResponse(
      { jobs: [{ title: 'Bad Slug', slug: `${LONE}bad` }, { title: 'Good Slug', slug: 'good-1' }] },
      jibeEntry,
    ),
    (jobs) => jobs.length === 1 && jobs[0].url.endsWith('/good-1'),
  );

  // alibaba.parseAlibabaResponse — for…of over content.datas.
  const { parseAlibabaResponse } = await load('alibaba.mjs');
  check(
    'alibaba.parseAlibabaResponse',
    () => parseAlibabaResponse(
      { content: { datas: [{ name: 'Bad', id: `${LONE}bad` }, { name: 'Good', id: 'g-1' }], totalCount: 2 } },
      'Acme',
    ).jobs,
    (jobs) => jobs.length === 1 && jobs[0].url.includes('g-1'),
  );

  // meituan.parseMeituanResponse — for…of over data.list.
  const { parseMeituanResponse } = await load('meituan.mjs');
  check(
    'meituan.parseMeituanResponse',
    () => parseMeituanResponse(
      { data: { list: [{ name: 'Bad', jobUnionId: `${LONE}bad` }, { name: 'Good', jobUnionId: 'g-1' }], page: { totalCount: 2 } } },
      'Acme',
    ).jobs,
    (jobs) => jobs.length === 1 && jobs[0].url.includes('g-1'),
  );

  // tiktok.parseTikTokResponse: for…of over data.job_post_list; id builds the posting URL.
  const { parseTikTokResponse } = await load('tiktok.mjs');
  check(
    'tiktok.parseTikTokResponse',
    () => parseTikTokResponse(
      { code: 0, data: { job_post_list: [{ title: 'Bad', id: `${LONE}bad` }, { title: 'Good', id: '7100' }], count: 2 } },
      'Acme',
    ).jobs,
    (jobs) => jobs.length === 1 && jobs[0].url.endsWith('/7100'),
  );

  // dover.parseDoverPage — for…of over results[]; id builds the apply URL (the dedup key).
  const { parseDoverPage } = await load('dover.mjs');
  check(
    'dover.parseDoverPage',
    () => parseDoverPage(
      { results: [
        { id: `${LONE}bad`, title: 'Bad', locations: [] },
        { id: 'g-1', title: 'Good', locations: [] },
      ] },
      { companyName: 'Acme', companySegment: 'Acme' },
    ).jobs,
    (jobs) => jobs.length === 1 && jobs[0].url.endsWith('/g-1'),
  );

  // notion.parseCollectionRows — for…of over blockIds; the row's page id builds
  // the posting URL. Ids are checked against a uuid regex instead of encoded.
  const { parseCollectionRows } = await load('notion.mjs');
  const notionRow = (id, title) => ({ value: { id, type: 'page', properties: { title: [[title]] } } });
  const goodId = '00000000-0000-4000-8000-000000000001';
  check(
    'notion.parseCollectionRows',
    () => parseCollectionRows(
      {
        result: { reducerResults: { collection_group_results: { blockIds: [`${LONE}bad`, goodId] } } },
        recordMap: { block: { [`${LONE}bad`]: notionRow(`${LONE}bad`, 'Bad'), [goodId]: notionRow(goodId, 'Good') } },
      },
      { collectionId: 'c', origin: 'https://acme.notion.site', companyName: 'Acme' },
    ).jobs,
    (jobs) => jobs.length === 1 && jobs[0].url.endsWith('/00000000000040008000000000000001'),
  );

  // phenom.parseRefineSearch — for…of over refineSearch.data.jobs; jobId is the dedup key.
  const { parseRefineSearch } = await load('phenom.mjs');
  check(
    'phenom.parseRefineSearch',
    () => parseRefineSearch(
      { refineSearch: { totalHits: 2, data: { jobs: [
        { jobId: `${LONE}bad`, title: 'Bad' },
        { jobId: 'g-1', title: 'Good' },
      ] } } },
      { origin: 'https://x.phenom.com', urlPrefix: 'careers' },
    ).rows,
    (rows) => rows.length === 1 && rows[0].id === 'g-1',
  );

  // harri.parseHarriPage — for…of over data.results; the id is the dedup key.
  const { parseHarriPage } = await load('harri.mjs');
  check(
    'harri.parseHarriPage',
    () => parseHarriPage({ data: { hits: 2, results: [
      { id: `${LONE}bad`, aliasPosition: 'Bad' },
      { id: 'g-1', aliasPosition: 'Good' },
    ] } }, 'acme', 'X').jobs,
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://harri.com/acme/job/g-1',
  );

  // higherme.parseHigherMePage — for…of over data; the id is the dedup key.
  const { parseHigherMePage } = await load('higherme.mjs');
  check(
    'higherme.parseHigherMePage',
    () => parseHigherMePage({ data: [
      { id: `${LONE}bad`, attributes: { title: 'Bad', status: 'published' } },
      { id: 'g-1', attributes: { title: 'Good', status: 'published' } },
    ], meta: { last_page: 1 } }, 'acme', 'X').jobs,
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://app.higherme.com/jobs/g-1',
  );

  // tkms.parseQuery — for…of over jobs[].data; id is the dedup key.
  const { parseQuery } = await load('tkms.mjs');
  check(
    'tkms.parseQuery',
    () => parseQuery(
      { totalHits: 2, jobs: [
        { data: { id: `${LONE}bad`, title: 'Bad' } },
        { data: { id: 'g-1', title: 'Good' } },
      ] },
      { origin: 'https://x.tkms.com', locale: 'en' },
    ).rows,
    (rows) => rows.length === 1 && rows[0].id === 'g-1',
  );

  // vdab.normalizeJob — id is the dedup key; a bad one must yield null.
  const { normalizeJob: vdabNormalize } = await load('vdab.mjs');
  check(
    'vdab.normalizeJob',
    () => [
      vdabNormalize({ id: { id: `${LONE}bad` }, vacaturefunctie: { naam: 'Bad' } }),
      vdabNormalize({ id: { id: 'g-1' }, vacaturefunctie: { naam: 'Good' } }),
    ],
    ([bad, good]) => bad === null && good !== null && good.url.includes('g-1'),
  );

  // thehub.normalizeHubJob — id is the dedup key (byUrl); a bad one must yield null.
  const { normalizeHubJob } = await load('thehub.mjs');
  check(
    'thehub.normalizeHubJob',
    () => [
      normalizeHubJob({ id: `${LONE}bad`, title: 'Bad' }),
      normalizeHubJob({ id: 'g-1', title: 'Good' }),
    ],
    ([bad, good]) => bad === null && good !== null && good.url.includes('g-1'),
  );

  // bulldogjob.parseBulldogjobPage — for…of over __NEXT_DATA__ pageProps.jobs; id feeds the board URL.
  const { parseBulldogjobPage } = await load('bulldogjob.mjs');
  const bulldogjobHtml = (jobs) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { totalCount: jobs.length, jobs } } })}</script>`;
  check(
    'bulldogjob.parseBulldogjobPage',
    () => parseBulldogjobPage(bulldogjobHtml([
      { id: `${LONE}bad`, position: 'Bad', company: { name: 'Acme' } },
      { id: 'g-1', position: 'Good', company: { name: 'Acme' } },
    ])).rows,
    (jobs) => jobs.length === 1 && jobs[0].url.endsWith('/g-1'),
  );

  // manfred.normalizeManfredOffer — slug feeds the URL; a bad one must yield null.
  const { normalizeManfredOffer } = await load('manfred.mjs');
  check(
    'manfred.normalizeManfredOffer',
    () => [
      normalizeManfredOffer({ status: 'ACTIVE', position: 'Bad', id: 5, slug: `${LONE}bad` }),
      normalizeManfredOffer({ status: 'ACTIVE', position: 'Good', id: 6, slug: 'good-1' }),
    ],
    ([bad, good]) => bad === null && good !== null && good.url.includes('good-1'),
  );

  // feishu-jobs.parseFeishuJobsResponse — for…of over data.job_post_list; id feeds the detail URL.
  const { parseFeishuJobsResponse } = await load('feishu-jobs.mjs');
  check(
    'feishu-jobs.parseFeishuJobsResponse',
    () => parseFeishuJobsResponse(
      { data: { count: 2, job_post_list: [
        { id: `${LONE}bad`, title: 'Bad' },
        { id: 'g-1', title: 'Good' },
      ] } },
      'Acme', 'https://acme.jobs.feishu.cn',
    ).jobs,
    (jobs) => jobs.length === 1 && jobs[0].url.includes('g-1'),
  );

  // mokahr.parseMokaHrJobs — for…of over data.jobs; id feeds the SPA #/job/ route.
  const { parseMokaHrJobs } = await load('mokahr.mjs');
  check(
    'mokahr.parseMokaHrJobs',
    () => parseMokaHrJobs(
      { data: { jobs: [
        { id: `${LONE}bad`, title: 'Bad' },
        { id: 'g-1', title: 'Good' },
      ] } },
      'Acme', 'https://app.mokahr.com/social-recruitment/acme/123456',
    ),
    (jobs) => jobs.length === 1 && jobs[0].url.includes('g-1'),
  );

  // garena.parseGarenaResponse — for…of over json.jobs; id feeds the /careers/ URL.
  const { parseGarenaResponse } = await load('garena.mjs');
  check(
    'garena.parseGarenaResponse',
    () => parseGarenaResponse(
      { jobs: [
        { id: `${LONE}bad`, title: 'Bad' },
        { id: 'g-1', title: 'Good' },
      ] },
      { name: 'Garena' },
    ),
    (jobs) => jobs.length === 1 && jobs[0].url.includes('g-1'),
  );

  // apple.parseSearchPage — for…of over the SSR hydration blob's searchResults;
  // id, slug and team code are all host-supplied URL segments.
  const { parseSearchPage: appleParse } = await load('apple.mjs');
  const applePage = (searchResults) => `<script>window.__staticRouterHydrationData = JSON.parse(${JSON.stringify(JSON.stringify({ loaderData: { search: { searchResults, totalRecords: searchResults.length } } }))});</script>`;
  check(
    'apple.parseSearchPage',
    () => appleParse(applePage([
      { id: `${LONE}bad`, postingTitle: 'Bad Id', transformedPostingTitle: 'bad-id' },
      { id: '200000001', postingTitle: 'Bad Slug', transformedPostingTitle: `${LONE}bad` },
      { id: '200000002', postingTitle: 'Bad Team', transformedPostingTitle: 'bad-team', team: { teamCode: `${LONE}x` } },
      { id: '200000003', postingTitle: 'Good', transformedPostingTitle: 'good' },
    ]), 'https://jobs.apple.com/en-us/search?page=1', 'Apple').jobs,
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://jobs.apple.com/en-us/details/200000003/good',
  );

  // platsbanken.postingUrl — the ad id is the only segment of the permalink, and
  // the helper's null (rather than a throw) is what lets one bad row drop.
  const { postingUrl: platsbankenPostingUrl } = await load('platsbanken.mjs');
  check(
    'platsbanken.postingUrl',
    () => [
      platsbankenPostingUrl(`${LONE}bad`),
      platsbankenPostingUrl('31581608'),
    ],
    ([bad, good]) => bad === null && good === 'https://arbetsformedlingen.se/platsbanken/annonser/31581608',
  );

  // polymer.parsePolymerPage — a job_post_url off jobs.polymer.co is rebuilt
  // from the posting id, so a lone surrogate in that id drops one row.
  const { parsePolymerPage } = await load('polymer.mjs');
  check(
    'polymer.parsePolymerPage',
    () => parsePolymerPage(
      { items: [
        { id: `${LONE}bad`, title: 'Bad Id', job_post_url: 'https://evil.example/nope' },
        { id: 1008, title: 'Good Id', job_post_url: 'https://evil.example/nope' },
      ], meta: { is_last: true, count: 2 } },
      'Acme',
      'acme',
    ).jobs,
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://jobs.polymer.co/acme/1008',
  );

  // candidateportal.parseVacancy — one vacancy row; the guid feeds the posting URL.
  const { parseVacancy: cpParse } = await load('candidateportal.mjs');
  check(
    'candidateportal.parseVacancy',
    () => [
      cpParse({ guid: `${LONE}bad`, jobTitle: 'Bad Id' }, 'acme', 'Acme'),
      cpParse({ guid: 'good-1', jobTitle: 'Good Id' }, 'acme', 'Acme'),
    ],
    ([bad, good]) => bad === null && good !== null && good.url === 'https://acme.uhigher.com/sv/job-details?job=good-1',
  );

  // ripplehire.parseItem — one search row; jobSeq feeds the posting URL fragment.
  const { parseItem: rippleParse, resolveBoard: rippleBoard } = await load('ripplehire.mjs');
  const rippleB = rippleBoard({ careers_url: 'https://acme.ripplehire.com/candidate/?token=AbCdEf0123456789' });
  check(
    'ripplehire.parseItem',
    () => [
      rippleParse({ jobSeq: `${LONE}bad`, jobTitle: 'Bad Id' }, rippleB, 'Acme'),
      rippleParse({ jobSeq: '77', jobTitle: 'Good Id' }, rippleB, 'Acme'),
    ],
    ([bad, good]) => bad === null && good !== null && good.url.endsWith('#detail/job/77'),
  );

  // yobber.parseListing — one posting row; the row id feeds the posting URL.
  const { parseListing: yobberParse } = await load('yobber.mjs');
  check(
    'yobber.parseListing',
    () => [
      yobberParse({ id: `${LONE}bad`, title: 'Bad Id' }, 'acme-ab-1', 'Acme'),
      yobberParse({ id: 'good-1', title: 'Good Id' }, 'acme-ab-1', 'Acme'),
    ],
    ([bad, good]) => bad === null && good !== null && good.url === 'https://nya.yobber.se/acme-ab-1/jobs/good-1',
  );

  // zoho-recruit.parseZohoJobsPage — for…of over the id="jobs" records; id feeds the posting URL.
  const { parseZohoJobsPage } = await load('zoho-recruit.mjs');
  const zohoRecord = (id, title) => ({ id, Posting_Title: title, Is_Locked: false, Publish: true });
  check(
    'zoho-recruit.parseZohoJobsPage',
    () => parseZohoJobsPage(
      `<input type="hidden" value="${JSON.stringify([zohoRecord(`${LONE}bad`, 'Bad Id'), zohoRecord('101', 'Good Id')]).replace(/"/g, '&#34;')}" id="jobs">`,
      { origin: 'https://acme.zohorecruit.com' },
      'Acme',
    ),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://acme.zohorecruit.com/jobs/Careers/101',
  );

  // manatal.parseManatalResponse — for…of over results[]; hash feeds the posting URL.
  const { parseManatalResponse } = await load('manatal.mjs');
  check(
    'manatal.parseManatalResponse',
    () => parseManatalResponse({ results: [{ hash: `${LONE}bad`, position_name: 'Bad Id' }, { hash: 'AB12', position_name: 'Good Id' }] }, 'Acme', 'acme'),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://www.careers-page.com/acme/job/AB12',
  );

  // peopleforce.parsePeopleForceResponse — for…of over the feed array; id feeds the posting URL.
  const { parsePeopleForceResponse } = await load('peopleforce.mjs');
  check(
    'peopleforce.parsePeopleForceResponse',
    () => parsePeopleForceResponse([{ id: `${LONE}bad`, title: 'Bad Id' }, { id: 8, title: 'Good Id' }], 'Acme', 'acme'),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://acme.peopleforce.io/careers/v/8',
  );

  // paycom.parsePaycom — for…of over jobPostingPreviews; jobId feeds the posting URL.
  const { parsePaycom } = await load('paycom.mjs');
  check(
    'paycom.parsePaycom',
    () => parsePaycom({ jobPostingPreviews: [{ jobId: `${LONE}bad`, jobTitle: 'Bad Id' }, { jobId: 101, jobTitle: 'Good Id' }] }, '0123456789ABCDEF0123456789ABCDEF', 'Acme'),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://www.paycomonline.net/v4/ats/web.php/portal/0123456789ABCDEF0123456789ABCDEF/jobs/101',
  );

  // paylocity.parsePaylocityBoard — for…of over window.pageData.Jobs; JobId feeds the posting URL.
  const { parsePaylocityBoard } = await load('paylocity.mjs');
  check(
    'paylocity.parsePaylocityBoard',
    () => parsePaylocityBoard(
      `<script>window.pageData = ${JSON.stringify({ Jobs: [{ JobId: `${LONE}bad`, JobTitle: 'Bad Id' }, { JobId: 101, JobTitle: 'Good Id' }] })};</script>`,
      'Acme',
    ),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://recruiting.paylocity.com/Recruiting/Jobs/Details/101',
  );

  // remote-com.parseRemoteJobs — for…of over jobs[]; public_id feeds the posting URL.
  const { parseRemoteJobs } = await load('remote-com.mjs');
  check(
    'remote-com.parseRemoteJobs',
    () => parseRemoteJobs({ jobs: [{ title: 'Bad Id', public_id: `${LONE}bad` }, { title: 'Good Id', public_id: 'good-1' }] }),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://apply.remote.com/jobs/good-1',
  );

  // trakstar.parseTrakstarPage — an off-host hosted_url is rebuilt from the
  // opening id, so a lone surrogate in that id drops one row.
  const { parseTrakstarPage } = await load('trakstar.mjs');
  check(
    'trakstar.parseTrakstarPage',
    () => parseTrakstarPage(
      { meta: { total: 2 }, objects: [
        { id: `${LONE}bad`, title: 'Bad Id', hosted_url: 'https://evil.example/nope' },
        { id: 'good1', title: 'Good Id', hosted_url: 'https://evil.example/nope' },
      ] },
      'Acme',
      'acme',
    ).jobs,
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://acme.hire.trakstar.com/jobs/good1/',
  );

  // aldi-nord.parseQueryResponse — for…of over results[]; slugTitle and postingId feed the posting URL.
  const { parseQueryResponse } = await load('aldi-nord.mjs');
  check(
    'aldi-nord.parseQueryResponse',
    () => parseQueryResponse(
      { total: 2, hasNextPage: false, results: [
        { postingId: `${LONE}1`, slugTitle: 'bad-id', title: 'Bad Id' },
        { postingId: '101', slugTitle: 'good-id', title: 'Good Id' },
      ] },
      { host: 'www.aldi-nord.de', detailPath: '/karriere/detail/', locale: 'de-DE', company: 'Acme' },
    ).jobs,
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://www.aldi-nord.de/karriere/detail/good-id-101.html',
  );

  // talentlink.parseJobsResponse — for…of over the FO jobs[]; id feeds the posting URL.
  const { parseJobsResponse: parseTalentlinkJobs, parseCriteria: parseTalentlinkCriteria } = await load('talentlink.mjs');
  check(
    'talentlink.parseJobsResponse',
    () => parseTalentlinkJobs(
      { globals: { jobsCount: 2 }, jobs: [{ id: `${LONE}bad`, jobFields: { jobTitle: 'Bad Id' } }, { id: 101, jobFields: { jobTitle: 'Good Id' } }] },
      { detailPage: 'https://acme.recruitmentplatform.com/details.html', company: 'Acme', locations: parseTalentlinkCriteria(null) },
    ).jobs,
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://acme.recruitmentplatform.com/details.html?jobId=101',
  );

  // themuse.parseSearchPage — for…of over the /search cards; the title-link
  // href feeds the posting URL, so a lone surrogate in it must drop just
  // that card (the href is validated against a /jobs/{company}/{slug}
  // shape, and lone surrogates are rejected explicitly).
  const { parseSearchPage: parseMusePage } = await load('themuse.mjs');
  const museCard = (href, title) =>
    `<article class="sr-tile" data-job-id="00000000-0000-0000-0000-000000000000"><div class="sr-tile__body"><h2 class="sr-tile__title"><a href="${href}">${title}</a></h2><div class="sr-tile__details"><p>At <a href="/profiles/acme">Acme</a> - Berlin</p><p>Posted on Nov 10</p></div></div></article>`;
  check(
    'themuse.parseSearchPage',
    () => parseMusePage(
      `<h1 class="sr-count"><strong>2</strong> jobs</h1>${museCard(`/jobs/acme/${LONE}bad`, 'Bad Id')}${museCard('/jobs/acme/good-id', 'Good Id')}`,
    ).jobs,
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://www.themuse.com/jobs/acme/good-id',
  );

  // successfactors-classic.parseSearchReply — for…of over the DWR search
  // reply's postings; the posting id ends the public detail URL (the dedup key).
  const { parseSearchReply: parseSfClassicReply } = await load('successfactors-classic.mjs');
  check(
    'successfactors-classic.parseSearchReply',
    () => parseSfClassicReply(
      [{
        detailURLPrefix: '/career?career%5fns=job%5flisting&company=ACME001&navBarLevel=JOB%5fSEARCH&rcm%5fsite%5flocale=es%5fES&career_job_req_id=',
        postingCount: 2,
        postings: [{ id: `${LONE}9`, title: 'Bad' }, { id: 7, title: 'Good' }],
      }],
      { origin: 'https://career5.successfactors.eu', company: 'ACME001' },
      'Acme',
      'es',
    ).jobs,
    (jobs) => jobs.length === 1 && jobs[0].url.endsWith('career_job_req_id=7'),
  );

  // epam.parseSearchPage — for…of over data.jobs; the seo.url slug ends the posting URL.
  const { parseSearchPage: parseEpamPage } = await load('epam.mjs');
  check(
    'epam.parseSearchPage',
    () => parseEpamPage({ data: { jobs: [
      { name: 'Bad', seo: { url: `/en/vacancy/bad-${LONE}_en` } },
      { name: 'Good', seo: { url: '/en/vacancy/good-blt1_en' } },
    ] } }, 'Acme'),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://careers.epam.com/en/vacancy/good-blt1_en',
  );

  // flatchr.parseFlatchrResponse — the vacancy slug ends the posting URL.
  const { parseFlatchrResponse } = await load('flatchr.mjs');
  check(
    'flatchr.parseFlatchrResponse',
    () => parseFlatchrResponse({ items: [
      { vacancy: { id: 'a', slug: `${LONE}bad`, title: 'Bad' } },
      { vacancy: { id: 'b', slug: 'good-1', title: 'Good' } },
    ] }, 'acme', 'Acme'),
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://careers.flatchr.io/company/acme/vacancy/good-1/',
  );

  // bite.parseBitePage — a posting without its own url falls back to jobs.b-ite.com/jobposting/<id>.
  const { parseBitePage } = await load('bite.mjs');
  check(
    'bite.parseBitePage',
    () => parseBitePage({ jobPostings: [
      { id: `${LONE}bad`, title: 'Bad' },
      { id: 'ok1', title: 'Good' },
    ] }, { customer: 'acme', listing: 'main' }, 'Acme').jobs,
    (jobs) => jobs.length === 1 && jobs[0].url === 'https://jobs.b-ite.com/jobposting/ok1',
  );
} catch (e) {
  fail(`per-provider surrogate tests crashed: ${e.message}`);
}

// ── Source-level guard ──
// The behaviour cases above cover the current providers. This guards a new one:
// no job-URL line in providers/ may pass a value straight through
// encodeURIComponent.
//
// "job-URL line" = a line that assigns a `url:` property or a `url` variable and
// also calls encodeURIComponent on it. Deliberately narrow: it does not fire on
// config-scoped calls (a portals.yml keyword, a country code, a company slug
// from the entry) or on calls inside their own try/catch, none of which is the
// batch-aborting shape. `safeEncodeURIComponent` does not match — the token is
// the bare builtin, lower-case `e`, with a word boundary before it.
{
  const dir = join(ROOT, 'providers');
  const SHARED_IMPORT = /\bfrom\s*['"]\.\/_safe-url\.mjs['"]/;
  const HELPER_USE = /\bsafeEncodeURIComponent\b/;
  const BARE_ON_URL_LINE = /\burl\s*[:=][^\n]*\bencodeURIComponent\s*\(/;

  // Every provider that routes a job-URL segment through the helper. Each must
  // import _safe-url.mjs and call safeEncodeURIComponent; dropping either is the
  // regression this list catches.
  //
  // One provider per line, in alphabetical order: PRs that add different
  // providers then touch different lines, which reduces merge conflicts.
  const CONVERTED = [
    'aldi-nord.mjs',
    'alibaba.mjs',
    'apple.mjs',
    'appone.mjs',
    'arbeitsagentur.mjs',
    'bamboohr.mjs',
    'bite.mjs',
    'bulldogjob.mjs',
    'candidateportal.mjs',
    'cvwarehouse.mjs',
    'darwinbox.mjs',
    'deel.mjs',
    'dover.mjs',
    'emply.mjs',
    'epam.mjs',
    'feishu-jobs.mjs',
    'flatchr.mjs',
    'garena.mjs',
    'harri.mjs',
    'hibob.mjs',
    'higherme.mjs',
    'inhire.mjs',
    'jibeapply.mjs',
    'kalibrr.mjs',
    'keka.mjs',
    'manatal.mjs',
    'manfred.mjs',
    'meituan.mjs',
    'mokahr.mjs',
    'paycom.mjs',
    'paylocity.mjs',
    'phenom.mjs',
    'platsbanken.mjs',
    'polymer.mjs',
    'remote-com.mjs',
    'ripplehire.mjs',
    'taleez.mjs',
    'talentlink.mjs',
    'techinasia.mjs',
    'thehub.mjs',
    'tiktok.mjs',
    'tkms.mjs',
    'trakstar.mjs',
    'turbohire.mjs',
    'vdab.mjs',
    'yobber.mjs',
    'zoho-recruit.mjs',
  ];

  // Bare `encodeURIComponent` on a url line that is reviewed as safe: the value
  // is config-derived or already charset-checked, not a host-controlled field
  // that could abort a batch. Listed with a reason rather than silently skipped.
  const ALLOWLIST = {
    'csod.mjs': 'corpName comes from portals.yml (careers_url), not from the API response',
    '4dayweek.mjs': 'slug is already validated against SLUG_RE, which rejects a surrogate before this line',
    'dover.mjs': 'the API URL segment is the board uuid from portals.yml (careers_url), already restricted to UUID_RE',
  };

  let files;
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.mjs') && f !== '_safe-url.mjs');
  } catch (e) {
    files = null;
    fail(`cannot read ${dir}: ${e.message}`);
  }

  if (files) {
    const read = (f) => {
      try { return readFileSync(join(dir, f), 'utf-8'); } catch (e) { return { err: e.message }; }
    };

    // 1. The converted set stays converted.
    const regressed = [];
    for (const f of CONVERTED) {
      const src = read(f);
      if (typeof src !== 'string') { regressed.push(`${f} (unreadable: ${src.err})`); continue; }
      if (!SHARED_IMPORT.test(src)) regressed.push(`${f} (no longer imports _safe-url.mjs)`);
      else if (!HELPER_USE.test(src)) regressed.push(`${f} (imports _safe-url.mjs but no longer calls safeEncodeURIComponent)`);
    }
    if (regressed.length === 0) pass(`all ${CONVERTED.length} converted providers still import and use safeEncodeURIComponent`);
    else fail(`converted provider regressed: ${regressed.join('; ')}`);

    // 2. safeEncodeURIComponent is never referenced without importing it.
    const unimported = [];
    for (const f of files) {
      const src = read(f);
      if (typeof src !== 'string') continue;
      if (HELPER_USE.test(src) && !SHARED_IMPORT.test(src)) unimported.push(f);
    }
    if (unimported.length === 0) pass('no provider references safeEncodeURIComponent without importing it');
    else fail(`safeEncodeURIComponent used without importing _safe-url.mjs in: ${unimported.join(', ')}`);

    // 3. No new bare encodeURIComponent on a job-URL line.
    const offenders = [];
    for (const f of files) {
      const src = read(f);
      if (typeof src !== 'string') continue;
      const lines = src.split('\n');
      const hits = lines
        .map((line, i) => (BARE_ON_URL_LINE.test(line) ? i + 1 : 0))
        .filter(Boolean);
      if (hits.length === 0) continue;
      if (f in ALLOWLIST) continue; // reviewed — see ALLOWLIST reasons above
      offenders.push(`${f}:${hits.join(',')}`);
    }
    if (offenders.length === 0) {
      pass('no unreviewed provider builds a job URL with a bare encodeURIComponent');
    } else {
      fail(`bare encodeURIComponent on a job-URL line (route it through _safe-url.mjs, or add to ALLOWLIST with a reason): ${offenders.join('; ')}`);
    }

    // Positive control: the guard must fire on the shape it forbids, so a regex
    // slip that matches nothing is caught here rather than passing silently.
    const planted = 'jobs.push({ url: `${o}/j/${encodeURIComponent(id)}` });';
    if (BARE_ON_URL_LINE.test(planted)) pass('positive control: guard fires on a bare encodeURIComponent job-URL line');
    else fail('positive control: guard no longer detects the bare shape it exists to forbid');

    // Negative control: routing through the helper is correct and must stay clean.
    const clean = 'jobs.push({ url: `${o}/j/${safeEncodeURIComponent(id)}` });';
    if (!BARE_ON_URL_LINE.test(clean)) pass('negative control: a safeEncodeURIComponent job-URL line is not flagged');
    else fail('negative control: guard flags the helper call it is meant to allow');
  }
}
