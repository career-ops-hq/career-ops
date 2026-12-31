// tests/providers/peopleadmin.test.mjs — offline contract tests for the
// PeopleAdmin per-tenant Atom feed provider. The fixtures copy the shape of the
// live feed (escaped text, no CDATA, one line per element) with fictional content.
//
// Run:  node --test tests/providers/peopleadmin.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const load = (file) => import(pathToFileURL(join(ROOT, file)).href);
const { default: peopleadmin, parsePeopleAdminFeed } = await load('providers/peopleadmin.mjs');
const { resolveProvider, loadProviders } = await load('providers/_registry.mjs');

const HOST = 'exampleu.peopleadmin.com';
const FEED_URL = `https://${HOST}/postings/all_jobs.atom`;
const ENTRY = { name: 'Example University', careers_url: `https://${HOST}/postings/search` };

const feed = (entries, host = HOST) => `<?xml version="1.0" encoding="UTF-8"?>
<feed xml:lang="en-US" xmlns="http://www.w3.org/2005/Atom" xmlns:pa="${host}">
  <id>tag:${host},2005:/postings/all_jobs</id>
  <link rel="alternate" type="text/html" href="https://${host}"/>
  <link rel="self" type="application/atom+xml" href="https://${host}/postings/all_jobs.atom"/>
  <title>Example University: All Jobs</title>
  <updated>2026-12-18T14:25:23-05:00</updated>
${entries.join('\n')}
</feed>
`;

const posting = (id, { host = HOST, href = `https://${host}/postings/${id}`, title = `Role ${id}`, published = '2026-12-18T14:25:23-05:00' } = {}) => `  <entry>
    <id>${href}</id>
    <published>${published}</published>
    <updated>2026-12-22T09:00:00-05:00</updated>
    <link rel="alternate" type="text/html" href="${href}"/>
    <title>${title}</title>
    <content>&lt;div&gt;Runs the lab&amp;#39;s R&amp;amp;D &lt;b&gt;safety&lt;/b&gt; program.&lt;br&gt;Visa sponsorship is available.&lt;/div&gt;</content>
    <author>
      <name>Physics &amp; Astronomy - 1234</name>
    </author>
  </entry>`;

// What a site with no open postings serves: one entry with no <published>.
const NO_POSTINGS = `  <entry>
    <id>https://${HOST}/postings/search</id>
    <link rel="alternate" type="text/html" href="https://${HOST}/postings/search"/>
    <updated>2026-12-30T21:47:19-08:00</updated>
    <title>No Positions Currently Open</title>
    <content>Sorry, there are no positions currently open. Please check back at a later date.</content>
    <author>
      <name>Example University</name>
    </author>
  </entry>`;

/** A ctx whose fetchText answers from `answer(call number)` and records every request. */
function ctxWith(answer, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      return answer(calls.length);
    },
    ...extra,
  };
}

const parse = (xml, options = {}) => parsePeopleAdminFeed(xml, { host: HOST, company: 'Example University', ...options });

test('detect() claims any URL on a tenant host and rebuilds the feed URL', () => {
  assert.equal(peopleadmin.id, 'peopleadmin');
  for (const [url, host] of [
    ['https://exampleu.peopleadmin.com', HOST],
    ['https://ExampleU.peopleadmin.com/postings/search?query=lab', HOST],
    ['https://exampleu.peopleadmin.com:8443/postings/1234', HOST],
    ['https://exampleu.peopleadmin.com./postings/search', HOST],
    ['https://exampleu.peopleadmin.com../postings/search', HOST],
    ['https://exampleu.peopleadmin.ca/', 'exampleu.peopleadmin.ca'],
  ]) {
    const want = { url: `https://${host}/postings/all_jobs.atom` };
    assert.deepEqual(peopleadmin.detect({ name: 'X', careers_url: url }), want, url);
    assert.deepEqual(peopleadmin.detect({ name: 'X', api: url }), want, `api: ${url}`);
  }
});

test('detect() returns null for every other host and for junk input', () => {
  for (const careers_url of [
    'http://exampleu.peopleadmin.com/',
    'https://peopleadmin.com/',
    'https://www.peopleadmin.com/',
    'https://a.b.peopleadmin.com/',
    'https://exampleu.peopleadmin.com.evil.example/',
    'https://evilpeopleadmin.com/',
    'https://exampleu.peopleadminXcom.example/',
    'https://evil.example/exampleu.peopleadmin.com/',
    'https://jobs.example.edu/postings/search',
    'not a url', '', null, undefined, 42, {},
  ]) assert.equal(peopleadmin.detect({ name: 'X', careers_url }), null, JSON.stringify(careers_url));
  assert.equal(peopleadmin.detect(null), null);
  assert.equal(peopleadmin.detect({}), null);
});

