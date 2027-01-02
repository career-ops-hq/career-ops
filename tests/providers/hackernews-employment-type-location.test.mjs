// Many "Who is hiring?" headers put the employment type where the convention
// has the location: "Company | Role | Full-time | Remote (US)" or
// "Company | San Francisco, CA | Full-time". The provider returned "Full-time"
// as the location, so location_filter never saw the place. The headers below
// follow shapes found in the September 2025 to December 2026 threads; the
// company names are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHnComment } from '../../providers/hackernews.mjs';
import { buildLocationFilter } from '../../scan.mjs';

const URL = 'https://news.ycombinator.com/item?id=1';
const locationOf = (header) => parseHnComment(header, URL).location;
const kept = (config, header) => buildLocationFilter(config)(locationOf(header), URL, header);

const check = (cases) => {
  for (const [header, location] of cases) assert.equal(locationOf(header), location, header);
};

test('a place after the employment type is the location', () => {
  check([
    ['Acme | Engineer | Full-time | Remote (US/Canada)', 'Remote (US/Canada)'],
    ['Acme | Engineer | FULL TIME | ONSITE Washington DC', 'ONSITE Washington DC'],
    ['Acme | Engineer | Full-time | $150k | Hybrid (London)', 'Hybrid (London)'],
    ['Acme | Engineer | Full-time | Berlin | https://acme.example.com/jobs/1', 'Berlin'],
  ]);
});

test('a place before the employment type is the location, whatever follows', () => {
  check([
    ['Acme | Remote (EU) | Full-time | Equity', 'Remote (EU)'],
    ['Acme | Hybrid (New York City) | Full-time | Multiple roles', 'Hybrid (New York City)'],
    ['Acme | On Site, Paris | Full-time | Equity', 'On Site, Paris'],
    ['Acme | NYC (2 days in office) | Full-time | Equity', 'NYC (2 days in office)'],
    ['Acme | Oslo, Norway | Full-time | Equity', 'Oslo, Norway'],
    ['Acme | Boise, ID | Full-time | Equity', 'Boise, ID'],
  ]);
});

test('a place and a work mode around the employment type are both kept', () => {
  check([
    ['Acme | London, UK | Full-time | ONSITE', 'London, UK · ONSITE'],
    ['Acme | Multiple roles | Full-time | Onsite | Los Angeles, CA', 'Onsite · Los Angeles, CA'],
    ['Acme | USA | Full-time | SF HYBRID and REMOTE', 'USA · SF HYBRID and REMOTE'],
    ['Acme | Engineer | Full-time | Remote | Germany', 'Remote · Germany'],
    ['Acme | Engineer | Full-time | Hybrid | California', 'Hybrid · California'],
  ]);
  assert.equal(kept({ allow: ['Remote'], block: ['Germany'] }, 'Acme | Engineer | Full-time | Remote | Germany'), false);
});

test('with no field that is clearly a place, the next one that is no role and no amount is used', () => {
  check([
    ['Acme | SF Bay Area | Full-time | $200k+', 'SF Bay Area'],
    ['Acme | 10115 Berlin | Full-time | 170k-200k', '10115 Berlin'],
    ['Acme | Berlin | Full-time | €90,000', 'Berlin'],
    ['Acme | Berlin | Full-time | https://acme.example.com/jobs/1', 'Berlin'],
    // After the type before before it.
    ['Acme | Multiple roles | Full-time | Berlin', 'Berlin'],
  ]);
  for (const role of [
    'Product Designer', 'UX/UI Designers', 'Tools Programmer', 'Technical Recruiter', 'Growth Marketer', 'Account Executive',
    'Creative Director', 'Head of Sales', 'Director of Engineering', 'Lead, Product & Design', 'Member of Technical Staff',
    'Senior SWE', 'SREs', 'CTO', 'Multiple roles',
  ]) {
    assert.equal(locationOf(`Acme | ${role} | Full-time | $150k`), '', role);
    assert.equal(locationOf(`Acme | Berlin | Full-time | ${role}`), 'Berlin', role);
  }
  // Any other word can be the place. SWE is also the code of Sweden.
  for (const field of [
    'Product Designer (Berlin)', 'Product Designer, Berlin', 'Product Designer - Berlin', 'Product Designer @ Berlin',
    'Product Designer in Berlin', 'Berlin Product Designer', 'Berlin / Product Designer', 'Berlin (lead office)',
    'Head of Design, Berlin', 'Stockholm, SWE',
  ]) assert.equal(locationOf(`Acme | ${field} | Full-time | $150k`), field, field);
});

