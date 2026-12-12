// tests/providers/level.test.mjs — provider-contract tests for the Level
// board-wide XML provider (providers/level.mjs, #4241).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

console.log('\nProvider — level');

const levelModule = await import(pathToFileURL(join(ROOT, 'providers/level.mjs')).href);
const level = levelModule.default;
const { parseLevelJob, createLevelFeedSplitter, loadLevelFeed, LEVEL_CATALOGUE_URLS, LEVEL_CATALOGUE_PARTS, LEVEL_FEED_TIMEOUT_MS, LEVEL_FEED_PART_MAX_BYTES } = levelModule;

const check = (condition, ok, bad) => {
  if (condition) pass(ok);
  else fail(bad);
};

// ── Fixture: one <job> block in the feed's real shape ──
const jobBlock = (overrides = {}) => {
  const fields = {
    id: '00000622-51dc-4584-a87c-7b5a4fd245aa',
    title: 'Business Development Representative',
    url: 'https://jobsbylevel.com/jobs/business-development-representative-at-miro-8462d2?utm_source=feed&utm_medium=feed&utm_campaign=job_syndication&utm_content=jobs',
    link: 'https://jobsbylevel.com/jobs/business-development-representative-at-miro-8462d2?utm_source=feed&utm_medium=feed&utm_campaign=job_syndication&utm_content=jobs',
    company: 'Miro',
    company_url: 'https://jobsbylevel.com/companies/miro',
    apply_url: 'https://jobs.ashbyhq.com/miro/55a8ad2b-2cf2-42bb-b6e8-8bc704fe70e7/application',
    level: '1',
    level_label: 'Little AI (AI Level 1)',
    location: '<city><![CDATA[Austin, TX]]></city><country><![CDATA[US]]></country>',
    country: 'US',
    remote: '1',
    category: 'sales',
    contract_type: 'FullTime',
    date: '2026-11-30T19:31:40.517Z',
    salary_min: '164000',
    salary_max: '234000',
    salary_currency: 'USD',
    salary_frequency: 'year',
    description: '<p><strong>About the Team</strong></p><p>Builds widgets &amp; gadgets.</p>',
    ...overrides,
  };
  const inner = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `<${name}><![CDATA[${value}]]></${name}>`)
    .join('');
  return `<job id="${fields.id}">${inner}</job>`;
};

const feedDoc = (...blocks) => `<?xml version="1.0" encoding="UTF-8"?>\n<jobs>\n${blocks.join('\n')}\n</jobs>`;

// ── 1. Provider id ──
check(level.id === 'level', 'level.id is "level"', `level.id is ${JSON.stringify(level.id)}`);

// ── 2. detect() — explicit provider selection only (board-wide feed) ──
{
  const hit = level.detect({ name: 'Level', provider: 'level' });
  check(
    hit && hit.url === LEVEL_CATALOGUE_URLS[0],
    'level.detect() resolves provider:level to the first catalogue part URL',
    `level.detect() returned ${JSON.stringify(hit)}`,
  );
  check(level.detect({ name: 'Level' }) === null, 'level.detect() returns null without provider:level', 'level.detect() claimed an entry without provider:level');
  check(level.detect(null) === null, 'level.detect(null) returns null, never throws', 'level.detect(null) did not return null');
  check(level.detect({ provider: 'other' }) === null, 'level.detect() returns null for another provider id', 'level.detect() claimed another provider id');
}

