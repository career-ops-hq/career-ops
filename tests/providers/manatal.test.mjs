// tests/providers/manatal.test.mjs — Manatal Career Page API provider.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — manatal');

const check = (ok, name, detail) => (ok ? pass(name) : fail(`${name}: ${JSON.stringify(detail)}`));

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/manatal.mjs')).href);
  const manatal = mod.default;
  const { parseManatalResponse } = mod;
  const { markOfferSeen, isOfferSeen } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);

  const entry = { name: 'Acme', careers_url: 'https://www.careers-page.com/acme' };
  const row = (id, extra = {}) => ({
    id,
    hash: `HASH${id}`,
    position_name: `Engineer ${id}`,
    description: '<p>Build &amp; ship</p>',
    location_display: 'Limassol, Cyprus',
    is_remote: null,
    contract_details: 'full_time',
    ...extra,
  });
  const page = (results, next = null) => ({ count: results.length, next, previous: null, results });
  const NEXT = 'https://core.api.manatal.com/open/v3/career-page/acme/jobs/?page=2';

  /** A ctx that answers the Nth call with the Nth item (an Error is thrown). */
  const stubCtx = (answers, extra = {}) => {
    const calls = [];
    return {
      calls,
      sleep: async () => {},
      fetchJson: async (url, opts) => {
        calls.push({ url, opts });
        const answer = answers[Math.min(calls.length, answers.length) - 1];
        if (answer instanceof Error) throw answer;
        return answer;
      },
      ...extra,
    };
  };
  const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

  const quietly = async (fn) => {
    const original = console.warn;
    const originalError = console.error;
    const warnings = [];
    console.warn = (...args) => warnings.push(args.join(' '));
    console.error = (...args) => warnings.push(args.join(' '));
    try {
      return { value: await fn(), warnings };
    } finally {
      console.warn = original;
      console.error = originalError;
    }
  };

  check(manatal.id === 'manatal', 'id is "manatal"', manatal.id);

  // detect()
  const first = 'https://api.manatal.com/open/v3/career-page/acme/jobs/?page=1&page_size=100';
  for (const careers_url of [
    'https://www.careers-page.com/acme',
    'https://careers-page.com/acme/',
    'https://www.careers-page.com/acme/job/L3X796RV/apply',
  ]) {
    const hit = manatal.detect({ name: 'Acme', careers_url });
    check(hit?.url === first, `detect() claims ${careers_url}`, hit);
  }
  for (const careers_url of [
    'http://www.careers-page.com/acme',
    'https://www.careers-page.com/',
    'https://www.careers-page.com:8443/acme',
    'https://user:pw@www.careers-page.com/acme',
    'https://www.careers-page.com/a%2Fb',
    'https://careers-page.com.evil.example/acme',
    'https://evil.example/careers-page.com/acme',
    'not a url',
    null,
    undefined,
    7,
  ]) {
    const hit = manatal.detect({ name: 'X', careers_url });
    check(hit === null, `detect() ignores ${JSON.stringify(careers_url)}`, hit);
  }

  // Guard runs before any request.
  const guardCtx = stubCtx([page([])]);
  let guardError;
  try {
    await manatal.fetch({ name: 'Evil', careers_url: 'https://evil.example/acme' }, guardCtx);
  } catch (err) {
    guardError = err;
  }
  check(!!guardError && guardCtx.calls.length === 0, 'an untrusted host throws before any request', guardCtx.calls);

  // Normalization
  const [job] = parseManatalResponse(page([row(1)]), 'Acme', 'acme');
  check(
    job.title === 'Engineer 1' && job.url === 'https://www.careers-page.com/acme/job/HASH1'
      && job.company === 'Acme' && job.location === 'Limassol, Cyprus'
      && job.locations?.[0] === 'Limassol, Cyprus' && job.description === 'Build & ship'
      && job.employmentType === 'full_time' && !('workplaceType' in job),
    'a row maps to the Job shape',
    job,
  );
  check(
    job.listingIdentity?.ats_provider === 'manatal' && job.listingIdentity.board_slug === 'acme'
      && job.listingIdentity.posting_id === '1',
    'listingIdentity carries the payload id',
    job.listingIdentity,
  );
  const seenUrls = new Set();
  markOfferSeen(job, seenUrls);
  check(
    isOfferSeen({ ...job, url: 'https://careers-page.com/acme/job/OTHER' }, seenUrls),
    'the same posting at a second URL is already seen',
    [...seenUrls],
  );

  const remote = parseManatalResponse(page([
    row(1, { is_remote: true }),
    row(2, { is_remote: true, location_display: 'Remote, Cyprus' }),
    row(3, { is_remote: true, location_display: '' }),
    row(4, { is_remote: false }),
  ]), 'Acme', 'acme');
  check(
    remote.map((j) => j.location).join('|') === 'Limassol, Cyprus; Remote|Remote, Cyprus|Remote|Limassol, Cyprus'
      && !('locations' in remote[2]),
    'is_remote appends Remote once',
    remote.map((j) => j.location),
  );

  const partial = parseManatalResponse(page([
    null,
    row(1, { position_name: '  ' }),
    row(2, { hash: '' }),
    row(3, { hash: 9 }),
    row(4, { id: 'abc', contract_details: 'something_else', description: null, hash: 'OK' }),
  ]), 'Acme', 'acme');
  check(
    partial.length === 1 && !('listingIdentity' in partial[0]) && !('employmentType' in partial[0])
      && !('description' in partial[0]),
    'rows without title or hash are dropped; unknown fields are left off',
    partial,
  );

  check(
    !('locations' in remote[1]),
    'a place that names Remote stays out of locations',
    remote[1],
  );

  // History seeds: every posting of one board is one seed the provider accepts.
  const { atsBoardUrlOf } = await import(pathToFileURL(join(ROOT, 'history-ats-seeds.mjs')).href);
  const seeds = [
    'http://www.careers-page.com/acme/job/A',
    'https://careers-page.com/acme/job/B/apply?src=x#top',
  ].map((url) => atsBoardUrlOf(url));
  check(
    seeds.every((seed) => seed === 'https://www.careers-page.com/acme'),
    'history posting links reduce to one HTTPS board seed',
    seeds,
  );
  check(atsBoardUrlOf('https://www.careers-page.com/') === null, 'a link without a slug gives no seed', null);
  const refused = [
    'https://www.careers-page.com:8443/acme/job/A',
    'https://user:pw@www.careers-page.com/acme/job/A',
    'https://www.careers-page.com/ac.me/job/A',
  ].map((url) => atsBoardUrlOf(url));
  check(refused.every((seed) => seed === null), 'a link the provider refuses gives no seed', refused);

  // Empty vs broken
  check(parseManatalResponse(page([]), 'Acme', 'acme').length === 0, 'results: [] is an empty board', null);
  for (const body of [{}, { results: null }, { detail: 'Not found.' }, '', null, 5]) {
    let message = '';
    try {
      parseManatalResponse(body, 'Acme', 'acme');
    } catch (err) {
      message = err.message;
    }
    check(message.includes('expected results[]'), `${JSON.stringify(body)} throws`, message);
  }

  // Pagination
  const two = stubCtx([page([row(1), row(2)], NEXT), page([row(2), row(3)])]);
  const walked = await manatal.fetch(entry, two);
  check(walked.length === 3 && !walked.truncated, 'follows next and de-duplicates shifted rows', walked.map((j) => j.url));
  check(
    two.calls.length === 2
      && two.calls[1].url === 'https://api.manatal.com/open/v3/career-page/acme/jobs/?page=2&page_size=100'
      && two.calls.every((c) => c.opts?.redirect === 'error'),
    'builds each page URL itself with redirect: error',
    two.calls,
  );

  let n = 0;
  const endless = stubCtx([null], {
    fetchJson: async () => page([row(++n)], NEXT),
  });
  const capped = await quietly(() => manatal.fetch({ ...entry, max_pages: 3 }, endless));
  check(
    n === 3 && boardTruncation(capped.value)?.reason === 'entry-limit' && capped.warnings.some((w) => w.includes('max_pages')),
    'an entry max_pages stops the walk and is reported as an entry-limit partial read',
    { n, truncated: capped.value.truncated },
  );

  // No page cap: a 5,000-posting board at 100 per page (50 pages, the old default
  // ceiling, and over it) is read whole, ending where the API gives no next link.
  {
    const N = 5000 + 37;
    const PER = 100;
    const big = stubCtx([null], {
      fetchJson: async (url) => {
        const p = Number(new URL(url).searchParams.get('page'));
        const rows = [];
        for (let i = (p - 1) * PER; i < Math.min(p * PER, N); i++) rows.push(row(i + 1));
        return page(rows, p * PER < N ? NEXT : null);
      },
    });
    let calls = 0;
    const counting = { ...big, fetchJson: async (u, o) => { calls++; return big.fetchJson(u, o); } };
    const read = await quietly(() => manatal.fetch(entry, counting));
    check(
      read.value.length === N && new Set(read.value.map((j) => j.url)).size === N && calls === Math.ceil(N / PER)
        && read.warnings.length === 0 && !boardTruncation(read.value),
      `a ${N}-posting board is read whole in ${Math.ceil(N / PER)} requests, no truncation`,
      { got: read.value.length, calls, warnings: read.warnings },
    );
  }

  const probe = stubCtx([page([row(1)], NEXT)], { maxPages: 1 });
  const probed = await quietly(() => manatal.fetch(entry, probe));
  check(
    probe.calls.length === 1 && probed.warnings.length === 0 && !boardTruncation(probed.value),
    'a probe makes one request without a max_pages warning',
    probe.calls.length,
  );

  const budget = new Error('budget');
  let thrown;
  try {
    await manatal.fetch(entry, stubCtx([page([row(1)], NEXT), budget], { maxPages: 2 }));
  } catch (err) {
    thrown = err;
  }
  check(thrown === budget, 'a probe rejection propagates unwrapped', thrown?.message);

  const flaky = await quietly(() => manatal.fetch(entry, stubCtx([page([row(1)], NEXT), httpError(503)])));
  check(
    flaky.value.length === 1 && flaky.value.truncated?.reason === 'fetch-error'
      && !flaky.warnings.some((w) => w.includes('max_pages')),
    'a later page failure keeps earlier pages',
    flaky.warnings,
  );

  let firstPageError;
  try {
    await manatal.fetch(entry, stubCtx([httpError(404)]));
  } catch (err) {
    firstPageError = err;
  }
  check(firstPageError?.status === 404, 'a first-page 404 (unknown slug) throws', firstPageError?.message);
} catch (err) {
  fail(`manatal provider tests crashed: ${err.stack || err.message}`);
}
