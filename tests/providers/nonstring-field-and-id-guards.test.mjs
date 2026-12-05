// Regression guards ensuring API providers handle numeric IDs, non-string
// objects (e.g. { toString: null } / nested maps), and lone-surrogate IDs
// without throwing TypeError/URIError or leaking "[object Object]".
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProviders — non-string field & numeric/surrogate ID guards');

const load = (f) => import(pathToFileURL(join(ROOT, 'providers', f)).href);
const poisonObj = { toString: null, nested: 'x' };

try {
  // 1. glints: numeric id works; object title/company/location/surrogate id do not throw
  const { parseGlintsItem } = await load('glints.mjs');
  const glintsNum = parseGlintsItem(
    { id: 98765, title: '  Backend Eng  ', company: { name: poisonObj, brandName: 'BrandCo' }, city: { name: poisonObj } },
    'https://glints.com',
    'FallbackCo',
  );
  if (glintsNum?.url === 'https://glints.com/id/opportunities/jobs/98765' && glintsNum.company === 'BrandCo' && glintsNum.location === '') {
    pass('glints.parseGlintsItem handles integer id and non-string subfields without throwing');
  } else {
    fail(`glints numeric/non-string unexpected: ${JSON.stringify(glintsNum)}`);
  }
  const glintsBadId = parseGlintsItem({ id: 'bad\uD800id', title: 'Eng' }, 'https://glints.com', 'Co');
  if (glintsBadId === null && parseGlintsItem({ id: '1', title: poisonObj }, 'https://glints.com', 'Co') === null) {
    pass('glints.parseGlintsItem drops lone-surrogate id and non-string title cleanly');
  } else {
    fail('glints.parseGlintsItem should drop lone-surrogate id and object title');
  }

  // 2. jobstreet: numeric id & non-string title/company/location
  const { parseJobstreetItem } = await load('jobstreet.mjs');
  const jsNum = parseJobstreetItem(
    { id: 123456, title: '  ML Eng  ', workTypes: ['Full time', poisonObj], advertiser: { description: poisonObj }, locations: [{ label: poisonObj }] },
    'https://sg.jobstreet.com',
    'FallbackCo',
    { appendWorkType: true },
  );
  if (jsNum?.url === 'https://sg.jobstreet.com/job/123456' && jsNum.title === 'ML Eng [Full time]' && jsNum.company === 'FallbackCo' && jsNum.location === '') {
    pass('jobstreet.parseJobstreetItem handles integer id and non-string subfields');
  } else {
    fail(`jobstreet unexpected: ${JSON.stringify(jsNum)}`);
  }
  if (parseJobstreetItem({ id: 'bad\uD800', title: 'Eng' }, 'https://sg.jobstreet.com', 'Co') === null
    && parseJobstreetItem({ id: '1', title: poisonObj }, 'https://sg.jobstreet.com', 'Co') === null) {
    pass('jobstreet.parseJobstreetItem drops lone-surrogate id and object title cleanly');
  } else {
    fail('jobstreet should drop lone-surrogate id and object title');
  }

  // 3. amazon: non-string title / company_name do not crash .trim()
  const amazon = (await load('amazon.mjs')).default;
  const amazonJobs = await amazon.fetch({ name: 'Amazon' }, {
    fetchJson: async () => ({
      jobs: [
        { title: poisonObj, job_path: '/en/jobs/1/role', company_name: poisonObj },
        { title: 'Real SDE', job_path: '/en/jobs/2/sde', company_name: 'AWS' },
      ],
    }),
  });
  if (amazonJobs.length === 2 && amazonJobs[0].title === '' && amazonJobs[0].company === 'Amazon' && amazonJobs[1].company === 'AWS') {
    pass('amazon.fetch survives non-string title/company_name objects without throwing');
  } else {
    fail(`amazon.fetch unexpected: ${JSON.stringify(amazonJobs)}`);
  }

  // 4. adp-workforcenow: non-string address subfields do not crash extractLocation
  const { extractLocation } = await load('adp-workforcenow.mjs');
  const adpLoc = extractLocation({
    requisitionLocations: [{
      nameCode: { shortName: poisonObj },
      address: { cityName: 'Austin', countrySubdivisionLevel1: { codeValue: poisonObj }, country: { codeValue: 'US' } },
    }],
  });
  if (adpLoc === 'Austin, US') {
    pass('adp-workforcenow.extractLocation ignores non-string address fields without throwing');
  } else {
    fail(`adp-workforcenow.extractLocation unexpected: ${JSON.stringify(adpLoc)}`);
  }

  // 5. vdab: object company/location/id do not become "[object Object]" or throw
  const { normalizeJob: vdabNorm } = await load('vdab.mjs');
  const vdabOk = vdabNorm({
    id: { id: 42 },
    vacaturefunctie: { naam: 'Data Eng' },
    vacatureBedrijfsnaam: poisonObj,
    tewerkstellingsLocatieRegioOfAdres: poisonObj,
  });
  if (vdabOk && vdabOk.company === '' && vdabOk.location === '' && vdabNorm({ id: { id: poisonObj }, vacaturefunctie: { naam: 'X' } }) === null) {
    pass('vdab.normalizeJob rejects object ids and avoids [object Object] company/location coercion');
  } else {
    fail(`vdab.normalizeJob unexpected: ${JSON.stringify(vdabOk)}`);
  }

  // 6. jibeapply: non-string title/company/location/slug objects are dropped/sanitized safely
  const { parseJibeapplyResponse } = await load('jibeapply.mjs');
  const jibeJobs = parseJibeapplyResponse({
    jobs: [
      { data: { title: poisonObj, slug: 's1' } },
      { data: { title: 'SDE', slug: poisonObj } },
      { data: { title: 'ML Eng', req_id: 901, hiring_organization: poisonObj, full_location: poisonObj, city: 'NYC', country: 'US' } },
    ],
  }, { name: 'Acme', careers_url: 'https://careers.example.com' });
  if (jibeJobs.length === 1 && jibeJobs[0].url === 'https://careers.example.com/jobs/901' && jibeJobs[0].company === 'Acme' && jibeJobs[0].location === 'NYC, US') {
    pass('jibeapply.parseJibeapplyResponse drops object titles/slugs and sanitizes company/location');
  } else {
    fail(`jibeapply unexpected: ${JSON.stringify(jibeJobs)}`);
  }

  // 7. workday: non-string title or externalPath objects do not enter Job rows
  const { parseWorkdayResponse } = await load('workday.mjs');
  const wdJobs = parseWorkdayResponse({
    jobPostings: [
      { title: poisonObj, externalPath: '/job/NYC/Eng_R1' },
      { title: 'SRE', externalPath: poisonObj },
      { title: 'Principal Eng', externalPath: '/job/NYC/Eng_R2' },
    ],
  }, { name: 'Acme', careers_url: 'https://acme.wd5.myworkdayjobs.com/External' });
  if (wdJobs.length === 1 && wdJobs[0].title === 'Principal Eng') {
    pass('workday.parseWorkdayResponse drops postings with non-string title or externalPath');
  } else {
    fail(`workday unexpected: ${JSON.stringify(wdJobs)}`);
  }
} catch (err) {
  fail(`nonstring-field-and-id-guards crashed: ${err.message}`);
}
