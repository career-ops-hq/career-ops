// tests/url-key.test.mjs — normalizeUrl, the deterministic posting-URL key.
//
// url-key.mjs is a root script and gets its own suite, per ARCHITECTURE.md's
// `{module}.test.mjs` rule. These cases previously lived inside
// merge-tracker-url-dedup.test.mjs, which meant the only way to run url-key's
// unit tests was to run a suite named for a different script.
//
// The merge-tracker integration cases stay where they are: they drive the real
// CLI end-to-end, and the merge path is a different thing to prove.
import { pass, fail } from './helpers.mjs';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

// Pin the shipped domain list, then take a FRESH module instance.
//
// test-all.mjs imports every discovered suite into one process, and
// tests/providers/mokahr.test.mjs imports url-key.mjs before this file runs. A
// plain `import` here would therefore reuse that evaluation, which captured
// CAREER_OPS_AGGREGATOR_DOMAINS as it stood then and cached the domain set on
// its first lookup. An operator with that variable set to their own list would
// see the shared-list and coverage-floor cases below read THEIR file and fail,
// which is a green-to-red flip with nothing wrong in the code. The query suffix
// makes this a distinct module key, so the assignment above is the list the
// assertions actually test against.
const inheritedDomainsPath = process.env.CAREER_OPS_AGGREGATOR_DOMAINS;
process.env.CAREER_OPS_AGGREGATOR_DOMAINS =
  fileURLToPath(new URL('../data-static/aggregator-domains.txt', import.meta.url));
const { normalizeUrl, isLossyPostingKey, postingIdentityKey, samePostingPage, isAggregatorUrl, aggregatorDomain, aggregatorPostingId, postingLanguageKey, postingUrlRelation, canonicalJobKey, sameFoldedPosting } =
  await import('../url-key.mjs?shipped-aggregator-list');
// Put the environment back: the suites after this one share the process.
if (inheritedDomainsPath === undefined) delete process.env.CAREER_OPS_AGGREGATOR_DOMAINS;
else process.env.CAREER_OPS_AGGREGATOR_DOMAINS = inheritedDomainsPath;

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

console.log('normalizeUrl()');
ok('strips utm_* and gh_src, keeps gh_jid', () => {
  const a = normalizeUrl('https://careers.airbnb.com/positions/8028783?gh_jid=8028783&utm_source=x&gh_src=abc');
  assert.equal(a, 'https://careers.airbnb.com/positions/8028783?gh_jid=8028783');
});
ok('lowercases host, forces https, drops trailing slash + fragment', () => {
  assert.equal(normalizeUrl('HTTP://Jobs.Lever.co/Stripe/123/#apply'), 'https://jobs.lever.co/Stripe/123');
});
ok('query order does not matter (sorted)', () => {
  assert.equal(normalizeUrl('https://x.com/j?b=2&a=1'), normalizeUrl('https://x.com/j?a=1&b=2'));
});
ok('two genuinely different postings stay different', () => {
  assert.notEqual(
    normalizeUrl('https://job-boards.greenhouse.io/doordashusa/jobs/8027044'),
    normalizeUrl('https://job-boards.greenhouse.io/doordashusa/jobs/8026972'));
});
ok('recognized hash-route job IDs stay distinct', () => {
  assert.notEqual(
    normalizeUrl('https://jobs.example.com/careers#/jobs/123'),
    normalizeUrl('https://jobs.example.com/careers#/jobs/456'));
});
ok('a trailing slash does not collapse two fragment jobs', () => {
  assert.notEqual(
    normalizeUrl('https://jobs.example.com/careers#/job/111/'),
    normalizeUrl('https://jobs.example.com/careers#/job/222/'));
  assert.equal(
    normalizeUrl('https://jobs.example.com/careers#/job/111/'),
    'https://jobs.example.com/careers?_career_ops_fragment_job_id=111');
});
ok('a hashbang does not collapse two fragment jobs', () => {
  assert.notEqual(
    normalizeUrl('https://jobs.example.com/careers#!/job/111'),
    normalizeUrl('https://jobs.example.com/careers#!/job/222'));
});
ok('a language query inside the fragment keeps two versions apart', () => {
  assert.equal(postingUrlRelation(
    'https://jobs.example.com/careers#/jobs/123?lang=en',
    'https://jobs.example.com/careers#/jobs/123?lang=de'), 'distinct');
});
ok('a fragment language param is recognized regardless of its query-name case', () => {
  const en = 'https://jobs.example.com/careers#/jobs/123?Lang=en';
  const de = 'https://jobs.example.com/careers#/jobs/123?Lang=de';
  assert.notEqual(normalizeUrl(en), normalizeUrl(de));
  assert.equal(normalizeUrl(en), normalizeUrl('https://jobs.example.com/careers#/jobs/123?lang=en'));
});
ok('lang in the fragment and lang in the query name the same job', () => {
  assert.equal(postingUrlRelation(
    'https://jobs.example.com/careers#/jobs/123?lang=en',
    'https://jobs.example.com/careers?lang=en#/jobs/123'), 'same');
});
ok('a language query on a #detail/job/<id> route is folded like the other fragment routes', () => {
  const base = 'https://acme.ripplehire.com/candidate/?token=t#detail/job/1001';
  assert.equal(postingUrlRelation(`${base}?lang=en`, `${base}?lang=en-US`), 'same');
  assert.equal(postingUrlRelation(`${base}?lang=en`, `${base}?lang=de`), 'distinct');
  assert.equal(postingUrlRelation(`${base}?lang=en`, base), 'one-sided-language');
});
ok('a fragment language against the bare fragment job is one-sided', () => {
  assert.equal(postingUrlRelation(
    'https://jobs.example.com/careers#/jobs/123?lang=en',
    'https://jobs.example.com/careers#/jobs/123'), 'one-sided-language');
});
ok('pre-existing internal fragment key is preserved beside promoted hash job ID', () => {
  assert.equal(
    normalizeUrl('https://jobs.example.com/careers?_career_ops_fragment_job_id=query-id#/jobs/hash-id'),
    'https://jobs.example.com/careers?_career_ops_fragment_job_id=hash-id&_career_ops_fragment_job_id=query-id');
});
ok('cosmetic fragments still collapse onto the fragment-free key', () => {
  assert.equal(
    normalizeUrl('https://jobs.example.com/careers#apply'),
    normalizeUrl('https://jobs.example.com/careers'));
});
ok('idempotent', () => {
  const once = normalizeUrl('https://X.com/a/?utm_source=y');
  assert.equal(once, normalizeUrl(once));
});
ok('anything that is not an http(s) posting yields NO key', () => {
  assert.equal(normalizeUrl(''), '');
  assert.equal(normalizeUrl(null), '');
  // Non-http references and placeholders must not become comparable values.
  // The earlier lowercased-string fallback gave every one of these a key, so
  // two unrelated employers whose report said "N/A" matched each other.
  for (const v of ['local:jds/foo.md', 'N/A', 'n/a', 'TBD', '—', '-', 'none', 'see email']) {
    assert.equal(normalizeUrl(v), '', `${JSON.stringify(v)} must yield no key`);
  }
});

