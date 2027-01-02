// tests/providers/pinpoint.test.mjs — moved verbatim from test-all.mjs (#1440).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — pinpoint');


try {
  const pinpointModule = await import(pathToFileURL(join(ROOT, 'providers/pinpoint.mjs')).href);
  const pinpoint = pinpointModule.default;
  const { parsePinpointResponse } = pinpointModule;

  if (pinpoint.id === 'pinpoint') pass('pinpoint.id is "pinpoint"');
  else fail(`pinpoint.id is ${JSON.stringify(pinpoint.id)}`);

  // detect(): <slug>.pinpointhq.com careers_url → postings.json endpoint.
  const hit = pinpoint.detect({ name: 'Pinpoint', careers_url: 'https://workwithus.pinpointhq.com' });
  if (hit && hit.url === 'https://workwithus.pinpointhq.com/postings.json') {
    pass('pinpoint.detect() resolves <slug>.pinpointhq.com → postings.json');
  } else {
    fail(`pinpoint.detect() returned ${JSON.stringify(hit)}`);
  }

  // detect() ignores the path/locale on the careers_url — endpoint is host-rooted.
  const hitWithPath = pinpoint.detect({ name: 'X', careers_url: 'https://acme.pinpointhq.com/en/jobs' });
  if (hitWithPath && hitWithPath.url === 'https://acme.pinpointhq.com/postings.json') {
    pass('pinpoint.detect() ignores careers_url path and roots postings.json at the host');
  } else {
    fail(`pinpoint.detect() with path returned ${JSON.stringify(hitWithPath)}`);
  }

  if (pinpoint.detect({ name: 'X', careers_url: 'https://example.com/careers' }) === null) {
    pass('pinpoint.detect() returns null for non-pinpoint URLs');
  } else {
    fail('pinpoint.detect() should return null for non-pinpoint URLs');
  }

  // careers_url with non-string value → detect() returns null without crashing.
  if (pinpoint.detect({ name: 'X', careers_url: null }) === null && pinpoint.detect({ name: 'X', careers_url: 7 }) === null) {
    pass('pinpoint.detect() returns null for non-string careers_url (null and 7)');
  } else {
    fail('pinpoint.detect() should treat non-string careers_url as missing');
  }

  // SSRF: a URL with pinpointhq.com in the PATH (not host) must not be detected.
  if (pinpoint.detect({ name: 'Spoof', careers_url: 'https://evil.example/acme.pinpointhq.com/foo' }) === null) {
    pass('pinpoint.detect() rejects path-spoofed URLs');
  } else {
    fail('pinpoint.detect() must NOT misdetect path-spoofed URLs');
  }

  // SSRF: non-https careers_url must not be detected.
  if (pinpoint.detect({ name: 'Insecure', careers_url: 'http://acme.pinpointhq.com' }) === null) {
    pass('pinpoint.detect() rejects non-https careers_url');
  } else {
    fail('pinpoint.detect() must reject non-https careers_url');
  }

  // Hostname label must be a valid DNS label — not end (or start) with a hyphen.
  if (pinpoint.detect({ name: 'Trailing', careers_url: 'https://acme-.pinpointhq.com' }) === null
      && pinpoint.detect({ name: 'Leading', careers_url: 'https://-acme.pinpointhq.com' }) === null) {
    pass('pinpoint.detect() rejects tenant labels that start or end with a hyphen');
  } else {
    fail('pinpoint.detect() must reject hyphen-edged tenant labels (e.g. acme-.pinpointhq.com)');
  }

  // A hyphen in the middle of the label is still valid.
  if (pinpoint.detect({ name: 'Mid', careers_url: 'https://acme-co.pinpointhq.com' })?.url
      === 'https://acme-co.pinpointhq.com/postings.json') {
    pass('pinpoint.detect() still accepts internal hyphens (acme-co.pinpointhq.com)');
  } else {
    fail('pinpoint.detect() should accept internal hyphens in the tenant label');
  }

  // parsePinpointResponse — deterministic sample, no network.
  const sample = {
    data: [
      {
        title: 'Senior Product Manager',
        url: 'https://workwithus.pinpointhq.com/en/postings/abc-123',
        location: { id: '283', city: 'London', province: 'London', name: 'Remote' },
      },
      {
        title: '  Backend Engineer  ',                                   // trimmed
        url: '  https://workwithus.pinpointhq.com/en/postings/def-456  ', // trimmed
        location: { city: 'Berlin', province: 'Berlin' },                // no name → assembled
      },
      {
        title: 'No Location Role',
        url: 'https://workwithus.pinpointhq.com/en/postings/ghi-789',
        // location omitted → ''
      },
      { title: '', url: 'https://workwithus.pinpointhq.com/en/postings/jkl' }, // dropped: empty title
      { title: 'Missing URL Role' },                                          // dropped: no url
      { title: 'Relative URL Role', url: '/en/postings/mno' },                // dropped: non-absolute
      { title: 'Insecure URL Role', url: 'http://workwithus.pinpointhq.com/en/postings/pqr' }, // dropped: non-https
    ],
  };
  const jobs = parsePinpointResponse(sample, 'Pinpoint');

  if (jobs.length === 3) pass('parsePinpointResponse keeps 3 valid postings (drops empty-title / no-url / non-absolute / non-https)');
  else fail(`parsePinpointResponse returned ${jobs.length} postings (expected 3)`);

  // Normalized shape: exactly { title, url, company, location }.
  if (jobs[0] && Object.keys(jobs[0]).sort().join(',') === 'company,location,title,url') {
    pass('parsePinpointResponse returns the normalized { title, url, company, location } shape');
  } else {
    fail(`parsePinpointResponse row 0 keys = ${JSON.stringify(jobs[0] && Object.keys(jobs[0]))}`);
  }

  if (jobs[0]?.title === 'Senior Product Manager'
      && jobs[0]?.url === 'https://workwithus.pinpointhq.com/en/postings/abc-123'
      && jobs[0]?.company === 'Pinpoint'
      && jobs[0]?.location === 'Remote') {
    pass('parsePinpointResponse maps title/url, sets company from entry name, prefers location.name');
  } else {
    fail(`parsePinpointResponse row 0 = ${JSON.stringify(jobs[0])}`);
  }

  if (jobs[1]?.title === 'Backend Engineer'
      && jobs[1]?.url === 'https://workwithus.pinpointhq.com/en/postings/def-456') {
    pass('parsePinpointResponse trims whitespace from title and url');
  } else {
    fail(`parsePinpointResponse row 1 title/url = ${JSON.stringify({ title: jobs[1]?.title, url: jobs[1]?.url })}`);
  }

  if (jobs[1]?.location === 'Berlin, Berlin') {
    pass('parsePinpointResponse assembles location from city/province when name is absent');
  } else {
    fail(`parsePinpointResponse row 1 location = ${JSON.stringify(jobs[1]?.location)}, expected "Berlin, Berlin"`);
  }

  if (jobs[2]?.location === '') {
    pass('parsePinpointResponse yields empty location when the location object is absent');
  } else {
    fail(`parsePinpointResponse row 2 location = ${JSON.stringify(jobs[2]?.location)}`);
  }

  // Empty vs broken (#6906, ADDING_A_PROVIDER.md "Defensive parsing"): only the
  // documented container, present and empty, is an empty board. Any other body
  // throws, naming the keys (or the type) it got.
  {
    const emptyBoard = parsePinpointResponse({ data: [] }, 'X');
    if (Array.isArray(emptyBoard) && emptyBoard.length === 0) pass('parsePinpointResponse returns [] for { data: [] }');
    else fail(`parsePinpointResponse { data: [] } → ${JSON.stringify(emptyBoard)}`);
    let brokenOk = true;
    for (const [body, got] of [[{}, '[]'], [{ error: 'rate limited' }, '[error]'], [{ data: null }, '[data]'], [{ data: {} }, '[data]'], ['oops', '[string]'], [null, '[null]']]) {
      let out;
      let err = null;
      try { out = parsePinpointResponse(body, 'X'); } catch (e) { err = e; }
      const msg = String(err?.message || '');
      if (!err || !msg.startsWith('pinpoint: unexpected response for X') || !msg.includes(`got: ${got}`)) {
        brokenOk = false;
        fail(`parsePinpointResponse body=${JSON.stringify(body)} should throw naming ${got}; got ${err ? JSON.stringify(msg) : `a return of ${JSON.stringify(out)}`}`);
        break;
      }
    }
    if (brokenOk) pass('parsePinpointResponse throws, naming what it got, for a body that is not a board');
  }

  // fetch(): requests the derived postings.json URL and passes the SSRF guard.
  let capturedUrl = null;
  let capturedOpts = null;
  const fetched = await pinpoint.fetch(
    { name: 'Pinpoint', careers_url: 'https://workwithus.pinpointhq.com' },
    { fetchJson: async (url, opts) => { capturedUrl = url; capturedOpts = opts; return sample; } },
  );

  if (capturedUrl === 'https://workwithus.pinpointhq.com/postings.json') {
    pass('pinpoint.fetch() requests the derived postings.json URL');
  } else {
    fail(`pinpoint.fetch() requested ${JSON.stringify(capturedUrl)}`);
  }

  if (capturedOpts && capturedOpts.redirect === 'error') {
    pass('pinpoint.fetch() passes redirect:"error" to fetchJson (SSRF guard)');
  } else {
    fail(`pinpoint.fetch() should pass redirect:"error", got: ${JSON.stringify(capturedOpts)}`);
  }

  if (fetched.length === 3 && fetched[0]?.company === 'Pinpoint') {
    pass('pinpoint.fetch() returns normalized jobs with company from entry name');
  } else {
    fail(`pinpoint.fetch() returned ${fetched.length} jobs, row 0 = ${JSON.stringify(fetched[0])}`);
  }

  // fetch(): a non-pinpoint careers_url cannot derive an endpoint → throws.
  let badEntryThrew = false;
  try {
    await pinpoint.fetch(
      { name: 'X', careers_url: 'https://example.com/careers' },
      { fetchJson: async () => ({ data: [] }) },
    );
  } catch (e) {
    badEntryThrew = /cannot derive API URL/.test(e.message);
  }
  if (badEntryThrew) pass('pinpoint.fetch() throws when the careers_url is not a pinpointhq.com host');
  else fail('pinpoint.fetch() should throw for a non-pinpoint careers_url');

  // ── Demo-tenant filtering (#4190) ──────────────────────────────────────────
  // Fingerprint captured live from 6 unrelated companies with no real
  // Pinpoint board (Telefonica, NTT Data, Michael Page, Robert Walters,
  // Adevinta, TravelPerk): every one serves this exact malformed YouTube
  // embed in its description, verbatim, regardless of tenant.
  const demoDescription = '<div><!--block-->We are seeking a passionate and strategic Head of DEI...'
    + '<figure data-trix-attachment="{&quot;content&quot;:&quot;<div data-plyr-provider=\\&quot;youtube\\&quot; '
    + 'data-plyr-embed-id=\\&quot;https://www.youtube.com/embed/https://www.youtube.com/embed/pFxm6fszrpw\\&quot;'
    + '><iframe src=\\&quot;https://www.youtube.com/embed/https://www.youtube.com/embed/pFxm6fszrpw\\&quot;>'
    + '</iframe></div>&quot;}"></figure></div>';

  const demoTenant = {
    data: [{
      title: 'Head of DEI - UK',
      url: 'https://exampleco.pinpointhq.com/postings/abc',
      description: demoDescription,
      location: { name: 'Remote' },
    }],
  };
  if (parsePinpointResponse(demoTenant, 'ExampleCo').length === 0) {
    pass('parsePinpointResponse drops a posting carrying the shared demo-video fingerprint (#4190)');
  } else {
    fail('parsePinpointResponse should drop the seeded demo posting');
  }

  // Negative control: a real posting that happens to embed some OTHER
  // YouTube video (a real company demo reel, say) must survive — only the
  // exact known demo video id is a signal, not "embeds any video".
  const realTenantWithVideo = {
    data: [{
      title: 'Senior Backend Engineer',
      url: 'https://acme.pinpointhq.com/postings/xyz',
      description: '<div>Join our team! <iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe></div>',
      location: { name: 'Remote' },
    }],
  };
  if (parsePinpointResponse(realTenantWithVideo, 'Acme').length === 1) {
    pass('parsePinpointResponse keeps a real posting that embeds an unrelated YouTube video');
  } else {
    fail('parsePinpointResponse must not flag every video embed as demo content — only the known fingerprint');
  }

  // A tenant with no description field at all is unaffected (no crash, no
  // false-positive drop).
  const noDescription = { data: [{ title: 'Role With No Description', url: 'https://acme.pinpointhq.com/postings/1' }] };
  if (parsePinpointResponse(noDescription, 'Acme').length === 1) {
    pass('parsePinpointResponse keeps a posting with no description field at all');
  } else {
    fail('parsePinpointResponse should not drop a posting merely for lacking a description');
  }

  // listingIdentity (#6908): the tenant label of the board's host and the
  // posting's id from the payload, which Pinpoint writes as a string of digits.
  {
    const { pinpointListingIdentity } = pinpointModule;
    const identityRows = await pinpoint.fetch(
      { name: 'Acme', careers_url: 'https://acme.pinpointhq.com' },
      { fetchJson: async () => ({ data: [
        { id: '583795', title: 'Engineer', url: 'https://acme.pinpointhq.com/postings/abc' },
        { id: 583796, title: 'Number Id', url: 'https://acme.pinpointhq.com/postings/def' },
        { title: 'No Id', url: 'https://acme.pinpointhq.com/postings/ghi' },
      ] }) },
    );
    const identity = identityRows[0]?.listingIdentity;
    if (identity && identity.ats_provider === 'pinpoint' && identity.board_slug === 'acme' && identity.posting_id === '583795') {
      pass('pinpoint.fetch() returns the pinpoint/<host label>/<posting id> listingIdentity');
    } else {
      fail(`pinpoint listingIdentity = ${JSON.stringify(identity)}`);
    }
    if (identityRows.length === 3 && !('listingIdentity' in identityRows[1]) && !('listingIdentity' in identityRows[2])) {
      pass('a pinpoint posting whose id is a number, or that has none, leaves listingIdentity off and keeps the row');
    } else {
      fail(`rows without identity = ${JSON.stringify(identityRows.slice(1))}`);
    }

    if (pinpointListingIdentity('acme', '583795')?.posting_id === '583795'
        && pinpointListingIdentity('acme', 583795) === undefined
        && pinpointListingIdentity('acme', '0') === undefined
        && pinpointListingIdentity('acme', '0583795') === undefined
        && pinpointListingIdentity('acme', ' 583795') === undefined
        && pinpointListingIdentity('acme', '58a') === undefined
        && pinpointListingIdentity('acme', '') === undefined
        && pinpointListingIdentity('acme', null) === undefined
        && pinpointListingIdentity('', '583795') === undefined
        && pinpointListingIdentity(' acme', '583795') === undefined
        && pinpointListingIdentity('ac\nme', '583795') === undefined
        && pinpointListingIdentity(null, '583795') === undefined) {
      pass('pinpointListingIdentity takes only a string of digits with no leading zero and a clean slug');
    } else {
      fail('pinpointListingIdentity accepted an id or a slug it must refuse');
    }

    const noSlug = parsePinpointResponse({ data: [{ id: '583795', title: 'Engineer', url: 'https://acme.pinpointhq.com/postings/abc' }] }, 'Acme');
    if (noSlug.length === 1 && !('listingIdentity' in noSlug[0])) pass('parsePinpointResponse without a board slug gives no listingIdentity');
    else fail(`no-slug rows = ${JSON.stringify(noSlug)}`);
  }

  // workplace_type is the board's own work model; without it a remote role only
  // read as remote when its office label happened to say so (#9860).
  {
    const board = {
      data: [
        { id: 1, title: 'Big Data Engineer III', url: 'https://acme.pinpointhq.com/postings/1',
          workplace_type: 'remote', workplace_type_text: 'Fully remote',
          location: { name: 'Boston, MA', city: 'Boston', province: 'MA' } },
        { id: 2, title: 'Insurance Sales Agent', url: 'https://acme.pinpointhq.com/postings/2',
          workplace_type: 'hybrid',
          location: { name: 'MA Franklin Branch', city: 'Franklin', province: 'MA' } },
        { id: 3, title: 'Office Manager', url: 'https://acme.pinpointhq.com/postings/3',
          workplace_type: 'onsite',
          location: { name: 'Boston, MA', city: 'Boston', province: 'MA' } },
        { id: 4, title: 'Mystery Role', url: 'https://acme.pinpointhq.com/postings/4',
          location: { name: 'Boston, MA', city: 'Boston', province: 'MA' } },
      ],
    };
    const rows = parsePinpointResponse(board, 'Acme', { boardSlug: 'acme' });
    const byTitle = Object.fromEntries(rows.map((r) => [r.title, r]));
    if (byTitle['Big Data Engineer III']?.workplaceType === 'remote'
      && byTitle['Insurance Sales Agent']?.workplaceType === 'hybrid'
      && byTitle['Office Manager']?.workplaceType === 'onsite') {
      pass('parsePinpointResponse carries the posting work model as workplaceType');
    } else {
      fail(`workplaceType = ${JSON.stringify(rows.map((r) => [r.title, r.workplaceType]))}`);
    }
    if (byTitle['Mystery Role'] && !('workplaceType' in byTitle['Mystery Role'])) {
      pass('parsePinpointResponse leaves workplaceType off when the board names no work model');
    } else {
      fail(`workplaceType without a raw value = ${JSON.stringify(byTitle['Mystery Role'])}`);
    }
    if (byTitle['Big Data Engineer III']?.location === 'Boston, MA') {
      pass('parsePinpointResponse keeps the display location as the board wrote it');
    } else {
      fail(`remote location = ${JSON.stringify(byTitle['Big Data Engineer III']?.location)}`);
    }
  }

  // Pay comes as numbers with their own period, currency and visibility. The rows
  // go through the real salary filter, because a wrong amount hides a posting there.
  {
    const { buildSalaryFilter } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
    const floor = buildSalaryFilter({ min: 120000, currency: 'USD' });
    const yearly = {
      compensation_minimum: 55000, compensation_maximum: 70000, compensation_currency: 'USD',
      compensation_frequency: 'year', compensation_visible: true,
    };
    const salaryFor = (pay) => {
      const [row] = parsePinpointResponse({ data: [
        { title: 'Analyst', url: 'https://acme.pinpointhq.com/postings/1', ...yearly, ...pay },
      ] }, 'Acme');
      return row && 'salary' in row ? row.salary : 'none';
    };
    const check = (label, pay, expected, passes) => {
      const salary = salaryFor(pay);
      const kept = floor(salary === 'none' ? undefined : salary);
      if (JSON.stringify(salary) === JSON.stringify(expected) && kept === passes) pass(`pinpoint salary: ${label}`);
      else fail(`pinpoint salary: ${label}: got ${JSON.stringify(salary)}, kept ${kept}`);
    };

    check('a yearly range below the floor is dropped', {}, { min: 55000, max: 70000, currency: 'USD' }, false);
    check('a yearly range that reaches the floor is kept', { compensation_maximum: 130000 }, { min: 55000, max: 130000, currency: 'USD' }, true);
    check('one amount fills both bounds', { compensation_maximum: null }, { min: 55000, max: 55000, currency: 'USD' }, false);
    check('a range from 0 keeps its 0', { compensation_minimum: 0 }, { min: 0, max: 70000, currency: 'USD' }, false);
    check('a 0 maximum is not an amount', { compensation_maximum: 0 }, { min: 55000, max: 55000, currency: 'USD' }, false);
    check('a 0 with no maximum states no pay', { compensation_minimum: 0, compensation_maximum: null }, 'none', true);

    const ceiling = buildSalaryFilter({ max: 50000, currency: 'USD' });
    if (ceiling(salaryFor({ compensation_minimum: 0 }))) pass('pinpoint salary: a range from 0 passes a ceiling below its maximum');
    else fail('pinpoint salary: a range from 0 was dropped by a ceiling below its maximum');
    check('swapped bounds are put in order', { compensation_minimum: 70000, compensation_maximum: 55000 }, { min: 55000, max: 70000, currency: 'USD' }, false);
    check('the currency is upper-cased', { compensation_currency: ' usd ' }, { min: 55000, max: 70000, currency: 'USD' }, false);
    check('an unusable currency is left off', { compensation_currency: '$' }, { min: 55000, max: 70000 }, false);

    // Seen live: a visible "£0 / year" for a posting that states no pay.
    check('0 to 0 states no pay', { compensation_minimum: 0, compensation_maximum: 0 }, 'none', true);
    for (const period of ['hour', 'week', 'two_weeks', 'month', null, undefined]) {
      check(`pay per ${period} is left out, not converted`, { compensation_frequency: period }, 'none', true);
    }
    check('hidden pay is left out', { compensation_visible: false }, 'none', true);
    check('missing amounts state no pay', { compensation_minimum: null, compensation_maximum: null }, 'none', true);
    check('amounts that are not positive numbers state no pay', { compensation_minimum: '55000', compensation_maximum: -1 }, 'none', true);
  }

} catch (e) {
  fail(`pinpoint provider tests crashed: ${e.message}`);
}

