import { pass, fail } from '../helpers.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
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
  const attrs = extractLinkTexts(
    `<a data-href="https://x.test/other" title="see href='fake' >" HREF='${url}'>Engineer</a>`
  );
  if (attrs.size === 1 && attrs.get(url) === 'Engineer') pass('only the actual href supplies the destination');
  else fail('another attribute supplied the link destination');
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
  const digest = {
    id: 'digest',
    payload: {
      mimeType: 'multipart/alternative',
      headers: [
        { name: 'Subject', value: 'Abonnement de recherche "analyst" (1 nouvel emploi)' },
        { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass (p=REJECT) header.from=x28.ch' },
      ],
      // The plain part comes first and links the job without the tracking params.
      parts: [
        { mimeType: 'text/plain', body: { data: b64(`Data Analyst 80%\n${job}?lang=fr-ch`) } },
        { mimeType: 'text/html', body: { data: b64(html) } },
      ],
    },
  };
  const sandbox = mkdtempSync(join(tmpdir(), 'gmail-digest-'));
  const cwd = process.cwd();
  let jobs;
  try {
    process.chdir(sandbox);
    jobs = await gmail.ingest({
      dryRun: true, dataRoot: sandbox, settings: {}, log: () => {},
      env: { GMAIL_CLIENT_ID: 'x', GMAIL_CLIENT_SECRET: 'y', GMAIL_REFRESH_TOKEN: 'z' },
      fetch: async (url) => ({ ok: true, json: async () => (
        url.includes('oauth2') ? { access_token: 'fake' }
          : url.includes('messages?') ? { messages: [{ id: 'digest' }] }
            : digest) }),
    });
  } finally {
    process.chdir(cwd);
    rmSync(sandbox, { recursive: true, force: true });
  }
  const plain = jobs.find(j => j.url === `${job}?lang=fr-ch`);
  if (plain && plain.title === 'Data Analyst 80% | Zürich | Acme AG') pass('the plain-text link takes the HTML link text of the same posting');
  else fail(`plain-text lead = ${JSON.stringify(plain)}`);
  if (jobs.length && jobs.every(j => j.title !== 'Job lead (email)')) pass('no lead of the digest keeps the placeholder title');
  else fail(`titles = ${JSON.stringify(jobs.map(j => j.title))}`);
} catch (err) {
  fail(`digest ingest test crashed: ${err && err.message}`);
}