test('a role is not read as a place', () => {
  check([
    ['Acme | Hybrid Cloud Engineer | Full-time | Berlin', 'Berlin'],
    ['Acme | Remote Sensing Engineers | Full-time | Berlin', 'Berlin'],
    // Each ends in the code of a country: Qatar, Saint Pierre, Croatia, Mali, Belgium.
    ['Acme | PMs, SWEs, QA | Full-time | Remote', 'Remote'],
    ['Acme | Product, PM | Full-time | Remote', 'Remote'],
    ['Acme | Recruiting, HR | Full-time | Remote', 'Remote'],
    ['Acme | Data, ML | Full-time | Remote', 'Remote'],
    ['Acme | Backend, FE, BE | Full-time | Remote', 'Remote'],
    ['Acme | QA | Full-time | Remote', 'Remote'],
    ['Acme | GTM | Full-time | Remote', 'Remote'],
  ]);
  for (const role of ['Engineer', 'Developer', 'Scientist', 'Architect', 'Analyst', 'Program Manager']) {
    const header = `Acme | Remote Sensing ${role} | Full-time | Berlin`;
    assert.equal(locationOf(header), 'Berlin', header);
  }
  assert.equal(kept({ allow: ['United States', 'Remote'] }, 'Acme | PMs, SWEs, QA | Full-time | Remote'), true);
  assert.equal(kept({ block: ['Hybrid'] }, 'Acme | Hybrid Cloud Engineer | Full-time | Berlin'), true);
});

test('a role that ends in the code of a country is not read as a place', () => {
  // Guatemala, Sweden, Qatar, Mali and Saint Pierre to location_filter.
  for (const header of [
    'Acme | Engineering, GTM | Full-time | Remote',
    'Acme | Product, SWE | Full-time | Remote',
    'Acme | Engineering, GTM (Remote) | Full-time | $150k',
    'Acme | PMs, SWEs, QA (Remote) | Full-time | $150k',
    'Acme | QA (Remote) | Full-time | $150k',
    'Acme | Design & QA (Remote) | Full-time | $150k',
    'Acme | Product / ML - Remote | Full-time | $150k',
    'Acme | Backend; ML (Remote) | Full-time | $150k',
    'Acme | Design and QA, Remote | Full-time | $150k',
    'Acme | SWE or PM (Remote) | Full-time | $150k',
  ]) {
    assert.equal(locationOf(header), 'Remote', header);
    assert.equal(kept({ allow: ['United States', 'Remote'] }, header), true, header);
  }
  check([
    ['Acme | Austin, USA | Full-time | ONSITE', 'Austin, USA · ONSITE'],
    ['Acme | Abu Dhabi, UAE | Full-time | ONSITE', 'Abu Dhabi, UAE · ONSITE'],
    ['Acme | Bristol, UK (Remote) | Full-time | Equity', 'Bristol, UK (Remote)'],
    ['Acme | Chicago, US (Remote) | Full-time | Equity', 'Chicago, US (Remote)'],
    ['Acme | Los Angeles, ca (Remote) | Full-time | Equity', 'Los Angeles, ca (Remote)'],
    ['Acme | SF, NYC (Remote) | Full-time | Equity', 'SF, NYC (Remote)'],
    ['Acme | Denver, Austin, and Remote | Full-time | Equity', 'Denver, Austin, and Remote'],
    ['Acme | Hybrid (Vancouver, BC, CAN) | Full-time | Equity', 'Hybrid (Vancouver, BC, CAN)'],
    ['Acme | Ghent, BE (Hybrid) | Full-time | Equity', 'Ghent, BE (Hybrid)'],
    ['Acme | Zurich, CH | Full-time | ONSITE', 'Zurich, CH · ONSITE'],
    ['Acme | Fully Remote AUS/NZ | Full-time | Equity', 'Fully Remote AUS/NZ'],
  ]);
});