// ── 3. parseLevelJob — the full row ──
{
  const job = parseLevelJob(jobBlock());
  check(
    job?.title === 'Business Development Representative'
      && job?.url === 'https://jobs.ashbyhq.com/miro/55a8ad2b-2cf2-42bb-b6e8-8bc704fe70e7/application'
      && job?.company === 'Miro'
      && job?.location === 'Austin, TX',
    'parseLevelJob reads title, employer apply URL, company and city',
    `full row = ${JSON.stringify(job)}`,
  );
  check(
    Array.isArray(job?.locations) && job.locations.length === 1 && job.locations[0] === 'Austin, TX'
      && job?.country === 'US',
    'parseLevelJob sets locations [city] and the dedicated country code',
    `locations/country = ${JSON.stringify([job?.locations, job?.country])}`,
  );
  check(
    job?.postedAt === Date.parse('2026-11-30T19:31:40.517Z'),
    'parseLevelJob reads the ISO date as postedAt',
    `postedAt = ${JSON.stringify(job?.postedAt)}`,
  );
  check(
    job?.employmentType === 'full_time',
    'parseLevelJob normalizes contract_type FullTime to full_time',
    `employmentType = ${JSON.stringify(job?.employmentType)}`,
  );
  check(
    job?.workplaceType === 'remote',
    'parseLevelJob reads the dedicated remote flag as workplaceType remote',
    `workplaceType = ${JSON.stringify(job?.workplaceType)}`,
  );
  check(
    job?.salary?.min === 164000 && job?.salary?.max === 234000
      && job?.salary?.currency === 'USD' && job?.salary?.period === 'year'
      && job?.salary?.posted?.min === 164000 && job?.salary?.posted?.max === 234000,
    'parseLevelJob reads the yearly salary with as-posted bounds',
    `salary = ${JSON.stringify(job?.salary)}`,
  );
  check(
    typeof job?.description === 'string' && job.description.includes('Builds widgets')
      && !job.description.includes('<p>') && !job.description.includes('&amp;'),
    'parseLevelJob strips the description HTML and decodes entities',
    `description = ${JSON.stringify(job?.description?.slice(0, 120))}`,
  );
  check(
    job?.externalId === '00000622-51dc-4584-a87c-7b5a4fd245aa'
      && job?.listingIdentity?.ats_provider === 'level'
      && job?.listingIdentity?.board_slug === 'level'
      && job?.listingIdentity?.posting_id === '00000622-51dc-4584-a87c-7b5a4fd245aa'
      && Object.keys(job.listingIdentity).length === 3,
    'parseLevelJob returns the level/level/<id> listingIdentity',
    `identity = ${JSON.stringify(job?.listingIdentity)}`,
  );
}

// ── 4. parseLevelJob — URL fallback, drops, and edge cases ──
{
  const noApply = parseLevelJob(jobBlock({ apply_url: undefined }));
  check(
    noApply?.url === 'https://jobsbylevel.com/jobs/business-development-representative-at-miro-8462d2',
    'parseLevelJob falls back to the Level page with tracking params stripped',
    `fallback url = ${JSON.stringify(noApply?.url)}`,
  );
  const httpApply = parseLevelJob(jobBlock({ apply_url: 'http://jobs.ashbyhq.com/miro/abc/application' }));
  check(
    httpApply?.url === 'https://jobsbylevel.com/jobs/business-development-representative-at-miro-8462d2',
    'parseLevelJob refuses a non-https apply_url and falls back to the Level page',
    `http apply url = ${JSON.stringify(httpApply?.url)}`,
  );
  // A self-linked apply_url is rejected before the selection, so the
  // tracking params go: the canonical page URL is the fallback (#4241).
  const selfLinked = parseLevelJob(jobBlock({ apply_url: 'https://jobsbylevel.com/jobs/business-development-representative-at-miro-8462d2?utm_source=feed&utm_medium=feed' }));
  check(
    selfLinked?.url === 'https://jobsbylevel.com/jobs/business-development-representative-at-miro-8462d2',
    'parseLevelJob refuses a self-linked apply_url and falls back to the canonical Level page',
    `self-linked apply url = ${JSON.stringify(selfLinked?.url)}`,
  );
  check(parseLevelJob(jobBlock({ title: undefined })) === null, 'parseLevelJob drops a row with no title', 'a title-less row was kept');
  check(parseLevelJob(jobBlock({ url: undefined, link: undefined, apply_url: undefined })) === null, 'parseLevelJob drops a row with no URL at all', 'a URL-less row was kept');
  const paddedId = parseLevelJob(jobBlock({ id: ' 00000622-51dc-4584-a87c-7b5a4fd245aa ' }));
  check(
    paddedId && !('listingIdentity' in paddedId) && !('externalId' in paddedId),
    'a padded posting id leaves listingIdentity and externalId off, row kept',
    `padded-id row = ${JSON.stringify(paddedId?.listingIdentity)}`,
  );
  const oneSided = parseLevelJob(jobBlock({ salary_max: undefined }));
  check(
    oneSided?.salary?.min === 164000 && oneSided?.salary?.max === 164000
      && oneSided?.salary?.posted?.min === 164000 && !('max' in (oneSided?.salary?.posted ?? {})),
    'parseLevelJob fills a one-sided salary from the other bound, posted stays one-sided',
    `one-sided salary = ${JSON.stringify(oneSided?.salary)}`,
  );
  const unknownFreq = parseLevelJob(jobBlock({ salary_frequency: 'fortnightly' }));
  check(
    unknownFreq && !('salary' in unknownFreq),
    'parseLevelJob leaves salary off when the pay period cannot be annualized',
    `unknown-frequency salary = ${JSON.stringify(unknownFreq?.salary)}`,
  );
  const badDate = parseLevelJob(jobBlock({ date: 'not-a-date' }));
  check(
    badDate && !('postedAt' in badDate),
    'parseLevelJob leaves postedAt off for an unparseable date',
    `bad-date postedAt = ${JSON.stringify(badDate?.postedAt)}`,
  );
  const intern = parseLevelJob(jobBlock({ contract_type: 'Intern' }));
  check(intern?.employmentType === 'internship', 'parseLevelJob reads Intern as internship', `intern type = ${JSON.stringify(intern?.employmentType)}`);
  const permanent = parseLevelJob(jobBlock({ contract_type: 'Permanent' }));
  check(permanent && !('employmentType' in permanent), 'parseLevelJob leaves employmentType off for Permanent', `permanent type = ${JSON.stringify(permanent?.employmentType)}`);
  const onsite = parseLevelJob(jobBlock({ remote: undefined }));
  check(onsite && !('workplaceType' in onsite), 'parseLevelJob leaves workplaceType off without the remote flag', `onsite workplaceType = ${JSON.stringify(onsite?.workplaceType)}`);
  // An entity outside CDATA decodes before any keyword match runs (#2923).
  const plainEntity = jobBlock({ title: 'A &amp; B Engineer' }).replace(
    '<title><![CDATA[A &amp; B Engineer]]></title>',
    '<title>A &amp; B Engineer</title>',
  );
  const decoded = parseLevelJob(plainEntity);
  check(
    decoded?.title === 'A & B Engineer',
    'parseLevelJob decodes an entity in a plain-text title',
    `entity title = ${JSON.stringify(decoded?.title)}`,
  );
}

