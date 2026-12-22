// tests/providers/themuse.test.mjs — The Muse provider (retired #8269;
// parsing helpers retained for linear-tag-strip and url-encoding-surrogate).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — themuse');

// Fixtures mirror the live markup (verified 2026-11-12 against
// https://www.themuse.com/search?location=Germany&posted=7): the h1 count,
// the article cards with data-job-id, the title link, the /profiles/
// company link, "Posted on <Mon> <day>", <!-- --> markers and &amp;
// entities. The first card on a page also carries sr-tile--selected.
const card = (o = {}) => {
  const {
    id = 'c2d60124-899e-4be4-bc93-12591616041c',
    title = 'Staff AI Engineer',
    href = '/jobs/acme/staff-ai-engineer',
    company = 'Acme Corp',
    profile = 'acme',
    location = 'Berlin',
    posted = 'Nov 10',
    selected = false,
  } = o;
  const cls = selected ? 'sr-tile sr-tile--selected' : 'sr-tile';
  return `<article class="${cls}" data-job-id="${id}" data-position="1"><a class="sr-tile__select" href="/search?location=Germany&amp;posted=7&amp;job=${id}"></a><div class="sr-tile__body"><h2 class="sr-tile__title"><a data-result-link="true" href="${href}">${title}</a></h2><div class="sr-tile__details"><p>At<!-- --> <a data-track-skip="true" href="/profiles/${profile}">${company}</a> - ${location}</p><p>Posted on <!-- -->${posted}</p></div></div></article>`;
};
const page = (total, cards) =>
  `<h1 class="sr-count"><strong>${total}</strong> <!-- -->jobs</h1>${cards.join('')}`;
// Fixed "today" for the postedAt assertions: 2026-11-12.
const NOW = Date.UTC(2026, 10, 12, 12, 0, 0);

