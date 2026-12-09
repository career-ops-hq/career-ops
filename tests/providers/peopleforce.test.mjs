// tests/providers/peopleforce.test.mjs — PeopleForce careers feed provider.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — peopleforce');

const check = (ok, name, detail) => (ok ? pass(name) : fail(`${name}: ${JSON.stringify(detail)}`));

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/peopleforce.mjs')).href);
  const peopleforce = mod.default;
  const { parsePeopleForceResponse } = mod;
  const { markOfferSeen, isOfferSeen, listingIdentityToken } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);

  const FEED = 'https://acme.peopleforce.io/careers.json';
  const entry = { name: 'Acme', careers_url: 'https://acme.peopleforce.io/careers' };
  // The feed's row shape, as live boards serve it.
  const row = (id, extra = {}) => ({
    id,
    title: `QA Engineer ${id}`,
    department: { id: 10, name: 'Engineering' },
    division: null,
    work_type: { id: 20, name: 'Full-time employment' },
    location: { id: 30, name: 'Warsaw HQ' },
    vacancy_url: `https://acme.peopleforce.io/careers/v/${id}-qa-engineer?source=dou`,
    apply_url: `https://acme.peopleforce.io/careers/v/${id}-qa-engineer/a/new?source=dou`,
    created_at: 1788437423000,
    ...extra,
  });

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
  const redirectError = (status, location) => Object.assign(new Error(`HTTP ${status}`), { status, location });

  check(peopleforce.id === 'peopleforce', 'id is "peopleforce"', peopleforce.id);

  // detect()
  for (const careers_url of [
    'https://acme.peopleforce.io/careers',
    'https://acme.peopleforce.io',
    'https://ACME.peopleforce.io./careers?page=2',
    'https://acme.peopleforce.io/careers/v/123-qa-engineer',
    'https://acme.peopleforce.io:443/careers',
    // The port is dropped: the feed URL is rebuilt from the tenant alone.
    'https://acme.peopleforce.io:8443/careers',
  ]) {
    const hit = peopleforce.detect({ name: 'Acme', careers_url });
    check(hit?.url === FEED, `detect() claims ${careers_url}`, hit);
  }
  const apiHit = peopleforce.detect({ name: 'Acme', api: 'https://acme.peopleforce.io/careers.json', careers_url: 'https://acme.example/jobs' });
  check(apiHit?.url === FEED, 'detect() honours an explicit api: URL', apiHit);
  for (const careers_url of [
    'http://acme.peopleforce.io/careers',
    'https://user:pw@acme.peopleforce.io/careers',
    'https://app.peopleforce.io/careers',
    'https://app.peopleforce.io/api/careers/v1/vacancies',
    'https://peopleforce.io/careers',
    'https://a.b.peopleforce.io/careers',
    'https://acme.peopleforce.io.evil.example/careers',
    'https://evil.example/acme.peopleforce.io/careers',
    'https://acme.example/careers',
    'not a url',
    '',
    null,
    undefined,
    7,
  ]) {
    const hit = peopleforce.detect({ name: 'X', careers_url });
    check(hit === null, `detect() ignores ${JSON.stringify(careers_url)}`, hit);
  }
  check(peopleforce.detect(null) === null, 'detect() ignores a null entry', null);

  // The host guard runs before any request.
  const guardCtx = stubCtx([[]]);
  let guardError;
  try {
    await peopleforce.fetch({ name: 'Evil', careers_url: 'https://evil.example/careers' }, guardCtx);
  } catch (err) {
    guardError = err;
  }
  check(!!guardError && guardCtx.calls.length === 0, 'an untrusted host throws before any request', guardCtx.calls);

  // Normalization
  const [job] = parsePeopleForceResponse([row(235626)], 'Acme', 'acme');
  check(
    job.title === 'QA Engineer 235626' && job.url === 'https://acme.peopleforce.io/careers/v/235626'
      && job.company === 'Acme' && job.location === 'Warsaw HQ'
      && job.employmentType === 'full_time' && job.department === 'Engineering'
      && job.postedAt === 1788437423000 && !('description' in job),
    'a row maps to the Job shape, with the short posting URL',
    job,
  );
  check(
    job.listingIdentity?.ats_provider === 'peopleforce' && job.listingIdentity.board_slug === 'acme'
      && job.listingIdentity.posting_id === '235626' && Object.keys(job.listingIdentity).length === 3,
    'listingIdentity carries the tenant and the payload id',
    job.listingIdentity,
  );

  // The same vacancy under its long vacancy_url (title slug, ?source=) is one listing.
  const seen = new Set();
  markOfferSeen(job, seen);
  check(
    isOfferSeen({ ...job, url: 'https://acme.peopleforce.io/careers/v/235626-qa-engineer?source=dou' }, seen),
    'the same vacancy at its long vacancy_url is already seen',
    [...seen],
  );
  const [otherTenant] = parsePeopleForceResponse([row(235626)], 'Other', 'other');
  check(
    listingIdentityToken(otherTenant) !== listingIdentityToken(job) && !isOfferSeen(otherTenant, seen),
    'the same id on another tenant is a different listing',
    listingIdentityToken(otherTenant),
  );

  const [contractor, uop, unset, remote] = parsePeopleForceResponse([
    row(1, { work_type: { id: 21, name: 'Contractor' } }),
    row(2, { work_type: { id: 22, name: 'UoP' } }),
    row(3, { work_type: null, department: null, location: null, created_at: null }),
    row(4, { location: { id: 31, name: '  Remote ' } }),
  ], 'Acme', 'acme');
  check(contractor?.employmentType === 'contract', 'work_type "Contractor" reads as contract', contractor);
  check(!('employmentType' in uop), 'a work_type the normalizer does not know is left off', uop);
  check(
    unset?.location === '' && !('employmentType' in unset) && !('department' in unset) && !('postedAt' in unset),
    'null work_type, department, location and created_at leave the fields off',
    unset,
  );
  check(remote?.location === 'Remote', 'location.name is trimmed', remote?.location);

  const kept = parsePeopleForceResponse([
    null,
    'oops',
    row(1, { title: '  ' }),
    row(2, { title: 42 }),
    row(0),
    row(-3),
    row(1.5),
    row(' 7 '),
    row('07'),
    row('\uD800'),
    row('8'),
    row(9, { created_at: Number.NaN }),
  ], 'Acme', 'acme');
  check(
    kept.length === 2 && kept[0].url === 'https://acme.peopleforce.io/careers/v/8'
      && kept[0].listingIdentity?.posting_id === '8' && !('postedAt' in kept[1]),
    'rows without a title or a decimal id are dropped; a bad created_at leaves postedAt off',
    kept,
  );

  // Empty vs broken
  check(parsePeopleForceResponse([], 'Acme', 'acme').length === 0, '[] is an empty board', null);
  for (const [body, got] of [[{}, '[]'], [{ error: 'Not found' }, '[error]'], ['oops', '[string]'], [null, '[null]'], [5, '[number]']]) {
    let message = '';
    try {
      parsePeopleForceResponse(body, 'Acme', 'acme');
    } catch (err) {
      message = err.message;
    }
    check(
      message.startsWith('peopleforce: unexpected response for Acme') && message.includes(`got: ${got}`),
      `${JSON.stringify(body)} throws, naming what it got`,
      message,
    );
  }

  // fetch(): one request, redirect inspected but never followed.
  const one = stubCtx([[row(1), row(2)]]);
  const jobs = await peopleforce.fetch(entry, one);
  check(
    jobs.length === 2 && one.calls.length === 1 && one.calls[0].url === FEED && one.calls[0].opts?.redirect === 'manual',
    'fetch() reads /careers.json once with redirect: manual',
    one.calls,
  );

  const probe = stubCtx([[row(1)]], { maxPages: 1 });
  const probed = await peopleforce.fetch(entry, probe);
  check(probe.calls.length === 1 && probed.length === 1, 'a probe (maxPages: 1) makes exactly one request', probe.calls.length);

  const budget = new Error('budget');
  let thrown;
  try {
    await peopleforce.fetch(entry, stubCtx([budget], { maxPages: 1 }));
  } catch (err) {
    thrown = err;
  }
  check(thrown === budget, 'a probe rejection propagates unwrapped', thrown?.message);

  // An unknown tenant answers 302 to /404: mapped to a 404 for dead-boards.mjs.
  for (const location of ['https://acme.peopleforce.io/404', '/404']) {
    let dead;
    try {
      await peopleforce.fetch(entry, stubCtx([redirectError(302, location)]));
    } catch (err) {
      dead = err;
    }
    check(dead?.status === 404 && /no such tenant/.test(dead.message), `a 302 to ${location} throws a 404`, dead?.message);
  }
  for (const [status, location] of [
    [301, 'https://team.peopleforce.io/careers.json'],
    [301, 'https://evil.example/404'],
    [301, ''],
    // Only the 302 is the known dead-tenant answer.
    [301, 'https://acme.peopleforce.io/404'],
    [307, '/404'],
  ]) {
    let other;
    try {
      await peopleforce.fetch(entry, stubCtx([redirectError(status, location)]));
    } catch (err) {
      other = err;
    }
    check(
      other?.status === undefined && new RegExp(`redirected \\(${status}`).test(other?.message || ''),
      `any other redirect (${status} ${JSON.stringify(location)}) is a named failure, not a 404`,
      other?.message,
    );
  }
  const notFound = Object.assign(new Error('HTTP 404'), { status: 404 });
  let passed;
  try {
    await peopleforce.fetch(entry, stubCtx([notFound]));
  } catch (err) {
    passed = err;
  }
  check(passed === notFound, 'a non-redirect failure passes through as is', passed?.message);

  // fetchDetails (opt-in): descriptions from /careers/v/<id>.json.
  const detail = (id, extra = {}) => ({
    ...row(id),
    description_html: `<div class="trix-content"><p>Role <strong>${id}</strong> &amp; more.</p></div>`,
    description_plain: `Role ${id} & more.`,
    ...extra,
  });
  /** A ctx answering the feed with `rows` and each detail URL from `details`. */
  const detailCtx = (rows, details, extra = {}) => {
    const calls = [];
    return {
      calls,
      sleep: async () => {},
      fetchJson: async (url, opts) => {
        calls.push({ url, opts });
        if (url === FEED) return rows;
        const answer = details[url];
        if (answer instanceof Error) throw answer;
        if (answer === undefined) throw Object.assign(new Error('HTTP 404'), { status: 404 });
        return answer;
      },
      ...extra,
    };
  };
  const detailUrl = (id) => `https://acme.peopleforce.io/careers/v/${id}.json`;
  const quietly = async (fn) => {
    const original = console.warn;
    const warnings = [];
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
      return { value: await fn(), warnings };
    } finally {
      console.warn = original;
    }
  };

  const off = detailCtx([row(1)], { [detailUrl(1)]: detail(1) });
  const offJobs = await peopleforce.fetch(entry, off);
  check(off.calls.length === 1 && !('description' in offJobs[0]), 'without fetchDetails only the feed is read', off.calls.map((c) => c.url));

  const withDetails = { ...entry, peopleforce: { fetchDetails: true } };
  const on = detailCtx([row(1), row(2), row(3)], {
    [detailUrl(1)]: detail(1),
    [detailUrl(2)]: detail(999),
    [detailUrl(3)]: detail(3, { description_plain: '  ' }),
  });
  const onJobs = await peopleforce.fetch(withDetails, on);
  check(
    onJobs[0].description === 'Role 1 & more.' && !('description' in onJobs[1]) && !('description' in onJobs[2]),
    'fetchDetails fills description from description_plain, ignores another vacancy\'s body and an empty one',
    onJobs.map((j) => j.description),
  );
  check(
    on.calls.slice(1).map((c) => c.url).join(' ') === [1, 2, 3].map(detailUrl).join(' ')
      && on.calls.slice(1).every((c) => c.opts?.redirect === 'error'),
    'each detail request goes to /careers/v/<id>.json with redirect: error',
    on.calls,
  );

  const nbsp = detailCtx([row(1)], {
    [detailUrl(1)]: detail(1, { description_plain: 'You will provision servers.\n\n* Visa sponsorship is not offered ' }),
  });
  const [nbspJob] = await peopleforce.fetch(withDetails, nbsp);
  check(
    nbspJob.description === 'You will provision servers.\n\n* Visa sponsorship is not offered',
    'non-breaking spaces become plain spaces; line breaks and list markers stay',
    nbspJob.description,
  );
  const { buildContentFilter } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  check(
    !buildContentFilter({ negative: ['visa sponsorship is not offered'] })(nbspJob.description),
    'a two-word content_filter keyword matches across a former non-breaking space',
    nbspJob.description,
  );

  const flaky = detailCtx([row(1), row(2)], { [detailUrl(1)]: Object.assign(new Error('HTTP 404'), { status: 404 }), [detailUrl(2)]: detail(2) });
  const flakyJobs = await peopleforce.fetch(withDetails, flaky);
  check(
    flakyJobs.length === 2 && !('description' in flakyJobs[0]) && flakyJobs[1].description === 'Role 2 & more.',
    'a failed detail request keeps the vacancy without a description',
    flakyJobs.map((j) => j.description),
  );

  const wanted = detailCtx([row(1, { title: 'QA Engineer' }), row(2, { title: 'Sales Manager' })], { [detailUrl(1)]: detail(1), [detailUrl(2)]: detail(2) }, {
    titleWanted: (title) => /QA/.test(title),
  });
  const wantedJobs = await peopleforce.fetch(withDetails, wanted);
  check(
    wanted.calls.length === 2 && wanted.calls[1].url === detailUrl(1) && wantedJobs.length === 2 && !('description' in wantedJobs[1]),
    'descriptions are fetched only for titles the scan keeps, and every vacancy is still returned',
    wanted.calls.map((c) => c.url),
  );

  const many = detailCtx([row(1), row(2), row(3), row(4)], {});
  const capped = await quietly(() => peopleforce.fetch({ ...entry, peopleforce: { fetchDetails: true, detailLimit: 2 } }, many));
  check(
    many.calls.length === 3 && capped.value.length === 4 && capped.warnings.some((w) => w.includes('detailLimit')),
    'detailLimit caps the detail requests and warns about the rest',
    { calls: many.calls.length, warnings: capped.warnings },
  );

  const probing = detailCtx([row(1), row(2)], { [detailUrl(1)]: detail(1), [detailUrl(2)]: detail(2) }, { maxPages: 1 });
  await peopleforce.fetch(withDetails, probing);
  check(probing.calls.length === 1, 'a probe skips the detail requests even with fetchDetails on', probing.calls.map((c) => c.url));
} catch (err) {
  fail(`peopleforce provider tests crashed: ${err.stack || err.message}`);
}
