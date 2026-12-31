// tests/providers/atlassian.test.mjs — atlassian provider contract.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — atlassian');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/atlassian.mjs')).href);
  const provider = mod.default;

  if (provider.id === 'atlassian') pass('atlassian.id is "atlassian"');
  else fail(`atlassian.id is ${JSON.stringify(provider.id)}`);

  const hit = provider.detect({ name: 'X', careers_url: 'https://www.atlassian.com/company/careers/all-jobs' });
  if (hit && hit.url) pass('atlassian.detect() resolves its careers host to an endpoint');
  else fail(`atlassian.detect() returned ${JSON.stringify(hit)}`);

  // The host must be compared exactly. A substring match would let
  // https://evil.example.com/www.atlassian.com/ and https://www.atlassian.com.evil.example.com/
  // both claim this provider and point the scanner at an attacker's server.
  const pathHijack = provider.detect({ name: 'X', careers_url: 'https://evil.example.com/www.atlassian.com/careers' });
  const suffixHijack = provider.detect({ name: 'X', careers_url: 'https://www.atlassian.com.evil.example.com/careers' });
  if (pathHijack === null && suffixHijack === null) {
    pass('atlassian.detect() compares the host exactly (path and suffix hijacks rejected)');
  } else {
    fail(`atlassian.detect() hijackable: path=${JSON.stringify(pathHijack)} suffix=${JSON.stringify(suffixHijack)}`);
  }

  if (provider.detect({ name: 'X', careers_url: 'https://example.com/careers' }) === null) {
    pass('atlassian.detect() returns null for an unrelated host');
  } else {
    fail('atlassian.detect() should return null for an unrelated host');
  }

  if (provider.detect({ name: 'X', careers_url: null }) === null && provider.detect({ name: 'X', careers_url: 7 }) === null) {
    pass('atlassian.detect() treats a non-string careers_url as missing');
  } else {
    fail('atlassian.detect() should treat a non-string careers_url as missing');
  }

  if (typeof provider.fetch === 'function') pass('atlassian.fetch() is callable');
  else fail('atlassian.fetch() is not a function');

  // ── behaviour: drive fetch() against a page shaped like the live one ──────
  const recordingCtx = (respond) => {
    const calls = [];
    const fetchText = async (url, opts = {}) => { const call = { url, opts, n: calls.length }; calls.push(call); return respond(call); };
    return { calls, ctx: { transport: 'http', fetchText, fetchJson: async () => { throw new Error('atlassian must not call fetchJson'); } } };
  };
  const ENTRY = { name: 'ExampleCo', careers_url: 'https://www.atlassian.com/company/careers/all-jobs' };
  // The live listing item's shape: the job is under `fields`, wrapped with a
  // CMS `sys` id. applyUrl is the iCIMS application form.
  const FIELDS = {
    applyUrl: 'https://careers-australia-atlassian.icims.com/jobs/25583/principal-strategy-manager/job?mode=apply',
    category: 'Strategy',
    id: '25583',
    locations: ['San Francisco - United States -   San Francisco, California 94104 United States', 'Remote'],
    portalId: '3473754',
    title: 'Principal Strategy Manager',
    type: null,
  };
  const item = (fields) => ({ sys: { id: `sys-${fields?.id}` }, fields });
  // The composition nests the gallery a few levels deep, next to other
  // components, the way the live page does. A string value with braces and an
  // escaped quote checks that the object scan is string-aware.
  const composition = (value) => ({
    _name: 'Jobs Gallery',
    parameters: { pageTitle: { type: 'text', value: 'Jobs { "open" } \\" }' } },
    slots: {
      nav: [{ type: 'navBar', parameters: {} }],
      content: [{
        type: 'blockContainer',
        slots: { component: [{ type: 'careersGallery', parameters: { data: { type: 'json', value } } }] },
      }],
    },
  });
  const page = (comp) => [
    '<html><head><script>',
    '    window.SSR_region="eu-central-1";',
    `    window._uniformPreloadedComposition=${JSON.stringify(comp)}`,
    '    window._contextualBanditsServerState=undefined;',
    '</script></head><body></body></html>',
  ].join('\n');
  const board = (items) => page(composition(items));

  {
    const { ctx, calls } = recordingCtx(() => board([item(FIELDS)]));
    const jobs = await provider.fetch(ENTRY, ctx);
    const j = jobs[0];
    jobs.length === 1
      && j.title === 'Principal Strategy Manager'
      && j.url === 'https://www.atlassian.com/company/careers/details/25583'
      && j.company === 'ExampleCo'
      && j.location === 'San Francisco - United States - San Francisco, California 94104 United States; Remote'
      && j.externalId === '25583'
      ? pass('atlassian.fetch() maps title/details-page url/company/collapsed location/externalId')
      : fail(`atlassian mapping: ${JSON.stringify(jobs)}`);

    const id = j?.listingIdentity;
    id?.ats_provider === 'atlassian' && id.board_slug === 'atlassian' && id.posting_id === '25583' && Object.keys(id).length === 3
      ? pass('atlassian.fetch() returns the atlassian/atlassian/<id> listingIdentity')
      : fail(`atlassian identity: ${JSON.stringify(id)}`);

    // The same posting reached at a second URL is one listing.
    const { isOfferSeen, markOfferSeen } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
    const seen = new Set();
    markOfferSeen(j, seen);
    isOfferSeen({ ...j, url: FIELDS.applyUrl }, seen)
      ? pass('atlassian: the same posting at its iCIMS URL is already seen')
      : fail('atlassian: the same posting id at a second URL should be one listing');

    'postedAt' in (j || {})
      ? fail(`atlassian set postedAt: ${j.postedAt}`)
      : pass('atlassian.fetch() omits postedAt — the listing carries no publication date');

    calls.length === 1
      && calls[0].url === 'https://www.atlassian.com/company/careers/all-jobs'
      && calls[0].opts?.redirect === 'error'
      ? pass('atlassian.fetch() reads the whole board from the jobs page in one request with redirect:"error"')
      : fail(`atlassian requests: ${JSON.stringify(calls.map((c) => [c.url, c.opts]))}`);
  }

  // The live page writes "&" in titles as the JSON escape \u0026; the title
  // must come out as plain text.
  {
    const html = board([item({ ...FIELDS, title: 'Finance Manager, R&D Finance' })]).replace(/&/g, '\\u0026');
    const { ctx } = recordingCtx(() => html);
    const jobs = await provider.fetch(ENTRY, ctx);
    jobs[0]?.title === 'Finance Manager, R&D Finance'
      ? pass('atlassian.fetch() decodes the \\u0026 escape in titles')
      : fail(`atlassian escaped title: ${JSON.stringify(jobs[0]?.title)}`);
  }

  // A page with no composition, an unparseable one, or one without the
  // gallery component is a markup change, not an empty board.
  for (const [label, html, re] of [
    ['has no composition', '<html><body>Maintenance</body></html>', /_uniformPreloadedComposition/],
    ['has a truncated composition', `<script>window._uniformPreloadedComposition=${JSON.stringify(composition([])).slice(0, 40)}`, /did not parse/],
    ['has no careersGallery component', page({ slots: { content: [{ type: 'hero', parameters: {} }] } }), /careersGallery/],
    ['is not a string', null, /_uniformPreloadedComposition/],
  ]) {
    const { ctx } = recordingCtx(() => html);
    let msg = '';
    await provider.fetch(ENTRY, ctx).catch((e) => { msg = e.message; });
    re.test(msg)
      ? pass(`atlassian.fetch() throws when the page ${label}`)
      : fail(`atlassian page that ${label}: ${JSON.stringify(msg)}`);
  }

  // A gallery whose data is not an array is the same change: name what arrived.
  for (const [label, value, re] of [['null', null, /got null/], ['an object', { listings: [] }, /got object/]]) {
    const { ctx } = recordingCtx(() => board(value));
    let msg = '';
    await provider.fetch(ENTRY, ctx).catch((e) => { msg = e.message; });
    /no listing array/.test(msg) && re.test(msg)
      ? pass(`atlassian.fetch() throws when the gallery data is ${label}`)
      : fail(`atlassian gallery data ${label}: ${JSON.stringify(msg)}`);
  }

  // An empty board is a legitimate answer and must stay quiet.
  {
    const { ctx } = recordingCtx(() => board([]));
    const jobs = await provider.fetch(ENTRY, ctx);
    Array.isArray(jobs) && jobs.length === 0
      ? pass('atlassian.fetch() returns [] for an empty gallery without throwing')
      : fail(`atlassian empty gallery: ${JSON.stringify(jobs)}`);
  }

  // The details page needs a numeric id; without one the iCIMS apply form is
  // the fallback.
  {
    const { ctx } = recordingCtx(() => board([item({ ...FIELDS, id: 'abc' }), item({ ...FIELDS, id: undefined, title: 'No id' })]));
    const jobs = await provider.fetch(ENTRY, ctx);
    jobs.length === 2 && jobs.every((j) => j.url === FIELDS.applyUrl) && jobs[0].externalId === 'abc' && !('externalId' in jobs[1])
      && jobs[0].listingIdentity?.posting_id === 'abc' && !('listingIdentity' in jobs[1])
      ? pass('atlassian.fetch() falls back to applyUrl when the id is not numeric or missing; no listingIdentity without an id')
      : fail(`atlassian url fallback: ${JSON.stringify(jobs)}`);
  }

  // A null, primitive or field-less item is a malformed listing: skip it,
  // keep the board.
  {
    const { ctx } = recordingCtx(() => board([null, 'x', 7, { sys: { id: 'a' } }, { sys: { id: 'b' }, fields: 'x' }, item(FIELDS)]));
    let jobs = null; let msg = '';
    try { jobs = await provider.fetch(ENTRY, ctx); } catch (e) { msg = e.message; }
    jobs && jobs.length === 1 && jobs[0].title === FIELDS.title
      ? pass('atlassian.fetch() skips malformed items and keeps the valid listing')
      : fail(`atlassian malformed items: ${msg || JSON.stringify(jobs)}`);
  }

  // Job.title and Job.url are strings, and url is absolute: a truthy
  // non-string title, a non-string URL or a relative/non-http one drops that
  // row only.
  {
    const { ctx } = recordingCtx(() => board([
      item({ ...FIELDS, id: '11', title: { text: 'Obj' } }),
      item({ ...FIELDS, id: '12', title: '   ' }),
      item({ ...FIELDS, id: undefined, applyUrl: 42 }),
      item({ ...FIELDS, id: undefined, applyUrl: '/job/14' }),
      item({ ...FIELDS, id: undefined, applyUrl: 'javascript:alert(1)' }),
      item({ ...FIELDS, id: undefined, applyUrl: '' }),
      item({ ...FIELDS, id: 16, title: 'Kept' }),
    ]));
    const jobs = await provider.fetch(ENTRY, ctx);
    jobs.length === 1 && jobs[0].title === 'Kept' && jobs[0].url === 'https://www.atlassian.com/company/careers/details/16'
      ? pass('atlassian.fetch() keeps only string titles and absolute http(s) URLs')
      : fail(`atlassian title/url validation: ${JSON.stringify(jobs)}`);
  }

} catch (e) {
  fail(`atlassian provider tests crashed: ${e.message}`);
}
