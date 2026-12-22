import assert from 'node:assert/strict';
import { pass, fail } from '../helpers.mjs';
import varbi, { parseVarbiFeed } from '../../providers/varbi.mjs';

console.log('\nProvider — varbi');

const origin = 'https://acme.varbi.com';
const feedUrl = 'https://acme.varbi.com/what:rssfeed/';
const careersUrl = 'https://acme.varbi.com/se/';
const postingUrl = 'https://acme.varbi.com/en/what:job/jobID:101/';
const swedishPostingUrl = 'https://acme.varbi.com/se/what:job/jobID:102';
const date = 'Sat, 05 Dec 2026 14:32:00 +0100';
const postedAt = Date.UTC(2026, 11, 5, 13, 32);
const entry = { name: 'ExampleCo', careers_url: careersUrl };
const feedError = { message: 'varbi: response is not an RSS feed' };

function item({
  title = 'Engineer',
  url = postingUrl,
  pubDate = date,
  description = '<![CDATA[<p>Build and maintain tools.</p>]]>',
} = {}) {
  return `<item>
    <title>${title}</title>
    ${url === null ? '' : `<link>${url}</link>`}
    <description>${description}</description>
    <guid>${url ?? ''}</guid>
    ${pubDate === null ? '' : `<pubDate>${pubDate}</pubDate>`}
  </item>`;
}

function feed(items = '', { title = 'New jobs at Acme', description = 'Open positions' } = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0"><channel>
    ${title === null ? '' : `<title>${title}</title>`}
    <link>https://www.varbi.com</link>
    <description>${description}</description>
    <pubDate>Fri, 04 Dec 2026 12:00:00 +0100</pubDate>
    ${items}
  </channel></rss>`;
}

function parse(xml, company = entry.name) {
  return parseVarbiFeed(xml, { tenant: 'acme', company });
}

const engineer = { title: 'Engineer', company: 'Acme', location: '', url: postingUrl, postedAt };
const coordinator = { title: 'Coordinator', company: 'Acme', location: '', url: swedishPostingUrl };

async function check(label, run) {
  try {
    await run();
    pass(label);
  } catch (error) {
    fail(`${label} — ${error.message}`);
  }
}

await check('varbi exposes its provider id', () => {
  assert.equal(varbi.id, 'varbi');
});

await check('detect resolves HTTPS tenant URLs to the canonical RSS feed', () => {
  for (const fields of [
    { careers_url: careersUrl },
    { api: feedUrl },
    { api: feedUrl, careers_url: careersUrl },
    { api: 'junk', careers_url: careersUrl },
    { careers_url: 'https://ACME.VARBI.COM/se/' },
    { careers_url: 'https://acme.varbi.com:443/se/' },
  ]) {
    assert.deepEqual(varbi.detect({ name: 'Acme', ...fields }), { url: feedUrl }, JSON.stringify(fields));
  }
});

await check('detect returns null for missing, conflicting or invalid tenant URLs', () => {
  assert.equal(varbi.detect({ name: 'Acme' }), null);
  assert.equal(varbi.detect({ ...entry, api: 'https://exampleco.varbi.com/what:rssfeed/' }), null);
  for (const careers_url of [
    'https:acme.varbi.com/',
    'https://@acme.varbi.com/',
    'https://www.varbi.com/',
    'https://varbi.com/',
    'https://acme.varbi.com.evil.example/',
    'https://evil.example@acme.varbi.com/',
    'https://acme.varbi.com@evil.example/',
    'https://acme.varbi.com:8443/',
    'http://acme.varbi.com/',
    'junk',
    null,
    7,
  ]) {
    assert.equal(varbi.detect({ name: 'Acme', careers_url }), null, JSON.stringify(careers_url));
  }
});

await check('fetch makes one request with redirects disabled and returns normalized jobs', async () => {
  const xml = feed(item() + item({ title: 'Coordinator', url: swedishPostingUrl, pubDate: null }));
  for (const context of [{}, { maxPages: 1 }]) {
    const calls = [];
    const jobs = await varbi.fetch(entry, {
      ...context,
      async fetchText(...args) {
        calls.push(args);
        return xml;
      },
    });
    assert.deepEqual(calls, [[feedUrl, { redirect: 'error' }]]);
    assert.deepEqual(jobs, [engineer, coordinator]);
  }
});

await check('fetch rejects invalid configurations before requesting a feed', async () => {
  for (const invalidEntry of [
    { name: 'Acme' },
    { ...entry, api: 'https://exampleco.varbi.com/what:rssfeed/' },
    { name: 'Acme', provider: 'varbi', careers_url: 'https://careers.example.com/' },
  ]) {
    let calls = 0;
    await assert.rejects(varbi.fetch(invalidEntry, {
      async fetchText() {
        calls++;
        return feed();
      },
    }), /^Error: varbi:/);
    assert.equal(calls, 0);
  }
});

await check('fetch propagates the original transport rejection after one attempt', async () => {
  const failure = new Error('HTTP 503');
  let calls = 0;
  await assert.rejects(varbi.fetch(entry, {
    async fetchText() {
      calls++;
      throw failure;
    },
  }), (error) => error === failure);
  assert.equal(calls, 1);
});

await check('parseVarbiFeed skips bad items and reads fields from their direct children', () => {
  const xml = feed([
    item(),
    item({ title: '   ' }),
    item({ url: null }),
    item({ url: postingUrl.replace('https:', 'http:') }),
    item({ url: postingUrl.replace('acme.', 'exampleco.') }),
    item({ url: postingUrl.replace('acme.', 'exampleco@acme.') }),
    item({ url: `${origin}/` }),
    item({ title: 'Coordinator', url: swedishPostingUrl, pubDate: null })
      .replace('</item>', '<details><pubDate>Sat, 05 Dec 2026 14:32:00 +0100</pubDate></details></item>'),
    `<group>${item()}</group>`,
  ].join(''));
  assert.deepEqual(parse(xml), [engineer, coordinator]);
});

await check('parseVarbiFeed decodes ordinary text once and ignores markup in comments and CDATA', () => {
  const fakeItem = item({ title: 'CDATA', description: 'Open position' });
  const xml = feed([
    `<!-- ${item({ title: 'Comment' })} -->`,
    item({ title: 'Research &amp; Development &amp;lt;' }),
    item({ title: '<![CDATA[Build <Tools> &amp; Systems]]>' }),
    item({ title: ' A &amp; <!-- ignored --><![CDATA[B &amp; C]]> ' }),
  ].join(''), { description: `<![CDATA[${fakeItem}]]>` });
  assert.deepEqual(parse(xml), [
    { ...engineer, title: 'Research & Development &lt;' },
    { ...engineer, title: 'Build <Tools> &amp; Systems' },
    { ...engineer, title: 'A & B &amp; C' },
  ]);
});

await check('parseVarbiFeed skips links outside the exact posting URL pattern', () => {
  const urls = [
    `${postingUrl}?x=y`,
    `${postingUrl}#z`,
    postingUrl.replace('varbi.com/', 'varbi.com:443/'),
    postingUrl.replace('https://', 'https://@'),
    postingUrl.replace('/en/', '/x/../en/'),
  ];
  assert.deepEqual(parse(feed(urls.map((url) => item({ url })).join('') + item())), [engineer]);
});