test('a field that denies remote work is not the location', () => {
  assert.equal(locationOf('Acme | Berlin | Full-time | No remote'), 'Berlin');
  // With no other place the location stays as it was: an empty one would pass allow: ["Remote"].
  for (const field of ['No remote', 'Non-remote', 'ONSITE (in person, not remote)', 'Remote not possible', 'Remote is not possible', 'Berlin, no remote']) {
    const header = `Acme | Engineer | Full-time | ${field}`;
    assert.equal(locationOf(header), 'Full-time', header);
    assert.equal(kept({ allow: ['Remote'] }, header), false, header);
  }
  for (const field of ['Remote: No', 'Remote: no, Berlin', 'Remote? No']) {
    const header = `Acme | Engineer | Full-time | ${field}`;
    assert.equal(locationOf(header), 'Full-time', header);
    assert.equal(kept({ allow: ['Remote'], remote_title_fallback: false }, header), false, header);
  }
  // The same when another field ends in "remote" and names no state or country.
  for (const header of [
    'Acme | SRE (Remote) | Full-time | Berlin, no remote',
    'Acme | QA (Remote) | Full-time | No remote',
    'Acme | Onsite or Remote | Full-time | No remote',
    'Acme | Berlin, no remote | Full-time | Remote',
    'Acme (no remote) | Remote | Full-time',
  ]) {
    assert.equal(locationOf(header), 'Full-time', header);
    assert.equal(kept({ allow: ['Remote'] }, header), false, header);
  }
  check([
    ['Acme | SRE (Remote) | Full-time | No remote | Berlin', 'Berlin'],
    ['Acme | SRE (Remote) | Full-time | Remote not possible', 'Full-time'],
    ['Acme | Remote (US) | Full-time | No remote in EU', 'Remote (US)'],
    ['Acme | Zurich, CH (Remote) | Full-time | No remote', 'Zurich, CH (Remote)'],
    ['Acme | Onsite | Full-time | No remote', 'Onsite'],
    ['Acme | Visa: no | Full-time | Remote', 'Remote'],
    ['Acme | Engineer | Full-time | Remote-first', 'Remote-first'],
    ['Acme | Engineer | Full-time | Remote (no office)', 'Remote (no office)'],
    ['Acme | Engineer | Full-time | Remote: no office', 'Remote: no office'],
    ['Acme | Engineer | Full-time | Remote (NO)', 'Remote (NO)'],
    ['Acme | Engineer | Full-time | REMOTE (non-US)', 'REMOTE (non-US)'],
  ]);
});

test('remote stated only in the role or the company field still counts', () => {
  for (const header of [
    'Acme | Senior Engineer (Remote) | Full-time | $150k',
    'Acme | Senior Engineer (Remote) | Full-time | Python, ML',
    'Remote (US) Acme | Backend Engineer | Full-time',
  ]) {
    assert.equal(locationOf(header), 'Remote', header);
    assert.equal(kept({ allow: ['Remote'], strict: true }, header), true, header);
  }
});

test('a company with "remote" in its domain does not make the job remote', () => {
  check([
    ['Remote.com | Engineer | Full-time', ''],
    ['Remote.com | Engineer | Full-time | Berlin', 'Berlin'],
    ['Acme (remote-first.io) | Engineer | Full-time | Berlin', 'Berlin'],
    ['Remote.com | Engineer (Remote) | Full-time', 'Remote'],
    ['Remote.com (remote) | Engineer | Full-time', 'Remote'],
    ['Acme (remote-first) | Engineer | Full-time', 'Remote'],
    ['Acme. Remote. Equity | Engineer | Full-time', 'Remote'],
    // Only the company field is read this way.
    ['Acme | Berlin, Germany (remote.com) | Full-time | Hybrid', 'Berlin, Germany (remote.com) · Hybrid'],
  ]);
  assert.equal(kept({ allow: ['Remote'], remote_title_fallback: false }, 'Remote.com | Engineer | Full-time | Berlin'), false);
});

