// tests/providers/prospective-ohws.test.mjs — prospective.ch OHWS JSON service.
import assert from 'node:assert/strict';
import { pass, fail } from '../helpers.mjs';
import ohws, {
  resolveMedium,
  jobsUrl,
  resolveMaxPages,
  toEpochMs,
  buildLocation,
  buildDescription,
  parseJobs,
} from '../../providers/prospective-ohws.mjs';

console.log('\nProvider — prospective-ohws (ohws.prospective.ch JSON service)');

const SERVICE = 'ohws.prospective.ch';
const MEDIUM = '1950';
const page0 = `https://${SERVICE}/public/v1/medium/${MEDIUM}/jobs?lang=en&offset=0&limit=100`;
const entry = { name: 'ExampleCo', careers_url: `https://${SERVICE}/public/v1/medium/${MEDIUM}/jobs` };

async function check(label, run) {
  try {
    await run();
    pass(label);
  } catch (error) {
    fail(`${label} — ${error.message}`);
  }
}

/** A ctx whose fetchJson records every request. */
function stubCtx(body) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      return typeof body === 'function' ? body(url, opts) : body;
    },
    // Present so a provider reaching for the wrong helper fails loudly.
    fetchText: async () => {
      throw new Error('prospective-ohws must read JSON, not text');
    },
  };
}

/** One row in the service's own shape (fields copied from a live response). */
const row = (over = {}) => ({
  id: '10296802',
  viewkey: '08b5a94c-d95b-46a0-866b-b93daa4b1f36',
  title: 'Investment Consultant (f/m/d)',
  attributes: { arbeitsort: ['Lausanne'] },
  szas: {
    sza_title: 'Investment Consultant (f/m/d)',
    'sza_location.city': 'Lausanne',
    'sza_location.region': 'Vaud',
    'sza_location.country': 'Suisse',
    sza_location: 'Le Flon, Lausanne, Suisse',
    sza_introduction: 'Vous ferez partie d&#39;une &#233;quipe.',
    sza_tasks: '<ul><li>Soutien &amp; collaboration</li></ul>',
    sza_requirements: '<ul><li>Formation sup&#233;rieure</li></ul>',
    sza_employment_type: 'Emploi fixe',
    sza_apply_link: 'https://example-bank.wd3.myworkdayjobs.com/jobs/job/Lausanne/x/apply',
  },
  links: { directlink: 'https://jobs.example-bank.ch/offene-stellen/investment-consultant/08b5a94c' },
  start_date: '2026-12-14T14:11:17Z',
  language: 'fr',
  ...over,
});

const body = (jobs, over = {}) => ({ medium_id: MEDIUM, medium_name: null, offset: 0, total: jobs.length, jobs, filtercount: null, ...over });

await check('id is prospective-ohws', () => assert.equal(ohws.id, 'prospective-ohws'));

// ── resolveMedium / detect ─────────────────────────────────────────────────

await check('resolveMedium reads the medium id out of a service URL at any path', () => {
  assert.equal(resolveMedium(entry), MEDIUM);
  assert.equal(resolveMedium({ careers_url: `https://${SERVICE}/public/v1/medium/${MEDIUM}/attributes?lang=de` }), MEDIUM);
  assert.equal(resolveMedium({ api: `https://${SERVICE}/public/v1/medium/${MEDIUM}` }), MEDIUM);
  assert.equal(resolveMedium({ careers_url: `https://${SERVICE.toUpperCase()}/public/v1/medium/7/jobs` }), '7');
});

await check('an explicit prospective_ohws.medium wins and lets careers_url stay branded', () => {
  assert.equal(resolveMedium({ careers_url: 'https://jobs.example-bank.ch/', prospective_ohws: { medium: 1950 } }), MEDIUM);
  assert.equal(resolveMedium({ careers_url: 'https://jobs.example-bank.ch/', prospective_ohws: { medium: '1950' } }), MEDIUM);
  // A configured id that is not a plain number is a config error: it is refused
  // outright rather than interpolated, and does NOT quietly fall back to the
  // URL, which would hide the typo behind a board that happens to work.
  for (const medium of ['../../evil', '19 50', '', 'abc', '1950x', {}, -1, 1.5]) {
    assert.equal(resolveMedium({ careers_url: entry.careers_url, prospective_ohws: { medium } }), null, String(medium));
  }
  // An absent key — including an explicit null — means "not configured", so the
  // service URL still answers.
  for (const medium of [null, undefined]) {
    assert.equal(resolveMedium({ careers_url: entry.careers_url, prospective_ohws: { medium } }), MEDIUM, String(medium));
  }
  assert.equal(resolveMedium({ careers_url: 'https://jobs.example-bank.ch/', prospective_ohws: {} }), null);
});

