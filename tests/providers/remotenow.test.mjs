// tests/providers/remotenow.test.mjs — unit tests for providers/remotenow.mjs (no network).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — remotenow');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/remotenow.mjs')).href);
  const remotenow = mod.default;
  const { normalizeRemotenowJob } = mod;

  if (remotenow.id === 'remotenow') pass('remotenow.id is "remotenow"');
  else fail(`remotenow.id is ${JSON.stringify(remotenow.id)}`);

  // detect() contract
  const d1 = remotenow.detect({ provider: 'remotenow' });
  if (d1?.url === 'https://www.remotenow.tech/jobs') pass('detect() resolves explicit provider: "remotenow"');
  else fail(`detect explicit failed: ${JSON.stringify(d1)}`);

  const d2 = remotenow.detect({ careers_url: 'https://www.remotenow.tech/jobs' });
  if (d2?.url === 'https://www.remotenow.tech/jobs') pass('detect() claims remotenow.tech URL');
  else fail(`detect URL failed: ${JSON.stringify(d2)}`);

  const d3 = remotenow.detect({ careers_url: 'https://example.com/jobs' });
  if (d3 === null) pass('detect() rejects non-remotenow URLs');
  else fail(`detect should return null for other hosts, got: ${JSON.stringify(d3)}`);

  // normalizeRemotenowJob() filtering & mapping
  const nowIso = new Date().toISOString();
  const validItem = {
    id: 3706,
    status: 'ACTIVE',
    isDemo: false,
    title: 'Senior Frontend Engineer',
    companyName: 'Doist',
    location: 'Remote - Worldwide',
    publishedAt: nowIso,
    employmentType: 'Full-Time',
    eligibility: 'Worldwide',
    timezoneNote: 'Async UTC-8 to UTC+9',
    descriptionOriginal: '<p>Build <b>modern</b> web apps.</p>',
  };
  const job = normalizeRemotenowJob(validItem);
  if (
    job &&
    job.title === 'Senior Frontend Engineer' &&
    job.company === 'Doist' &&
    job.url === 'https://www.remotenow.tech/jobs/3706' &&
    job.workplaceType === 'remote' &&
    job.employmentType === 'full_time' &&
    job.eligibilityText === 'Worldwide | Async UTC-8 to UTC+9' &&
    job.description === 'Build modern web apps.'
  ) {
    pass('normalizeRemotenowJob() maps valid item to canonical Job fields');
  } else {
    fail(`normalizeRemotenowJob() mismatch: ${JSON.stringify(job)}`);
  }

  if (normalizeRemotenowJob({ id: 1, isDemo: true, title: 'Demo', companyName: 'X' }) === null) {
    pass('normalizeRemotenowJob() drops demo listings');
  } else {
    fail('normalizeRemotenowJob() did not drop demo item');
  }

  if (normalizeRemotenowJob({ id: 2, status: 'CLOSED', title: 'Old', companyName: 'X' }) === null) {
    pass('normalizeRemotenowJob() drops non-ACTIVE listings');
  } else {
    fail('normalizeRemotenowJob() did not drop non-ACTIVE item');
  }

  // fetch() with mock ctx + SSRF redirect guard check + gated stop
  const calls = [];
  const fetched = await remotenow.fetch(
    { provider: 'remotenow', remotenow: { free_only: true } },
    {
      maxPages: 5,
      sleep: async () => {},
      fetchJson: async (url, opts) => {
        calls.push({ url, opts });
        if (url.includes('page=1')) {
          return { data: { gated: false, items: [validItem] } };
        }
        return { data: { gated: true, items: [] } };
      },
    },
  );

  if (calls.length === 2 && calls.every((c) => c.opts?.redirect === 'error')) {
    pass('fetch() passes redirect:"error" to fetchJson (SSRF guard) and stops on gated/empty page');
  } else {
    fail(`fetch() call trace unexpected: ${JSON.stringify(calls)}`);
  }

  if (calls[0]?.url.includes('free=true')) {
    pass('fetch() passes free=true when entry.remotenow.free_only is set');
  } else {
    fail(`fetch() did not forward free_only: ${calls[0]?.url}`);
  }

  if (fetched.length === 1 && fetched[0].url === 'https://www.remotenow.tech/jobs/3706') {
    pass('fetch() returns deduplicated normalized jobs');
  } else {
    fail(`fetch() returned unexpected jobs: ${JSON.stringify(fetched)}`);
  }

  // Rejects untrusted URLs (SSRF check)
  let rejected = false;
  try {
    await remotenow.fetch({ careers_url: 'https://evil.example.com/jobs' }, { fetchJson: async () => ({}) });
  } catch {
    rejected = true;
  }
  if (rejected) pass('fetch() rejects untrusted hostnames');
  else fail('fetch() did not reject untrusted hostname');
} catch (err) {
  fail(`remotenow test threw: ${err.stack || err.message}`);
}
