// tests/scan-ats-full-workable-source.test.mjs — the Workable source: no
// company directory, one board per employer built from Workable's XML feed.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pass, fail, ROOT } from './helpers.mjs';

console.log('\nscan-ats-full — Workable feed source');

const { SOURCES, loadSourceList, providerForSource, parseArgs, boardGateDecision } = await import(pathToFileURL(join(ROOT, 'scan-ats-full.mjs')).href);
const { WORKABLE_FEED_URL } = await import(pathToFileURL(join(ROOT, 'providers/workable.mjs')).href);

const check = (ok, label, detail) => (ok ? pass(label) : fail(detail ? `${label} — ${detail}` : label));
const src = SOURCES.workable;

check(src && src.dataset === WORKABLE_FEED_URL && typeof src.loadDataset === 'function' && src.restartOnResume === true && src.singleHost === true,
  'SOURCES.workable reads the feed itself, restarts on resume and shares one host');
check(src?.provider?.id === 'workable-feed' && providerForSource('workable-full') === src.provider, 'its provider is resolvable from the source name recorded in scan history');
check(parseArgs(['node', 'scan-ats-full.mjs', '--ats', 'workable']).ats.join() === 'workable', '--ats workable is accepted');

{
  const jobs = [{ title: 'QA Engineer', url: 'https://apply.workable.com/j/QA1' }];
  const entry = src.toEntry({ company: 'Acme GmbH', website: 'https://acme.example', jobs });
  check(entry?.name === 'Acme GmbH' && entry.website === 'https://acme.example' && entry.jobs === jobs && !('careers_url' in entry), 'toEntry() makes a board named after the employer, its postings attached');
  check(src.toEntry({ company: '', jobs }) === null && src.toEntry(null) === null, 'toEntry() rejects a row with no employer');
  const fetched = await src.provider.fetch(entry, {});
  check(fetched === jobs, "the source's fetch hands the attached postings back without a request");
  check((await src.provider.fetch({ name: 'x' }, {})).length === 0, 'a board with no postings attached fetches as empty');
}

{
  const cacheDir = mkdtempSync(join(tmpdir(), 'career-ops-workable-domain-'));
  const originalFetch = globalThis.fetch;
  const row = (title, code, company, date) => `<job><title>${title}</title><url>https://apply.workable.com/j/${code}</url><company>${company}</company><date>${date}</date></job>`;
  const fresh = 'Mon, 09 Nov 2026 10:00:00 UTC';
  const xml = `<source>${[
    row('Blockchain Engineer', 'D1', 'Title Miss', fresh),
    row('Office Manager', 'O1', 'Title Miss', fresh),
    row('Blockchain Engineer', 'D2', 'Stale Match', 'Mon, 02 Nov 2026 10:00:00 UTC'),
    row('Office Manager', 'O2', 'Stale Match', fresh),
    row('Office Manager', 'O3', 'Off Domain', fresh),
  ].join('')}</source>`;
  globalThis.fetch = async () => new Response(xml, { status: 200 });
  try {
    const domainFilter = (title) => /blockchain/i.test(title);
    const { list, status } = await loadSourceList('workable', src, {
      cutoff: Date.parse('2026-11-06T00:00:00Z'), includeUndated: false, cacheDir, domainFilter,
      titleFilter: (title, company) => company !== 'Title Miss' || title === 'Office Manager',
    });
    check(status === 'ok' && list.length === 3, 'real Workable source loads the synthetic feed offline');
    for (const company of ['Title Miss', 'Stale Match', 'Off Domain']) {
      const entry = src.toEntry(list.find((item) => item.company === company));
      const jobs = await src.provider.fetch(entry, {});
      check(jobs.length === 1 && jobs[0].title === 'Office Manager'
        && boardGateDecision(jobs, domainFilter) === (company === 'Off Domain' ? 'gate' : 'process'),
      `${company}: loadDataset, toEntry and fetch preserve the unfiltered board verdict`);
    }
  } finally {
    globalThis.fetch = originalFetch;
    rmSync(cacheDir, { recursive: true, force: true });
  }
}

{
  const seen = [];
  const fake = { ...src, loadDataset: async (opts) => { seen.push(opts); return [{ company: 'Acme GmbH', jobs: [] }]; } };
  const titleFilter = () => true;
  const res = await loadSourceList('workable', fake, { cutoff: 123, includeUndated: false, titleFilter }, {
    loadCompanyListFn: async () => { throw new Error('a feed source must not download a directory'); },
  });
  check(res.status === 'ok' && res.list.length === 1 && seen[0].cutoff === 123 && seen[0].titleFilter === titleFilter,
    "loadSourceList() builds a feed source's list from the sweep's window and title filter");

  const staleRes = await loadSourceList('workable', { ...src, loadDataset: async () => ({ list: [{ company: 'Acme GmbH', jobs: [] }], status: 'stale' }) }, {});
  check(staleRes.status === 'stale' && staleRes.list.length === 1, "a loader's own 'stale' status (an expired feed copy) reaches the report");

  const realError = console.error;
  const warnings = [];
  console.error = (m) => warnings.push(String(m));
  let failed;
  try {
    failed = await loadSourceList('workable', { ...src, loadDataset: async () => { throw new Error('HTTP 503'); } }, {});
  } finally {
    console.error = realError;
  }
  check(failed.status === 'empty' && failed.list.length === 0 && warnings.some((w) => w.includes('workable') && w.includes('HTTP 503')),
    'a feed that cannot be read is an empty source, with a warning naming it');

  const directory = await loadSourceList('join', SOURCES.join, {}, { loadCompanyListFn: async (name, url, parse) => ({ list: [name, url, parse === SOURCES.join.parseDataset], status: 'ok' }) });
  check(directory.list[0] === 'join' && directory.list[1] === SOURCES.join.dataset && directory.list[2] === true, 'every other source still downloads its directory through loadCompanyList');
}