// ── 5. Splitter — chunked input, split mid-tag and mid-CDATA ──
{
  const blocks = [];
  const splitter = createLevelFeedSplitter((block) => blocks.push(block));
  const doc = feedDoc(jobBlock(), jobBlock({ id: '11111111-2222-3333-4444-555555555555', title: 'Second Job' }));
  for (let i = 0; i < doc.length; i += 7) splitter.push(doc.slice(i, i + 7));
  check(
    blocks.length === 2 && blocks.every((b) => b.startsWith('<job ') && b.endsWith('</job>')),
    'the splitter reassembles two jobs from 7-char chunks',
    `split blocks: ${blocks.length}`,
  );
  check(splitter.sawRoot && splitter.sawRootEnd, 'the splitter saw the <jobs> root open and close', 'splitter root flags not set');
}

// ── 5b. Splitter — a literal </job> inside description CDATA is posting text ──
{
  // The literal closing tag sits inside the description CDATA; the splitter
  // must not end the posting there, whole or in chunks.
  const cdataJob = jobBlock({ description: '<p>Closing tag </job> inside the description.</p><p>Still the same job.</p>' });
  const second = jobBlock({ id: '11111111-2222-3333-4444-555555555555', title: 'Second Job' });
  const checkCdata = (label, blocks) => {
    check(
      blocks.length === 2 && blocks.every((b) => b.startsWith('<job ') && b.endsWith('</job>')),
      `the splitter keeps a </job> inside description CDATA whole (${label})`,
      `${label} split blocks: ${blocks.length}`,
    );
    const first = parseLevelJob(blocks[0]);
    check(
      first?.description?.includes('Closing tag') && first?.description?.includes('Still the same job'),
      `the CDATA posting keeps its full description (${label})`,
      `${label} description = ${JSON.stringify(first?.description)}`,
    );
    check(
      parseLevelJob(blocks[1])?.title === 'Second Job',
      `the job after the CDATA posting still parses (${label})`,
      `${label} second title = ${JSON.stringify(parseLevelJob(blocks[1])?.title)}`,
    );
  };
  const wholeBlocks = [];
  const whole = createLevelFeedSplitter((block) => wholeBlocks.push(block));
  whole.push(feedDoc(cdataJob, second));
  checkCdata('whole', wholeBlocks);
  const chunkBlocks = [];
  const chunked = createLevelFeedSplitter((block) => chunkBlocks.push(block));
  const doc = feedDoc(cdataJob, second);
  for (let i = 0; i < doc.length; i += 7) chunked.push(doc.slice(i, i + 7));
  checkCdata('7-char chunks', chunkBlocks);
}

