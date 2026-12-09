// tests/providers/lucca.test.mjs — provider-contract tests for Lucca Talent job
// boards (providers/lucca.mjs). The fixture is modelled on a board measured on
// 2026-12-09 (anonymised): one `<li class="jobBoard-offers-item">` per posting,
// title link, long English publication date and place / contract / work-model tags.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — lucca');

const mod = await import(pathToFileURL(join(ROOT, 'providers/lucca.mjs')).href);
const lucca = mod.default;
const { parseLuccaBoard, parseLongDate } = mod;
const check = (cond, msg) => (cond ? pass(msg) : fail(msg));

const offer = (slug, title, { when = 'Wednesday, November 25, 2026', place = 'Springfield, 12345, Exampleland', model = 'On-site' } = {}) => `
<li class="jobBoard-offers-item card mod-action"><div class="jobBoard-offers-item-content card-content">
  <div class="jobBoard-offers-item-header"><h3 class="card-title"><a
      class="jobBoard-offers-item-link card-link"
      href="/exampleco/${slug}">
      ${title}
  </a></h3>
  <div class="jobBoard-offers-item-time pr-u-textS"><span aria-hidden="true" class="lucca-icon icon-timeClock mod-XS"></span>
      ${when}
  </div></div>
  <div class="jobBoard-offers-item-tags">
    ${place ? `<span class="tag palette-glacier">${place}</span>` : ''}
    <span class="tag palette-lime">
        Permanent contract
    </span>
    ${model ? `<span class="tag palette-orchid">${model}</span>` : ''}
  </div></div></li>`;

const board = (offers) => `<!DOCTYPE html><html><head></head><body class="jobBoard"><main>
<div class="jobBoard-offers-results"><div class="jobBoard-section"><ul class="jobBoard-offers-list">${offers.join('')}</ul></div></div></main></body></html>`;

const PAGE = board([
  offer('thermal-engineer-aaaa', 'Thermal Engineer (m/f/d)'),
  offer('r-d-lead-bbbb', 'R&amp;D Lead &#8211; Optics', { model: 'Partial remote working', when: 'Friday, November 13, 2026' }),
  offer('remote-cccc', 'Remote Analyst', { model: 'Remote', place: '' }),
  offer('thermal-engineer-aaaa', 'Thermal Engineer (m/f/d) duplicate'),
]);

const tagged = (label) => offer('t-1', 'Role').replace('Permanent contract', label);
for (const [label, want] of [['Fixed-term', 'temporary'], ['Internship | 3 - 6 months', 'internship'], ['Permanent contract', undefined], ['Something else', undefined]]) {
  const [j] = parseLuccaBoard(board([tagged(label)]), 'exampleco', 'X');
  check(j.employmentType === want && ('employmentType' in j) === (want !== undefined), `contract tag "${label}" -> employmentType ${want}`);
}
{
  const t0 = Date.now();
  let err; try { parseLuccaBoard(`<body class="jobBoard">${'<li class="jobBoard-offers-item">'.repeat(40000)}`, 'exampleco', 'X'); } catch (e) { err = e; }
  check(/closing <\/li>/.test(err?.message ?? '') && Date.now() - t0 < 2000, 'repeated offer openers without closers are rejected in linear time');
}
{
  // "İ" lower-cases to two code units; offsets must stay in the original text so the next card is not skipped.
  const jobs = parseLuccaBoard(board([offer('a-1', 'İstanbul Engineer').trim(), offer('b-2', 'Second Role').trim().replace('</li>', '</LI>'), offer('c-3', 'Third Role').trim()]), 'exampleco', 'X');
  check(jobs.length === 3 && jobs[0].title === 'İstanbul Engineer' && jobs[1].title === 'Second Role', 'a length-changing lower-case in a card does not drop the adjacent card; </LI> closes a card');
}
const entry = { name: 'ExampleCo', careers_url: 'https://jobs.world.luccasoftware.com/exampleco' };
const U = 'https://jobs.world.luccasoftware.com/exampleco';

check(lucca.id === 'lucca', 'id is "lucca"');

// ── detect ──
check(lucca.detect(entry)?.url === U, 'detect() claims jobs.world.luccasoftware.com/<slug>');
check(lucca.detect({ api: `${U}/some-posting-uuid` })?.url === U, 'detect() takes the slug from a deeper path and from api');
for (const bad of [
  { careers_url: 'https://jobs.world.luccasoftware.com/' },
  { careers_url: 'http://jobs.world.luccasoftware.com/exampleco' },
  { careers_url: 'https://jobs.world.luccasoftware.com.evil.example/exampleco' },
  { careers_url: 'https://evil.example/jobs.world.luccasoftware.com/exampleco' },
  { careers_url: 'https://user:pw@jobs.world.luccasoftware.com/exampleco' },
  { careers_url: 'https://jobs.world.luccasoftware.com:8443/exampleco' },
  { careers_url: 'https://jobs.exampleco.com/careers' },
  { careers_url: 'not a url' }, { careers_url: null }, { careers_url: 7 }, {}, null, undefined,
]) check(lucca.detect(bad) === null, `detect() returns null for ${JSON.stringify(bad)}`);

