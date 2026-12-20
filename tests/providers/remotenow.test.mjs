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

  const d2 = remotenow.detect({ api: 'https://www.remotenow.tech/api/jobs' });
  if (d2?.url === 'https://www.remotenow.tech/api/jobs') pass('detect() claims api-only https remotenow.tech URL');
  else fail(`detect api-only failed: ${JSON.stringify(d2)}`);

  const dHttp = remotenow.detect({ careers_url: 'http://www.remotenow.tech/jobs' });
  if (dHttp === null) pass('detect() ignores non-HTTPS remotenow.tech URLs');
  else fail(`detect should reject http:// URLs, got: ${JSON.stringify(dHttp)}`);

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
    workplaceType: 'remote',
    publishedAt: nowIso,
    employmentType: 'Full-Time',
    eligibility: 'Worldwide',
    timezoneNote: 'Async UTC-8 to UTC+9',
    descriptionOriginal: `<p>${'B'.repeat(4500)}</p>`,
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
    job.description?.length === 4500
  ) {
    pass('normalizeRemotenowJob() maps valid item without truncating long description');
  } else {
    fail(`normalizeRemotenowJob() mismatch: ${JSON.stringify(job)}`);
  }

  // Does not promote summary teaser into description
  const summaryOnly = normalizeRemotenowJob({ id: 8, title: 'Role', companyName: 'Acme', summary: 'Short summary' });
  if (summaryOnly && !('description' in summaryOnly)) {
    pass('normalizeRemotenowJob() omits description when only summary is present');
  } else {
    fail(`normalizeRemotenowJob() promoted summary to description: ${JSON.stringify(summaryOnly)}`);
  }

  // Preserves epoch 0 timestamp
  const epochZero = normalizeRemotenowJob({
    id: 7,
    title: 'Old Role',
    companyName: 'Acme',
    publishedAt: '1970-01-01T00:00:00Z',
  });
  if (epochZero?.postedAt === 0) pass('normalizeRemotenowJob() preserves valid epoch 0 timestamp');
  else fail(`normalizeRemotenowJob() dropped epoch 0: ${JSON.stringify(epochZero)}`);

  const noWorkplace = normalizeRemotenowJob({ id: 9, title: 'Role', companyName: 'Remote Co', location: 'Remote' });
  if (noWorkplace && !('workplaceType' in noWorkplace)) {
    pass('normalizeRemotenowJob() omits workplaceType when dedicated field is absent');
  } else {
    fail(`normalizeRemotenowJob() should omit workplaceType without dedicated field: ${JSON.stringify(noWorkplace)}`);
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

  if (normalizeRemotenowJob({ id: 3, freeApply: false, canApply: false, title: 'Paid', companyName: 'X' }) === null) {
    pass('normalizeRemotenowJob() drops paywalled (non-freeApply) listings');
  } else {
    fail('normalizeRemotenowJob() did not drop paywalled item');
  }

  // fetch() with mock ctx + SSRF redirect guard + gated truncation
  const calls = [];
  const fetched = await remotenow.fetch(
    { provider: 'remotenow' },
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

  if (
    calls.length === 2 &&
    calls.every((c) => c.opts?.redirect === 'error') &&
    calls[0]?.url.includes('free=true') &&
    fetched.length === 1 &&
    fetched[0]?.url === 'https://www.remotenow.tech/jobs/3706' &&
    fetched.truncated?.reason === 'gated'
  ) {
    pass('fetch() passes redirect:"error", always requests free=true, returns normalized URL, and marks gated walk truncated');
  } else {
    fail(`fetch() gated trace unexpected: calls=${JSON.stringify(calls)}, fetched=${JSON.stringify(fetched)}, truncated=${JSON.stringify(fetched.truncated)}`);
  }

  // Epoch 0 posting is filtered by max_age_days (not treated as undated)
  const epochFiltered = await remotenow.fetch(
    { provider: 'remotenow', max_age_days: 90 },
    {
      sleep: async () => {},
      fetchJson: async () => ({
        data: {
          gated: false,
          items: [{ id: 77, title: 'Ancient', companyName: 'Acme', publishedAt: '1970-01-01T00:00:00Z' }],
        },
      }),
    },
  );
  if (epochFiltered.length === 0) pass('fetch() filters epoch 0 posting against max_age_days');
  else fail(`fetch() let epoch 0 bypass max_age_days: ${JSON.stringify(epochFiltered)}`);

  // Page cap marks results as truncated
  const capped = await remotenow.fetch(
    { provider: 'remotenow', max_pages: 1 },
    {
      sleep: async () => {},
      fetchJson: async () => ({ data: { gated: false, items: [validItem] } }),
    },
  );
  if (capped.truncated?.reason === 'page-cap') {
    pass('fetch() marks returned jobs truncated when page cap stops pagination');
  } else {
    fail(`fetch() did not mark page-cap truncation: ${JSON.stringify(capped.truncated)}`);
  }

  // Throws on malformed response container instead of returning []
  let malformedThrew = false;
  try {
    await remotenow.fetch({ provider: 'remotenow' }, { sleep: async () => {}, fetchJson: async () => ({ data: { items: {} } }) });
  } catch (err) {
    malformedThrew = /missing data\.items array/i.test(err.message);
  }
  if (malformedThrew) pass('fetch() throws on malformed API response container');
  else fail('fetch() did not throw on malformed response container');

  // Rejects untrusted hostnames BEFORE making any request
  const evilCalls = [];
  let rejectedMsg = '';
  try {
    await remotenow.fetch(
      { api: 'https://evil.example.com/api/jobs' },
      {
        fetchJson: async (url) => {
          evilCalls.push(url);
          return {};
        },
      },
    );
  } catch (err) {
    rejectedMsg = err.message;
  }
  if (evilCalls.length === 0 && /untrusted hostname/i.test(rejectedMsg)) {
    pass('fetch() rejects untrusted hostnames with zero network calls');
  } else {
    fail(`untrusted hostname test failed: calls=${evilCalls.length}, msg=${rejectedMsg}`);
  }
} catch (err) {
  fail(`remotenow test threw: ${err.stack || err.message}`);
}
