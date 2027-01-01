import { pass, fail } from '../helpers.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { admitPluginJobs } from '../../plugins.mjs';
import { formatPipelineOffer } from '../../scan.mjs';
import { parsePendingEntries } from '../../rank-pipeline.mjs';
import { parsePending } from '../../sync-batch-input.mjs';
import { extractLinkTexts } from '../../plugins/gmail/_helpers.mjs';
import gmail from '../../plugins/gmail/index.mjs';

const b64 = (text) => Buffer.from(text).toString('base64url');

console.log('\ngmail: a digest alert names each job in its link text');
try {
  // x28 / jobagent.ch shape: the subject names no role, each <a> names its job.
  const body = '<p>Abonnement</p><a href="https://www.jobagent.ch/mail/job/0001/aa?lang=fr-ch&amp;x=1">'
    + '<b>Business Analyst 80-100%</b> <span>27 nov. 2026</span> | Dietikon / hybrid | Acme&nbsp;AG</a>'
    + '<a href="https://www.jobagent.ch/mail/job/0002/bb"><!-- spacer -->Senior SOC Analyst | Z&uuml;rich</a>'
    + '<a href="https://www.jobagent.ch/mail/job/0002/bb">Duplicate text</a><a href="https://x.test/empty"><img src="a.png"></a>';
  const texts = extractLinkTexts(body);
  const first = texts.get('https://www.jobagent.ch/mail/job/0001/aa?lang=fr-ch&x=1');
  if (first === 'Business Analyst 80-100% 27 nov. 2026 | Dietikon / hybrid | Acme AG') pass('link text is keyed by the &amp;-decoded URL, tags and entities stripped');
  else fail(`unexpected first link text: ${JSON.stringify(first)}`);
  if (texts.get('https://www.jobagent.ch/mail/job/0002/bb') === 'Senior SOC Analyst | Zürich') pass('first text wins for a URL linked twice; comments dropped');
  else fail(`unexpected second link text: ${JSON.stringify(texts.get('https://www.jobagent.ch/mail/job/0002/bb'))}`);
  if (!texts.has('https://x.test/empty')) pass('a link with no visible text has no entry');
  else fail('image-only link got a text entry');
  const links = extractLinkTexts(
    '<!-- <a href="https://x.test/hidden">Hidden</a><a href="https://x.test/job">Old role</a> -->'
    + '<a href="https://x.test/job">Current role</a>'
  );
  if (!links.has('https://x.test/hidden') && links.get('https://x.test/job') === 'Current role') pass('commented links are ignored even when they precede a visible link to the same job');
  else fail('a commented link supplied a job title');
  const url = 'https://x.test/job';
  const inline = extractLinkTexts(`<a href="${url}">Data <b>Anal</b>yst</a>`);
  if (inline.get(url) === 'Data Analyst') pass('inline emphasis preserves a word split across tags');
  else fail(`unexpected inline title: ${inline.get(url)}`);
  const blocks = extractLinkTexts(`<a href="${url}"><div>Senior<br/>Data</div><div>Analyst</div></a>`);
  if (blocks.get(url) === 'Senior Data Analyst') pass('line breaks and adjacent blocks separate words');
  else fail(`unexpected block title: ${blocks.get(url)}`);
  const attrs = extractLinkTexts(
    `<a data-href="https://x.test/other" title="see href='fake' >" HREF='${url}' href="${url}/2">Engineer</a>`
  );
  if (attrs.size === 1 && attrs.get(url) === 'Engineer') pass('only the actual href supplies the destination');
  else fail('another attribute supplied the link destination');
  const concealed = extractLinkTexts(
    `<a hidden href="${url}">Old role</a><a href="${url}/2" HIDDEN="">Old role</a>`
    + `<a href="${url}" title="not hidden" data-hidden>Engineer</a><a class=hidden href="${url}/2">Analyst</a>`
  );
  if (concealed.get(url) === 'Engineer' && concealed.get(url + '/2') === 'Analyst') pass('a link with the hidden attribute cannot title the visible link to the same job');
  else fail(`a hidden link supplied a title: ${JSON.stringify([...concealed])}`);
  const nested = extractLinkTexts(`<a href="${url}"><span title="Experience > 5 years">Engineer</span></a>`);
  if (nested.get(url) === 'Engineer') pass('quoted angle brackets in nested tags stay out of the title');
  else fail(`nested attribute leaked into the title: ${nested.get(url)}`);
  const quoted = extractLinkTexts(`<a title="<!--" href="${url}">Engineer</a><a href="${url}/2">Analyst</a>`);
  if (quoted.get(url) === 'Engineer' && quoted.get(url + '/2') === 'Analyst') pass('a quoted comment opener leaves both links visible');
  else fail('a comment opener in an attribute hid a link');
  for (const tag of ['script', 'style']) {
    const hidden = extractLinkTexts(
      `<${tag}>/* <a href="${url}">Hidden</a> */</${tag}><a href="${url}">Data <${tag}>hidden</${tag}>Analyst</a>`
    );
    if (hidden.get(url) === 'Data Analyst') pass(`${tag} blocks supply neither links nor title text`);
    else fail(`${tag} content leaked into the title: ${hidden.get(url)}`);
  }
  const styled = `<span class="${'x'.repeat(2500)}">Engineer</span>`;
  const long = extractLinkTexts(`<a href="${url}">${styled}</a><a href="${url}/2">${'x'.repeat(201)}</a>`);
  if (long.get(url) === 'Engineer' && long.get(url + '/2') === 'x'.repeat(200)) pass('only visible text is capped at 200 characters');
  else fail('long markup lost the title or the visible text exceeded its cap');
  const partial = extractLinkTexts(`<a href="${url}">Visible</a><!-- <a href="${url}/2">Hidden</a>`);
  if (partial.size === 1 && partial.get(url) === 'Visible') pass('an unclosed comment hides the rest of the message');
  else fail('an unclosed comment changed the visible links');
  const broken = extractLinkTexts('<a href="fake" '.repeat(4000) + `<a href="${url}">Visible</a>`);
  if (broken.get(url) === 'Visible') pass('incomplete opening tags do not swallow the next link');
  else fail('incomplete opening tags hid a valid link');
  if (extractLinkTexts('<a href="https://x.test/a">' + 'x'.repeat(50000)).size === 0) pass('an <a> that never closes yields nothing');
  else fail('unclosed <a> produced an entry');
} catch (err) {
  fail(`extractLinkTexts tests crashed: ${err && err.message}`);
}