// ── 5c. Splitter — a literal <![CDATA[ inside description CDATA is posting text ──
{
  // The description explains CDATA syntax, so it carries a literal
  // `<![CDATA[` opener — and a literal `</job>` for good measure. Counting
  // openers would break the balance for the real `</job>` and the job
  // would never close; the state machine recognises only `]]>` inside
  // CDATA, whole or in chunks.
  const cdataJob = jobBlock({ description: '<p>Write <![CDATA[ to open a raw section; </job> here is just text.</p><p>Still the same job.</p>' });
  const second = jobBlock({ id: '11111111-2222-3333-4444-555555555555', title: 'Second Job' });
  const checkOpener = (label, blocks) => {
    check(
      blocks.length === 2 && blocks.every((b) => b.startsWith('<job ') && b.endsWith('</job>')),
      `the splitter keeps a literal <![CDATA[ inside description CDATA whole (${label})`,
      `${label} split blocks: ${blocks.length}`,
    );
    const first = parseLevelJob(blocks[0]);
    check(
      first?.description?.includes('Write') && first?.description?.includes('Still the same job'),
      `the CDATA-opener posting keeps its full description (${label})`,
      `${label} description = ${JSON.stringify(first?.description)}`,
    );
    check(
      parseLevelJob(blocks[1])?.title === 'Second Job',
      `the job after the CDATA-opener posting still parses (${label})`,
      `${label} second title = ${JSON.stringify(parseLevelJob(blocks[1])?.title)}`,
    );
  };
  const wholeBlocks = [];
  const whole = createLevelFeedSplitter((block) => wholeBlocks.push(block));
  whole.push(feedDoc(cdataJob, second));
  checkOpener('whole', wholeBlocks);
  const chunkBlocks = [];
  const chunked = createLevelFeedSplitter((block) => chunkBlocks.push(block));
  const doc = feedDoc(cdataJob, second);
  for (let i = 0; i < doc.length; i += 7) chunked.push(doc.slice(i, i + 7));
  checkOpener('7-char chunks', chunkBlocks);
}

// ── 6. loadLevelFeed — transport, empty vs broken, probe behaviour ──
const stubStream = (chunks, { throwErr = null } = {}) => {
  const calls = [];
  const fn = async (url, opts, onText) => {
    calls.push({ url, opts });
    if (throwErr) throw throwErr;
    for (const chunk of chunks) await onText(chunk);
    return { bytes: 0, complete: true };
  };
  fn.calls = calls;
  return fn;
};