// Ported here with #3653, which is what introduces isAggregatorUrl and
// aggregatorPostingId. They were written against merge-tracker-url-dedup's
// copy of these unit cases, and #4072 moved that copy into this file while
// #3653 was open. Landing the merge by taking either side alone would have
// dropped ten cases or duplicated the suite.
ok('a fully-qualified host with the root label is the same posting', () => {
  // `example.com.` and `example.com` are the same DNS name — the trailing dot
  // is the root label written explicitly. WHATWG URL preserves it, so without
  // normalization one posting yields two keys and dedup sees two rows where
  // there is one. This is NOT aggregator-specific: an employer board splits the
  // same way, which is why it belongs here rather than in isAggregatorUrl.
  assert.equal(
    normalizeUrl('https://linkedin.com./jobs/1'),
    normalizeUrl('https://linkedin.com/jobs/1'));
  assert.equal(
    normalizeUrl('https://job-boards.greenhouse.io./acme/jobs/7'),
    normalizeUrl('https://job-boards.greenhouse.io/acme/jobs/7'));
  // Case and the root label are independent; both must fold.
  assert.equal(
    normalizeUrl('https://WWW.LinkedIn.COM./jobs/1'),
    normalizeUrl('https://www.linkedin.com/jobs/1'));
  // Only ONE terminal dot is the root label. A doubled dot is not a valid host
  // and must not be silently repaired into a key that matches a real posting.
  assert.notEqual(
    normalizeUrl('https://linkedin.com../jobs/1'),
    normalizeUrl('https://linkedin.com/jobs/1'));
  // A bare root host keeps whatever key it had: rejecting it is a separate
  // decision from folding the root label, and this change does not make it.
  assert.equal(normalizeUrl('https://./jobs/1'), 'https://./jobs/1');
});

// ───────────────────────── isAggregatorUrl (unit) ─────────────────────────
console.log('\nisAggregatorUrl()');
ok('recognizes an aggregator at its apex and on any subdomain', () => {
  for (const u of [
    'https://linkedin.com/jobs/view/4001',
    'https://www.linkedin.com/jobs/view/4001',
    'https://uk.indeed.com/viewjob?jk=abc',
    'https://www.glassdoor.com/job-listing/x',
    'https://www.ziprecruiter.com/c/Acme/Job/Director-of-Marketing',
    'https://www.flexjobs.com/job/1',
    'https://www.career.com/job/2',
    'https://app.resuminder.com/j/3',
    'https://jobs.chicagobusiness.com/job/4',
    'https://www.builtinchicago.org/job/5',
    'https://www.builtinchicago.com/job/5',
    'https://jobs.lever.co/jobgether/abc',
    'https://jobs.eu.lever.co/Jobgether/abc',
    'https://joblink.delaware.gov/job/6',
    'https://jobs.accel.com/companies/x/jobs/7',
  ]) assert.equal(isAggregatorUrl(u), true, `${u} must be recognized`);
});
ok('employer-controlled boards are never aggregators', () => {
  for (const u of [
    'https://boards.greenhouse.io/acme/jobs/7001',
    'https://jobs.lever.co/acme/abc-123',
    'https://jobs.lever.co/jobgetherx/abc-123',
    'https://jobs.ashbyhq.com/acme/abc',
    'https://acme.wd1.myworkdayjobs.com/acme/job/Remote/Director_R1',
    'https://careers.acme.example/jobs/7001',
  ]) assert.equal(isAggregatorUrl(u), false, `${u} must not be treated as an aggregator`);
});
ok('matches on the registrable domain, not a bare substring', () => {
  // A lookalike host must not pass. `host.includes('linkedin.com')` would.
  assert.equal(isAggregatorUrl('https://notlinkedin.com.evil.example/jobs/1'), false);
  assert.equal(isAggregatorUrl('https://linkedin.com.evil.example/jobs/1'), false);
  assert.equal(isAggregatorUrl('https://myindeed.com/jobs/1'), false);
});
ok('anything that is not a URL is not an aggregator', () => {
  for (const v of ['', null, 'N/A', 'local:jds/foo.md']) assert.equal(isAggregatorUrl(v), false);
});
ok('the root label does not hide an aggregator', () => {
  // isAggregatorUrl parses the host itself rather than going through
  // normalizeUrl, so it needs the same folding or a trailing dot downgrades a
  // known aggregator to "employer board" — which is the direction that turns a
  // non-signal back into false evidence of a distinct requisition.
  assert.equal(isAggregatorUrl('https://linkedin.com./jobs/1'), true);
  assert.equal(isAggregatorUrl('https://www.indeed.com./viewjob?jk=1'), true);
  assert.equal(isAggregatorUrl('https://WWW.LinkedIn.COM./jobs/1'), true);
  // The lookalike guard must survive the folding.
  assert.equal(isAggregatorUrl('https://linkedin.com.evil.example./jobs/1'), false);
});

// The domain set is the shared scraper list PLUS a named supplement. Both
// halves are asserted, because each can fail silently in a different way: a
// broken file read leaves only the supplement, and a literal switch to the
// shared file alone would drop LinkedIn and Indeed — the exact pair this change
// exists to collapse.
ok('the shared aggregator list feeds isAggregatorUrl', () => {
  // Entries that exist ONLY in data-static/aggregator-domains.txt, so they can
  // only be recognized if the file is actually being read.
  for (const u of [
    'https://recruit.net/job/x',
    'https://lensa.com/job/x',
    'https://jora.com/job/x',
    'https://betterteam.com/job/x',
    'https://capjeff.com/job/x',
    'https://example.jobboardly.com/job/x',
    'https://nodegree.com/job/x',
    'https://www.recruiter.com/job/x',
    'https://vaia.com/job/x',
  ]) assert.equal(isAggregatorUrl(u), true, `${u} must come from the shared list`);
});

// Coverage floor. Before this change url-key.mjs owned a 13-domain literal; now
// 7 of those live in data-static/aggregator-domains.txt, which is maintained on
// its own schedule and for its own purpose. Dropping one there would silently
// narrow THIS module with nothing failing, so the pre-existing 13 are pinned
// here as a floor. This does not freeze the shared file: it only says url-key
// may not lose ground it already held.
ok('no domain from the pre-existing literal lost coverage', () => {
  for (const d of [
    'adzuna.com', 'builtin.com', 'careerbuilder.com', 'dice.com', 'glassdoor.com',
    'indeed.com', 'jooble.org', 'linkedin.com', 'monster.com', 'simplyhired.com',
    'talent.com', 'wellfound.com', 'ziprecruiter.com',
  ]) assert.equal(isAggregatorUrl(`https://www.${d}/job/1`), true,
    `${d} was an aggregator before this change and must stay one`);
});