await check('parseVarbiFeed preserves epoch zero and omits invalid or missing item dates', () => {
  const xml = feed([
    item(),
    item({ title: 'Coordinator', url: swedishPostingUrl, pubDate: 'Thu, 01 Jan 1970 01:00:00 +0100' }),
    item({ title: 'Coordinator', url: swedishPostingUrl, pubDate: 'invalid' }),
    item({ title: 'Coordinator', url: swedishPostingUrl, pubDate: null }),
  ].join(''));
  assert.deepEqual(parse(xml), [engineer, { ...coordinator, postedAt: 0 }, coordinator, coordinator]);
});

await check('parseVarbiFeed returns no jobs for a channel with no items', () => {
  for (const body of [feed(), '<rss><channel/></rss>']) {
    assert.deepEqual(parse(body), []);
  }
});

await check('parseVarbiFeed rejects non-RSS and structurally invalid bodies', () => {
  for (const body of [
    null,
    7,
    '',
    ' \n\t ',
    '<html><body>Sign in</body></html>',
    '<rss><channel><title>New jobs at Acme</title>',
    '<rss><title>New jobs at Acme</title></rss>',
    '<rss><wrapper><channel/></wrapper></rss>',
    '<rss><channel><item></channel></rss>',
    '<rss><channel><title>New jobs at Acme</link></channel></rss>',
    '<rss><channel/></rss><rss><channel/></rss>',
  ]) {
    assert.throws(() => parse(body), feedError, body);
  }
});

await check('parseVarbiFeed uses the channel employer for all supported title prefixes', () => {
  for (const title of [
    'Nya lediga jobb hos Acme',
    'New jobs at Acme',
    'Nye ledige stillinger hos Acme',
    'Nieuwe vacatures bij Acme',
    'Avoimet työpaikat: Acme',
  ]) {
    assert.deepEqual(parse(feed(item(), { title: ` ${title}  ` })), [engineer], title);
  }
  assert.deepEqual(parse(feed(item(), { title: 'New jobs at Acme, engineering' })), [
    { ...engineer, company: 'Acme, engineering' },
  ]);
});

await check('parseVarbiFeed falls back to the trimmed configured name or an empty company', () => {
  for (const title of ['Open positions at Acme', 'New jobs at   ', null]) {
    const xml = feed(item(), { title });
    assert.deepEqual(parse(xml, ' ExampleCo '), [{ ...engineer, company: 'ExampleCo' }]);
    assert.deepEqual(parse(xml, '  '), [{ ...engineer, company: '' }]);
  }
});