{
  // One request per catalogue part, each with its own timeout and byte
  // ceiling; the stub answers every part with one job.
  let n = 0;
  const calls = [];
  const perPart = async (url, opts, onText) => {
    calls.push({ url, opts });
    n += 1;
    await onText(feedDoc(jobBlock({ id: `00000000-0000-0000-0000-0000000000${String(n).padStart(2, '0')}`, title: `Part Job ${n}` })));
    return { bytes: 0, complete: true };
  };
  const jobs = await loadLevelFeed({ fetchStream: perPart });
  check(jobs.length === LEVEL_CATALOGUE_PARTS, `loadLevelFeed returns one job per catalogue part (${LEVEL_CATALOGUE_PARTS})`, `jobs: ${jobs.length}`);
  check(
    calls.length === LEVEL_CATALOGUE_PARTS
      && calls.every((call, i) => call.url === LEVEL_CATALOGUE_URLS[i] && call.opts.redirect === 'error'
        && call.opts.timeoutMs === LEVEL_FEED_TIMEOUT_MS && call.opts.maxBytes === LEVEL_FEED_PART_MAX_BYTES),
    'loadLevelFeed makes one request per catalogue part, each with the per-part timeout and byte ceiling',
    `calls: ${JSON.stringify(calls.map((c) => c.url))}`,
  );
}
{
  // A urls override reads exactly those parts (one part here).
  const stream = stubStream([feedDoc(jobBlock())]);
  const jobs = await loadLevelFeed({ fetchStream: stream, urls: [LEVEL_CATALOGUE_URLS[0]] });
  check(
    jobs.length === 1 && stream.calls.length === 1 && stream.calls[0].url === LEVEL_CATALOGUE_URLS[0] && stream.calls[0].opts.redirect === 'error',
    'loadLevelFeed with a urls override reads exactly those parts',
    `calls: ${JSON.stringify(stream.calls)}`,
  );
}
{
  const jobs = await loadLevelFeed({ fetchStream: stubStream(['<?xml version="1.0"?>\n<jobs>\n</jobs>']) });
  check(jobs.length === 0, 'loadLevelFeed returns [] for a well-formed feed with no jobs', `empty feed jobs: ${jobs.length}`);
}
{
  let err = null;
  try {
    await loadLevelFeed({ fetchStream: stubStream(['<html><body>not a feed</body></html>']) });
  } catch (e) { err = e; }
  check(err && /no <jobs> element/.test(err.message), 'loadLevelFeed throws when the response is not the feed', `no-root error: ${err?.message}`);
}
{
  let err = null;
  try {
    await loadLevelFeed({ fetchStream: stubStream(['<?xml version="1.0"?>\n<jobs>\n', jobBlock()]) });
  } catch (e) { err = e; }
  check(err && /ended before <\/jobs>/.test(err.message), 'loadLevelFeed throws when the feed is cut short', `truncated error: ${err?.message}`);
}
{
  // Probe cooperation: ctx.maxPages: 1 still means exactly one list request —
  // the first catalogue part, not the whole catalogue.
  const stream = stubStream([feedDoc(jobBlock())]);
  const jobs = await level.fetch({ name: 'Level', provider: 'level' }, { maxPages: 1, fetchStream: stream });
  check(
    jobs.length === 1 && stream.calls.length === 1 && stream.calls[0].url === LEVEL_CATALOGUE_URLS[0],
    'level.fetch() under a probe makes exactly one list request, to the first catalogue part',
    `probe calls: ${stream.calls.length}, jobs: ${jobs.length}`,
  );
}
{
  // The entry's own limits reach the feed: timeout_ms and max_response_mb
  // are passed through to every part request, per part.
  const stream = stubStream([feedDoc(jobBlock())]);
  const jobs = await level.fetch(
    { name: 'Level', provider: 'level', timeout_ms: 45_000, max_response_mb: 40 },
    { maxPages: 1, fetchStream: stream },
  );
  check(
    jobs.length === 1 && stream.calls.length === 1
      && stream.calls[0].opts.timeoutMs === 45_000 && stream.calls[0].opts.maxBytes === 40 * 1024 * 1024,
    "level.fetch() passes the entry's timeout_ms and max_response_mb through to the part request",
    `entry-limit calls: ${JSON.stringify(stream.calls.map((c) => c.opts))}`,
  );
}
{
  // Invalid entry limits fall back to the provider defaults, not to a
  // zero or unbounded request.
  const stream = stubStream([feedDoc(jobBlock())]);
  const jobs = await level.fetch(
    { name: 'Level', provider: 'level', timeout_ms: 'soon', max_response_mb: -5 },
    { maxPages: 1, fetchStream: stream },
  );
  check(
    jobs.length === 1 && stream.calls.length === 1
      && stream.calls[0].opts.timeoutMs === LEVEL_FEED_TIMEOUT_MS
      && stream.calls[0].opts.maxBytes === LEVEL_FEED_PART_MAX_BYTES,
    'level.fetch() ignores an invalid timeout_ms / max_response_mb and keeps the defaults',
    `invalid-limit calls: ${JSON.stringify(stream.calls.map((c) => c.opts))}`,
  );
}
{
  // A fetchStream rejection while probing propagates unwrapped — and the
  // probe does not retry: one attempt, the same error object.
  const sentinel = new Error('boom');
  const stream = stubStream([], { throwErr: sentinel });
  let err = null;
  try {
    await level.fetch({ name: 'Level', provider: 'level' }, { maxPages: 1, fetchStream: stream });
  } catch (e) { err = e; }
  check(err === sentinel && stream.calls.length === 1, 'level.fetch() propagates a probe rejection unwrapped, without retrying', `probe error: ${err?.message}, calls: ${stream.calls.length}`);
}
{
  // A transient 503 on one part retries that part only: the failed part's
  // jobs join the result once the retry succeeds.
  let attempts = 0;
  const flaky = async (url, opts, onText) => {
    attempts++;
    if (attempts === 1) {
      const err = new Error('HTTP 503 Service Unavailable');
      err.status = 503;
      throw err;
    }
    await onText(feedDoc(jobBlock()));
    return { bytes: 0, complete: true };
  };
  const jobs = await loadLevelFeed({ fetchStream: flaky, urls: [LEVEL_CATALOGUE_URLS[0]] });
  check(
    jobs.length === 1 && attempts === 2,
    'loadLevelFeed retries a transient 503 on one part and keeps the job',
    `retry jobs: ${jobs.length}, attempts: ${attempts}`,
  );
}
{
  // Jobs parsed by a failed attempt are not kept: the part's jobs join the
  // result only after an attempt passes validation, so a retry that
  // succeeds does not double-count them.
  let attempts = 0;
  const flaky = async (url, opts, onText) => {
    attempts++;
    await onText(feedDoc(jobBlock()));
    if (attempts === 1) {
      const err = new Error('HTTP 503 Service Unavailable');
      err.status = 503;
      throw err;
    }
    return { bytes: 0, complete: true };
  };
  const jobs = await loadLevelFeed({ fetchStream: flaky, urls: [LEVEL_CATALOGUE_URLS[0]] });
  check(
    jobs.length === 1 && attempts === 2,
    'loadLevelFeed keeps a retried part\u2019s jobs exactly once',
    `dedup jobs: ${jobs.length}, attempts: ${attempts}`,
  );
}
{
  // A 503 that never clears exhausts the bounded retry and throws — it
  // does not return a partial board as complete.
  let attempts = 0;
  const failing = async () => {
    attempts++;
    const err = new Error('HTTP 503 Service Unavailable');
    err.status = 503;
    throw err;
  };
  let err = null;
  try {
    await loadLevelFeed({ fetchStream: failing, urls: [LEVEL_CATALOGUE_URLS[0]] });
  } catch (e) { err = e; }
  check(
    err && /503/.test(err.message) && attempts === 3,
    'loadLevelFeed throws after exhausting the bounded retry (3 attempts)',
    `exhausted error: ${err?.message}, attempts: ${attempts}`,
  );
}
{
  // A non-retryable failure is not retried: one attempt, same error.
  let attempts = 0;
  const failing = async () => {
    attempts++;
    const err = new Error('HTTP 404 Not Found');
    err.status = 404;
    throw err;
  };
  let err = null;
  try {
    await loadLevelFeed({ fetchStream: failing, urls: [LEVEL_CATALOGUE_URLS[0]] });
  } catch (e) { err = e; }
  check(
    err && /404/.test(err.message) && attempts === 1,
    'loadLevelFeed does not retry a non-retryable 404',
    `404 error: ${err?.message}, attempts: ${attempts}`,
  );
}
{
  // A part that fails validation is not retried either: a wrong-shape
  // response would fail the same way on every attempt.
  let attempts = 0;
  const wrongShape = async (url, opts, onText) => {
    attempts++;
    await onText('<html><body>not a feed</body></html>');
    return { bytes: 0, complete: true };
  };
  let err = null;
  try {
    await loadLevelFeed({ fetchStream: wrongShape, urls: [LEVEL_CATALOGUE_URLS[0]] });
  } catch (e) { err = e; }
  check(
    err && /no <jobs> element/.test(err.message) && attempts === 1,
    'loadLevelFeed does not retry a part that fails validation',
    `validation error: ${err?.message}, attempts: ${attempts}`,
  );
}