// ── parser ──
{
  const jobs = parseLuccaBoard(PAGE, 'exampleco', 'ExampleCo');
  check(jobs.length === 3, 'parses each offer once (duplicate link dropped)');
  const [a, b, c] = jobs;
  check(a.title === 'Thermal Engineer (m/f/d)' && a.url === `${U}/thermal-engineer-aaaa` && a.company === 'ExampleCo', 'title, absolute url, company');
  check(a.location === 'Springfield, 12345, Exampleland' && a.workplaceType === 'onsite', 'place tag is the location, On-site -> onsite');
  check(a.postedAt === Date.UTC(2026, 10, 25), 'long English date -> postedAt');
  check(b.title === 'R&D Lead – Optics' && b.workplaceType === 'hybrid', 'title entities decoded; "Partial remote working" -> hybrid');
  check(c.location === '' && c.workplaceType === 'remote', 'a card with no place tag has an empty location (nothing guessed)');
  check(jobs.every((j) => !('listingIdentity' in j)), 'no listingIdentity (the only id is inside the url)');
  check(parseLongDate('Funday, Foo 3, 2026') === undefined && parseLongDate('') === undefined && parseLongDate('Mittwoch, 25. November 2026') === undefined, 'parseLongDate is NaN-safe and English-only');
}

// ── malformed rows are dropped, not fatal ──
{
  const html = board([
    offer('ok-dddd', 'Good'),
    `<li class="jobBoard-offers-item"><a class="jobBoard-offers-item-link" href="/exampleco/no-title"> </a></li>`,
    `<li class="jobBoard-offers-item"><a class="jobBoard-offers-item-link" href="/other-company/x">Other board</a></li>`,
    `<li class="jobBoard-offers-item"><a class="jobBoard-offers-item-link" href="/exampleco/">Bare slug</a></li>`,
    `<li class="jobBoard-offers-item"><a class="jobBoard-offers-item-link" href="//evil.example/exampleco/x">Protocol-relative</a></li>`,
    `<li class="jobBoard-offers-item"><a class="jobBoard-offers-item-link" href="/exampleco/lone-\uD800-surrogate">Surrogate</a></li>`,
  ]);
  const jobs = parseLuccaBoard(html, 'exampleco', 'ExampleCo');
  check(jobs.length === 2 && jobs[0].title === 'Good' && jobs[1].title === 'Surrogate', 'rows without title, off-board or protocol-relative links are dropped; a lone surrogate does not throw');
}

// ── empty vs broken ──
check(parseLuccaBoard(board([]), 'exampleco', 'X').length === 0, 'a Lucca board page with no offers is an empty board');
{
  let msg = '';
  try { parseLuccaBoard('<html><body class="other">Maintenance</body></html>', 'exampleco', 'X'); } catch (e) { msg = e.message; }
  check(/not a Lucca job board/.test(msg), 'a page that is not a Lucca board throws');
  msg = '';
  try { parseLuccaBoard('', 'exampleco', 'X'); } catch (e) { msg = e.message; }
  check(/not a Lucca job board/.test(msg), 'an empty body throws');
  msg = '';
  try { parseLuccaBoard('<body class="jobBoard"><li class="jobBoard-offers-item"><a class="jobBoard-offers-item-link" data-x>no href</a></li>', 'exampleco', 'X'); } catch (e) { msg = e.message; }
  check(/markup changed/.test(msg), 'offer links with nothing parseable throw (markup change, not an empty board)');
}

// ── fetch ──
{
  const log = [];
  const ctx = { fetchText: async (url, opts) => { log.push({ url, opts }); return PAGE; }, sleep: async () => {} };
  const jobs = await lucca.fetch(entry, ctx);
  check(jobs.length === 3 && log.length === 1 && log[0].url === U, 'fetch reads the one board page');
  check(log.every((c) => c.opts.redirect === 'error'), "every request passes redirect: 'error'");
  log.length = 0;
  await lucca.fetch(entry, { ...ctx, maxPages: 1 });
  check(log.length === 1, 'ctx.maxPages: 1 issues exactly one request');
}
{
  let calls = 0;
  const ctx = { fetchText: async () => { calls++; return PAGE; }, sleep: async () => {} };
  let msg = '';
  try { await lucca.fetch({ name: 'X', careers_url: 'https://evil.example/exampleco' }, ctx); } catch (e) { msg = e.message; }
  check(/expected an https:\/\/jobs\.world\.luccasoftware\.com/.test(msg) && calls === 0, 'an off-vendor host throws before any request');
  const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
  let err;
  try { await lucca.fetch(entry, { fetchText: async () => { throw boom; }, sleep: async () => {}, maxPages: 1 }); } catch (e) { err = e; }
  check(err === boom, 'a fetch failure during a probe propagates unwrapped');
}