console.log('\ngmail: a digest alert titles its plain-text links from the HTML part');
try {
  const job = 'https://www.jobagent.ch/mail/job/0001/aa';
  const html = `<a href="${job}?utm_medium=email&amp;lang=fr-ch">Data Analyst 80% | Zürich | Acme AG</a>`;
  const part = (mimeType, text) => ({ mimeType, body: { data: b64(text) } });
  const digest = (parts) => ({
    id: 'digest',
    payload: {
      mimeType: 'multipart/alternative',
      headers: [
        { name: 'Subject', value: 'Abonnement de recherche "analyst" (1 nouvel emploi)' },
        { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass (p=REJECT) header.from=x28.ch' },
      ],
      parts,
    },
  });
  const sandbox = mkdtempSync(join(tmpdir(), 'gmail-digest-'));
  const cwd = process.cwd();
  const originalPipeline = process.env.CAREER_OPS_PIPELINE;
  let jobs, filtered, multipart, admitted, labeled;
  try {
    process.chdir(sandbox);
    process.env.CAREER_OPS_PIPELINE = '';
    const ingest = (parts, { admitJobs, dryRun = true } = {}) => gmail.ingest({
      dryRun, dataRoot: sandbox, settings: {}, log: () => {}, admitJobs,
      env: { GMAIL_CLIENT_ID: 'x', GMAIL_CLIENT_SECRET: 'y', GMAIL_REFRESH_TOKEN: 'z' },
      fetch: async (url) => ({ ok: true, json: async () => (
        url.includes('oauth2') ? { access_token: 'fake' }
          : url.includes('messages?') ? { messages: [{ id: 'digest' }] }
            : digest(parts)) }),
    });
    jobs = await ingest([
      part('text/plain', `Data Analyst 80%\n${job}?lang=fr-ch`),
      part('text/html', html),
    ]);
    const indeed = 'https://www.indeed.com/apply/x?req=1';
    for (const ampersand of ['&amp;', '&#38;', '&#038;', '&#x26;', '&#X26;']) {
      const encoded = part('text/html', `<a href="${indeed}${ampersand}jk=9">Engineer</a><a href="${indeed}${ampersand}jk=10">Analyst</a>`);
      const mixed = await ingest([part('text/plain', `${indeed}&jk=9\n${indeed}&jk=10`), encoded]);
      const htmlOnly = await ingest([encoded]);
      const expected = JSON.stringify([[`${indeed}&jk=9`, 'Engineer'], [`${indeed}&jk=10`, 'Analyst']]);
      if ([mixed, htmlOnly].every(leads => JSON.stringify(leads.map(j => [j.url, j.title])) === expected)) pass(`${ampersand} in a link keeps the job ID and title, with or without a plain-text part`);
      else fail(`${ampersand} leads = ${JSON.stringify({ mixed, htmlOnly })}`);
    }
    const visible = `<a href="${job}">Engineer</a>`;
    filtered = await ingest([
      part('text/html', `<a href="${job.replace('https:', 'http:')}">Old title</a>` + visible),
    ]);
    multipart = await ingest([
      part('text/plain', `<a href="${job}">Plain text</a>\n<!-- note`),
      { mimeType: 'multipart/related', parts: [
        part('text/html', '<!-- unfinished'),
        part('text/html', visible),
      ] },
    ]);
    const admitJobs = candidates => admitPluginJobs(candidates, {
      id: 'gmail', jobPostings: true, config: { title_filter: { negative: ['berlin'] } },
      gateOptions: { seen: new Set(), blacklist: new Map() },
    }).jobs;
    admitted = await ingest([part('text/html',
      `<a href="${job}">Data Analyst | Berlin | Acme AG</a>`
      + `<a href="${job}/2">Engineer | Zürich | Berlin Labs</a>`
      + `<a href="${job}/3">Berlin Manager | Zürich | Acme AG</a>`
    )], { admitJobs });
    labeled = await ingest([part('text/html',
      `<a href="${job}">Rank: Senior Engineer</a>`
      + `<a href="${job}/2">trust: Analyst</a>`
      + `<a href="${job}/3">Remote: Developer</a>`
    )]);
    const titles = await ingest([part('text/html',
      `<a href="${job}">C|C++ Developer</a>`
      + `<a href="${job}/2">Analyst| Berlin</a>`
      + `<a href="${job}/3">|Berlin|Acme</a>`
    )]);
    if (titles[0]?.title === 'C|C++ Developer' && titles[1]?.title === 'Analyst') pass('a single pipe separates fields only next to whitespace');
    else fail(`unexpected digest titles: ${JSON.stringify(titles)}`);
    if (titles[2]?.title === 'Job lead (email)') pass('a missing role leaves the fallback title intact');
    else fail(`unexpected fallback title: ${titles[2]?.title}`);
    const compact = [part('text/html', `<a href="${job}">Data Analyst|Berlin|Acme AG</a>`)];
    const first = await ingest(compact, { admitJobs, dryRun: false });
    const retry = await ingest(compact, { admitJobs, dryRun: false });
    if (first[0]?.title === 'Data Analyst' && retry[0]?.url === job) pass('a compact digest remains retryable until its admitted role is saved');
    else fail(`compact digest leads = ${JSON.stringify({ first, retry })}`);
  } finally {
    if (originalPipeline === undefined) delete process.env.CAREER_OPS_PIPELINE;
    else process.env.CAREER_OPS_PIPELINE = originalPipeline;
    process.chdir(cwd);
    rmSync(sandbox, { recursive: true, force: true });
  }
  const plain = jobs.find(j => j.url === `${job}?lang=fr-ch`);
  if (plain && plain.title === 'Data Analyst 80%') pass('the plain-text link takes the role from the HTML link for the same posting');
  else fail(`plain-text lead = ${JSON.stringify(plain)}`);
  if (jobs.length && jobs.every(j => j.title !== 'Job lead (email)')) pass('no lead of the digest keeps the placeholder title');
  else fail(`titles = ${JSON.stringify(jobs.map(j => j.title))}`);
  if (filtered.length === 1 && filtered[0].url === job && filtered[0].title === 'Engineer') pass('a rejected HTTP link cannot title its HTTPS counterpart');
  else fail(`filtered leads = ${JSON.stringify(filtered)}`);
  if (multipart.length === 1 && multipart[0].title === 'Engineer') pass('each HTML part supplies titles independently of plain text and other parts');
  else fail(`multipart leads = ${JSON.stringify(multipart)}`);
  if (admitted.length === 2 && admitted[0].title === 'Data Analyst' && admitted[1].title === 'Engineer') pass('the title filter checks the role, not the location or company suffix');
  else fail(`admitted titles = ${JSON.stringify(admitted.map(j => j.title))}`);
  const pipeline = '## Pending\n' + labeled.map(formatPipelineOffer).join('\n');
  if (parsePendingEntries(pipeline).length === 3) pass('a rank-like link title leaves the posting eligible for ranking');
  else fail(`an unranked posting was skipped: ${pipeline}`);
  const batch = parsePending(pipeline);
  if (batch.length === 3 && batch.every(j => !j.notes) && batch[0].title === 'Rank - Senior Engineer'
    && batch[1].title === 'trust - Analyst' && batch[2].title === 'Remote: Developer') pass('batch sync keeps roles out of metadata and preserves ordinary colons');
  else fail(`batch entries = ${JSON.stringify(batch)}`);
} catch (err) {
  fail(`digest ingest test crashed: ${err && err.message}`);
}