// ── 7. listingIdentity — the same posting at its Level page is already seen ──
{
  const { isOfferSeen, markOfferSeen, listingIdentityToken } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  const stream = stubStream([feedDoc(jobBlock())]);
  const [row] = await level.fetch({ name: 'Level', provider: 'level' }, { fetchStream: stream });
  const levelPage = { ...row, url: 'https://jobsbylevel.com/jobs/business-development-representative-at-miro-8462d2/' };
  const seen = new Set();
  markOfferSeen(row, seen);
  check(
    isOfferSeen(levelPage, seen),
    'the same Level posting under its Level-page URL is already seen (one row, not two)',
    'Level-page URL was not recognised as the same posting',
  );
  const [other] = await level.fetch({ name: 'Level', provider: 'level' }, {
    fetchStream: stubStream([feedDoc(jobBlock({ id: '99999999-8888-7777-6666-555555555555', title: 'Other Job', apply_url: 'https://jobs.ashbyhq.com/miro/00000000-0000-0000-0000-000000000000/application' }))]),
  });
  check(
    listingIdentityToken(other) && listingIdentityToken(other) !== listingIdentityToken(row) && !isOfferSeen(other, seen),
    'a different Level job id is a different listing',
    `other token = ${listingIdentityToken(other)}`,
  );
}
