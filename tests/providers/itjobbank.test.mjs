// tests/providers/itjobbank.test.mjs
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — itjobbank');

// One page of the feed, in the shape measured on 2026-12-14 (names fictional).
// The card HTML is entity-escaped inside <description>, as in the real feed.
function card({ tid = 'h1', href, title, area, company }) {
  const html = `<div class="jobsearch-result"><div class="result" data-jobad-tid="${tid}"><header class="job-header">`
    + `<div class="logo"><img src="https://www.it-jobbank.dk/img/logo/x.jpg"></div><div class="job-info"><div class="job-place">`
    + (company ? `<div class="job-company">${company} </div>` : '')
    + `<span class="job-location">${area}</span></div></div></header>`
    + `<h3 class="job-title">\n    <A HREF="${href}" rel="noopener" target="_blank">${title}</a>\n</h3>`
    + `<div class="job-body"><p>Short teaser.</p></div></div></div>`;
  return html.replace(/&/g, '&#x26;').replace(/</g, '&#x3C;').replace(/>/g, '&#x3E;').replace(/"/g, '&#x22;');
}

function item({ title, link, pubDate = 'Mon, 23 Nov 2026 00:00:00 +0100', description = '' }) {
  return `<item>\n<title>${title}</title>\n<link>${link}</link>\n<description>\n${description}\n</description>\n`
    + `<guid>${link}</guid>\n<pubDate>${pubDate}</pubDate>\n</item>\n`;
}

function feed(items) {
  return `<?xml version="1.0" encoding="ISO-8859-1"?>\n<rss version="2.0">\n<channel>\n`
    + `<title>Computerworld it-jobbank - Ledige job</title>\n<link>https://www.it-jobbank.dk/jobsoegning?q=x</link>\n<language>da</language>\n`
    + `${items.join('')}</channel>\n</rss>\n`;
}

/** n distinct own-ad items, for pagination tests. */
function page(n, offset = 0) {
  const items = [];
  for (let i = 0; i < n; i++) {
    const id = offset + i;
    const link = `https://www.it-jobbank.dk/vis-job/h${id}`;
    items.push(item({ title: `Engineer ${id}, Acme`, link, description: card({ tid: `h${id}`, href: link, title: `Engineer ${id}`, area: 'Aarhus', company: 'Acme' }) }));
  }
  return feed(items);
}

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/itjobbank.mjs')).href);
  const itjobbank = mod.default;
  const { parseItJobbankFeed, buildFeedUrl } = mod;

  if (itjobbank.id === 'itjobbank') pass('itjobbank.id is "itjobbank"');
  else fail(`itjobbank.id is ${JSON.stringify(itjobbank.id)}`);

  // ── detect ──
  const hit = itjobbank.detect({ careers_url: 'https://www.it-jobbank.dk/jobsoegning?q=python' });
  if (hit && hit.url === 'https://www.it-jobbank.dk/jobsoegning?q=python') pass('detect() claims an it-jobbank search URL');
  else fail(`detect() returned ${JSON.stringify(hit)}`);
  if (itjobbank.detect({ careers_url: 'https://it-jobbank.dk/' })) pass('detect() claims the bare it-jobbank.dk host');
  else fail('detect() should claim https://it-jobbank.dk/');
  try {
    const whole = buildFeedUrl('https://it-jobbank.dk/', 1);
    if (whole === 'https://www.it-jobbank.dk/jobsoegning.rss') pass('buildFeedUrl reads the bare host as the whole board, so a detected root URL scans');
    else fail(`buildFeedUrl bare host returned ${whole}`);
  } catch (err) {
    fail(`buildFeedUrl bare host threw: ${err.message}`);
  }
  const junk = [
    { careers_url: 'http://www.it-jobbank.dk/jobsoegning' },
    { careers_url: 'https://www.it-jobbank.dk.example.com/jobsoegning' },
    { careers_url: 'https://evil-it-jobbank.dk/jobsoegning' },
    { careers_url: 'not a url' },
    { careers_url: 42 },
    { careers_url: null },
    {},
    null,
  ];
  let detectOk = true;
  for (const e of junk) {
    try {
      if (itjobbank.detect(e) !== null) detectOk = false;
    } catch {
      detectOk = false;
    }
  }
  if (detectOk) pass('detect() returns null without throwing on http, untrusted hosts, junk and missing URLs');
  else fail('detect() claimed or threw on a junk entry');

  // ── buildFeedUrl ──
  const u1 = new URL(buildFeedUrl('https://www.it-jobbank.dk/jobsoegning?q=python&geoareaid=15182&page=7', 1));
  if (u1.origin + u1.pathname === 'https://www.it-jobbank.dk/jobsoegning.rss'
    && u1.searchParams.get('q') === 'python' && u1.searchParams.get('geoareaid') === '15182' && !u1.searchParams.has('page')) {
    pass('buildFeedUrl keeps the search query, drops page, and targets the RSS twin');
  } else {
    fail(`buildFeedUrl page 1 returned ${u1.href}`);
  }
  if (new URL(buildFeedUrl('https://it-jobbank.dk/jobsoegning.rss?q=a', 3)).searchParams.get('page') === '3') pass('buildFeedUrl sets page for pages after the first');
  else fail('buildFeedUrl should set page=3');
  try {
    buildFeedUrl('https://www.it-jobbank.dk/jobsoegning/storkoebenhavn?q=python', 1);
    fail('buildFeedUrl should refuse a path-style search URL');
  } catch (err) {
    if (/has no RSS feed/.test(err.message)) pass('buildFeedUrl refuses a path-style search URL with a usable message');
    else fail(`buildFeedUrl path-style error: ${err.message}`);
  }

  // ── parseItJobbankFeed ──
  const sample = feed([
    item({
      title: 'Senior R&#x26;D Engineer &#x2013; Data &#x26; Risk, ExampleCo, Example Group A/S',
      link: 'https://www.it-jobbank.dk/vis-job/h100',
      description: card({ href: 'https://www.it-jobbank.dk/vis-job/h100', title: 'Senior R&amp;D Engineer &ndash; Data &amp; Risk', area: 'K&oslash;benhavn K', company: 'ExampleCo, Example Group A/S' }),
    }),
    item({
      title: 'AI-udvikler /&#x200B; AI Engineer, Acme',
      link: 'https://www.it-jobbank.dk/vis-job/h101',
      description: card({ href: 'https://www.it-jobbank.dk/vis-job/h101', title: 'AI-udvikler /&#x200B; AI Engineer', area: 'Aarhus N' }),
    }),
    item({
      title: 'Postdoc in Example Studies',
      link: 'https://www.it-jobbank.dk/vis-job/h102',
      pubDate: 'not a date',
      description: card({ href: 'https://www.it-jobbank.dk/vis-job/h102', title: 'Postdoc in Example Studies', area: 'Odense', company: 'Example University' }),
    }),
    item({
      title: 'No Employer Named',
      link: 'https://www.it-jobbank.dk/vis-job/h105',
      description: card({ href: 'https://www.it-jobbank.dk/vis-job/h105', title: 'No Employer Named', area: 'Odense' }),
    }),
    item({
      title: 'Collected Role, ExampleCo',
      link: 'https://www.it-jobbank.dk/vis-job/r104',
      description: card({ tid: 'r9', href: 'https://www.it-jobbank.dk/vis-job/r104', title: 'Collected Role', area: 'Odense' }),
    }),
    item({
      title: 'Data Analyst',
      link: 'https://www.it-jobbank.dk/vis-job/h103',
      description: card({ tid: 'H103', href: 'https://www.it-jobbank.dk/vis-job/h103', title: 'Data Analyst', area: 'Aalborg', company: 'BigCo' }),
    }),
    item({ title: 'No link, Acme', link: '', description: card({ href: '', title: 'No link', area: 'x' }) }),
    item({ title: 'Off-host, Acme', link: 'https://evil.example.com/vis-job/h9', description: card({ href: '', title: 'Off-host', area: 'x' }) }),
  ]);
  const { jobs, rawCount, collected, noEmployer, unrecognised } = parseItJobbankFeed(sample);
  if (rawCount === 8 && jobs.length === 4 && unrecognised === 2 && noEmployer === 1 && !jobs.some((j) => j.url.endsWith('/h105'))) {
    pass('parseItJobbankFeed drops rows with no link or an off-host link as unrecognised, and an own ad with no employer as noEmployer');
  } else {
    fail(`parseItJobbankFeed returned ${jobs.length} of ${rawCount}, unrecognised=${unrecognised}, noEmployer=${noEmployer}`);
  }
  if (collected === 1 && !jobs.some((j) => j.url.endsWith('/r104'))) pass('parseItJobbankFeed leaves out postings collected from elsewhere (r ids), and counts them');
  else fail(`parseItJobbankFeed collected=${collected}, urls=${jobs.map((j) => j.url).join(' ')}`);
  const [a, b, c, d] = jobs;
  if (a.title === 'Senior R&D Engineer – Data & Risk' && a.company === 'ExampleCo, Example Group A/S' && a.location === 'København K') {
    pass('parseItJobbankFeed decodes the card title and takes the employer from the card, commas included');
  } else {
    fail(`parseItJobbankFeed first row: ${JSON.stringify(a)}`);
  }
  if (b.title === 'AI-udvikler / AI Engineer' && b.company === 'Acme') pass('parseItJobbankFeed drops zero-width spaces and takes the employer from the feed title when the card has none');
  else fail(`parseItJobbankFeed second row: ${JSON.stringify(b)}`);
  if (c.company === 'Example University' && c.location === 'Odense' && c.title === 'Postdoc in Example Studies' && !('postedAt' in c)) {
    pass('parseItJobbankFeed takes the employer from the card when the feed title has none, and skips an unparseable date');
  } else {
    fail(`parseItJobbankFeed third row: ${JSON.stringify(c)}`);
  }
  if (d.company === 'BigCo') pass('parseItJobbankFeed reads the employer from the card');
  else fail(`parseItJobbankFeed fourth row: ${JSON.stringify(d)}`);
  const id = d.listingIdentity;
  if (id && id.ats_provider === 'itjobbank' && id.board_slug === 'it-jobbank.dk' && id.posting_id === 'H103') {
    pass('parseItJobbankFeed sets listingIdentity from the card id, kept whole and not case-folded');
  } else {
    fail(`parseItJobbankFeed listingIdentity: ${JSON.stringify(id)}`);
  }
  if (a.postedAt === Date.parse('Mon, 23 Nov 2026 00:00:00 +0100') && !('description' in a)) {
    pass('parseItJobbankFeed sets postedAt and does not pass the teaser off as a description');
  } else {
    fail(`parseItJobbankFeed postedAt/description: ${JSON.stringify(a)}`);
  }

  // Empty vs broken.
  const empty = parseItJobbankFeed(feed([]));
  if (empty.jobs.length === 0 && empty.rawCount === 0) pass('parseItJobbankFeed returns no jobs for an empty channel');
  else fail('parseItJobbankFeed should accept an empty channel');
  for (const [label, body] of [['an HTML page', '<html><body>Fejl</body></html>'], ['an empty body', ''], ['JSON', '{"jobs":[]}']]) {
    try {
      parseItJobbankFeed(body);
      fail(`parseItJobbankFeed should throw on ${label}`);
    } catch (err) {
      if (/expected an RSS <channel>/.test(err.message)) pass(`parseItJobbankFeed throws on ${label}`);
      else fail(`parseItJobbankFeed ${label}: ${err.message}`);
    }
  }
  try {
    parseItJobbankFeed(feed([item({ title: 'x', link: 'https://evil.example.com/a' })]));
    fail('parseItJobbankFeed should throw when items exist but none parses');
  } catch (err) {
    if (/none recognised/.test(err.message)) pass('parseItJobbankFeed throws when items exist but none parses');
    else fail(`parseItJobbankFeed none-parsed: ${err.message}`);
  }

  const onlyCollected = parseItJobbankFeed(feed([item({
    title: 'Collected Role, ExampleCo',
    link: 'https://www.it-jobbank.dk/vis-job/r105',
    description: card({ tid: 'r9', href: 'https://www.it-jobbank.dk/vis-job/r105', title: 'Collected Role', area: 'Vejle' }),
  })]));
  if (onlyCollected.jobs.length === 0 && onlyCollected.collected === 1) pass('parseItJobbankFeed returns no jobs, without throwing, for a page of collected postings only');
  else fail(`parseItJobbankFeed only-collected: ${JSON.stringify(onlyCollected)}`);

  {
    let onlyNoEmployer;
    try {
      onlyNoEmployer = parseItJobbankFeed(feed([item({
        title: 'No Employer Named',
        link: 'https://www.it-jobbank.dk/vis-job/h106',
        description: card({ href: 'https://www.it-jobbank.dk/vis-job/h106', title: 'No Employer Named', area: 'Vejle' }),
      })]));
    } catch (err) {
      onlyNoEmployer = { error: err.message };
    }
    if (onlyNoEmployer.jobs?.length === 0 && onlyNoEmployer.noEmployer === 1 && onlyNoEmployer.unrecognised === 0) {
      pass('parseItJobbankFeed returns no jobs, without throwing, for a page whose only item is an own ad with no employer');
    } else {
      fail(`parseItJobbankFeed only-no-employer: ${JSON.stringify(onlyNoEmployer)}`);
    }
  }

  {
    const mixed = feed([
      item({ title: 'Own, Acme', link: 'https://www.it-jobbank.dk/vis-job/h1', description: card({ href: 'https://www.it-jobbank.dk/vis-job/h1', title: 'Own', area: 'Aarhus', company: 'Acme' }) }),
      item({ title: 'Collected, BigCo', link: 'https://www.it-jobbank.dk/vis-job/r2', description: card({ tid: 'r9', href: 'https://www.it-jobbank.dk/vis-job/r2', title: 'Collected', area: 'Aarhus' }) }),
    ]);
    const out = await itjobbank.fetch({ name: 'mixed', careers_url: 'https://www.it-jobbank.dk/jobsoegning?q=x' }, { sleep: async () => {}, fetchText: async () => mixed });
    if (out.length === 1 && out.providerStats?.dropped?.collected === 1 && !Object.keys(out).includes('providerStats')) {
      pass('fetch() reports collected postings in a non-enumerable providerStats');
    } else {
      fail(`fetch() providerStats: ${out.length} jobs, ${JSON.stringify(out.providerStats)}`);
    }
  }

  // A page cut short must not read as a shorter, complete page: the walk
  // stops on a short page, so a cut page would end it early without a sign.
  {
    const whole = page(3);
    for (const [label, body] of [
      ['a page with no </channel>', whole.slice(0, whole.indexOf('</channel>'))],
      ['a page cut inside an item', whole.slice(0, whole.lastIndexOf('</item>')) + '</channel>\n</rss>\n'],
    ]) {
      try {
        const out = parseItJobbankFeed(body);
        fail(`parseItJobbankFeed should throw on ${label}, got ${out.jobs.length} job(s)`);
      } catch (err) {
        if (/expected an RSS <channel>|malformed or cut short/.test(err.message)) pass(`parseItJobbankFeed throws on ${label}`);
        else fail(`parseItJobbankFeed ${label}: ${err.message}`);
      }
    }
  }

  // <item> inside a comment or CDATA is text, not an item.
  try {
    const link = 'https://www.it-jobbank.dk/vis-job/h7';
    const body = feed([
      '<!-- <item> -->\n',
      item({ title: 'XML Developer, Acme', link, description: card({ href: link, title: 'XML Developer', area: 'Odense', company: 'Acme' }) })
        .replace('<title>XML Developer, Acme</title>', '<title><![CDATA[XML Developer, Acme]]></title><category><![CDATA[<item>]]></category>'),
    ]);
    const out = parseItJobbankFeed(body);
    if (out.rawCount === 1 && out.jobs.length === 1 && out.jobs[0].title === 'XML Developer') pass('parseItJobbankFeed does not count <item> inside a comment or CDATA');
    else fail(`parseItJobbankFeed masked items: ${JSON.stringify(out)}`);
  } catch (err) {
    fail(`parseItJobbankFeed masked items threw: ${err.message}`);
  }

  // Items it cannot read are counted, never dropped without a trace.
  {
    const other = '<div class="SomethingNew">x</div>'.replace(/</g, '&#x3C;').replace(/>/g, '&#x3E;').replace(/"/g, '&#x22;');
    const body = feed([
      item({ title: 'Own, Acme', link: 'https://www.it-jobbank.dk/vis-job/h1', description: card({ href: 'https://www.it-jobbank.dk/vis-job/h1', title: 'Own', area: 'Aarhus', company: 'Acme' }) }),
      item({ title: 'New kind', link: 'https://www.it-jobbank.dk/vis-job/h2', description: other }),
      item({ title: 'Off site, Acme', link: 'https://evil.example.com/h3', description: card({ href: 'https://evil.example.com/h3', title: 'Off site', area: 'Aarhus', company: 'Acme' }) }),
    ]);
    const parsed = parseItJobbankFeed(body);
    const out = await itjobbank.fetch({ name: 'unknown', careers_url: 'https://www.it-jobbank.dk/jobsoegning?q=x' }, { sleep: async () => {}, fetchText: async () => body });
    if (parsed.jobs.length === 1 && parsed.unrecognised === 2 && out.length === 1 && out.providerStats?.dropped?.unrecognised === 2) {
      pass('parseItJobbankFeed and fetch() count another card kind and an own ad without an it-jobbank link as unrecognised');
    } else {
      fail(`unrecognised: parsed ${JSON.stringify(parsed)}, stats ${JSON.stringify(out.providerStats)}`);
    }
  }

  // A card with more classes on its elements, and an id prefix this provider does not know.
  {
    const multi = card({ href: 'https://www.it-jobbank.dk/vis-job/h8', title: 'Tester', area: 'Odense', company: 'Acme' })
      .replace('job-company&#x22;', 'job-company text-muted&#x22;').replace('&#x22;job-location', '&#x22;small job-location');
    const body = feed([
      item({ title: 'Tester', link: 'https://www.it-jobbank.dk/vis-job/h8', description: multi }),
      item({ title: 'Odd, Acme', link: 'https://www.it-jobbank.dk/vis-job/e9', description: card({ tid: 'e9', href: 'https://www.it-jobbank.dk/vis-job/e9', title: 'Odd', area: 'Odense', company: 'Acme' }) }),
    ]);
    const out = parseItJobbankFeed(body);
    if (out.jobs.length === 1 && out.jobs[0].company === 'Acme' && out.jobs[0].location === 'Odense' && out.unrecognised === 1 && out.collected === 0) {
      pass('parseItJobbankFeed reads elements with more than one class, and counts an unknown id prefix as unrecognised');
    } else {
      fail(`parseItJobbankFeed multi-class / unknown prefix: ${JSON.stringify(out)}`);
    }
  }

  // ── fetch ──
  const entry = { name: 'it-jobbank test', careers_url: 'https://www.it-jobbank.dk/jobsoegning?q=python' };
  const noSleep = async () => {};

  {
    const calls = [];
    const pages = [page(25, 0), page(25, 25), page(5, 50)];
    const out = await itjobbank.fetch(entry, {
      sleep: noSleep,
      fetchText: async (url, opts) => { calls.push({ url, opts }); return pages[calls.length - 1]; },
    });
    if (out.length === 55 && calls.length === 3 && out.truncated === undefined) pass('fetch() walks pages until a short page and marks nothing');
    else fail(`fetch() walk: ${out.length} jobs, ${calls.length} calls, truncated=${JSON.stringify(out.truncated)}`);
    if (calls.every((c) => c.opts && c.opts.redirect === 'error')) pass('fetch() passes redirect: "error" on every request');
    else fail('fetch() must pass redirect: "error" on every request');
    if (new URL(calls[2].url).searchParams.get('page') === '3' && new URL(calls[0].url).searchParams.get('q') === 'python') {
      pass('fetch() requests the RSS twin with the search query and page numbers');
    } else {
      fail(`fetch() URLs: ${calls.map((c) => c.url).join(' ')}`);
    }
  }

  {
    // A total that is a multiple of 25 ends on an empty page.
    let n = 0;
    const out = await itjobbank.fetch(entry, { sleep: noSleep, fetchText: async () => (n++ < 2 ? page(25, 25 * (n - 1)) : page(0)) });
    if (n === 3 && out.length === 50 && out.truncated === undefined) pass('fetch() ends on an empty page after full ones and marks nothing');
    else fail(`fetch() empty last page: ${n} calls, ${out.length} jobs, truncated=${JSON.stringify(out.truncated)}`);
  }

  {
    let n = 0;
    const out = await itjobbank.fetch(entry, { sleep: noSleep, fetchText: async () => page(n < 30 ? 25 : 0, 25 * n++) });
    if (n === 31 && out.length === 750 && !out.truncated) pass('fetch() reads a board past the old 20-page default whole');
    else fail(`fetch() big board: ${n} calls, ${out.length} jobs, truncated=${JSON.stringify(out.truncated)}`);
  }

  {
    let n = 0;
    const out = await itjobbank.fetch({ ...entry, max_pages: 2 }, { sleep: noSleep, fetchText: async () => page(25, 25 * n++) });
    if (n === 2 && out.length === 50 && out.truncated?.reason === 'entry-limit') pass('fetch() reports an entry max_pages sample as entry-limit');
    else fail(`fetch() max_pages: ${n} calls`);
  }

  {
    let n = 0;
    const out = await itjobbank.fetch(entry, { maxPages: 1, sleep: noSleep, fetchText: async () => { n++; return page(25); } });
    if (n === 1 && out.length === 25 && out.truncated === undefined) pass('fetch() makes exactly one list request under ctx.maxPages: 1 and marks nothing');
    else fail(`fetch() probe: ${n} calls, truncated=${JSON.stringify(out.truncated)}`);
  }

  {
    // A broken later page is handled like a failed one: the pages already
    // read are kept and the board is marked partial.
    let n = 0;
    const broken = page(25, 25).replace(/<\/channel>[\s\S]*$/, '');
    const out = await itjobbank.fetch(entry, { sleep: noSleep, fetchText: async () => (++n === 1 ? page(25) : broken) });
    if (n === 2 && out.length === 25 && out.truncated?.reason === 'fetch-error') pass('fetch() keeps the pages read before a broken page and marks the board fetch-error');
    else fail(`fetch() broken later page: n=${n}, ${out.length} jobs, truncated=${JSON.stringify(out.truncated)}`);
  }
  try {
    await itjobbank.fetch(entry, { sleep: noSleep, fetchText: async () => '<html>Fejl</html>' });
    fail('fetch() should throw when the first page is broken');
  } catch (err) {
    if (/expected an RSS <channel>/.test(err.message)) pass('fetch() throws when the first page is broken');
    else fail(`fetch() broken first page: ${err.message}`);
  }
  {
    class FakeSentinel extends Error {}
    const sentinel = Object.assign(new FakeSentinel('budget'), { status: 404 }); // not retryable
    let n = 0;
    try {
      await itjobbank.fetch(entry, {
        maxPages: 2,
        sleep: noSleep,
        fetchText: async () => { n++; if (n === 2) throw sentinel; return page(25); },
      });
      fail('fetch() should propagate a page error while probing');
    } catch (err) {
      if (err === sentinel) pass('fetch() propagates a ctx.fetchText rejection unwrapped while probing');
      else fail(`fetch() probe error was rewrapped: ${err && err.message}`);
    }
  }

  {
    let n = 0;
    const notFound = Object.assign(new Error('HTTP 404'), { status: 404 });
    const out = await itjobbank.fetch(entry, {
      sleep: noSleep,
      fetchText: async () => { n++; if (n === 2) throw notFound; return page(25); },
    });
    if (out.length === 25 && out.truncated?.reason === 'fetch-error') pass('fetch() keeps page 1 and marks fetch-error when a later page fails, without the max_pages advice');
    else fail(`fetch() later-page failure: ${out.length} jobs, truncated=${JSON.stringify(out.truncated)}`);
  }

  {
    const notFound = Object.assign(new Error('HTTP 404'), { status: 404 });
    try {
      await itjobbank.fetch(entry, { sleep: noSleep, fetchText: async () => { throw notFound; } });
      fail('fetch() should throw when the first page fails');
    } catch (err) {
      if (err === notFound) pass('fetch() throws when the first page fails');
      else fail(`fetch() first-page failure: ${err && err.message}`);
    }
  }

  for (const careers_url of ['https://evil.example.com/jobsoegning?q=x', 'https://www.it-jobbank.dk/jobsoegning/storkoebenhavn?q=x', undefined]) {
    let n = 0;
    try {
      await itjobbank.fetch({ name: 'bad', careers_url }, { sleep: noSleep, fetchText: async () => { n++; return page(1); } });
      fail(`fetch() should refuse careers_url ${careers_url}`);
    } catch {
      if (n === 0) pass(`fetch() refuses careers_url ${careers_url} before any request`);
      else fail(`fetch() made ${n} request(s) before refusing ${careers_url}`);
    }
  }
} catch (err) {
  fail(`itjobbank tests crashed: ${err && err.stack}`);
}