ok('the supplement survives: boards the shared list deliberately omits', () => {
  // data-static/aggregator-domains.txt lists scrapers and leaves the big boards
  // out because employers post to them directly. This module still has to treat
  // them as not-employer-controlled, or one posting on LinkedIn and on the
  // employer's ATS lands twice — the bug this PR fixes.
  for (const u of [
    'https://www.linkedin.com/jobs/view/4001',
    'https://uk.indeed.com/viewjob?jk=abc',
    'https://glassdoor.com/job-listing/x',
    'https://ziprecruiter.com/c/x/job/y',
    'https://dice.com/jobs/detail/1',
    'https://wellfound.com/jobs/1',
  ]) assert.equal(isAggregatorUrl(u), true, `${u} must stay an aggregator`);
});

// ───────────────────────── aggregatorDomain (unit) ─────────────────────────
console.log('\naggregatorDomain()');
ok('names the board, folding region and www hosts onto one domain', () => {
  assert.equal(aggregatorDomain('https://www.dice.com/job-detail/acme-tam-0001?src=32'), 'dice.com');
  assert.equal(aggregatorDomain('https://uk.indeed.com/viewjob?jk=abc123'), 'indeed.com');
  assert.equal(aggregatorDomain('https://www.indeed.com/viewjob?jk=abc123'), 'indeed.com');
});
ok('is null off an aggregator, and on a look-alike host', () => {
  assert.equal(aggregatorDomain('https://boards.greenhouse.io/acme/jobs/7001'), null);
  assert.equal(aggregatorDomain('https://linkedin.com.evil.example/jobs/view/4000001'), null);
  assert.equal(aggregatorDomain('not a url'), null);
});