test('the registry gives a tenant host to this provider, a branded host only when it is named', async () => {
  const providers = await loadProviders(join(ROOT, 'providers'));
  const idOf = (entry) => resolveProvider(entry, providers)?.provider?.id;
  const branded = { name: 'X', careers_url: 'https://jobs.example.edu/postings/search' };
  assert.equal(idOf(ENTRY), 'peopleadmin');
  assert.notEqual(idOf(branded), 'peopleadmin');
  assert.equal(idOf({ ...branded, provider: 'peopleadmin' }), 'peopleadmin');
});

test('fetch() reads the whole board in one request and maps the fields', async () => {
  const ctx = ctxWith(() => feed([posting(1001, { title: 'Research &amp; Data Analyst ' }), posting(1002)]), { maxPages: 1 });
  const jobs = await peopleadmin.fetch(ENTRY, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, FEED_URL);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(ctx.calls[0].opts.timeoutMs, 30_000);
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    title: 'Research & Data Analyst',
    url: `https://${HOST}/postings/1001`,
    company: 'Example University',
    location: '',
    department: 'Physics & Astronomy - 1234',
    postedAt: Date.UTC(2026, 11, 18, 19, 25, 23),
    // <content> is one field of the posting, so it must not be a `description`.
    visaText: "Runs the lab's R&D safety program. Visa sponsorship is available.",
  });
});

test('fetch() reads a branded host when the provider is named, and fills default_location', async () => {
  const host = 'jobs.example.edu';
  const ctx = ctxWith(() => feed([posting(7, { host })], host));
  const jobs = await peopleadmin.fetch(
    { name: 'Example University', provider: 'peopleadmin', careers_url: `https://${host}:8443/any/path`, default_location: ' Exampleville, NC ' },
    ctx,
  );
  assert.equal(ctx.calls[0].url, `https://${host}/postings/all_jobs.atom`);
  assert.equal(jobs[0].url, `https://${host}/postings/7`);
  assert.equal(jobs[0].location, 'Exampleville, NC');
});

test('fetch() refuses a URL that is not https on a public named host before any request', async () => {
  for (const careers_url of [
    'http://jobs.example.edu/', 'https://127.0.0.1/', 'https://[::1]/', 'https://localhost/', 'https://hr.internal/',
    'https://localhost./', 'https://hr.internal./', 'https://localhost../', 'https://hr.internal../', 'nope', undefined,
  ]) {
    const ctx = ctxWith(() => feed([posting(1)]));
    await assert.rejects(peopleadmin.fetch({ name: 'X', provider: 'peopleadmin', careers_url }, ctx), /peopleadmin: careers_url must be/, String(careers_url));
    assert.equal(ctx.calls.length, 0, String(careers_url));
  }
});

test('fetch() retries a 503 and passes a lasting error on unchanged', async () => {
  const busy = Object.assign(new Error('HTTP 503'), { status: 503 });
  const once = ctxWith((n) => { if (n === 1) throw busy; return feed([posting(1)]); });
  assert.equal((await peopleadmin.fetch(ENTRY, once)).length, 1);
  assert.equal(once.calls.length, 2);

  const gone = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(peopleadmin.fetch(ENTRY, ctxWith(() => { throw gone; }, { maxPages: 1 })), (err) => err === gone);
});

test('a malformed entry is skipped and the rest of the board stands', () => {
  const jobs = parse(feed([
    posting(1, { title: '' }),
    posting(2, { href: 'https://evil.example/postings/2' }),
    posting(3, { href: `http://${HOST}/postings/3` }),
    posting(4, { href: `https://${HOST}/postings/search` }),
    posting(5, { href: '' }),
    posting(6, { published: 'soon' }),
    posting(7, { href: `https://${HOST}/postings/7/print` }),
  ]));
  assert.deepEqual(jobs.map((j) => j.url), [`https://${HOST}/postings/6`]);
  assert.equal('postedAt' in jobs[0], false);
});

test('the "no positions" notice and a feed with no entries are an empty board', () => {
  assert.deepEqual(parse(feed([NO_POSTINGS])), []);
  assert.deepEqual(parse(feed([])), []);
});

test('a body that is not a complete feed of postings throws', () => {
  const whole = feed([posting(1), posting(2)]);
  for (const body of ['', '<html><body>Request blocked</body></html>', whole.slice(0, whole.indexOf('</feed>')), null, {}]) {
    assert.throws(() => parse(body), /did not return a complete Atom feed/, JSON.stringify(body)?.slice(0, 60));
  }
  assert.throws(() => parse(feed([posting(1, { href: `https://${HOST}/openings/1` })])), /none of the 1 entries .* is a posting/);
  assert.throws(() => parse(whole.replaceAll('<entry>', '<entry xml:lang="en">').replaceAll('<title>', '<title type="text">')), /none of the 2 entries/);
  assert.throws(() => parse(whole.replace(/<(\/?)entry>/g, '<$1atom:entry>')), /none of the 0 entries .* is a posting/);
});