test('a header that names no place has no location', () => {
  check([
    ['Acme | Engineer | Full-time', ''],
    ['Acme | Backend Developer | Full-time | $150k-$180k', ''],
    ['Acme | Remote Sensing Engineer | Full-time | https://acme.example.com/jobs/1', ''],
    ['Acme https://remote.example.com | Engineer | Full-time | https://acme.example.com/jobs?remote=false', ''],
    ['Acme | | Full-time', ''],
    ['Acme | Full-time | Contract', ''],
  ]);
});

test('every spelling of a field that states only an employment type is recognized', () => {
  for (const type of [
    'Full-time', 'full time', 'Full - Time', 'Fulltime', 'Part-time', 'Contract', 'Full-time (Contractor)', 'B2B contract',
    'INTERNS', 'Full time + Internships', 'Full time, interns/co-ops', 'Full-time or Contract', 'Part-or-full-time',
    'Contract to full-time', 'Contract-to-hire', 'Contract preferred', 'Full-Time (W-2)', 'Contract (1099)',
    'Temporary', 'Temp', 'Temp-to-hire', 'Freelance', 'Freelancers', 'Full-time / Freelance', 'Fixed-term', 'Fixed-term contract',
    'Short-term contract', 'Seasonal', 'Full-time, permanent',
  ]) assert.equal(locationOf(`Acme | Engineer | ${type} | Remote`), 'Remote', type);
});

test('a third field that is anything else stays as written', () => {
  check([
    ['Acme | Engineer | Berlin, Germany | Full-time', 'Berlin, Germany'],
    ['Acme | Engineer | On-site (NYC) Full-time', 'On-site (NYC) Full-time'],
    ['Acme | Engineer | Full-Time Montreal | REMOTE (Canada)', 'Full-Time Montreal'],
    // Colorado, Oregon and Texas.
    ['Acme | Engineer | Full-time (CO) | $150k', 'Full-time (CO)'],
    ['Acme | Engineer | Full-time, OR | $150k', 'Full-time, OR'],
    ['Acme | Engineer | Full-time (TX) | $150k', 'Full-time (TX)'],
    ['Acme | Remote | | Onsite', ''],
  ]);
});

test('a very long field is read in linear time', () => {
  // Takes several seconds when the whole field is searched for a state or a country.
  const start = Date.now();
  assert.equal(locationOf(`Acme | Engineer | Full-time | Oslo${', vor ort'.repeat(10000)}`).slice(0, 13), 'Oslo, vor ort');
  assert.ok(Date.now() - start < 1000);
});

test('a very long company or role field is read in linear time', () => {
  for (const header of [
    `${'remote-'.repeat(20000)} | Engineer | Full-time | Berlin`,
    `${'Remote.'.repeat(20000)} | Engineer | Full-time | Berlin`,
    `Acme | ${'lead '.repeat(20000)}! | Full-time`,
    `Acme | ${'ux/ui '.repeat(20000)}! | Full-time`,
  ]) {
    let best = Infinity;
    for (let i = 0; i < 3 && best >= 1500; i++) {
      const start = performance.now();
      locationOf(header);
      best = Math.min(best, performance.now() - start);
    }
    assert.ok(best < 1500, `${header.slice(0, 20)} took ${Math.round(best)} ms`);
  }
});

test('very many fields are read in linear time', () => {
  // Takes several seconds when each field is looked up in the list of the others.
  const amounts = Array.from({ length: 50000 }, (_, i) => `$${i}`).join(' | ');
  // The best of three, as in linear-tag-strip.test.mjs: a loaded runner stalls one run at random.
  let best = Infinity;
  for (let i = 0; i < 3 && best >= 1500; i++) {
    const start = performance.now();
    assert.equal(locationOf(`Acme | Engineer | Full-time | ${amounts}`), '');
    best = Math.min(best, performance.now() - start);
  }
  assert.ok(best < 1500, `took ${Math.round(best)} ms`);
});

test('location_filter sees the place', () => {
  const header = 'Acme | San Francisco, CA (Hybrid) | Full-Time';
  assert.equal(kept({ allow: ['San Francisco'] }, header), true);
  assert.equal(kept({ block: ['Hybrid'] }, header), false);
});