// ───────────────────────── aggregatorPostingId (unit) ─────────────────────────
console.log('\naggregatorPostingId()');
ok('LinkedIn: bare id, title slug and currentJobId are one posting id', () => {
  // The three shapes liveness-api.mjs already resolves to a single posting.
  assert.deepEqual(aggregatorPostingId('https://www.linkedin.com/jobs/view/4000001'),
    { domain: 'linkedin.com', id: '4000001' });
  assert.deepEqual(aggregatorPostingId('https://uk.linkedin.com/jobs/view/director-of-marketing-at-acme-4000001/'),
    { domain: 'linkedin.com', id: '4000001' });
  assert.deepEqual(aggregatorPostingId('https://www.linkedin.com/jobs/search/?currentJobId=4000001&keywords=x'),
    { domain: 'linkedin.com', id: '4000001' });
  // Different ids are different postings — that is the whole point.
  assert.notEqual(aggregatorPostingId('https://www.linkedin.com/jobs/view/4000002').id, '4000001');
});
ok('LinkedIn: the /comm/ link an alert email carries is the same posting id', () => {
  // linkedin.com answers /comm/jobs/view/{id} with a 307 whose session_redirect
  // is /jobs/view/{id}: the tracking wrapper and the view are one requisition.
  assert.deepEqual(aggregatorPostingId('https://www.linkedin.com/comm/jobs/view/4001?trk=eml-job_card&trkEmail=eml-x'),
    { domain: 'linkedin.com', id: '4001' });
  assert.deepEqual(aggregatorPostingId('https://www.linkedin.com/comm/jobs/view/4001/'),
    { domain: 'linkedin.com', id: '4001' });
  // Only the verified shape: the email's other /comm/ links carry no posting.
  assert.equal(aggregatorPostingId('https://www.linkedin.com/comm/jobs/view/not-a-number'), null);
  assert.equal(aggregatorPostingId('https://www.linkedin.com/comm/jobs/search?keywords=pm'), null);
  assert.equal(aggregatorPostingId('https://www.linkedin.com/comm/psettings/email'), null);
});
ok('Jobgether: the Lever board posting id is the posting id on both Lever hosts', () => {
  assert.deepEqual(aggregatorPostingId('https://jobs.lever.co/jobgether/abc-123'),
    { domain: 'jobgether.com', id: 'abc-123' });
  assert.deepEqual(aggregatorPostingId('https://jobs.eu.lever.co/Jobgether/abc-123/apply'),
    { domain: 'jobgether.com', id: 'abc-123' });
  assert.notEqual(aggregatorPostingId('https://jobs.lever.co/jobgether/abc-124').id, 'abc-123');
  assert.equal(aggregatorPostingId('https://jobs.lever.co/jobgether'), null);
});
ok('Jobspresso: the /job/{slug}/ WordPress slug is the posting id', () => {
  // WordPress keeps a post slug unique (a repeat title gets -2), so the slug
  // names one listing. Without it two listings at one title read as UNKNOWN.
  assert.deepEqual(aggregatorPostingId('https://jobspresso.co/job/customer-success-manager-acme-analytics/'),
    { domain: 'jobspresso.co', id: 'customer-success-manager-acme-analytics' });
  assert.deepEqual(aggregatorPostingId('https://www.jobspresso.co/job/Customer-Success-Manager-Acme-Analytics'),
    { domain: 'jobspresso.co', id: 'customer-success-manager-acme-analytics' });
  assert.notEqual(aggregatorPostingId('https://jobspresso.co/job/customer-success-manager-acme-analytics-2/').id,
    'customer-success-manager-acme-analytics');
  assert.equal(aggregatorPostingId('https://jobspresso.co/remote-customer-support-jobs/'), null);
  assert.equal(aggregatorPostingId('https://jobspresso.co/job/'), null);
});
ok('Indeed: jk (and vjk on a results page) is the posting id, the region host is not', () => {
  assert.deepEqual(aggregatorPostingId('https://uk.indeed.com/viewjob?jk=abc123'),
    { domain: 'indeed.com', id: 'abc123' });
  assert.deepEqual(aggregatorPostingId('https://www.indeed.com/jobs?q=marketing&vjk=abc123'),
    { domain: 'indeed.com', id: 'abc123' });
});
ok('Himalayas: company slug + job slug is the posting id; the feed\'s utm params are not', () => {
  // The feed's guid is /companies/{companySlug}/jobs/{jobSlug}; its applicationLink
  // is the same URL plus ?utm_source=api. Both are one posting.
  const id = { domain: 'himalayas.app', id: 'acme/product-manager' };
  assert.deepEqual(aggregatorPostingId('https://himalayas.app/companies/acme/jobs/product-manager'), id);
  assert.deepEqual(aggregatorPostingId('https://himalayas.app/companies/acme/jobs/product-manager?utm_source=api'), id);
  assert.deepEqual(aggregatorPostingId('https://himalayas.app/companies/acme/jobs/product-manager/'), id);
  // Same company, another job slug: another posting (Himalayas suffixes a
  // repeated title with a number rather than reusing the slug).
  assert.deepEqual(aggregatorPostingId('https://himalayas.app/companies/acme/jobs/product-manager-6458775437'),
    { domain: 'himalayas.app', id: 'acme/product-manager-6458775437' });
  // Same job slug, another company: another posting.
  assert.notEqual(aggregatorPostingId('https://himalayas.app/companies/globex/jobs/product-manager').id, id.id);
});
ok('Himalayas: anything the liveness resolver refuses stays UNKNOWN', () => {
  for (const u of [
    'https://himalayas.app/companies/acme',                              // company page
    'https://himalayas.app/jobs/product-manager',                        // not a posting path
    'https://himalayas.app/companies/acme/jobs/product-manager?ref=x',   // non-tracking param
    'https://www.himalayas.app/companies/acme/jobs/product-manager',     // host the resolver does not accept
  ]) assert.equal(aggregatorPostingId(u), null, u);
});
ok('Jobicy: the leading number of /jobs/{id}-{slug} is the posting id', () => {
  // Every feed item's url carries its numeric `id` this way.
  assert.deepEqual(aggregatorPostingId('https://jobicy.com/jobs/161691-product-manager-auth'),
    { domain: 'jobicy.com', id: '161691' });
  assert.deepEqual(aggregatorPostingId('https://www.jobicy.com/jobs/161691-product-manager-auth/'),
    { domain: 'jobicy.com', id: '161691' });
  // A slug-only path or a bare number is not the feed's shape: UNKNOWN.
  assert.equal(aggregatorPostingId('https://jobicy.com/jobs/senior-ai-engineer'), null);
  assert.equal(aggregatorPostingId('https://jobicy.com/jobs/161691'), null);
});
ok('RemoteHunter and Haystack: the listing UUID is the posting id', () => {
  const a = '11111111-2222-4333-8444-555555555555';
  const b = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  assert.deepEqual(aggregatorPostingId(`https://www.remotehunter.com/apply-with-ai/${a}`),
    { domain: 'remotehunter.com', id: a });
  assert.deepEqual(aggregatorPostingId(`https://remotehunter.com/apply-with-ai/${a.toUpperCase()}/`),
    { domain: 'remotehunter.com', id: a });
  // The job page and its auto-apply flow page are one listing on Haystack.
  assert.deepEqual(aggregatorPostingId(`https://haystackapp.io/jobs/${a}`),
    { domain: 'haystackapp.io', id: a });
  assert.deepEqual(aggregatorPostingId(`https://haystackapp.io/jobs/${a}/auto-apply/trial?src=linkedin-trial`),
    { domain: 'haystackapp.io', id: a });
  // Two listings at one employer and title stay two postings.
  assert.equal(postingUrlRelation(`https://www.remotehunter.com/apply-with-ai/${a}`, `https://www.remotehunter.com/apply-with-ai/${b}`), 'distinct');
  assert.equal(postingUrlRelation(`https://haystackapp.io/jobs/${a}/auto-apply/trial`, `https://haystackapp.io/jobs/${b}/auto-apply/trial`), 'distinct');
  // A path without a listing UUID is UNKNOWN.
  for (const u of [
    'https://www.remotehunter.com/apply-with-ai/',
    'https://www.remotehunter.com/jobs/security-analyst',
    'https://haystackapp.io/jobs/united-states',
    'https://haystackapp.io/companies/acme',
  ]) assert.equal(aggregatorPostingId(u), null, u);
});
ok('Jobspresso is an aggregator: providers/jobspresso.mjs emits jobspresso.co URLs', () => {
  // A row the scanner found on Jobspresso carries the board's URL, not the
  // employer's, so it says nothing about which posting the employer runs.
  assert.equal(isAggregatorUrl('https://jobspresso.co/job/customer-success-manager-acme-analytics/'), true);
  assert.equal(isAggregatorUrl('https://www.jobspresso.co/job/senior-support-engineer-example-labs-2/'), true);
});
ok('Built In city sites: the number ending /job/{slug}/{id} is the posting id', () => {
  // providers/builtin.mjs reads the same trailing number as the job id.
  for (const host of ['builtinnyc.com', 'builtinchicago.org', 'builtinseattle.com', 'builtincharlotte.com', 'builtinlondon.uk', 'builtinbristol.uk']) {
    assert.deepEqual(aggregatorPostingId(`https://www.${host}/job/senior-engineer/4000001`), { domain: host, id: '4000001' }, host);
  }
  // Two requisitions at one title are two postings; a path without the id stays UNKNOWN.
  assert.notEqual(aggregatorPostingId('https://www.builtinnyc.com/job/engineer/4000002').id, '4000001');
  assert.equal(aggregatorPostingId('https://www.builtinnyc.com/jobs/dev-engineering'), null);
  assert.equal(aggregatorPostingId('https://www.builtinnyc.com/job/engineer'), null);
});
ok('builtin.com: the number ending /job/{slug}/{id} is the posting id, as on the city sites', () => {
  // providers/builtin.mjs also reads the national site, and its rows carry
  // builtin.com URLs. Two requisitions at one title share the slug, so without
  // the id they read as UNKNOWN and a fuzzy title match folds them into one row.
  assert.deepEqual(aggregatorPostingId('https://builtin.com/job/senior-customer-success-manager/3300417'),
    { domain: 'builtin.com', id: '3300417' });
  assert.deepEqual(aggregatorPostingId('https://www.builtin.com/job/senior-customer-success-manager/3300417/'),
    { domain: 'builtin.com', id: '3300417' });
  assert.notEqual(aggregatorPostingId('https://builtin.com/job/senior-customer-success-manager/3300392').id, '3300417');
  assert.equal(aggregatorPostingId('https://builtin.com/jobs/remote/customer-success'), null);
  assert.equal(aggregatorPostingId('https://builtin.com/job/senior-customer-success-manager'), null);
});
ok('Wellfound: the leading number of /jobs/{id}-{slug} is the posting id', () => {
  // providers/wellfound.mjs builds every job URL this way from the listing id.
  assert.deepEqual(aggregatorPostingId('https://wellfound.com/jobs/4881145-qa-engineer'),
    { domain: 'wellfound.com', id: '4881145' });
  // Another slug on the same id is the same posting; another id is another one.
  assert.deepEqual(aggregatorPostingId('https://www.wellfound.com/jobs/4881145-senior-qa-engineer/'),
    { domain: 'wellfound.com', id: '4881145' });
  assert.notEqual(aggregatorPostingId('https://wellfound.com/jobs/4881146-qa-engineer').id, '4881145');
  // A bare id answers 404, and the company-path form only redirects: UNKNOWN.
  assert.equal(aggregatorPostingId('https://wellfound.com/jobs/4881145'), null);
  assert.equal(aggregatorPostingId('https://wellfound.com/company/acme/jobs/4881145-qa-engineer'), null);
  assert.equal(aggregatorPostingId('https://wellfound.com/company/acme/jobs'), null);
});
ok('the updater ships himalayas-posting.mjs, which url-key.mjs now imports', () => {
  // url-key.mjs is a system file: an upgraded install whose updater had no entry
  // for the resolver would check out a url-key.mjs that cannot load.
  const manifest = readFileSync(fileURLToPath(new URL('../lib/update-manifest.mjs', import.meta.url)), 'utf-8');
  for (const f of ['himalayas-posting.mjs', 'lib/is-main-module.mjs']) assert.ok(manifest.includes(`'${f}'`), f);
});
ok('no extractable id is UNKNOWN, never a guessed one', () => {
  // An aggregator whose id shape this module does not yet know, a URL on a
  // mapped aggregator that carries no id, an employer board, and a non-URL all
  // return null — callers must read that as "unknown", not "same posting".
  assert.equal(aggregatorPostingId('https://www.linkedin.com/jobs/view/not-a-number'), null);
  assert.equal(aggregatorPostingId('https://www.glassdoor.com/job-listing/x'), null);
  assert.equal(aggregatorPostingId('https://boards.greenhouse.io/acme/jobs/7001'), null);
  // Same /jobs/view/{id} path shape, employer-controlled host: the extractors
  // are keyed on the aggregator domain, never on the path alone.
  assert.equal(aggregatorPostingId('https://apply.workable.com/acme/jobs/view/ABC123'), null);
  for (const v of ['', null, 'N/A', 'local:jds/foo.md']) assert.equal(aggregatorPostingId(v), null);
});
ok('the lookalike-host and root-label guards hold for the id too', () => {
  assert.equal(aggregatorPostingId('https://linkedin.com.evil.example/jobs/view/4001'), null);
  assert.deepEqual(aggregatorPostingId('https://linkedin.com./jobs/view/4001'),
    { domain: 'linkedin.com', id: '4001' });
});