await check('resolveMedium rejects untrusted, non-https, malformed and missing URLs without throwing', () => {
  for (const careers_url of [
    `http://${SERVICE}/public/v1/medium/${MEDIUM}/jobs`,
    `https://${SERVICE}.evil.example/public/v1/medium/${MEDIUM}/jobs`,
    `https://evil-${SERVICE}/public/v1/medium/${MEDIUM}/jobs`,
    'https://prospective.ch/public/v1/medium/1950/jobs',
    'https://acme.prospective.ch/',
    `https://user:pw@${SERVICE}/public/v1/medium/${MEDIUM}/jobs`,
    `https://${SERVICE}/public/v1/medium/abc/jobs`,
    `https://${SERVICE}/`,
    'not a url',
    '',
    null,
    42,
  ]) assert.equal(resolveMedium({ name: 'X', careers_url }), null, String(careers_url));
  assert.equal(resolveMedium({ name: 'X' }), null);
  assert.equal(resolveMedium(null), null);
  assert.equal(resolveMedium(undefined), null);
});

await check('detect claims the service URL and leaves a branded or foreign board alone', () => {
  assert.deepEqual(ohws.detect(entry), { url: page0 });
  // A port on the input cannot survive: the URL is rebuilt from a literal host.
  assert.deepEqual(ohws.detect({ api: `https://${SERVICE}:8443/public/v1/medium/${MEDIUM}/jobs` }), { url: page0 });
  assert.equal(ohws.detect({ careers_url: 'https://jobs.example-bank.ch/' }), null);
  assert.equal(ohws.detect({ careers_url: 'https://boards.greenhouse.io/acme' }), null);
  // The sibling HTML provider's hosts are not this service.
  assert.equal(ohws.detect({ careers_url: 'https://exampleco.prospective.ch/' }), null);
});

await check('jobsUrl always pins one lang and pages by offset', () => {
  assert.equal(jobsUrl(MEDIUM, 0), page0);
  const second = new URL(jobsUrl(MEDIUM, 100));
  assert.equal(second.searchParams.get('offset'), '100');
  assert.equal(second.searchParams.get('limit'), '100');
  // Pinned: lang changes the directlink path, so varying it would file one
  // posting under several URLs across scans (see the provider header).
  assert.equal(second.searchParams.get('lang'), 'en');
});

await check('resolveMaxPages honours max_pages and clamps to the cap', () => {
  assert.equal(resolveMaxPages({ max_pages: 5 }), 5);
  assert.equal(resolveMaxPages({ max_pages: 9999 }), 200);
  for (const v of [0, -1, 2.5, '5', null, undefined]) assert.equal(resolveMaxPages({ max_pages: v }), 30, String(v));
  assert.equal(resolveMaxPages(null), 30);
});

// ── field mapping ──────────────────────────────────────────────────────────

await check('toEpochMs is NaN-safe and keeps epoch 0', () => {
  assert.equal(toEpochMs('2026-12-14T14:11:17Z'), Date.UTC(2026, 11, 14, 14, 11, 17));
  assert.equal(toEpochMs('1970-01-01T00:00:00Z'), 0);
  for (const v of ['not a date', '', null, undefined, 123, {}]) assert.equal(toEpochMs(v), undefined, String(v));
});

await check('buildLocation composes the sza_location parts and drops a repeated one', () => {
  assert.equal(buildLocation(row().szas), 'Lausanne, Vaud, Suisse');
  assert.equal(
    buildLocation({ 'sza_location.city': 'Zug', 'sza_location.region': 'Zug', 'sza_location.country': 'Schweiz' }),
    'Zug, Schweiz',
    'a region that repeats the city is not printed twice',
  );
  // No structured parts: the free-text line beats an empty location.
  assert.equal(buildLocation({ sza_location: 'Le Flon, Lausanne, Suisse' }), 'Le Flon, Lausanne, Suisse');
  assert.equal(buildLocation({}), '');
  assert.equal(buildLocation(undefined), '');
  // Values arrive as a bare string or a one-element array, and entity-escaped.
  assert.equal(buildLocation({ 'sza_location.city': ['Z&#252;rich'] }), 'Zürich');
});

