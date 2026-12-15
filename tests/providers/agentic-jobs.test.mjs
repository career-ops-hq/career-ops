// tests/providers/agentic-jobs.test.mjs — Agentic Engineering Jobs provider
// (public REST API at agentic-engineering-jobs.com/api/v1/jobs, #2143 —
// the previous HTML scraper broke when the site's markup changed). Follows
// the discovered-test layout from #1440.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — agentic-jobs (agentic-engineering-jobs.com REST API)');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/agentic-jobs.mjs')).href);
  const agentic = mod.default;
  const { countryName, stripHtml, normalizeAgenticLocation, normalizeAgenticSalary, normalizeAgenticJob } = mod;

  if (agentic.id === 'agentic-jobs') pass('agentic-jobs.id is "agentic-jobs"');
  else fail(`agentic-jobs.id is ${JSON.stringify(agentic.id)}`);

  const hit = agentic.detect({ name: 'Agentic Engineering Jobs', provider: 'agentic-jobs' });
  if (hit && hit.url === 'https://agentic-engineering-jobs.com') {
    pass('agentic-jobs.detect() claims entries with provider: agentic-jobs');
  } else {
    fail(`agentic-jobs.detect() returned ${JSON.stringify(hit)}`);
  }

  if (agentic.detect({ name: 'X', provider: 'remoteok' }) === null) {
    pass('agentic-jobs.detect() returns null for other providers');
  } else {
    fail('agentic-jobs.detect() should return null for other providers');
  }

  if (agentic.detect({ name: 'X', careers_url: 'https://agentic-engineering-jobs.com/' }) === null) {
    pass('agentic-jobs.detect() does not URL-autodetect (explicit provider: only)');
  } else {
    fail('agentic-jobs.detect() should not claim entries by careers_url');
  }

  // countryName — ISO alpha-2 code → English name
  if (countryName('US') === 'United States' && countryName('de') === 'Germany') {
    pass('countryName() resolves ISO alpha-2 codes case-insensitively');
  } else {
    fail(`countryName('US')=${JSON.stringify(countryName('US'))} countryName('de')=${JSON.stringify(countryName('de'))}`);
  }
  if (countryName('XX') === '' && countryName('USA') === '' && countryName(null) === '' && countryName(42) === '') {
    pass('countryName() returns "" for unresolvable/non-two-letter/non-string input');
  } else {
    fail('countryName() should return "" for invalid input');
  }

  // stripHtml — tags dropped (script/style content removed entirely), entities decoded
  const html = '<script>var x = 1;</script><style>.a{}</style><p>Ship &amp; iterate</p><ul><li>Node.js</li><li>Go</li></ul>';
  if (stripHtml(html) === 'Ship & iterate Node.js Go') {
    pass('stripHtml() drops tags/script/style content, decodes entities, collapses whitespace');
  } else {
    fail(`stripHtml() = ${JSON.stringify(stripHtml(html))}`);
  }
  if (stripHtml('') === '' && stripHtml(null) === '' && stripHtml(undefined) === '') {
    pass('stripHtml() returns "" for empty/non-string input');
  } else {
    fail('stripHtml() should return "" for empty/non-string input');
  }

  // normalizeAgenticLocation — prefers the API's own location string; falls
  // back to decoded countries, then geoRegion, when it's absent.
  if (normalizeAgenticLocation({ location: 'Remote (EU)', countries: ['DE'] }) === 'Remote (EU)') {
    pass('normalizeAgenticLocation() uses the API location string when present');
  } else {
    fail(`normalizeAgenticLocation() with location wrong: ${JSON.stringify(normalizeAgenticLocation({ location: 'Remote (EU)', countries: ['DE'] }))}`);
  }
  if (normalizeAgenticLocation({ location: '', countries: ['CA', 'GB'] }) === 'Canada / United Kingdom') {
    pass('normalizeAgenticLocation() falls back to deduped decoded countries when location is empty');
  } else {
    fail(`normalizeAgenticLocation() countries-fallback wrong: ${JSON.stringify(normalizeAgenticLocation({ location: '', countries: ['CA', 'GB'] }))}`);
  }
  if (normalizeAgenticLocation({ location: null, countries: [], geoRegion: 'global' }) === 'global') {
    pass('normalizeAgenticLocation() falls back to geoRegion when countries is empty too');
  } else {
    fail(`normalizeAgenticLocation() geoRegion-fallback wrong: ${JSON.stringify(normalizeAgenticLocation({ location: null, countries: [], geoRegion: 'global' }))}`);
  }
  if (normalizeAgenticLocation({}) === '') {
    pass('normalizeAgenticLocation() returns "" when nothing is usable');
  } else {
    fail('normalizeAgenticLocation() should return "" when nothing is usable');
  }

  // normalizeAgenticSalary — flat salaryMin/Max/Currency → {min, max, currency},
  // never coercing a null bound to 0.
  const bothBounds = normalizeAgenticSalary({ salaryMin: 196875, salaryMax: 246094, salaryCurrency: 'usd' });
  if (bothBounds && bothBounds.min === 196875 && bothBounds.max === 246094 && bothBounds.currency === 'USD') {
    pass('normalizeAgenticSalary() maps both bounds and uppercases currency');
  } else {
    fail(`normalizeAgenticSalary() both-bounds wrong: ${JSON.stringify(bothBounds)}`);
  }
  const minOnly = normalizeAgenticSalary({ salaryMin: 100000, salaryMax: null, salaryCurrency: 'USD' });
  if (minOnly && minOnly.min === 100000 && !('max' in minOnly)) {
    pass('normalizeAgenticSalary() omits a null bound instead of coercing it to 0');
  } else {
    fail(`normalizeAgenticSalary() min-only wrong: ${JSON.stringify(minOnly)}`);
  }
  if (normalizeAgenticSalary({ salaryMin: null, salaryMax: null, salaryCurrency: null }) === null) {
    pass('normalizeAgenticSalary() returns null when neither bound is present');
  } else {
    fail('normalizeAgenticSalary() should return null when neither bound is present');
  }

  // normalizeAgenticJob — full API record → normalized Job
  const record = {
    title: 'Senior Backend Engineer (Ruby)',
    companyName: 'Acme AI',
    slug: 'senior-backend-engineer-ruby-acme',
    location: 'Remote - Canada; Remote - United Kingdom',
    countries: ['CA', 'GB'],
    description: '<p>Ship &amp; iterate with <strong>Ruby on Rails</strong>.</p>',
    postedAt: '2026-07-01T12:00:00.000Z',
    salaryMin: 120000,
    salaryMax: 160000,
    salaryCurrency: 'usd',
  };
  const job = normalizeAgenticJob(record);
  if (
    job &&
    job.title === 'Senior Backend Engineer (Ruby)' &&
    job.company === 'Acme AI' &&
    job.url === 'https://agentic-engineering-jobs.com/jobs/senior-backend-engineer-ruby-acme' &&
    job.location === 'Remote - Canada; Remote - United Kingdom'
  ) {
    pass('normalizeAgenticJob() maps title/company/url/location');
  } else {
    fail(`normalizeAgenticJob() core fields wrong: ${JSON.stringify(job)}`);
  }
  if (job && job.description === 'Ship & iterate with Ruby on Rails .') {
    pass('normalizeAgenticJob() strips HTML from the description');
  } else {
    fail(`normalizeAgenticJob() description wrong: ${JSON.stringify(job && job.description)}`);
  }
  if (job && job.postedAt === Date.parse('2026-07-01T12:00:00.000Z')) {
    pass('normalizeAgenticJob() parses the ISO postedAt timestamp');
  } else {
    fail(`normalizeAgenticJob() postedAt wrong: ${job && job.postedAt}`);
  }
  if (job && job.salary && job.salary.min === 120000 && job.salary.max === 160000 && job.salary.currency === 'USD') {
    pass('normalizeAgenticJob() attaches the normalized salary');
  } else {
    fail(`normalizeAgenticJob() salary wrong: ${JSON.stringify(job && job.salary)}`);
  }

  const unsafeSlugs = ['bad slug!', '../admin', 'a/b', 'x?y=1', 'x#frag'];
  if (unsafeSlugs.every((slug) => normalizeAgenticJob({ title: 'X', companyName: 'Y', slug }) === null)) {
    pass('normalizeAgenticJob() rejects path-unsafe / traversal / URL-injection slugs (feeds straight into a URL path)');
  } else {
    fail(`normalizeAgenticJob() should reject every unsafe slug: ${JSON.stringify(unsafeSlugs.map((slug) => [slug, normalizeAgenticJob({ title: 'X', companyName: 'Y', slug })]))}`);
  }
  if (
    normalizeAgenticJob({ companyName: 'Y', slug: 'x' }) === null &&
    normalizeAgenticJob({ title: 'X', slug: 'x' }) === null &&
    normalizeAgenticJob({ title: 'X', companyName: 'Y' }) === null &&
    normalizeAgenticJob(null) === null
  ) {
    pass('normalizeAgenticJob() returns null when title/companyName/slug is missing');
  } else {
    fail('normalizeAgenticJob() should return null when a required field is missing');
  }
  const noExtras = normalizeAgenticJob({ title: 'X', companyName: 'Y', slug: 'x-y', location: 'Remote' });
  if (noExtras && !('description' in noExtras) && !('postedAt' in noExtras) && !('salary' in noExtras)) {
    pass('normalizeAgenticJob() omits description/postedAt/salary when the record carries none');
  } else {
    fail(`normalizeAgenticJob() should omit absent optional fields: ${JSON.stringify(noExtras)}`);
  }

  // fetch() is retired: agentic-engineering-jobs.com has no deployment behind
  // it (every path answers Vercel's DEPLOYMENT_NOT_FOUND 404), so the provider
  // fails fast with an explanation and makes no request.
  let networkCalls = 0;
  const deadCtx = {
    fetchJson: async () => { networkCalls++; throw new Error('HTTP 404'); },
    fetchText: async () => { networkCalls++; throw new Error('HTTP 404'); },
    sleep: async () => {},
  };
  let fetchErr = null;
  try {
    await agentic.fetch({ name: 'Agentic Engineering Jobs', provider: 'agentic-jobs' }, deadCtx);
  } catch (e) {
    fetchErr = e;
  }
  if (networkCalls === 0 && fetchErr && /no longer serves a site/i.test(fetchErr.message) && /#7887/.test(fetchErr.message)) {
    pass('agentic-jobs.fetch() throws a retirement message (#7887) without touching the network');
  } else {
    fail(`agentic-jobs.fetch() should throw a retirement message with zero requests, got: networkCalls=${networkCalls}, error=${fetchErr ? fetchErr.message : '(did not throw)'}`);
  }
} catch (e) {
  fail(`agentic-jobs provider tests crashed: ${e.message}`);
}
