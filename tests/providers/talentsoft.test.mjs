import assert from 'node:assert/strict';
import { pass, fail } from '../helpers.mjs';
import talentsoft, { parseTalentsoftFeed } from '../../providers/talentsoft.mjs';

console.log('\nProvider — talentsoft');

const HOST = 'acme-recrute.talent-soft.com';
const entry = { name: 'Acme', careers_url: `https://${HOST}/` };
const feedUrl = `https://${HOST}/handlers/offerRss.ashx`;

const item = ({ title = '2026-12 - Test Engineer', link = `https://${HOST}/Pages/Offre/detailoffre.aspx?idOffre=12&amp;LCID=1036`, date = 'Mon, 26 Oct 2026 06:04:14 Z', desc = '&lt;b&gt;Mission&lt;/b&gt;&lt;br /&gt;Test &amp;amp; verify' } = {}) =>
  `<item><link>${link}</link><title>${title}</title><description>${desc}</description>${date === null ? '' : `<pubDate>${date}</pubDate>`}</item>`;
const feed = (items = '') => `<?xml version="1.0"?><rss version="2.0"><channel><title>Export RSS</title>${items}</channel></rss>`;

async function check(label, run) {
  try {
    await run();
    pass(label);
  } catch (error) {
    fail(`${label} — ${error.message}`);
  }
}

/** A ctx whose fetchText records every request. */
function stubCtx(body) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      if (typeof body === 'function') return body(url, opts);
      return body;
    },
  };
}

await check('id is talentsoft', () => assert.equal(talentsoft.id, 'talentsoft'));

await check('detect claims <tenant>.talent-soft.com and rebuilds the feed URL', () => {
  assert.deepEqual(talentsoft.detect(entry), { url: feedUrl });
  assert.deepEqual(talentsoft.detect({ careers_url: `https://${HOST}/Pages/Offre/Home.aspx?x=1` }), { url: feedUrl });
  // a port or path on the input never survives: the origin is rebuilt
  assert.deepEqual(talentsoft.detect({ api: `https://${HOST}:8443/anything` }), { url: feedUrl });
});

await check('detect rejects untrusted, non-https, malformed and missing URLs without throwing', () => {
  for (const careers_url of [
    `http://${HOST}/`,
    `https://${HOST}.evil.example/`,
    'https://evil-talent-soft.com/',
    'https://talent-soft.com/',
    'https://www.talent-soft.com/',
    `https://user:pw@${HOST}/`,
    'not a url',
    '',
    null,
    42,
  ]) assert.equal(talentsoft.detect({ name: 'X', careers_url }), null, String(careers_url));
  assert.equal(talentsoft.detect({ name: 'X' }), null);
  assert.equal(talentsoft.detect(null), null);
  assert.equal(talentsoft.detect(undefined), null);
});

await check('fetch normalizes items, strips the reference prefix, decodes entities and passes redirect:error', async () => {
  const ctx = stubCtx(feed(item() + item({ title: 'Ing&amp;nieur R&amp;D', link: `https://${HOST}/o/2`, date: null })));
  const jobs = await talentsoft.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, feedUrl);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].title, 'Test Engineer');
  assert.equal(jobs[0].company, 'Acme');
  assert.equal(jobs[0].url, `https://${HOST}/Pages/Offre/detailoffre.aspx?idOffre=12&LCID=1036`);
  assert.equal(jobs[0].description, 'Mission Test & verify');
  assert.equal(jobs[0].postedAt, Date.UTC(2026, 9, 26, 6, 4, 14));
  assert.equal(jobs[1].title, 'Ing&nieur R&D');
  assert.equal('postedAt' in jobs[1], false);
});

await check('rows without title or on a foreign host are dropped; duplicates collapse', () => {
  const xml = feed(
    item({ title: '' })
    + item({ link: 'https://other.example/job/1' })
    + item({ link: 'http://acme-recrute.talent-soft.com/insecure' })
    + item() + item(),
  );
  const jobs = parseTalentsoftFeed(xml, HOST, 'Acme');
  assert.equal(jobs.length, 1);
});

await check('a bad pubDate leaves postedAt off (NaN-safe)', () => {
  const [job] = parseTalentsoftFeed(feed(item({ date: 'not a date' })), HOST, 'Acme');
  assert.equal('postedAt' in job, false);
});

await check('empty channel is [] but a non-RSS body throws', async () => {
  assert.deepEqual(await talentsoft.fetch(entry, stubCtx(feed())), []);
  for (const body of ['', '<html><body>Login</body></html>', '{"jobs":[]}']) {
    await assert.rejects(() => talentsoft.fetch(entry, stubCtx(body)), /talentsoft: .*RSS/);
  }
});

await check('an untrusted host throws before any request', async () => {
  const ctx = stubCtx(feed());
  await assert.rejects(() => talentsoft.fetch({ name: 'X', careers_url: 'https://evil.example/' }, ctx), /talentsoft: cannot derive/);
  assert.equal(ctx.calls.length, 0);
});

await check('probe: ctx.maxPages issues one request and a rejection propagates unwrapped', async () => {
  const ctx = stubCtx(feed(item()));
  ctx.maxPages = 1;
  await talentsoft.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  const boom = Object.assign(new Error('budget'), { status: 400 });
  const bad = stubCtx(() => { throw boom; });
  bad.maxPages = 1;
  await assert.rejects(() => talentsoft.fetch(entry, bad), (e) => e === boom);
});
