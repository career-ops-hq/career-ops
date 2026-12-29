// tests/providers/dvinci.test.mjs — d.vinci jobPublication/list.json provider.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — dvinci');

try {
  const dvinciModule = await import(pathToFileURL(join(ROOT, 'providers/dvinci.mjs')).href);
  const dvinci = dvinciModule.default;
  const { parseDvinciResponse, parseDvinciSalary } = dvinciModule;
  const { isOfferSeen, markOfferSeen } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);

  if (dvinci.id === 'dvinci') pass('dvinci.id is "dvinci"');
  else fail(`dvinci.id is ${JSON.stringify(dvinci.id)}`);

  // detect: a <tenant>.dvinci-hr.com URL with any path resolves the tenant feed.
  const hit = dvinci.detect({ name: 'Acme', careers_url: 'https://acme.dvinci-hr.com/de/jobs' });
  if (hit?.url === 'https://acme.dvinci-hr.com/jobPublication/list.json') pass('dvinci.detect() resolves <tenant>.dvinci-hr.com → feed');
  else fail(`dvinci.detect() returned ${JSON.stringify(hit)}`);

  // detect: the input path and port are discarded, only the host is kept.
  const portHit = dvinci.detect({ name: 'Acme', api: 'https://acme.dvinci-hr.com:8443/x?y=1' });
  if (portHit?.url === 'https://acme.dvinci-hr.com/jobPublication/list.json') pass('dvinci.detect() rebuilds the origin from the hostname only');
  else fail(`dvinci.detect() port/path → ${JSON.stringify(portHit)}`);

  // detect: a branded host is claimed only with an explicit provider: dvinci.
  const branded = { name: 'ExampleCo', careers_url: 'https://jobs.exampleco.example/de/jobs' };
  if (dvinci.detect(branded) === null) pass('dvinci.detect() does not claim a branded host on its own');
  else fail('dvinci.detect() must not claim a branded host without provider: dvinci');
  const brandedHit = dvinci.detect({ ...branded, provider: 'dvinci' });
  if (brandedHit?.url === 'https://jobs.exampleco.example/jobPublication/list.json') pass('dvinci.detect() reads a branded host when provider: dvinci is set');
  else fail(`dvinci.detect() branded → ${JSON.stringify(brandedHit)}`);

  // detect: junk never throws and never matches.
  const junk = [
    { name: 'X', careers_url: 'http://acme.dvinci-hr.com/' },
    { name: 'X', careers_url: 'https://evil.example/acme.dvinci-hr.com/' },
    { name: 'X', careers_url: 'https://acme.dvinci-hr.com.evil.example/' },
    { name: 'X', careers_url: 'https://user:pw@acme.dvinci-hr.com/' },
    { name: 'X', careers_url: 'not a url' },
    { name: 'X', careers_url: null },
    { name: 'X', careers_url: 7 },
    { name: 'X' },
    null,
  ];
  if (junk.every((e) => dvinci.detect(e) === null)) pass('dvinci.detect() returns null for http, spoofed, credentialed, malformed and missing URLs');
  else fail(`dvinci.detect() matched junk: ${JSON.stringify(junk.filter((e) => dvinci.detect(e) !== null))}`);

  // A row in the feed's real shape (fields trimmed to what the provider reads).
  const row = (over = {}) => ({
    id: 52052,
    language: 'de',
    position: 'Platform Engineer (m/w/d)',
    jobPublicationURL: 'https://acme.dvinci-hr.com/de/jobs/52052/platform-engineer-mwd',
    startDate: null,
    introduction: '<p>Wir bauen R&amp;D Plattformen.</p>',
    tasks: '<li>Kubernetes betreiben</li>',
    profile: null,
    weOffer: null,
    jobOpening: {
      id: 42144,
      reference: '2026-0089',
      department: 'IT',
      location: 'Schiltach, Offenburg',
      locations: [
        { name: 'Schiltach', country: { name: 'Germany', isoA2: 'DE' } },
        { name: 'Offenburg', country: { name: 'Germany', isoA2: 'DE' } },
      ],
      salaryRange: '88,000.00 to 102,000.00 EUR gross per year',
      workingTimes: [{ id: 1, internalName: 'FULL_TIME', name: 'Full-time' }],
      createdDate: '2025-01-01T00:00:00.000Z',
    },
    ...over,
  });

  const calls = [];
  const ctx = (body) => ({
    fetchJson: async (url, opts) => { calls.push({ url, opts }); return body; },
  });
  const entry = { name: 'Acme', careers_url: 'https://acme.dvinci-hr.com/' };

  const jobs = await dvinci.fetch(entry, ctx([
    row(),
    row({ id: 52053, position: '  ', jobPublicationURL: 'https://acme.dvinci-hr.com/de/jobs/52053/x' }),
    row({ id: 52054, jobPublicationURL: 'http://acme.dvinci-hr.com/de/jobs/52054/x' }),
    row({ id: 52055, jobPublicationURL: undefined }),
    null,
  ]));

  if (calls.length === 1 && calls[0].url === 'https://acme.dvinci-hr.com/jobPublication/list.json' && calls[0].opts?.redirect === 'error'
      && calls[0].opts?.maxBytes === dvinciModule.DVINCI_MAX_BYTES && calls[0].opts?.timeoutMs === dvinciModule.DVINCI_TIMEOUT_MS) {
    pass('dvinci.fetch() requests the tenant feed once with redirect: "error" and its own size and time limits');
  } else {
    fail(`dvinci.fetch() calls = ${JSON.stringify(calls)}`);
  }

  // The one request is the whole board: a transient 503 is retried, a 404 is not.
  {
    const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });
    let attempts = 0;
    const flaky = {
      sleep: async () => {},
      fetchJson: async () => { attempts += 1; if (attempts === 1) throw httpError(503); return [row()]; },
    };
    const retried = await dvinci.fetch(entry, flaky);
    let gone = 0;
    let goneErr = null;
    try {
      await dvinci.fetch(entry, { sleep: async () => {}, fetchJson: async () => { gone += 1; throw httpError(404); } });
    } catch (e) { goneErr = e; }
    if (attempts === 2 && retried.length === 1 && goneErr?.status === 404 && gone === 1) pass('dvinci.fetch() retries a transient 503 and fails a 404 at once');
    else fail(`dvinci retry: attempts=${attempts} rows=${retried.length} 404 calls=${gone} err=${goneErr?.status}`);
  }

  if (jobs.length === 1) pass('dvinci.fetch() drops rows without a title or an https URL');
  else fail(`dvinci.fetch() returned ${jobs.length} rows (expected 1)`);

  const [j] = jobs;
  const expected = {
    title: 'Platform Engineer (m/w/d)',
    url: 'https://acme.dvinci-hr.com/de/jobs/52052/platform-engineer-mwd',
    company: 'Acme',
    location: 'Schiltach, Offenburg, Germany',
    locations: ['Schiltach', 'Offenburg'],
    language: 'de',
    requisitionId: '2026-0089',
    employmentType: 'full_time',
    department: 'IT',
  };
  const mismatched = Object.entries(expected).filter(([k, v]) => JSON.stringify(j?.[k]) !== JSON.stringify(v));
  if (mismatched.length === 0) pass('dvinci.fetch() normalizes title, url, places, language, requisition, type and department');
  else fail(`dvinci row mismatches: ${JSON.stringify(mismatched.map(([k]) => [k, j?.[k]]))}`);

  if (j?.salary?.min === 88000 && j?.salary?.max === 102000 && j?.salary?.currency === 'EUR') pass('dvinci.fetch() reads the annual salaryRange');
  else fail(`dvinci salary = ${JSON.stringify(j?.salary)}`);

  if (typeof j?.description === 'string' && j.description.includes('R&D Plattformen') && j.description.includes('Kubernetes betreiben') && !j.description.includes('<')) {
    pass('dvinci.fetch() fills description from the list payload as decoded plain text');
  } else {
    fail(`dvinci description = ${JSON.stringify(j?.description)}`);
  }

  if (j && !('postedAt' in j)) pass('dvinci.fetch() leaves postedAt off without a publication startDate (createdDate is ignored)');
  else fail(`dvinci postedAt = ${JSON.stringify(j?.postedAt)}`);

  const [dated] = parseDvinciResponse([row({ startDate: '2026-11-30T08:00:00.000Z' })], 'Acme', 'acme.dvinci-hr.com');
  const [badDate] = parseDvinciResponse([row({ startDate: 'soon' })], 'Acme', 'acme.dvinci-hr.com');
  if (dated?.postedAt === Date.parse('2026-11-30T08:00:00.000Z') && badDate && !('postedAt' in badDate)) pass('dvinci postedAt comes from startDate and is NaN-safe');
  else fail(`dvinci postedAt dated=${dated?.postedAt} bad=${badDate?.postedAt}`);

  // German-locale salary text, a monthly figure, and no figure.
  const de = parseDvinciSalary('50.000,00 bis 65.000,00 EUR brutto pro Jahr');
  if (de?.min === 50000 && de?.max === 65000 && de?.currency === 'EUR'
      && parseDvinciSalary('4.000,00 bis 5.000,00 EUR brutto pro Monat') === undefined
      && parseDvinciSalary('nach Vereinbarung') === undefined
      && parseDvinciSalary(null) === undefined) {
    pass('parseDvinciSalary reads German annual ranges and ignores monthly or missing figures');
  } else {
    fail(`parseDvinciSalary de = ${JSON.stringify(de)}`);
  }

  // The feed localizes country.name; the English name comes from isoA2.
  const [localized] = parseDvinciResponse([row({ jobOpening: { ...row().jobOpening,
    locations: [{ name: 'Schiltach', country: { name: 'Deutschland', isoA2: 'DE' } }] } })], 'Acme', 'acme.dvinci-hr.com');
  const [mixed] = parseDvinciResponse([row({ jobOpening: { ...row().jobOpening,
    locations: [{ name: 'Basel', country: { name: 'Schweiz', isoA2: 'CH' } }, { name: 'Lörrach', country: { name: 'Deutschland', isoA2: 'DE' } }] } })], 'Acme', 'acme.dvinci-hr.com');
  if (localized?.location === 'Schiltach, Germany' && localized?.country === 'DE'
      && mixed?.location === 'Basel, Lörrach, Switzerland, Germany' && !('country' in mixed)
      && (() => {
        const [odd] = parseDvinciResponse([row({ jobOpening: { locations: [{ name: 'Wien', country: { name: 'Österreich', isoA2: 'Austria' } }] } })], 'Acme', 'acme.dvinci-hr.com');
        return odd?.location === 'Wien, Österreich' && !('country' in odd);
      })()) {
    pass('dvinci names the country in English from isoA2 and sets country only for a single code');
  } else {
    fail(`dvinci localized=${JSON.stringify([localized?.location, localized?.country])} mixed=${JSON.stringify([mixed?.location, mixed?.country])}`);
  }

  // Full or part time: two working times name no single employment type.
  const [both] = parseDvinciResponse([row({ jobOpening: { ...row().jobOpening,
    workingTimes: [{ internalName: 'FULL_TIME' }, { internalName: 'PART_TIME' }] } })], 'Acme', 'acme.dvinci-hr.com');
  if (both && !('employmentType' in both)) pass('dvinci sets no employmentType when a posting lists full and part time');
  else fail(`dvinci both working times → ${JSON.stringify(both?.employmentType)}`);

  // Location falls back to jobOpening.location when locations[] is absent.
  const [flat] = parseDvinciResponse([row({ jobOpening: { location: 'Hamburg' } })], 'Acme', 'acme.dvinci-hr.com');
  if (flat?.location === 'Hamburg' && !('locations' in flat) && !('salary' in flat) && !('employmentType' in flat)) {
    pass('dvinci falls back to jobOpening.location and omits absent optional fields');
  } else {
    fail(`dvinci flat row = ${JSON.stringify(flat)}`);
  }

  // listingIdentity: the publication id, and the same posting at a second URL is already seen.
  if (j?.listingIdentity?.ats_provider === 'dvinci' && j.listingIdentity.board_slug === 'acme.dvinci-hr.com'
      && j.listingIdentity.posting_id === '52052' && Object.keys(j.listingIdentity).length === 3) {
    pass('dvinci.fetch() returns the dvinci/<host>/<publication id> listingIdentity');
  } else {
    fail(`dvinci identity = ${JSON.stringify(j?.listingIdentity)}`);
  }
  const seen = new Set();
  markOfferSeen(j, seen);
  if (isOfferSeen({ ...j, url: 'https://acme.dvinci-hr.com/en/jobs/52052/platform-engineer' }, seen)) pass('the same d.vinci publication under another URL is already seen');
  else fail('dvinci listingIdentity did not join the same publication at a second URL');
  const noId = parseDvinciResponse([row({ id: '52052' }), row({ id: 0 }), row({ id: 1.5 })], 'Acme', 'acme.dvinci-hr.com');
  if (noId.length === 3 && noId.every((r) => !('listingIdentity' in r))) pass('dvinci leaves listingIdentity off for a non-integer or non-positive id');
  else fail(`dvinci noId rows = ${JSON.stringify(noId.map((r) => r.listingIdentity))}`);

  // Empty vs broken.
  const empty = await dvinci.fetch(entry, ctx([]));
  if (Array.isArray(empty) && empty.length === 0) pass('dvinci.fetch() returns [] for an empty feed');
  else fail(`dvinci empty → ${JSON.stringify(empty)}`);
  let brokenOk = true;
  for (const [body, got] of [[{}, '[]'], [{ jobs: [] }, '[jobs]'], ['oops', '[string]'], [null, '[null]']]) {
    let err = null;
    try { parseDvinciResponse(body, 'X', 'x.dvinci-hr.com'); } catch (e) { err = e; }
    const msg = String(err?.message || '');
    if (!msg.startsWith('dvinci: unexpected response for X') || !msg.includes(`got: ${got}`)) {
      brokenOk = false;
      fail(`parseDvinciResponse body=${JSON.stringify(body)} should throw naming ${got}; got ${JSON.stringify(msg)}`);
      break;
    }
  }
  if (brokenOk) pass('parseDvinciResponse throws, naming what it got, for a body that is not a publication array');

  // A tenant without posting pages sends jobPublicationURL null; the form URL
  // minus /apply stands in, and a form URL of another shape is not guessed at.
  const noPage = parseDvinciResponse([
    row({ id: 52056, jobPublicationURL: null, applicationFormURL: 'https://acme.dvinci-hr.com/de/jobs/52056/apply' }),
    row({ id: 52057, jobPublicationURL: null, applicationFormURL: 'https://acme.dvinci-hr.com/de/form/52057' }),
    row({ id: 52058, jobPublicationURL: null, applicationFormURL: 'http://acme.dvinci-hr.com/de/jobs/52058/apply' }),
  ], 'Acme', 'acme.dvinci-hr.com');
  if (noPage.length === 1 && noPage[0].url === 'https://acme.dvinci-hr.com/de/jobs/52056') {
    pass('parseDvinciResponse falls back to the https form URL minus /apply when jobPublicationURL is null');
  } else {
    fail(`dvinci no-page fallback → ${JSON.stringify(noPage.map((j) => j.url))}`);
  }

  // An unclaimed entry throws before any request.
  let entered = 0;
  let guardErr = null;
  try {
    await dvinci.fetch({ name: 'Spoof', careers_url: 'https://evil.example/' }, { fetchJson: async () => { entered += 1; return []; } });
  } catch (e) { guardErr = e; }
  if (guardErr && entered === 0) pass('dvinci.fetch() refuses a non-d.vinci host without provider: dvinci before any request');
  else fail(`dvinci guard: err=${guardErr?.message} fetches=${entered}`);
} catch (e) {
  fail(`dvinci provider tests crashed: ${e.message}`);
}
