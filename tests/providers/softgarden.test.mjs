// tests/providers/softgarden.test.mjs — moved verbatim from test-all.mjs (#1440).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — softgarden (hosted jobs widget parser)');
try {
  const softgardenModule = await import(pathToFileURL(join(ROOT, 'providers/softgarden.mjs')).href);
  const softgarden = softgardenModule.default;
  const { resolveWidgetUrl, parseSoftgardenDate, parseWidget } = softgardenModule;

  if (softgarden.id === 'softgarden') pass('softgarden.id is "softgarden"');
  else fail(`softgarden.id is ${JSON.stringify(softgarden.id)}`);

  // resolveWidgetUrl — widget URLs pass through, other tenant URLs default,
  // spoofed hosts rejected.
  if (resolveWidgetUrl({ api: 'https://renk-group.softgarden.io/de/widgets/jobs' }) === 'https://renk-group.softgarden.io/de/widgets/jobs') pass('softgarden.resolveWidgetUrl() keeps explicit widget URLs');
  else fail('softgarden.resolveWidgetUrl() should keep the widget URL');
  if (resolveWidgetUrl({ careers_url: 'https://acme.softgarden.io/en/vacancies' }) === 'https://acme.softgarden.io/en/widgets/jobs') pass('softgarden.resolveWidgetUrl() defaults other tenant URLs to the lang widget');
  else fail(`softgarden.resolveWidgetUrl() default wrong: ${resolveWidgetUrl({ careers_url: 'https://acme.softgarden.io/en/vacancies' })}`);
  if (softgarden.detect({ careers_url: 'https://evil.com/x.softgarden.io' }) === null && softgarden.detect({ careers_url: 'https://softgarden.io.evil.com/x' }) === null) {
    pass('softgarden.detect() rejects path- and suffix-spoofed hosts');
  } else {
    fail('softgarden.detect() should reject spoofed hosts');
  }

  // An `http:` board is upgraded, never fetched in the clear: the widget page is
  // what the whole board is read from.
  const upgraded = resolveWidgetUrl({ api: 'http://acme.softgarden.io/de/widgets/jobs' });
  if (upgraded === 'https://acme.softgarden.io/de/widgets/jobs') pass('softgarden.resolveWidgetUrl() upgrades an http: board to https');
  else fail(`softgarden.resolveWidgetUrl() kept a plaintext board: ${upgraded}`);

  // A card href is page-controlled, and resolving it preserves an absolute
  // scheme: `javascript:alert(1)//job/42` still contains /job/.
  const card = (href) => `<div class="matchElement" id="job_id_7"><div class="matchValue title"><a href="${href}">Engineer</a></div></div>`;
  const widgetUrl = 'https://acme.softgarden.io/de/widgets/jobs';
  const hostileRows = parseWidget(card('javascript:alert(1)//job/7/x'), widgetUrl);
  const normalRows = parseWidget(card('../../job/7/x'), widgetUrl);
  if (hostileRows.length === 0 && normalRows.length === 1 && /^https:\/\//.test(normalRows[0].url)) {
    pass('softgarden.parseWidget() drops a non-http(s) href and keeps a relative one');
  } else {
    fail(`softgarden.parseWidget() href handling wrong: hostile=${JSON.stringify(hostileRows)} normal=${JSON.stringify(normalRows.map((r) => r.url))}`);
  }

  if (parseSoftgardenDate('04.07.26') === Date.UTC(2026, 6, 4) && parseSoftgardenDate('7/4/26') === Date.UTC(2026, 6, 4) && parseSoftgardenDate('junk') === undefined) {
    pass('softgarden.parseSoftgardenDate() reads D.M.YY and M/D/YY, rejects junk');
  } else {
    fail('softgarden.parseSoftgardenDate() wrong');
  }

  // parseWidget — matchElement blocks; relative ../../job/ hrefs resolve
  // against the widget path; entities decoded; multi-city joined.
  const sgCard = (id, title, cities) =>
    `<div class="matchElement" id="job_id_${id}">` +
    `<div class="matchValue date">04.07.26</div>` +
    `<div target="_blank" class="matchValue title"><a href="../../job/${id}/slug-${id}?jobDbPVId=9${id}&amp;l=de" target="_blank">${title}</a></div>` +
    `<div class="matchValue audience">Berufserfahrene</div>` +
    `<div class="matchValue ProjectGeoLocationCity"><div><div class="location-container">${cities.map((c) => `<span class="location-view-item">${c}</span>`).join('')}</div></div></div>` +
    `</div>`;
  const sgHtml = '<html>' + sgCard('111', 'Fachkraft (m/w/d) f&#252;r Export &amp; Zoll', ['Hannover']) + sgCard('222', 'SAP Consultant', ['Augsburg', 'M&#252;nchen']) + '</html>';
  const sgRows = parseWidget(sgHtml, 'https://renk-group.softgarden.io/de/widgets/jobs');
  if (sgRows.length === 2) pass('softgarden.parseWidget() yields one row per matchElement');
  else fail(`softgarden.parseWidget() returned ${sgRows.length}, expected 2`);
  if (sgRows[0]?.title === 'Fachkraft (m/w/d) für Export & Zoll') pass('softgarden.parseWidget() decodes entities in titles');
  else fail(`softgarden.parseWidget() title wrong: ${JSON.stringify(sgRows[0]?.title)}`);
  if (sgRows[0]?.url === 'https://renk-group.softgarden.io/job/111/slug-111?jobDbPVId=9111&l=de') pass('softgarden.parseWidget() resolves ../../job/ hrefs against the widget path');
  else fail(`softgarden.parseWidget() url wrong: ${JSON.stringify(sgRows[0]?.url)}`);
  if (sgRows[1]?.location === 'Augsburg / München' && sgRows[0]?.postedAt === Date.UTC(2026, 6, 4)) pass('softgarden.parseWidget() joins cities and parses the date');
  else fail(`softgarden.parseWidget() fields wrong: ${JSON.stringify(sgRows[1])}`);
  if (parseWidget('<html>none</html>', 'https://x.softgarden.io/de/widgets/jobs').length === 0 && parseWidget(undefined, 'https://x').length === 0) {
    pass('softgarden.parseWidget() returns [] for card-less / non-string input');
  } else {
    fail('softgarden.parseWidget() should return [] without cards');
  }

  // decodeEntities (exercised via parseWidget) — the private copy this provider
  // used to carry guarded the fromCodePoint range but NOT lone surrogate halves,
  // so `&#xD800;` decoded into an ill-formed UTF-16 string that then travelled
  // into titles. It also matched hex and decimal with one "#x?[0-9a-fA-F]+"
  // alternative, so `&#1a2;` silently parsed as codepoint 1 and dropped "a2".
  // Routing through the shared guarded decoder degrades all three to literal
  // text while still decoding valid entities.
  {
    const badTitle = 'Overflow &#99999999; Surrogate &#xD800; Mixed &#1a2; Valid &#252; &amp;';
    let badRows, badThrew = null;
    try { badRows = parseWidget('<html>' + sgCard('333', badTitle, ['Berlin']) + '</html>', 'https://renk-group.softgarden.io/de/widgets/jobs'); } catch (e) { badThrew = e; }
    const expected = 'Overflow &#99999999; Surrogate &#xD800; Mixed &#1a2; Valid ü &';
    if (badThrew) fail(`softgarden.parseWidget() threw ${badThrew.name} on a malformed numeric entity: ${badThrew.message}`);
    else if (badRows.length === 1 && badRows[0].title === expected) pass('softgarden.parseWidget() degrades out-of-range / lone-surrogate / mixed-radix entities to literal text while still decoding valid ones');
    else fail(`softgarden.parseWidget() malformed-entity handling wrong: ${JSON.stringify(badRows?.[0]?.title)}`);
  }

  // fetch — single widget request, jobs normalized.
  const sgCtx = { fetchText: async () => sgHtml };
  const sgJobs = await softgarden.fetch({ name: 'Renk', api: 'https://renk-group.softgarden.io/de/widgets/jobs' }, sgCtx);
  if (sgJobs.length === 2 && sgJobs[0].company === 'Renk' && sgJobs.every((j) => j.url.startsWith('https://renk-group.softgarden.io/job/'))) {
    pass('softgarden.fetch() returns normalized jobs from one widget request');
  } else {
    fail(`softgarden.fetch() wrong: ${JSON.stringify(sgJobs)}`);
  }

  // The widget lists every posting in one page, so every posting is kept: a
  // 3,000-posting widget (3x the old 1,000 first-N cap) is read whole in one request.
  {
    let calls = 0;
    const big = '<html>' + Array.from({ length: 3000 }, (_, i) => sgCard(String(100000 + i), `Role ${i}`, ['Berlin'])).join('') + '</html>';
    const bigJobs = await softgarden.fetch({ name: 'Big', api: 'https://big.softgarden.io/de/widgets/jobs' }, { fetchText: async () => { calls++; return big; } });
    if (bigJobs.length === 3000 && new Set(bigJobs.map((j) => j.url)).size === 3000 && calls === 1 && !bigJobs.truncated) pass('softgarden.fetch() keeps every posting of a 3,000-posting widget (no first-N cap)');
    else fail(`softgarden big widget wrong: ${bigJobs.length} jobs, ${calls} calls`);
  }
} catch (e) {
  fail(`softgarden provider tests crashed: ${e.message}`);
}
