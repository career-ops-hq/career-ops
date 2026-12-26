import assert from 'node:assert/strict';
import { pass, fail } from '../helpers.mjs';
import talentsoft, { parseTalentsoftFeed, countFeedItems, resolveTop, feedUrl as buildFeedUrl } from '../../providers/talentsoft.mjs';

console.log('\nProvider — talentsoft');

const HOST = 'acme-recrute.talent-soft.com';
const entry = { name: 'Acme', careers_url: `https://${HOST}/` };
// The handler's own default is 20 items whatever the tenant has open, so every
// request carries ?top= — see the provider header.
const DEFAULT_TOP = 1000;
const feedUrl = `https://${HOST}/handlers/offerRss.ashx?top=${DEFAULT_TOP}`;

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

await check('detect claims <tenant>.talent-soft.com and rebuilds the feed URL with ?top=', () => {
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

// ── ?top= : the feed's default is 20, not the whole board ───────────────────

await check('every request carries ?top=, defaulting to 1000', async () => {
  const ctx = stubCtx(feed(item()));
  await talentsoft.fetch(entry, ctx);
  assert.equal(new URL(ctx.calls[0].url).searchParams.get('top'), '1000');
});

await check('talentsoft.top overrides the ceiling and is bounded by the cap', () => {
  assert.equal(resolveTop({ talentsoft: { top: 50 } }), 50);
  assert.equal(resolveTop({ talentsoft: { top: 99999 } }), 2000, 'clamped to MAX_TOP_CAP');
  // Anything that is not a positive integer falls back to the default.
  for (const top of [0, -5, 1.5, '100', null, undefined, {}]) {
    assert.equal(resolveTop({ talentsoft: { top } }), 1000, String(top));
  }
  assert.equal(resolveTop({}), 1000);
  assert.equal(resolveTop(null), 1000);
});

await check('a feed that fills top is marked truncated; a short one is not', async () => {
  const short = await talentsoft.fetch({ ...entry, talentsoft: { top: 3 } }, stubCtx(feed(item())));
  assert.equal(short.truncated, undefined, 'a board under the ceiling is complete');

  const filled = await talentsoft.fetch(
    { ...entry, talentsoft: { top: 2 } },
    stubCtx(feed(item() + item({ link: `https://${HOST}/o/2` }))),
  );
  assert.equal(filled.truncated?.reason, 'page-cap');
  assert.equal(filled.truncated?.fetched, 2);
});

await check('the ceiling test reads the feed\'s own item count, not the parsed rows', () => {
  // Two items, but one is titleless so only one row survives. A ceiling test on
  // the parsed count would read this board as complete at top=2.
  const xml = feed(item() + item({ title: '', link: `https://${HOST}/o/2` }));
  assert.equal(countFeedItems(xml), 2);
  assert.equal(parseTalentsoftFeed(xml, HOST, 'Acme').length, 1);
  assert.equal(countFeedItems(''), 0);
  assert.equal(countFeedItems(null), 0);
});

// ── branded tenant hosts (explicit provider only) ───────────────────────────

const BRANDED = 'jobs.example-bank.com';

await check('detect never auto-claims a branded tenant host', () => {
  assert.equal(talentsoft.detect({ name: 'ExampleBank', careers_url: `https://${BRANDED}/` }), null);
  // Even naming the provider does not make detect() claim it: the registry
  // routes an explicit entry straight to fetch().
  assert.equal(
    talentsoft.detect({ name: 'ExampleBank', provider: 'talentsoft', careers_url: `https://${BRANDED}/` }),
    null,
  );
});

await check('an explicit provider: talentsoft reads the feed off a branded host', async () => {
  const branded = { name: 'ExampleBank', provider: 'talentsoft', careers_url: `https://${BRANDED}/pages/offre/listeoffre.aspx?mode=list` };
  const ctx = stubCtx(feed(item({ link: `https://${BRANDED}/Pages/Offre/detailoffre.aspx?idOffre=7` })));
  const jobs = await talentsoft.fetch(branded, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, buildFeedUrl(BRANDED, DEFAULT_TOP), 'the input path is discarded, not inspected');
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, `https://${BRANDED}/Pages/Offre/detailoffre.aspx?idOffre=7`);
});

await check('a branded host keeps every non-host guard, and a port never survives', async () => {
  // The relaxation is the vendor-domain test ONLY: protocol and credentials
  // are still refused, and the origin is still rebuilt from the hostname.
  for (const careers_url of [`http://${BRANDED}/`, `https://user:pw@${BRANDED}/`, 'not a url', '', null]) {
    const ctx = stubCtx(feed());
    await assert.rejects(
      () => talentsoft.fetch({ name: 'X', provider: 'talentsoft', careers_url }, ctx),
      /talentsoft: X needs an https/,
      String(careers_url),
    );
    assert.equal(ctx.calls.length, 0, 'the guard runs before any request');
  }
  const ported = stubCtx(feed());
  await talentsoft.fetch({ name: 'X', provider: 'talentsoft', careers_url: `https://${BRANDED}:8443/x` }, ported);
  assert.equal(ported.calls[0].url, buildFeedUrl(BRANDED, DEFAULT_TOP));
});

await check('a branded feed still drops links off that host', () => {
  const xml = feed(item({ link: `https://${HOST}/o/1` }) + item({ link: `https://${BRANDED}/o/2` }));
  const jobs = parseTalentsoftFeed(xml, BRANDED, 'ExampleBank');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, `https://${BRANDED}/o/2`);
});
