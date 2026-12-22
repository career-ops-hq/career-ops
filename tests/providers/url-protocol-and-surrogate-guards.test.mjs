// Regression guards for URL scheme validation, lone-surrogate encoding safety,
// trailing-slash slug parsing, and explicit redirect:'error' across providers.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProviders — URL protocol, surrogate encoding, slug, and redirect guards');

const load = (f) => import(pathToFileURL(join(ROOT, 'providers', f)).href);

try {
  // 1. local-parser: rejects javascript:/data:/file: URLs and non-string field coercion
  const { normalizeParserJob } = await load('local-parser.mjs');
  const lpEntry = { name: 'Acme', careers_url: 'https://acme.example/jobs' };
  for (const evilUrl of ['javascript:alert(1)', 'data:text/html,<script>', 'file:///etc/passwd', { href: 'https://acme.example/j' }]) {
    const out = normalizeParserJob({ title: 'Eng', url: evilUrl }, lpEntry);
    if (out === null) pass(`local-parser rejects unsafe url ${JSON.stringify(evilUrl)}`);
    else fail(`local-parser accepted unsafe url ${JSON.stringify(evilUrl)}: ${JSON.stringify(out)}`);
  }
  const objCompany = normalizeParserJob({ title: 'Eng', url: '/jobs/1', company: { toString: null } }, lpEntry);
  if (objCompany?.url === 'https://acme.example/jobs/1' && objCompany.company === 'Acme') {
    pass('local-parser resolves safe relative URL and ignores non-string company objects');
  } else {
    fail(`local-parser safe/company coercion unexpected: ${JSON.stringify(objCompany)}`);
  }

  // 2. consider: rejects non-http(s) URLs and non-string titles; ignores non-string companies
  const consider = (await load('consider.mjs')).default;
  const considerEntry = { name: 'Acme VC', consider_board: 'acme', careers_url: 'https://jobs.acmevc.example/jobs' };
  const considerJobs = await consider.fetch(considerEntry, {
    _acquireHandshake: async () => ({ cookie: null, csrfToken: null }),
    fetchJson: async () => ({
      jobs: [
        { title: 'XSS Role', url: 'javascript:alert(1)', companyName: 'Bad' },
        { title: 'File Role', applyUrl: 'file:///etc/passwd', companyName: 'Bad' },
        { title: { bad: true }, url: '/untitled', companyName: 'Bad' },
        { title: 'Valid Role', url: '/valid', companyName: { bad: true } },
        { title: 'Real Role', url: '/jobs/42', companyName: 'Good Co' },
      ],
    }),
  });
  if (considerJobs.map((j) => j.url).join() === 'https://jobs.acmevc.example/valid,https://jobs.acmevc.example/jobs/42'
      && considerJobs.every((j) => typeof j.company === 'string')) {
    pass('consider drops javascript:/file: links and untitled jobs, and sanitizes a non-string company');
  } else {
    fail(`consider returned unexpected rows: ${JSON.stringify(considerJobs)}`);
  }

  // 3. deutschebahn: rejects non-http(s) hrefs inside search-hit anchors
  const { parseHits } = await load('deutschebahn.mjs');
  const dbHtml = `
    <a href="javascript:alert(1)" class="m-search-hit" data-job-id="1"><span class="m-search-hit__title-text">Bad</span></a>
    <a href="data:text/html,hi" class="m-search-hit" data-job-id="2"><span class="m-search-hit__title-text">Bad2</span></a>
    <a href="/de-de/Suche/OK-3" class="m-search-hit" data-job-id="3"><span class="m-search-hit__title-text">Real Engineer</span></a>
  `;
  const dbRows = parseHits(dbHtml, 'https://db.jobs');
  if (dbRows.length === 1 && dbRows[0].url === 'https://db.jobs/de-de/Suche/OK-3') {
    pass('deutschebahn.parseHits rejects javascript:/data: hrefs while keeping http(s)');
  } else {
    fail(`deutschebahn.parseHits unexpected rows: ${JSON.stringify(dbRows)}`);
  }

  // 4. hackernews: survives lone UTF-16 surrogates in comment id/objectID
  const hn = (await load('hackernews.mjs')).default;
  const hnJobs = await hn.fetch({ name: 'HN' }, {
    fetchJson: async (url) => {
      if (url.includes('search_by_date')) {
        return { hits: [{ objectID: '42000', title: 'Ask HN: Who is hiring? (Dec 2026)' }] };
      }
      return {
        children: [
          { id: 'bad-\uD800-id', text: 'Acme | Staff Eng | Remote' },
          { id: { toString: null }, text: 'Beta | ML Eng | NYC' },
          { id: 'bad-\uD800-id', objectID: '77001', text: 'Delta | SRE | Remote' },
          { text: 'Epsilon | QA | Remote' },
          { id: Number.NaN, text: 'Zeta | Data | Remote | https://zeta.example/jobs/9' },
          { id: '99901', text: 'Gamma | Platform Eng | Remote | https://gamma.example/jobs/1' },
        ],
      };
    },
  });
  if (
    // Linkless rows with only unusable ids are skipped; a usable objectID backs up a bad id;
    // a genuinely absent id keeps the thread-URL fallback; an in-text link survives a bad id.
    hnJobs.length === 4
    && hnJobs[0].url === 'https://news.ycombinator.com/item?id=77001'
    && hnJobs[1].url === 'https://news.ycombinator.com/item?id=42000'
    && hnJobs[2].url === 'https://zeta.example/jobs/9'
    && hnJobs[3].url === 'https://gamma.example/jobs/1'
  ) {
    pass('hackernews.fetch survives lone-surrogate and non-string comment ids without aborting thread');
  } else {
    fail(`hackernews.fetch unexpected jobs: ${JSON.stringify(hnJobs)}`);
  }

  // 5a. bwi: a bare /job/ URL has no slug and yields no title
  const { slugToTitle: bwiSlug } = await load('bwi.mjs');
  if (bwiSlug('https://www.bwi.de/karriere/stellenangebote/job/?tracking=1') === ''
    && bwiSlug('https://www.bwi.de/karriere/stellenangebote/job/') === ''
    && bwiSlug('https://www.bwi.de/karriere/stellenangebote/job') === ''
    // Nested paths read the first segment after /job/, not the last one.
    && bwiSlug('https://www.bwi.de/karriere/stellenangebote/job/senior-security-analyst-m-w-d-69624/apply') === 'Senior Security Analyst (m/w/d)'
    && bwiSlug('https://www.bwi.de/karriere/stellenangebote/job/senior-security-analyst-m-w-d-69624/apply/?x=1') === 'Senior Security Analyst (m/w/d)') {
    pass('bwi.slugToTitle returns no title for a /job/ URL without a slug');
  } else {
    fail('bwi.slugToTitle should return an empty title when no slug follows /job/');
  }

  // 5. bwi: trailing slash on posting URL still resolves title
  const { slugToTitle } = await load('bwi.mjs');
  const bwiTitle = slugToTitle('https://www.bwi.de/karriere/stellenangebote/job/senior-security-analyst-m-w-d-69624/');
  if (bwiTitle === 'Senior Security Analyst (m/w/d)') {
    pass('bwi.slugToTitle preserves slug title when URL has trailing slash');
  } else {
    fail(`bwi.slugToTitle trailing slash returned ${JSON.stringify(bwiTitle)}`);
  }

  // 6. softgarden: passes explicit redirect:'error' on ctx.fetchText
  const sg = (await load('softgarden.mjs')).default;
  let sgOpts = null;
  await sg.fetch({ name: 'Soft', careers_url: 'https://acme.softgarden.io/de/widgets/jobs' }, {
    fetchText: async (_url, opts) => {
      sgOpts = opts;
      return '<html></html>';
    },
  });
  if (sgOpts?.redirect === 'error') {
    pass('softgarden.fetch passes redirect:"error"');
  } else {
    fail(`softgarden.fetch redirect option was ${JSON.stringify(sgOpts?.redirect)}`);
  }
} catch (err) {
  fail(`url-protocol-and-surrogate-guards crashed: ${err.message}`);
}
