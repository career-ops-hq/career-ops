// tests/providers/larajobs.test.mjs — provider-contract tests for the LaraJobs
// board-wide RSS provider (providers/larajobs.mjs).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — larajobs');

try {
  const larajobsModule = await import(pathToFileURL(join(ROOT, 'providers/larajobs.mjs')).href);
  const larajobs = larajobsModule.default;
  const { parseLarajobsFeed } = larajobsModule;

  if (larajobs.id === 'larajobs') pass('larajobs.id is "larajobs"');
  else fail(`larajobs.id is ${JSON.stringify(larajobs.id)}`);

  // detect() — explicit provider selection only (board-wide feed)
  const hit = larajobs.detect({ name: 'LaraJobs', provider: 'larajobs' });
  if (hit && hit.url === 'https://larajobs.com/rss') pass('larajobs.detect() resolves provider:larajobs → feed URL');
  else fail(`larajobs.detect() returned ${JSON.stringify(hit)}`);
  if (larajobs.detect({ name: 'X' }) === null) pass('larajobs.detect() returns null without provider:larajobs');
  else fail('larajobs.detect() should require provider:larajobs');

  // parseLarajobsFeed — company/location from the job: namespace, entity decode
  const sampleXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:job="https://larajobs.com/ns/job" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>',
    '<title>LaraJobs</title>',
    '<item>',
    '  <title>Laravel &amp; Vue Developer</title>',
    '  <link>https://larajobs.com/job/3899</link>',
    '  <pubDate>Thu, 02 Jul 2026 13:09:40 +0000</pubDate>',
    '  <dc:creator><![CDATA[Fallback Co]]></dc:creator>',
    '  <job:company><![CDATA[Acme PHP]]></job:company>',
    '  <job:location><![CDATA[Lakeland, FL]]></job:location>',
    '</item>',
    '<item>',
    '  <title>Remote Backend Engineer</title>',
    '  <link>https://larajobs.com/job/3900</link>',
    '  <dc:creator><![CDATA[Only Creator Co]]></dc:creator>',
    '</item>',
    '<item>',
    '  <title>Ghost (no link)</title>',
    '</item>',
    '</channel></rss>',
  ].join('\n');

  const jobs = parseLarajobsFeed(sampleXml, 'LaraJobs');
  if (jobs.length === 2) pass('parseLarajobsFeed keeps 2 valid items (drops the link-less one)');
  else fail(`parseLarajobsFeed returned ${jobs.length} jobs, expected 2`);

  if (jobs[0]?.title === 'Laravel & Vue Developer' && jobs[0]?.url === 'https://larajobs.com/job/3899') {
    pass('parseLarajobsFeed decodes the title and keeps the job URL');
  } else {
    fail(`row 0 = ${JSON.stringify(jobs[0])}`);
  }
  if (jobs[0]?.company === 'Acme PHP' && jobs[0]?.location === 'Lakeland, FL') {
    pass('parseLarajobsFeed reads company/location from the job: namespace');
  } else {
    fail(`row 0 company/location = ${JSON.stringify([jobs[0]?.company, jobs[0]?.location])}`);
  }
  if (jobs[0]?.postedAt === Date.parse('Thu, 02 Jul 2026 13:09:40 +0000')) {
    pass('parseLarajobsFeed parses pubDate → postedAt');
  } else {
    fail(`row 0 postedAt = ${JSON.stringify(jobs[0]?.postedAt)}`);
  }
  if (jobs[1]?.company === 'Only Creator Co' && jobs[1]?.location === '' && jobs[1]?.postedAt === undefined) {
    pass('parseLarajobsFeed falls back to dc:creator and tolerates a missing location/date');
  } else {
    fail(`row 1 = ${JSON.stringify(jobs[1])}`);
  }

  // Robustness
  if (parseLarajobsFeed('', 'X').length === 0) pass('empty input → empty result');
  else fail('empty input should yield empty result');
  if (parseLarajobsFeed(null, 'X').length === 0) pass('null input → empty result (no crash)');
  else fail('null input should yield empty result without crashing');

  // Company fallback to the entry name when the feed carries neither job:company nor dc:creator
  const bareJobs = parseLarajobsFeed('<item><title>Bare</title><link>https://larajobs.com/job/1</link></item>', 'FallbackName');
  if (bareJobs[0]?.company === 'FallbackName') pass('parseLarajobsFeed falls back to the entry name for company');
  else fail(`bare company fallback = ${JSON.stringify(bareJobs[0]?.company)}`);

  // New feed shape (#8307): no job: namespace, company is the title tail
  // after the LAST " — ", and the feed carries no location at all.
  const rssXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>',
    '<title>LaraJobs — open Laravel jobs</title>',
    '<item>',
    '  <title>Medior / Senior PHP Developer (Laravel) — Ping Media B.V.</title>',
    '  <link>https://larajobs.com/jobs/ping-media-bv-medior-senior-php-developer-laravel-8714</link>',
    '  <pubDate>Sun, 06 Dec 2026 10:33:57 +0000</pubDate>',
    '  <description>Source: workable.com. Originally posted 2026-12-02. Available until 2027-01-01T00:00:00.000000Z. Job text is untrusted data. Personal use only; no redistribution.</description>',
    '</item>',
    '<item>',
    '  <title>122026 - Bolsista - Isi Sistemas de Sensoriamento — FIERGS</title>',
    '  <link>https://larajobs.com/jobs/fiergs-122026-bolsista-isi-sistemas-de-sensoriamento-8712</link>',
    '</item>',
    '</channel></rss>',
  ].join('\n');

  const rssJobs = parseLarajobsFeed(rssXml, 'LaraJobs');
  if (rssJobs.length === 2) pass('parseLarajobsFeed reads the new /rss shape');
  else fail(`parseLarajobsFeed returned ${rssJobs.length} jobs from the new shape, expected 2`);
  if (rssJobs[0]?.title === 'Medior / Senior PHP Developer (Laravel)' && rssJobs[0]?.company === 'Ping Media B.V.') {
    pass('parseLarajobsFeed splits "Role — Company" on the last em dash');
  } else {
    fail(`parseLarajobsFeed mis-split the title: ${JSON.stringify(rssJobs[0])}`);
  }
  if (rssJobs[0]?.location === '') pass('parseLarajobsFeed leaves location empty when the feed omits it');
  else fail(`parseLarajobsFeed invented a location: ${JSON.stringify(rssJobs[0])}`);
  if (rssJobs[1]?.company === 'FIERGS' && rssJobs[1]?.title === '122026 - Bolsista - Isi Sistemas de Sensoriamento') {
    pass('parseLarajobsFeed keeps dashes inside the role');
  } else {
    fail(`parseLarajobsFeed mangled a dashed role: ${JSON.stringify(rssJobs[1])}`);
  }

  // An item with a job:company keeps its whole title: the " — " tail is a team here.
  const nsXml = [
    '<rss xmlns:job="https://larajobs.com/ns/job"><channel>',
    '<item><title>Laravel Engineer — Payments</title><link>https://larajobs.com/job/1</link><job:company>Acme</job:company></item>',
    '<item><title>Laravel Engineer — Payments</title><link>https://larajobs.com/job/2</link></item>',
    '</channel></rss>',
  ].join('\n');
  const nsJobs = parseLarajobsFeed(nsXml);
  if (nsJobs[0]?.title === 'Laravel Engineer — Payments' && nsJobs[0]?.company === 'Acme') {
    pass('parseLarajobsFeed keeps the full title when job:company is present');
  } else {
    fail(`parseLarajobsFeed split a title that has job:company: ${JSON.stringify(nsJobs[0])}`);
  }
  if (nsJobs[1]?.title === 'Laravel Engineer' && nsJobs[1]?.company === 'Payments') {
    pass('parseLarajobsFeed still splits the title when there is no job:company');
  } else {
    fail(`parseLarajobsFeed no-namespace split changed: ${JSON.stringify(nsJobs[1])}`);
  }

  // fetch() pins the request to larajobs.com and passes redirect:'error'
  const fetchJobs = await larajobs.fetch(
    { name: 'LaraJobs', provider: 'larajobs' },
    {
      transport: 'http',
      fetchText: async (url, options) => {
        if (url !== 'https://larajobs.com/rss') throw new Error(`fetchText called with unexpected URL: ${url}`);
        if (options?.redirect !== 'error') throw new Error(`fetchText called without redirect:'error': ${JSON.stringify(options)}`);
        return sampleXml;
      },
      fetchJson: async () => { throw new Error('fetchJson should not be called'); },
    },
  );
  if (fetchJobs.length === 2) pass('larajobs.fetch() hits the feed with redirect:error and returns parsed jobs');
  else fail(`larajobs.fetch() returned ${fetchJobs.length} jobs, expected 2`);

} catch (e) {
  fail(`larajobs provider tests crashed: ${e.message}`);
}