try {
  const museModule = await import(pathToFileURL(join(ROOT, 'providers/themuse.mjs')).href);
  const themuse = museModule.default;
  const { parseSearchPage, parsePostedOn } = museModule;

  if (themuse.id === 'themuse') pass('themuse.id is "themuse"');
  else fail(`themuse.id is ${JSON.stringify(themuse.id)}`);

  const hit = themuse.detect({ name: 'The Muse', provider: 'themuse' });
  if (hit && hit.url === 'https://www.themuse.com/search') {
    pass('themuse.detect() claims entries with provider: themuse');
  } else {
    fail(`themuse.detect() returned ${JSON.stringify(hit)}`);
  }

  if (themuse.detect({ name: 'X', provider: 'remoteok' }) === null && themuse.detect(null) === null) {
    pass('themuse.detect() returns null for other providers or null entry');
  } else {
    fail('themuse.detect() should return null for other providers or null entry');
  }

  if (themuse.detect({ name: 'X', careers_url: 'https://www.themuse.com/search' }) === null) {
    pass('themuse.detect() does not URL-autodetect (explicit provider: only)');
  } else {
    fail('themuse.detect() should not claim entries by careers_url');
  }

  // parsePostedOn — "Posted on Nov 10" carries no year.
  if (parsePostedOn('Posted on Nov 10', NOW) === Date.UTC(2026, 10, 10))
    pass('parsePostedOn uses the current year for a past date');
  else fail(`parsePostedOn Nov 10 = ${parsePostedOn('Posted on Nov 10', NOW)}`);

  if (parsePostedOn('Posted on Dec 30', Date.UTC(2027, 0, 5)) === Date.UTC(2026, 11, 30))
    pass('parsePostedOn rolls back to the previous year when the date would be in the future');
  else fail(`parsePostedOn Dec 30 (now Jan 5 2027) = ${parsePostedOn('Posted on Dec 30', Date.UTC(2027, 0, 5))}`);

  if (parsePostedOn('Posted on Jan 4', Date.UTC(2027, 0, 5)) === Date.UTC(2027, 0, 4))
    pass('parsePostedOn keeps a January date in the current year');
  else fail(`parsePostedOn Jan 4 (now Jan 5 2027) = ${parsePostedOn('Posted on Jan 4', Date.UTC(2027, 0, 5))}`);

  if (parsePostedOn('Posted on Foo 10', NOW) === undefined && parsePostedOn('no date here', NOW) === undefined)
    pass('parsePostedOn returns undefined for an unparseable date');
  else fail('parsePostedOn should return undefined for an unparseable date');

  // parseSearchPage — normal page: entities, <!-- --> markers, Remote /
  // Flexible, two same-title cards with different UUIDs.
  const normal = parseSearchPage(page(2, [
    card({ title: 'R&amp;D Engineer', href: '/jobs/acme/r-d-engineer' }),
    card({
      id: 'aaaaaaaa-1111-2222-3333-444444444444',
      title: 'Software Build Engineer, Software Delivery',
      href: '/jobs/acme/software-build-engineer-software-delivery',
      company: 'Acme', profile: 'acme', location: 'Remote / Flexible',
    }),
    card({
      id: 'bbbbbbbb-1111-2222-3333-444444444444',
      title: 'Software Build Engineer, Software Delivery',
      href: '/jobs/acme/software-build-engineer-software-delivery-58562d',
      company: 'Acme', profile: 'acme', location: 'Munich',
    }),
  ]), { now: NOW });
  if (normal.total === 2 && normal.layoutError === null && normal.jobs.length === 3)
    pass('parseSearchPage parses a normal page (3 cards, no layout error)');
  else fail(`parseSearchPage normal = ${JSON.stringify({ total: normal.total, jobs: normal.jobs.length, layoutError: normal.layoutError })}`);

  if (normal.jobs[0]?.title === 'R&D Engineer')
    pass('parseSearchPage decodes HTML entities in the title');
  else fail(`parseSearchPage title = ${JSON.stringify(normal.jobs[0]?.title)}`);

  if (normal.jobs[0]?.url === 'https://www.themuse.com/jobs/acme/r-d-engineer'
      && normal.jobs[0]?.company === 'Acme Corp'
      && normal.jobs[0]?.location === 'Berlin'
      && normal.jobs[0]?.externalId === 'c2d60124-899e-4be4-bc93-12591616041c'
      && normal.jobs[0]?.postedAt === Date.UTC(2026, 10, 10))
    pass('parseSearchPage maps title, url, company, location, externalId and postedAt');
  else fail(`parseSearchPage row 0 = ${JSON.stringify(normal.jobs[0])}`);

  if (normal.jobs[1]?.title === normal.jobs[2]?.title
      && normal.jobs[1]?.externalId !== normal.jobs[2]?.externalId
      && normal.jobs[1]?.url !== normal.jobs[2]?.url)
    pass('parseSearchPage keeps two same-title cards with different UUIDs (no title dedup)');
  else fail(`parseSearchPage same-title rows = ${JSON.stringify(normal.jobs.slice(1, 3))}`);

  if (normal.jobs[1]?.location === 'Remote / Flexible')
    pass('parseSearchPage keeps "Remote / Flexible" as-is without a location parameter');
  else fail(`parseSearchPage remote location = ${JSON.stringify(normal.jobs[1]?.location)}`);

  const scoped = parseSearchPage(page(1, [
    card({ location: 'Remote / Flexible' }),
  ]), { location: 'Germany', now: NOW });
  if (scoped.jobs[0]?.location === 'Remote / Flexible, Germany')
    pass('parseSearchPage completes "Remote / Flexible" from the location parameter');
  else fail(`parseSearchPage scoped remote location = ${JSON.stringify(scoped.jobs[0]?.location)}`);

  // parseSearchPage — a selected first card parses like any other.
  const selected = parseSearchPage(page(1, [card({ selected: true })]), { now: NOW });
  if (selected.jobs.length === 1 && selected.jobs[0]?.title === 'Staff AI Engineer')
    pass('parseSearchPage parses the sr-tile--selected first card');
  else fail(`parseSearchPage selected card = ${JSON.stringify(selected.jobs)}`);

  // parseSearchPage — empty result (count 0, no cards) is valid, not a layout error.
  const empty = parseSearchPage(page(0, []), { now: NOW });
  if (empty.total === 0 && empty.jobs.length === 0 && empty.layoutError === null)
    pass('parseSearchPage returns an empty result for count 0 with no cards');
  else fail(`parseSearchPage empty = ${JSON.stringify({ total: empty.total, jobs: empty.jobs.length, layoutError: empty.layoutError })}`);

  // parseSearchPage — layout changes are reported, not thrown.
  const noCount = parseSearchPage('<html><body>no count here</body></html>', { now: NOW });
  if (noCount.layoutError && /no h1\.sr-count/.test(noCount.layoutError))
    pass('parseSearchPage reports a layout error when h1.sr-count is missing');
  else fail(`parseSearchPage no-count layoutError = ${JSON.stringify(noCount.layoutError)}`);

  const noCards = parseSearchPage(page(5, []), { now: NOW });
  if (noCards.layoutError && /no job cards/.test(noCards.layoutError))
    pass('parseSearchPage reports a layout error when the count is above 0 but no cards are found');
  else fail(`parseSearchPage no-cards layoutError = ${JSON.stringify(noCards.layoutError)}`);

  const noTitleLink = parseSearchPage(page(2, [
    card(),
    '<article class="sr-tile" data-job-id="deadbeef-0000-0000-0000-000000000000"><div class="sr-tile__body"><h2 class="sr-tile__title">No link here</h2></div></article>',
  ]), { now: NOW });
  if (noTitleLink.layoutError && /no title link/.test(noTitleLink.layoutError) && noTitleLink.jobs.length === 1)
    pass('parseSearchPage reports a layout error for a card without a title link, keeping the cards before it');
  else fail(`parseSearchPage no-title-link = ${JSON.stringify({ jobs: noTitleLink.jobs.length, layoutError: noTitleLink.layoutError })}`);

  // parseSearchPage — a card whose link is not a /jobs/{company}/{slug}
  // path is dropped, not fatal to the page.
  const badHref = parseSearchPage(page(2, [
    card(),
    card({ id: 'badbad00-0000-0000-0000-000000000000', href: '/search?job=bad' }),
  ]), { now: NOW });
  if (badHref.jobs.length === 1 && badHref.layoutError === null)
    pass('parseSearchPage drops a card whose link is not a job URL');
  else fail(`parseSearchPage bad-href = ${JSON.stringify({ jobs: badHref.jobs.length, layoutError: badHref.layoutError })}`);

  // parseSearchPage — cardCount is the raw card count, before malformed
  // cards are dropped: fetch() needs it to spot a short final page.
  if (badHref.cardCount === 2)
    pass('parseSearchPage reports the raw card count before malformed cards are filtered');
  else fail(`parseSearchPage cardCount = ${JSON.stringify(badHref.cardCount)} (expected 2)`);

  // fetch() is retired (#8269): both /search and /api/public/jobs answer 403
  // with a Cloudflare managed challenge, so the provider fails fast with an
  // explanation and makes no request.
  let networkCalls = 0;
  const deadCtx = {
    fetchText: async () => { networkCalls++; throw new Error('HTTP 403'); },
    fetchJson: async () => { networkCalls++; throw new Error('HTTP 403'); },
    sleep: async () => {},
  };
  let fetchErr = null;
  try {
    await themuse.fetch({ name: 'The Muse', provider: 'themuse', location: 'Germany', posted: 7 }, deadCtx);
  } catch (e) {
    fetchErr = e;
  }
  if (
    networkCalls === 0 &&
    fetchErr &&
    /Cloudflare challenge/i.test(fetchErr.message) &&
    /#8269/.test(fetchErr.message) &&
    /remove `provider: themuse`/i.test(fetchErr.message)
  ) {
    pass('themuse.fetch() throws a retirement message (#8269) without touching the network');
  } else {
    fail(`themuse.fetch() should throw a retirement message with zero requests, got: networkCalls=${networkCalls}, error=${fetchErr ? fetchErr.message : '(did not throw)'}`);
  }

  let probeErr = null;
  try {
    await themuse.fetch({ name: 'The Muse', provider: 'themuse' }, { ...deadCtx, maxPages: 1 });
  } catch (e) {
    probeErr = e;
  }
  if (networkCalls === 0 && probeErr && /#8269/.test(probeErr.message)) {
    pass('themuse.fetch() also fails fast with zero requests under ctx.maxPages: 1');
  } else {
    fail(`themuse.fetch() probe should fail fast with zero requests, got: networkCalls=${networkCalls}, error=${probeErr ? probeErr.message : '(did not throw)'}`);
  }

} catch (e) {
  fail(`themuse provider tests crashed: ${e.message}`);
}
