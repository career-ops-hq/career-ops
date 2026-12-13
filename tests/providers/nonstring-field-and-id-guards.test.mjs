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
  // The object-title row is skipped (title is required); the valid neighbour stays.
  if (amazonJobs.length === 1 && amazonJobs[0].title === 'Real SDE' && amazonJobs[0].company === 'AWS') {
    pass('amazon.fetch skips a non-string title row and keeps valid neighbours without throwing');
  } else {
    fail(`amazon.fetch unexpected: ${JSON.stringify(amazonJobs)}`);
  }

  // A full page of skipped rows must not end pagination; a later page still has a valid posting.
  const skippedPage = Array.from({ length: 100 }, (_, i) => (i % 2 ? null : { title: poisonObj, job_path: `/en/jobs/${i}/x` }));
  const fromOffsets = [];
  const amazonPaged = await amazon.fetch({ name: 'Amazon' }, {
    fetchJson: async (url) => {
      const off = Number(new URL(url).searchParams.get('offset') || 0);
      fromOffsets.push(off);
      return { jobs: off === 0 ? skippedPage : [{ title: 'Late SDE', job_path: '/en/jobs/99/late' }] };
    },
  });
  if (amazonPaged.length === 1 && amazonPaged[0].title === 'Late SDE' && fromOffsets.length === 2) {
    pass('amazon.fetch keeps paging past a full page of skipped rows');
  } else {
    fail(`amazon.fetch paging unexpected: offsets ${JSON.stringify(fromOffsets)} jobs ${JSON.stringify(amazonPaged)}`);
  }
  // A repeated page of usable rows still ends the walk.
  let loops = 0;
  const amazonLoop = await amazon.fetch({ name: 'Amazon' }, {
    fetchJson: async () => { loops++; return { jobs: Array.from({ length: 100 }, (_, i) => ({ title: `T${i}`, job_path: `/en/jobs/${i}/t` })) }; },
  });
  if (amazonLoop.length === 100 && loops === 2) {
    pass('amazon.fetch still stops when the API repeats a page of usable rows');
  } else {
    fail(`amazon.fetch loop guard unexpected: ${loops} calls, ${amazonLoop.length} jobs`);
  }

  // A mixed page (one valid duplicate, the rest skipped rows with different paths) is
  // not a repeated page: pagination continues to the later valid posting.
  const mixedOffsets = [];
  const amazonMixed = await amazon.fetch({ name: 'Amazon' }, {
    fetchJson: async (url) => {
      const off = Number(new URL(url).searchParams.get('offset') || 0);
      mixedOffsets.push(off);
      if (off === 0) return { jobs: [{ title: 'Dup', job_path: '/en/jobs/1/dup' }, ...Array.from({ length: 99 }, (_, i) => ({ title: null, job_path: `/en/jobs/${1000 + i}/x` }))] };
      if (off === 100) return { jobs: [{ title: 'Dup', job_path: '/en/jobs/1/dup' }, ...Array.from({ length: 99 }, (_, i) => ({ title: null, job_path: `/en/jobs/${2000 + i}/x` }))] };
      return { jobs: [{ title: 'Late SDE', job_path: '/en/jobs/99/late' }] };
    },
  });
  if (mixedOffsets.length === 3 && amazonMixed.map((j) => j.title).join() === 'Dup,Late SDE') {
    pass('amazon.fetch does not read a mixed page of one duplicate and skipped rows as a repeat');
  } else {
    fail(`amazon.fetch mixed page unexpected: offsets ${JSON.stringify(mixedOffsets)} jobs ${JSON.stringify(amazonMixed)}`);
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
  // A numeric job.id of 0 with no nested id is malformed; a nested id of 0 is not.
  if (vdabNorm({ id: 0, vacaturefunctie: { naam: 'Engineer' } }) !== null || vdabNorm({ id: { id: 0 }, vacaturefunctie: { naam: 'Engineer' } })?.id !== '0') {
    fail('vdab.normalizeJob should skip { id: 0 } without a nested id and accept { id: { id: 0 } }');
  }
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