console.log('\npostingLanguageKey() / postingUrlRelation()');
ok('the language param leaves the key and comes back as its language subtag', () => {
  const bare = postingLanguageKey('https://acme.recruitee.com/o/qa-lead');
  assert.deepEqual(bare, { key: normalizeUrl('https://acme.recruitee.com/o/qa-lead'), language: '', script: '' });
  assert.deepEqual(postingLanguageKey('https://acme.recruitee.com/o/qa-lead?lang=de'), { key: bare.key, language: 'de', script: '' });
  // en-GB states a region, so the script it implies IS established: Latn.
  assert.deepEqual(postingLanguageKey('https://acme.jobs.personio.de/job/1?language=en-GB&utm_source=x'),
    { key: normalizeUrl('https://acme.jobs.personio.de/job/1'), language: 'en', script: 'Latn' });
  assert.deepEqual(postingLanguageKey('https://jobs.example.com/j/1?Locale=fr_CA&id=7'),
    { key: normalizeUrl('https://jobs.example.com/j/1?id=7'), language: 'fr', script: 'Latn' });
});
ok('a non-URL keeps normalizeUrl\'s "no key" and has no language', () => {
  for (const v of ['', 'N/A', null, 'local:jds/x.md']) assert.deepEqual(postingLanguageKey(v), { key: '', language: '', script: '' });
});
ok('different pages are distinct; no key on either side is no evidence', () => {
  assert.equal(postingUrlRelation('https://acme.recruitee.com/o/a', 'https://acme.recruitee.com/o/b'), 'distinct');
  assert.equal(postingUrlRelation('https://acme.recruitee.com/o/a', 'N/A'), 'no-key');
  assert.equal(postingUrlRelation('', 'https://acme.recruitee.com/o/a'), 'no-key');
});
ok('two spellings canonicalJobKey reads as one posting are the same page', () => {
  const GH = 'https://boards.greenhouse.io/acme/jobs/4001';
  assert.equal(postingUrlRelation(GH, 'https://job-boards.greenhouse.io/acme/jobs/4001'), 'same');
  assert.equal(postingUrlRelation(GH, 'https://careers.acme.example/jobs?gh_jid=4001'), 'same');
  assert.equal(postingUrlRelation(GH, 'https://boards.greenhouse.io/embed/job_app?for=acme&token=4001'), 'same');
  assert.equal(postingUrlRelation('https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902',
    'https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902/apply'), 'same');
  assert.equal(postingUrlRelation(GH, 'https://job-boards.greenhouse.io/acme/jobs/4002'), 'distinct');
  assert.equal(postingUrlRelation('https://job-boards.greenhouse.io/acme/jobs/4001?lang=de', `${GH}?lang=en`), 'distinct');
  assert.equal(postingUrlRelation('https://job-boards.greenhouse.io/acme/jobs/4001?lang=de', GH), 'one-sided-language');
  // canonicalJobKey drops `ref` and `source`, lowercases the path and strips
  // every trailing slash; on a generic site none of that joins two pages.
  assert.equal(postingUrlRelation('https://careers.acme.example/job?ref=1', 'https://careers.acme.example/job?ref=2'), 'distinct');
  assert.equal(postingUrlRelation('https://careers.acme.example/job?source=a1', 'https://careers.acme.example/job'), 'distinct');
  assert.equal(postingUrlRelation('https://careers.acme.example/openings/AbC', 'https://careers.acme.example/openings/abc'), 'distinct');
  assert.equal(postingUrlRelation('https://careers.acme.example/openings/123//', 'https://careers.acme.example/openings/123'), 'distinct');
  // An extracted id names the posting whatever the rest of the query says.
  assert.equal(postingUrlRelation(`${GH}?ref=1`, `${GH}?ref=2`), 'same');
  const WD = 'https://acme.wd5.myworkdayjobs.com/External/job/Remote-USA/Data-Engineer_R123';
  assert.equal(postingUrlRelation(WD, 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote-USA/Data-Engineer_R123'), 'same');
  assert.equal(postingUrlRelation(WD, 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote-USA/Data-Engineer_R124'), 'distinct');
});
ok('a channel or frame param is not a second page on an ATS host that keeps the posting in its path', () => {
  const WD = 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote-USA/Data-Engineer_R123';
  const LV = 'https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902';
  const AB = 'https://jobs.ashbyhq.com/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902';
  const IC = 'https://careers-acme.icims.com/jobs/1234/data-engineer/job';
  assert.equal(postingUrlRelation(WD, `${WD}?source=LinkedIn`), 'same');
  assert.equal(postingUrlRelation(`${WD}?src=Indeed`, `${WD}?source=LinkedIn`), 'same');
  assert.equal(postingUrlRelation(LV, `${LV}?lever-source=LinkedIn`), 'same');
  assert.equal(postingUrlRelation(LV, `${LV}?lever-source%5B%5D=LinkedIn&lever-origin=applied`), 'same');
  assert.equal(postingUrlRelation(AB, `${AB}?utm_source=x&source=LinkedIn`), 'same');
  assert.equal(postingUrlRelation(IC, `${IC}?in_iframe=1`), 'same');
  assert.equal(postingUrlRelation(`${IC}?mode=job&in_iframe=1`, `${IC}?mode=job`), 'same');
  assert.equal(postingUrlRelation(WD, `${WD}?Source=LinkedIn`), 'same');
  assert.equal(postingUrlRelation(`${WD}?source=a`, `${WD}?source=b`), 'same');
  assert.equal(postingUrlRelation('https://jobs.jobvite.com/acme/job/oAbC123', 'https://jobs.jobvite.com/acme/job/oAbC123?source=LinkedIn'), 'same');
  assert.equal(postingUrlRelation('https://apply.workable.com/acme/j/ABC123', 'https://apply.workable.com/acme/j/ABC123?source=LinkedIn'), 'same');
  // Another posting, another functional param, or an iCIMS path in another
  // case is still a second page.
  assert.equal(postingUrlRelation(`${WD}?source=LinkedIn`, WD.replace('R123', 'R124')), 'distinct');
  assert.equal(postingUrlRelation(`${LV}?team=sales`, LV), 'distinct');
  assert.equal(postingUrlRelation(IC, `${IC.replace('data-engineer', 'Data-Engineer')}?in_iframe=1`), 'distinct');
  assert.equal(postingUrlRelation('https://careers.acme.example/job?source=LinkedIn', 'https://careers.acme.example/job'), 'distinct');
  assert.equal(postingUrlRelation('https://careers.acme.example/job?in_iframe=1', 'https://careers.acme.example/job'), 'distinct');
});
ok('sameFoldedPosting folds channel params only on an ATS host, and frame params only on iCIMS', () => {
  const lever = normalizeUrl('https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902');
  assert.equal(sameFoldedPosting('jobs.lever.co', lever, normalizeUrl(`${lever}?source=LinkedIn`)), true);
  assert.equal(sameFoldedPosting('jobs.lever.co', lever, normalizeUrl(`${lever}?in_iframe=1`)), false);
  const icims = normalizeUrl('https://careers-acme.icims.com/jobs/1234/analyst/job');
  assert.equal(sameFoldedPosting('careers-acme.icims.com', icims, normalizeUrl(`${icims}?in_iframe=1&source=LinkedIn`)), true);
  assert.equal(sameFoldedPosting('careers-acme.icims.com', icims, normalizeUrl(`${icims}?hub=7`)), false);
  const generic = normalizeUrl('https://careers.acme.example/job');
  assert.equal(sameFoldedPosting('careers.acme.example', generic, normalizeUrl(`${generic}?source=LinkedIn`)), false);
});
ok('the same page with a language on one side only is its own relation, in either order', () => {
  assert.equal(postingUrlRelation('https://acme.recruitee.com/o/a', 'https://acme.recruitee.com/o/a?lang=de'), 'one-sided-language');
  assert.equal(postingUrlRelation('https://acme.jobs.personio.de/job/1?language=en', 'https://acme.jobs.personio.de/job/1'), 'one-sided-language');
});
ok('two known, different SCRIPTS of one language are two versions, not one page', () => {
  // A script is not a regional variant — it is different text. zh-Hant and
  // zh-Hans are not the same page for any reader, which is why this project
  // ships modes/zh/ and modes/zh-TW/ as two market mode sets. Before this,
  // both reduced to `zh` and the pair came back 'same', so one tracker row
  // overwrote the other — the exact fold `distinct` prevents for de vs en.
  const U = (q) => `https://acme.recruitee.com/o/a?lang=${q}`;
  assert.equal(postingUrlRelation(U('zh-Hant'), U('zh-Hans')), 'distinct');
  assert.equal(postingUrlRelation(U('zh-Hant-TW'), U('zh-Hans-CN')), 'distinct');
  // The script may be stated by the region rather than spelled out.
  assert.equal(postingUrlRelation(U('zh-TW'), U('zh-CN')), 'distinct');
  // Not Chinese-specific: Serbian in Latin and in Cyrillic is the same case.
  assert.equal(postingUrlRelation(U('sr-Latn'), U('sr-Cyrl')), 'distinct');
  // Order must not matter.
  assert.equal(postingUrlRelation(U('zh-Hans'), U('zh-Hant')), 'distinct');
});
ok('a bare language code is never resolved to a script, so it asserts nothing', () => {
  // THE OVER-CLAIM THIS AVOIDS. Intl.Locale('zh').maximize() answers
  // zh-Hans-CN — a guess at the commonest case, not something the URL said. A
  // posting served as ?lang=zh may be the Traditional one under a loose code,
  // so calling the pair 'distinct' would split one posting into two rows on no
  // evidence. Unknown stays unknown, as an absent language param does.
  const U = (q) => `https://acme.recruitee.com/o/a?lang=${q}`;
  assert.equal(postingUrlRelation(U('zh'), U('zh-Hant')), 'same');
  assert.equal(postingUrlRelation(U('zh'), U('zh-Hans')), 'same');
  assert.equal(postingUrlRelation(U('zh-Hant'), U('zh')), 'same');
  // Same rule for a language whose script is never in doubt.
  assert.equal(postingUrlRelation(U('de'), U('de-AT')), 'same');
  assert.equal(postingUrlRelation(U('pt-BR'), U('pt-PT')), 'same');
});
ok('two known, different languages are distinct; the same language (any region) or none is the same', () => {
  assert.equal(postingUrlRelation('https://acme.recruitee.com/o/a?lang=de', 'https://acme.recruitee.com/o/a?lang=en'), 'distinct');
  assert.equal(postingUrlRelation('https://acme.recruitee.com/o/a?lang=en-GB', 'https://acme.recruitee.com/o/a?lang=en'), 'same');
  assert.equal(postingUrlRelation('http://acme.recruitee.com/o/a/?utm_source=x', 'https://acme.recruitee.com/o/a'), 'same');
});

ok('one Microsoft requisition keys the same whether the job path or the Eightfold pid form wrote it', () => {
  const job = 'https://apply.careers.microsoft.com/careers/job/1970000000000001';
  const pid = 'https://apply.careers.microsoft.com/careers?pid=1970000000000001&domain=microsoft.com&hl=en&start=20';
  assert.equal(normalizeUrl(job), normalizeUrl(pid));
  assert.equal(normalizeUrl(job), 'https://apply.careers.microsoft.com/careers?domain=microsoft.com&pid=1970000000000001');
  assert.equal(postingUrlRelation(job, pid), 'same');
});
ok('two Microsoft requisitions stay distinct, and a results page with no pid is left alone', () => {
  const a = 'https://apply.careers.microsoft.com/careers?pid=1970000000000001&domain=microsoft.com';
  const b = 'https://apply.careers.microsoft.com/careers/job/1970000000000002';
  assert.notEqual(normalizeUrl(a), normalizeUrl(b));
  assert.equal(postingUrlRelation(a, b), 'distinct');
  assert.notEqual(
    normalizeUrl('https://apply.careers.microsoft.com/careers?start=0&sort_by=timestamp'),
    normalizeUrl('https://apply.careers.microsoft.com/careers?start=10&sort_by=timestamp'));
});
ok('a Microsoft posting keeps its pid key when the link also carries a gh_jid', () => {
  const tagged = 'https://apply.careers.microsoft.com/careers/job/1970000000000001?gh_jid=42';
  const clean = 'https://apply.careers.microsoft.com/careers?pid=1970000000000001&domain=microsoft.com';
  assert.equal(canonicalJobKey(tagged), canonicalJobKey(clean));
  assert.notEqual(canonicalJobKey(tagged), 'greenhouse:42');
  // gh_jid still keys a non-Microsoft employer page.
  assert.equal(canonicalJobKey('https://careers.example.com/jobs?gh_jid=42'), 'greenhouse:42');
});
ok('the Microsoft fold is limited to the Microsoft host', () => {
  assert.notEqual(
    normalizeUrl('https://careers.example.com/careers/job/42'),
    normalizeUrl('https://careers.example.com/careers?pid=42&domain=example.com'));
});
ok('a #detail/job/<id> fragment route keeps two postings apart', () => {
  assert.notEqual(
    normalizeUrl('https://acme.ripplehire.com/candidate/?token=t#detail/job/1001'),
    normalizeUrl('https://acme.ripplehire.com/candidate/?token=t#detail/job/1002'));
});
console.log('isLossyPostingKey()');
ok('a dropped hash route is lossy: two SPA postings share one key (#9097)', () => {
  const a = 'https://careers.acme.example/#/position/101';
  const b = 'https://careers.acme.example/#/position/202';
  assert.equal(normalizeUrl(a), normalizeUrl(b));
  assert.equal(isLossyPostingKey(a), true);
  assert.equal(isLossyPostingKey(b), true);
});
ok('a recognized #/job/{id} route is kept in the key, so it is not lossy', () => {
  assert.equal(isLossyPostingKey('https://careers.acme.example/#/jobs/101'), false);
  assert.equal(isLossyPostingKey('https://careers.acme.example/#!/job/101/'), false);
  assert.equal(isLossyPostingKey('https://acme.ripplehire.com/candidate/?token=t#detail/job/1001'), false);
});
ok('a #/jobs/{word}?{query} route is lossy: the id is in the query the key drops', () => {
  const a = 'https://careers.acme.example/#/jobs/detail?id=101';
  const b = 'https://careers.acme.example/#/jobs/detail?id=202';
  assert.equal(normalizeUrl(a), normalizeUrl(b));
  for (const url of [a, b, 'https://careers.acme.example/#!/job/view/?jobId=101&lang=en',
    'https://careers.acme.example/#/jobs/detail?101', 'https://acme.example/careers?x=1#detail/job/show?id=101']) {
    assert.equal(isLossyPostingKey(url), true, url);
  }
});
ok('a #/jobs/{id} route stays not lossy whatever its query says', () => {
  for (const url of ['https://careers.acme.example/#/jobs/123?tab=a', 'https://careers.acme.example/#/jobs/R-123/?tab=a&id=5']) {
    assert.equal(isLossyPostingKey(url), false, url);
  }
  assert.equal(postingUrlRelation('https://careers.acme.example/#/jobs/123?tab=a', 'https://careers.acme.example/#/jobs/123'), 'same');
});
ok('a language or tracking query after a #/jobs/{word} route is not lossy', () => {
  for (const query of ['', '?', '?lang=de', '?Locale=en_GB', '?utm_source=x', '?lang=de&gclid=x']) {
    assert.equal(isLossyPostingKey(`https://careers.acme.example/#/jobs/data-engineer${query}`), false, query);
  }
});
ok('an index page with no query is lossy', () => {
  assert.equal(isLossyPostingKey('https://careers.acme.example/'), true);
  assert.equal(isLossyPostingKey('https://careers.acme.example'), true);
  assert.equal(isLossyPostingKey('https://careers.acme.example/index.html'), true);
  assert.equal(isLossyPostingKey('https://careers.acme.example/?utm_source=x'), true, 'tracking params do not identify a posting');
});
ok('a posting path, or a root with an identifying query, is not lossy', () => {
  assert.equal(isLossyPostingKey('https://boards.greenhouse.io/acme/jobs/9001'), false);
  assert.equal(isLossyPostingKey('https://acme.example/?gh_jid=9001'), false);
  assert.equal(isLossyPostingKey('https://acme.example/careers/index'), false);
});
ok('no key, no lossiness', () => {
  assert.equal(isLossyPostingKey(''), false);
  assert.equal(isLossyPostingKey('N/A'), false);
  assert.equal(isLossyPostingKey('local:jds/acme.md'), false);
});

ok('the Built In .com city host carries the same posting id as the .org host', () => {
  assert.deepEqual(aggregatorPostingId('https://www.builtinchicago.com/job/engineer/123'), { domain: 'builtinchicago.com', id: '123' });
});

ok('a hash-route posting is one posting in every language', () => {
  // A single-page careers site keeps its route in the hash, so the language sits
  // inside the fragment where the query-param loop never looked: every language
  // read as a new posting and came back in Pending (#9832).
  const en = canonicalJobKey('https://jobs.example.com/careers#/jobs/123?lang=en');
  const de = canonicalJobKey('https://jobs.example.com/careers#/jobs/123?lang=de');
  const plain = canonicalJobKey('https://jobs.example.com/careers#/jobs/123');
  assert.equal(en, plain);
  assert.equal(de, plain);
});

ok('only the language comes out of a hash route', () => {
  // Stripping the language must not collapse two postings: the route's own job
  // id still tells them apart.
  assert.notEqual(
    canonicalJobKey('https://jobs.example.com/careers#/jobs/123?lang=de'),
    canonicalJobKey('https://jobs.example.com/careers#/jobs/124?lang=de'),
  );
});

ok('a language inside the hash and one in the query give the same key', () => {
  assert.equal(
    canonicalJobKey('https://jobs.example.com/careers?lang=de#/jobs/123'),
    canonicalJobKey('https://jobs.example.com/careers#/jobs/123?lang=de'),
  );
});

console.log('postingIdentityKey()');
const ROUTE_101 = 'https://careers.acme.example/#/position/101';
const ROUTE_202 = 'https://careers.acme.example/#/position/202';
ok('two jobs named only after the # get two keys, and are two postings', () => {
  assert.equal(normalizeUrl(ROUTE_101), normalizeUrl(ROUTE_202), 'the shared key this guards against');
  assert.notEqual(postingIdentityKey(ROUTE_101), postingIdentityKey(ROUTE_202));
  assert.notEqual(canonicalJobKey(ROUTE_101), canonicalJobKey(ROUTE_202));
  assert.equal(postingUrlRelation(ROUTE_101, ROUTE_202), 'distinct');
  assert.equal(postingUrlRelation('https://acme.example/v2/careers#/data-engineer', 'https://acme.example/v2/careers#/office-manager'), 'distinct', 'a number in the page address does not turn a route into a place on the page');
  assert.equal(postingUrlRelation('https://acme.example/careers#backend', 'https://acme.example/careers#frontend'), 'distinct');
});
ok('a #/jobs/ link that names the job in its query is told apart by that query', () => {
  const detail = (query) => `https://careers.acme.example/#/jobs/detail?${query}`;
  assert.equal(normalizeUrl(detail('id=101')), normalizeUrl(detail('id=202')), 'the shared key this guards against');
  assert.notEqual(postingIdentityKey(detail('id=101')), postingIdentityKey(detail('id=202')));
  assert.notEqual(canonicalJobKey(detail('id=101')), canonicalJobKey(detail('id=202')));
  assert.equal(postingUrlRelation(detail('id=101'), detail('id=202')), 'distinct');
  for (const same of ['id=101&utm_source=x', 'utm_source=x&id=101', 'id=101&source=LinkedIn']) {
    assert.equal(postingIdentityKey(detail(same)), postingIdentityKey(detail('id=101')), same);
    assert.equal(postingUrlRelation(detail(same), detail('id=101')), 'same', same);
  }
  assert.equal(postingIdentityKey(detail('b=2&id=101')), postingIdentityKey(detail('id=101&b=2')), 'parameter order');
  // A language stays what it was: two versions, or no proof when one side names none.
  assert.equal(postingUrlRelation(detail('id=101&lang=de'), detail('id=101&lang=en')), 'distinct');
  assert.equal(postingUrlRelation(detail('id=101&lang=de'), detail('id=101')), 'one-sided-language');
  assert.equal(canonicalJobKey(detail('id=101&lang=de')), canonicalJobKey(detail('id=101')));
});
ok('spellings of one job named after the # stay one posting', () => {
  for (const same of [
    'http://Careers.acme.example/?utm_source=x#/position/101',
    'https://careers.acme.example/#/position/101/',
    'https://careers.acme.example/#!/position/101',
    'https://careers.acme.example/#/position/101:~:text=Data%20Engineer',
    'https://careers.acme.example/#/position/101?utm_source=x',
    'https://careers.acme.example/#/position/101/?gh_src=x',
    'https://careers.acme.example/#/position/101?lang=en',
    'https://careers.acme.example/#/position/101?source=LinkedIn',
    'https://careers.acme.example/#/position/101?src=Job%20Boards%3A%20Indeed&utm_source=x',
  ]) {
    assert.equal(postingIdentityKey(same), postingIdentityKey(ROUTE_101), same);
    assert.equal(canonicalJobKey(same), canonicalJobKey(ROUTE_101), same);
    assert.equal(postingUrlRelation(same, ROUTE_101), 'same', same);
  }
});
ok('samePostingPage(): a # part on one side only is the same page, two different parts are not', () => {
  const page = 'https://careers.acme.example/jobs/data-engineer';
  assert.equal(samePostingPage(page, `${page}#description`), true);
  assert.equal(samePostingPage(`${page}#description`, `${page}/?utm_source=x`), true);
  assert.equal(samePostingPage(ROUTE_101, 'https://careers.acme.example/'), true);
  assert.equal(samePostingPage(ROUTE_101, ROUTE_101), true);
  assert.equal(samePostingPage(ROUTE_101, ROUTE_202), false);
  assert.equal(samePostingPage(page, 'https://careers.acme.example/jobs/other'), false);
  // Languages are postingUrlRelation()'s question, not this one.
  const ms = 'https://apply.careers.microsoft.com/careers/job/1234';
  assert.equal(samePostingPage(`${ms}?lang=en`, `${ms}?lang=de`), true);
  for (const none of ['', 'N/A', null, undefined]) assert.equal(samePostingPage(none, none), false);
});
ok('a query after the # names the job by its own params, in any order', () => {
  const at = (part) => postingIdentityKey(`https://careers.acme.example/#${part}`);
  assert.notEqual(at('/position?id=101'), at('/position?id=202'));
  assert.notEqual(at('id=101'), at('id=202'));
  assert.notEqual(at('/position?ref=101'), at('/position?ref=202'), 'only the name of a known job board is dropped from `ref`');
  assert.equal(at('/position?id=101&b=2'), at('/position/?b=2&utm_source=x&id=101'));
});
ok('a # part that names no posting changes nothing', () => {
  for (const [plain, marked] of [
    ['https://careers.acme.example/jobs/123', 'https://careers.acme.example/jobs/123#apply'],
    ['https://careers.acme.example/job?id=123', 'https://careers.acme.example/job?id=123#how-to-apply'],
    ['https://careers.acme.example/jobs/data-engineer', 'https://careers.acme.example/jobs/data-engineer#:~:text=Remote'],
    ['https://careers.acme.example/jobs/data-engineer', 'https://careers.acme.example/jobs/data-engineer#apply'],
    ['https://careers.acme.example/jobs/123', 'https://careers.acme.example/jobs/123#/apply'],
    ['https://careers.acme.example/jobs/data-engineer', 'https://careers.acme.example/jobs/data-engineer#utm_source=x'],
    ['https://careers.acme.example/', 'https://careers.acme.example/#/'],
    // An ATS link names its posting in the path, so nothing after the `#` does.
    ['https://jobs.lever.co/acme/6f1e2d3c-1111-2222-3333-444455556666', 'https://jobs.lever.co/acme/6f1e2d3c-1111-2222-3333-444455556666#section-2'],
    ['https://acme.recruitee.com/o/data-engineer', 'https://acme.recruitee.com/o/data-engineer#description'],
    ['https://jobs.lever.co/acme/6f1e2d3c-1111-2222-3333-444455556666', 'https://JOBS.lever.co./acme/6f1e2d3c-1111-2222-3333-444455556666#step-2'],
    ['https://careers.acme.example/', 'https://careers.acme.example/#'],
  ]) {
    assert.equal(postingIdentityKey(marked), normalizeUrl(plain), marked);
    assert.equal(canonicalJobKey(marked), canonicalJobKey(plain), marked);
    assert.equal(postingUrlRelation(marked, plain), 'same', marked);
  }
});
ok('a # part on one side only leaves the relation as it was', () => {
  assert.equal(postingUrlRelation('https://careers.acme.example/', ROUTE_101), 'same');
  assert.equal(postingUrlRelation('https://acme.example/jobs/data-engineer', 'https://acme.example/jobs/data-engineer#apply'), 'same');
});
ok('postingIdentityKey is normalizeUrl for every other link', () => {
  for (const url of [
    'https://boards.greenhouse.io/acme/jobs/9001?gh_src=x',
    'https://careers.acme.example/#/jobs/101',
    'https://careers.acme.example/#/jobs/data-engineer?source=LinkedIn',
    'https://acme.ripplehire.com/candidate/?token=t#detail/job/1001',
    'https://careers.acme.example/',
    'https://www.linkedin.com/jobs/view/4100000001/#top',
    '', 'N/A', 'local:jds/acme.md', null, undefined,
  ]) {
    assert.equal(postingIdentityKey(url), normalizeUrl(url), String(url));
  }
});
ok('a key with a # part does not change when it is keyed again', () => {
  for (const url of [ROUTE_101, 'https://careers.acme.example/#/jobs/detail?id=101&lang=de', 'https://careers.acme.example/#/jobs/data-engineer?source=LinkedIn', 'https://acme.example/careers/#!/position/101/', 'https://acme.example/careers#backend', 'https://acme.example/careers#/position?b=2&id=101', 'https://acme.example/careers#//']) {
    assert.equal(postingIdentityKey(postingIdentityKey(url)), postingIdentityKey(url), url);
    assert.equal(canonicalJobKey(canonicalJobKey(url)), canonicalJobKey(url), url);
  }
});
