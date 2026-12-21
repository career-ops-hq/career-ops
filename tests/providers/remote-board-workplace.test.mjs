// Remote-only boards label a posting by where the candidate may live
// ("Worldwide", "Europe", "USA"), not with the word Remote. Like Jobicy, each
// marks its rows isRemote so workplace_policy reads them as remote roles, not
// as offices outside onsite_locations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import remotive from '../../providers/remotive.mjs';
import remoteok from '../../providers/remoteok.mjs';
import workingnomads from '../../providers/workingnomads.mjs';
import { parseWwrFeed } from '../../providers/weworkremotely.mjs';
import { buildLocationFilter } from '../../scan.mjs';

const workplace_policy = { onsite_locations: ['Madrid'], remote_countries: ['Spain'], remote_regions: ['Europe', 'Worldwide', 'Anywhere'] };
const filter = buildLocationFilter({ workplace_policy });
const admitted = (job) => filter(job.location, job.url, job.title, job);

const FEEDS = {
  remotive: {
    provider: remotive,
    payload: (labels) => ({ jobs: labels.map((label, i) => ({ title: 'Engineer', url: `https://remotive.com/remote-jobs/${i}`, company_name: 'Fixture', candidate_required_location: label })) }),
  },
  remoteok: {
    provider: remoteok,
    payload: (labels) => [{ legal: 'metadata' }, ...labels.map((label, i) => ({ position: 'Engineer', url: `https://remoteok.com/remote-jobs/${i}`, company: 'Fixture', location: label }))],
  },
  workingnomads: {
    provider: workingnomads,
    payload: (labels) => labels.map((label, i) => ({ title: 'Engineer', url: `https://www.workingnomads.com/jobs/${i}`, company_name: 'Fixture', location: label })),
  },
};

const fetchJobs = ({ provider, payload }, labels) => provider.fetch({}, { fetchJson: async () => payload(labels) });

for (const [id, feed] of Object.entries(FEEDS)) {
  for (const label of ['Worldwide', 'Europe', 'Anywhere', 'Spain']) {
    test(`${id}: a "${label}" row passes a Spain workplace_policy as a remote role`, async () => {
      const [job] = await fetchJobs(feed, [label]);
      assert.equal(job.isRemote, true);
      assert.equal(job.location, label, 'the eligibility label is kept as written');
      assert.equal(admitted(job), true);
    });
  }
  test(`${id}: remote does not mean worldwide, a "USA" row stays out`, async () => {
    const [job] = await fetchJobs(feed, ['USA']);
    assert.equal(admitted(job), false);
  });
}

const wwrFeed = (regions) => `<rss><channel>${regions.map((region, i) => `<item><title>Fixture: Engineer ${i}</title><link>https://weworkremotely.com/remote-jobs/fixture-${i}</link><region>${region}</region></item>`).join('')}</channel></rss>`;

for (const region of ['Anywhere in the World', 'Europe Only']) {
  test(`weworkremotely: a "${region}" row passes a Spain workplace_policy as a remote role`, () => {
    const [job] = parseWwrFeed(wwrFeed([region]));
    assert.equal(job.isRemote, true);
    assert.equal(admitted(job), true);
  });
}

test('weworkremotely: a "USA Only" row stays out of a Spain workplace_policy', () => {
  const [job] = parseWwrFeed(wwrFeed(['USA Only']));
  assert.equal(admitted(job), false);
});
