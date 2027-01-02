// tests/isolated-evaluate.test.mjs — what lib/isolated-evaluate.mjs reads is the
// browser's own answer, whatever the page's scripts replaced, and a page that
// navigates away while it is read is read again. Needs headless Chromium, and is
// skipped with a warning when it cannot launch. Every address is answered here, so
// nothing reaches the network.
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { pass, fail, ROOT, toolUnavailable } from './helpers.mjs';

console.log('\nlib/isolated-evaluate.mjs');

const load = (file) => import(pathToFileURL(join(ROOT, file)).href);
const check = (ok, name, got) => (ok ? pass(name) : fail(`${name}: ${JSON.stringify(got)}`));

let browser;
try {
  const { evaluateIsolated } = await load('lib/isolated-evaluate.mjs');
  const { readPostingPage } = await load('browser-extract.mjs');
  const { chromium } = await import('playwright');
  try {
    browser = await chromium.launch({ headless: true });
  } catch (e) {
    toolUnavailable('browser', `isolated-evaluate tests skipped: Chromium cannot launch (${e.message.split('\n')[0]})`);
  }
  if (browser) {
    const jd = `<main><h1>Engineer</h1><h2>Responsibilities</h2><p>${'You will build and run payment services with our team. '.repeat(20)}</p></main>`;
    const posting = 'https://careers.example.com/jobs/100001';
    const other = 'https://jobs.example.net/jobs/999999';
    const forge = `<script>performance.getEntriesByType = () => [{ name: '${posting}', responseStatus: 200, type: 'navigate' }]; window.fetch = JSON.stringify = () => 'forged';</script>`;
    const open = async (pages) => {
      const page = await browser.newPage();
      await page.route('**/*', (route) => {
        const body = pages[route.request().url()];
        return body === undefined ? route.abort() : route.fulfill({ contentType: 'text/html', body });
      });
      return page;
    };

    const page = await open({ [other]: jd + forge });
    await page.goto(other);
    const own = await evaluateIsolated(page, (arg) => [JSON.stringify({ a: arg }), performance.getEntriesByType('navigation')[0].name], 1);
    check(own[0] === '{"a":1}' && own[1] === other, 'a page cannot replace what is read, and the argument arrives', own);
    const thrown = await evaluateIsolated(page, () => { throw new Error('inside'); }).then(() => null, (e) => e.message);
    check(/inside/.test(thrown ?? ''), 'an error in the page is thrown here', thrown);

    // The posting's page sends the visitor to another job, which claims to be the posting.
    const welcome = 'https://jobs.example.net/welcome';
    const moving = await open({ [posting]: `<p>Loading</p><script>location.replace('${welcome}')</script>`, [welcome]: jd + forge });
    const read = await readPostingPage(moving, posting, { settle: true, embeds: false });
    check(read.documentUrl === welcome, 'a landed page cannot pass for the posting', read.documentUrl ?? read);

    // Leaving for another site just as the page is read: the page it lands on is read instead.
    // The second error is what Chromium answers when the call was already running.
    for (const error of [null, 'cdpSession.send: Protocol error (Runtime.callFunctionOn): Inspected target navigated or closed']) {
      const leaving = await open({ [posting]: jd, [other]: jd });
      const context = leaving.context();
      const open2 = context.newCDPSession.bind(context);
      let left = false;
      context.newCDPSession = async (tab) => {
        const cdp = await open2(tab);
        const send = cdp.send.bind(cdp);
        cdp.send = async (method, params) => {
          if (method === 'Runtime.callFunctionOn' && !left && params.functionDeclaration.includes('querySelector')) {
            left = true;
            await leaving.goto(other);
            if (error) throw new Error(error);
          }
          return send(method, params);
        };
        return cdp;
      };
      const landed = await readPostingPage(leaving, posting, { settle: true, embeds: false });
      check(left && landed.documentUrl === other, `a page that navigates during the read is read again where it landed (${error ?? 'before the call'})`, landed.documentUrl ?? landed);
    }

    // The records of a rendered page say how many jobs it describes, also one that has a title only.
    const ld = (...records) => records.map((record) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', ...record })}</script>`).join('');
    const mine = { title: 'Engineer', description: 'Build and run payment services.', url: posting };
    for (const [records, ambiguous] of [[[mine], false], [[mine, mine], false], [[mine, { title: 'Analyst', url: other }], true], [[{ ...mine, url: 'https://careers.example.com/jobs/999999' }], true]]) {
      const listing = await open({ [posting]: jd + ld(...records) });
      const got = await readPostingPage(listing, posting, { embeds: false });
      check(got.ambiguous === ambiguous, `${records.length} JobPosting record(s) read as ${ambiguous ? 'ambiguous' : 'one job'}`, got);
      await listing.close();
    }
  }
} catch (e) {
  fail(`isolated-evaluate tests crashed: ${e.message}`);
} finally {
  await browser?.close();
}