await check('buildDescription joins the ad sections and decodes them to text', () => {
  const text = buildDescription(row().szas);
  assert.match(text, /Vous ferez partie d'une équipe\./, 'entities decoded, not left escaped');
  assert.match(text, /Soutien & collaboration/);
  assert.match(text, /Formation supérieure/);
  assert.equal(/<\/?(ul|li)>/.test(text), false, 'markup stripped');
  assert.equal(buildDescription({}), '');
});

await check('parseJobs maps the Job shape, including listingIdentity from the payload id', () => {
  const [job] = parseJobs([row()], 'ExampleCo', MEDIUM);
  assert.equal(job.title, 'Investment Consultant (f/m/d)');
  assert.equal(job.url, 'https://jobs.example-bank.ch/offene-stellen/investment-consultant/08b5a94c');
  assert.equal(job.company, 'ExampleCo');
  assert.equal(job.location, 'Lausanne, Vaud, Suisse');
  assert.equal(job.postedAt, Date.UTC(2026, 11, 14, 14, 11, 17));
  assert.equal(job.language, 'fr');
  assert.deepEqual(job.listingIdentity, {
    ats_provider: 'prospective-ohws',
    board_slug: MEDIUM,
    posting_id: '10296802',
  });
});

await check('the employer careers link wins over the ATS apply link, which is the fallback', () => {
  const [withBoth] = parseJobs([row()], 'ExampleCo', MEDIUM);
  assert.match(withBoth.url, /^https:\/\/jobs\.example-bank\.ch\//);
  // No directlink: the apply link is the same employer, one hop further on.
  const [applyOnly] = parseJobs([row({ links: {} })], 'ExampleCo', MEDIUM);
  assert.match(applyOnly.url, /myworkdayjobs\.com/);
  // Neither usable: the row is dropped, never thrown on.
  assert.deepEqual(parseJobs([row({ links: { directlink: 'javascript:alert(1)' }, szas: {} })], 'ExampleCo', MEDIUM), []);
  assert.deepEqual(parseJobs([row({ links: { directlink: 'http://insecure.example/x' }, szas: {} })], 'ExampleCo', MEDIUM), []);
});

await check('employmentType comes only from the dedicated field, never the title', () => {
  // "Emploi fixe" states the term, not the hours: the shared normalizer has no
  // value for it and the key stays off.
  const [permanent] = parseJobs([row()], 'ExampleCo', MEDIUM);
  assert.equal('employmentType' in permanent, false);
  const [intern] = parseJobs([row({ szas: { ...row().szas, sza_employment_type: 'Praktikum' } })], 'ExampleCo', MEDIUM);
  assert.equal(intern.employmentType, 'internship');
  // A title that says "Praktikum" with no field must not set it.
  const noField = row({ title: 'Praktikum Data Science', szas: { ...row().szas, sza_employment_type: '' } });
  assert.equal('employmentType' in parseJobs([noField], 'ExampleCo', MEDIUM)[0], false);
});

await check('malformed rows are dropped, never thrown on, and optional keys stay off', () => {
  const rows = [
    row({ title: '', szas: {} }),            // no title anywhere
    row({ title: undefined, szas: {} }),
    null,
    'not an object',
    row({ id: '2', title: 'Kept', links: { directlink: 'https://jobs.example-bank.ch/o/2' }, szas: {}, start_date: 'nope', language: '' }),
  ];
  const jobs = parseJobs(rows, 'ExampleCo', MEDIUM);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Kept');
  for (const key of ['postedAt', 'language', 'description', 'employmentType']) {
    assert.equal(key in jobs[0], false, `${key} should be omitted, not undefined`);
  }
});

await check('a row whose id is unusable carries no listingIdentity and falls back to URL dedup', () => {
  for (const id of [' 10296802', '', null, undefined, {}, 'has\u0000control']) {
    const [job] = parseJobs([row({ id })], 'ExampleCo', MEDIUM);
    assert.equal('listingIdentity' in job, false, JSON.stringify(id));
  }
  // A numeric id is accepted in its decimal form.
  assert.equal(parseJobs([row({ id: 10296802 })], 'ExampleCo', MEDIUM)[0].listingIdentity.posting_id, '10296802');
});

await check('a title falls back to sza_title when the top-level one is absent', () => {
  const [job] = parseJobs([row({ title: '' })], 'ExampleCo', MEDIUM);
  assert.equal(job.title, 'Investment Consultant (f/m/d)');
});

// ── fetch ──────────────────────────────────────────────────────────────────

await check('fetch reads one page with redirect:error and normalizes it', async () => {
  const ctx = stubCtx(body([row()]));
  const jobs = await ohws.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, page0);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 1);
  assert.equal(jobs.truncated, undefined);
});

await check('an unresolvable medium throws before any request', async () => {
  for (const bad of [{ name: 'X', careers_url: 'https://evil.example/' }, { name: 'X' }]) {
    const ctx = stubCtx(body([]));
    await assert.rejects(() => ohws.fetch(bad, ctx), /prospective-ohws: X needs an https/);
    assert.equal(ctx.calls.length, 0, 'the guard runs before ctx.fetchJson');
  }
});

await check('a present-and-empty jobs array is [], a broken envelope throws', async () => {
  assert.deepEqual(await ohws.fetch(entry, stubCtx(body([]))), []);
  for (const bad of [{}, { jobs: null }, { jobs: {} }, { jobs: 'none' }, { results: [] }, '', 0, true, null]) {
    await assert.rejects(
      () => ohws.fetch(entry, stubCtx(bad)),
      /prospective-ohws: unexpected response .* expected jobs\[\]/,
      JSON.stringify(bad),
    );
  }
});

await check('fetch pages by offset until a short page and de-dupes across pages', async () => {
  const full = Array.from({ length: 100 }, (_, i) => row({ id: String(i), links: { directlink: `https://jobs.example-bank.ch/o/${i}` } }));
  // Page 2 repeats one posting of page 1 and adds one of its own.
  const tail = [row({ id: '0', links: { directlink: 'https://jobs.example-bank.ch/o/0' } }), row({ id: '500', links: { directlink: 'https://jobs.example-bank.ch/o/500' } })];
  const ctx = stubCtx((url) => (new URL(url).searchParams.get('offset') === '0' ? body(full, { total: 102 }) : body(tail, { total: 102 })));
  const jobs = await ohws.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 2, 'stops on the short second page');
  assert.equal(new URL(ctx.calls[1].url).searchParams.get('offset'), '100');
  assert.equal(jobs.length, 101, 'the repeated posting collapses');
  assert.equal(jobs.truncated, undefined);
});

await check('the page ceiling truncates, warns, and reports the stop reason', async () => {
  const full = (tag) => Array.from({ length: 100 }, (_, i) => row({ id: `${tag}-${i}`, links: { directlink: `https://jobs.example-bank.ch/${tag}/${i}` } }));
  let n = 0;
  const ctx = stubCtx(() => body(full(`p${n++}`), { total: 999 }));
  const warnings = [];
  const realError = console.error;
  console.error = (m) => warnings.push(String(m));
  try {
    const jobs = await ohws.fetch({ ...entry, max_pages: 2 }, ctx);
    assert.equal(ctx.calls.length, 2, 'max_pages stops the walk even though total says more');
    assert.equal(jobs.length, 200);
    assert.equal(jobs.truncated?.reason, 'page-cap');
    assert.equal(jobs.truncated?.fetched, 200);
    assert.equal(jobs.truncated?.total, 999);
    assert.equal(warnings.some((w) => /raise max_pages/.test(w)), true);
  } finally {
    console.error = realError;
  }
});

await check('probe: ctx.maxPages issues one request, does not warn, and propagates unwrapped', async () => {
  const full = Array.from({ length: 100 }, (_, i) => row({ id: String(i), links: { directlink: `https://jobs.example-bank.ch/o/${i}` } }));
  const ctx = stubCtx(body(full, { total: 999 }));
  ctx.maxPages = 1;
  const warnings = [];
  const realError = console.error;
  console.error = (m) => warnings.push(String(m));
  try {
    await ohws.fetch(entry, ctx);
    assert.equal(ctx.calls.length, 1, 'exactly one list request under the probe');
    assert.equal(
      warnings.some((w) => /raise max_pages/.test(w)),
      false,
      'a probe cap is not the entry ceiling, so it must not tell the user to raise max_pages',
    );
  } finally {
    console.error = realError;
  }

  // verify-portals identifies its own budget cut-off by the error's identity.
  const boom = Object.assign(new Error('budget'), { status: 429 });
  const bad = stubCtx(() => { throw boom; });
  bad.maxPages = 1;
  await assert.rejects(() => ohws.fetch(entry, bad), (e) => e === boom);
});
