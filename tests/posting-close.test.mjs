import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDateForUrl, closeDatesByUrl, closesAtIso } from '../lib/posting-close.mjs';
import { SCAN_HISTORY_COLUMNS } from '../lib/scan-history-columns.mjs';
import { normalizeUrl, postingUrlRelation } from '../url-key.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

test('a calendar day stays that day', () => {
  assert.equal(closesAtIso('2026-11-11'), '2026-11-11');
  assert.equal(closesAtIso('  2026-11-11  '), '2026-11-11');
  assert.equal(closesAtIso('2024-02-29'), '2024-02-29');
});

test('an impossible calendar day is absent', () => {
  assert.equal(closesAtIso('2026-02-31'), '');
  assert.equal(closesAtIso('2026-02-29'), '');
  assert.equal(closesAtIso('2026-13-01'), '');
  assert.equal(closesAtIso('2026-00-10'), '');
  assert.equal(closesAtIso('2026-11-00'), '');
});

test('a datetime without a zone keeps its date prefix', () => {
  assert.equal(closesAtIso('2026-11-11T23:59:59'), '2026-11-11');
  assert.equal(closesAtIso('2026-11-11T00:30:00'), '2026-11-11');
  assert.equal(closesAtIso('2026-11-11T23:59'), '2026-11-11');
});

test('a naive close instant stays on its date in a zone that would shift it', () => {
  const script = `
    import { closesAtIso } from './lib/posting-close.mjs';
    const late = closesAtIso('2026-11-11T23:59:59');
    const early = closesAtIso('2026-11-11T00:30:00');
    process.stdout.write(late + ' ' + early);
  `;
  for (const tz of ['Pacific/Kiritimati', 'Pacific/Honolulu', 'UTC']) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      env: { ...process.env, TZ: tz },
      encoding: 'utf8',
    });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, '2026-11-11 2026-11-11');
  }
});

test('Z and a numeric offset use the UTC calendar day', () => {
  assert.equal(closesAtIso('2026-11-11T23:59:59Z'), '2026-11-11');
  assert.equal(closesAtIso('2026-11-11T23:59:59.000Z'), '2026-11-11');
  assert.equal(closesAtIso('2026-11-11T23:59:59.9995Z'), '2026-11-11');
  assert.equal(closesAtIso('2026-11-11T23:59:59+00:00'), '2026-11-11');
  assert.equal(closesAtIso('2026-11-12T00:30:00+02:00'), '2026-11-11');
  assert.equal(closesAtIso('2026-11-12T00:30+02:00'), '2026-11-11');
  assert.equal(closesAtIso('2026-11-11T23:00:00-05:00'), '2026-11-12');
  assert.equal(closesAtIso('2026-01-01T00:30:00+02:00'), '2025-12-31');
  assert.equal(closesAtIso('2026-12-31T22:00:00-05:00'), '2027-01-01');
});

test('an offset written without a colon is the same offset', () => {
  // PHP's DATE_ISO8601 and Java's default formatter write "+0000".
  assert.equal(closesAtIso('2026-11-11T23:59:59+0000'), '2026-11-11');
  assert.equal(closesAtIso('2026-11-11T23:59:59.000+0000'), '2026-11-11');
  assert.equal(closesAtIso('2026-11-12T00:30:00+0200'), '2026-11-11');
  assert.equal(closesAtIso('2026-11-11T23:00:00-0500'), '2026-11-12');
  assert.equal(closesAtIso('2026-11-11T23:59:59+1500'), '');
  assert.equal(closesAtIso('2026-11-11T23:59:59+0060'), '');
  assert.equal(closesAtIso('2026-11-11T23:59:59+000'), '');
  assert.equal(closesAtIso('2026-11-11T23:59:59+00:0'), '');
});

test('a datetime that is not a real instant is absent', () => {
  assert.equal(closesAtIso('2026-02-31T00:00:00Z'), '');
  assert.equal(closesAtIso('2026-11-11T24:00:00Z'), '');
  assert.equal(closesAtIso('2026-11-11T23:60:00Z'), '');
  assert.equal(closesAtIso('2026-11-11T23:59:60Z'), '');
  assert.equal(closesAtIso('2026-11-11T23:59:59+15:00'), '');
  assert.equal(closesAtIso('2026-11-11 23:59:59'), '');
  assert.equal(closesAtIso('2026-11-11T23:59:59z'), '');
});

test('empty, whitespace, and non-strings are absent', () => {
  for (const value of ['', '   ', null, undefined, 20261111, true, false, [], new Date('2026-11-11T00:00:00Z')]) {
    assert.equal(closesAtIso(value), '');
  }
});

test('the first present valid field wins, in field order', () => {
  assert.equal(closesAtIso({ validThrough: '2026-12-01' }), '2026-12-01');
  assert.equal(closesAtIso({ applicationDeadline: '2026-03-04' }), '2026-03-04');
  assert.equal(closesAtIso({ application_deadline: '2026-11-11T23:59:59' }), '2026-11-11');
  assert.equal(closesAtIso({ endDate: '2026-07-04' }), '2026-07-04');
  assert.equal(closesAtIso({ end_date: '2026-08-05' }), '2026-08-05');
  assert.equal(closesAtIso({ closeDate: '2026-09-06' }), '2026-09-06');
  assert.equal(closesAtIso({ close_date: '2026-10-07' }), '2026-10-07');
  assert.equal(closesAtIso({
    validThrough: '2026-01-15',
    close_date: '2026-02-15',
  }), '2026-01-15');
  assert.equal(closesAtIso({
    validThrough: 'nope',
    applicationDeadline: '2026-03-01',
    application_deadline: '2026-04-01',
  }), '2026-03-01');
  assert.equal(closesAtIso({
    validThrough: '',
    applicationDeadline: '2026-05-02',
  }), '2026-05-02');
  assert.equal(closesAtIso({
    validThrough: 1,
    applicationDeadline: '2026-06-03',
  }), '2026-06-03');
  assert.equal(closesAtIso({
    validThrough: '2026-02-31',
    endDate: '2026-07-04',
  }), '2026-07-04');
  assert.equal(closesAtIso({
    validThrough: 'not-a-day',
    applicationDeadline: '',
  }), '');
});

test('a field that is not a close-date name is ignored', () => {
  assert.equal(closesAtIso({ closesAt: '2026-01-01', endDate: '2026-02-02' }), '2026-02-02');
  const inherited = Object.create({ validThrough: '2026-01-01' });
  inherited.applicationDeadline = '2026-08-08';
  assert.equal(closesAtIso(inherited), '2026-08-08');
});

// Append-only: closes_at was added as column 16, right after listing_key, and
// a later column (employment_type) goes after it without moving it.
test('closes_at stays scan-history column 16, after listing_key', () => {
  assert.equal(SCAN_HISTORY_COLUMNS.indexOf('closes_at'), 15);
  assert.equal(SCAN_HISTORY_COLUMNS[14], 'listing_key');
});

function historyRow(cells) {
  const byName = Object.fromEntries(SCAN_HISTORY_COLUMNS.map((name) => [name, '']));
  Object.assign(byName, cells);
  return SCAN_HISTORY_COLUMNS.map((name) => byName[name]).join('\t');
}

test('scan history indexes a close day by the posting URL key', () => {
  const header = SCAN_HISTORY_COLUMNS.join('\t');
  const text = [
    header,
    historyRow({
      url: 'https://jobs.example/acme-exact',
      company: 'Acme',
      closes_at: '2026-10-03',
    }),
    historyRow({
      url: 'https://jobs.example/acme-exact',
      company: 'Acme',
      closes_at: '',
    }),
    historyRow({
      url: 'https://jobs.example/northwind?utm_source=board',
      company: 'Northwind Traders',
      closes_at: '2026-09-15',
    }),
    historyRow({
      url: 'https://jobs.example/one?gh_jid=111',
      company: 'Acme',
      closes_at: '2026-03-03',
    }),
    historyRow({
      url: 'https://jobs.example/one?gh_jid=222',
      company: 'Acme',
      closes_at: '2026-04-04',
    }),
    historyRow({
      url: 'https://jobs.example/blank',
      company: 'Acme',
      closes_at: 'not-a-day',
    }),
    historyRow({
      url: '',
      company: 'Acme',
      closes_at: '2026-01-01',
    }),
  ].join('\n');
  const index = closeDatesByUrl(text);
  assert.equal(index.get('https://jobs.example/acme-exact'), '2026-10-03');
  assert.equal(index.get('https://jobs.example/northwind'), '2026-09-15');
  assert.equal(index.has('https://jobs.example/northwind?utm_source=board'), false);
  assert.equal(index.has('https://jobs.example/blank'), false);
  assert.equal(closeDateForUrl(index, 'https://jobs.example/acme-exact'), '2026-10-03');
  assert.equal(closeDateForUrl(index, 'https://jobs.example/acme-exact?utm_source=email'), '2026-10-03');
  assert.equal(closeDateForUrl(index, 'https://jobs.example/acme-exact?src=email'), '');
  assert.equal(closeDateForUrl(index, 'https://jobs.example/northwind'), '2026-09-15');
  assert.equal(closeDateForUrl(index, 'https://jobs.example/one?gh_jid=111'), '2026-03-03');
  assert.equal(closeDateForUrl(index, 'https://jobs.example/one?gh_jid=222'), '2026-04-04');
  assert.equal(closeDateForUrl(index, 'https://jobs.example/one'), '');
  assert.equal(closeDateForUrl(index, 'https://jobs.example/other'), '');
  assert.equal(closeDateForUrl(index, ''), '');
});

test('a later scan replaces the day for the same posting, including a tracking variant', () => {
  const text = [
    historyRow({ url: 'https://jobs.example/acme?utm_source=board', closes_at: '2026-01-01' }),
    historyRow({ url: 'https://jobs.example/acme', closes_at: '2026-04-04' }),
  ].join('\n');
  const index = closeDatesByUrl(text);
  assert.equal(closeDateForUrl(index, 'https://jobs.example/acme?utm_source=board'), '2026-04-04');
  assert.equal(closeDateForUrl(index, 'https://jobs.example/acme'), '2026-04-04');
});

test('a row too short for a close day has none, and one that ends in it keeps it on a CRLF line', () => {
  const upTo = (n, fields) => historyRow(fields).split('\t').slice(0, n).join('\t');
  const last = SCAN_HISTORY_COLUMNS.indexOf('closes_at') + 1;
  const text = [
    upTo(7, { url: 'https://jobs.example/old', status: 'added' }),
    upTo(last, { url: 'https://jobs.example/acme', status: 'added', closes_at: '2026-10-03' }),
    '',
  ].join('\r\n');
  assert.deepEqual([...closeDatesByUrl(text)], [['https://jobs.example/acme', '2026-10-03']]);
});

test('a later scan-history day replaces an earlier one for the same URL', () => {
  const text = [
    historyRow({ url: 'https://jobs.example/acme', closes_at: '2026-01-01' }),
    historyRow({ url: 'https://jobs.example/acme', closes_at: '2026-04-04' }),
  ].join('\n');
  assert.equal(closeDatesByUrl(text).get('https://jobs.example/acme'), '2026-04-04');
});

test('an added close day stays when a later observational skip names another day', () => {
  const url = 'https://jobs.example/acme';
  const text = [
    historyRow({ url, status: 'added', closes_at: '2026-10-03' }),
    historyRow({ url, status: 'skipped_title', closes_at: '2026-12-01' }),
    historyRow({ url, status: 'skipped_location', closes_at: '2026-12-15' }),
    historyRow({ url, status: 'skipped_age', closes_at: '2027-01-02' }),
  ].join('\n');
  assert.equal(closeDatesByUrl(text).get(url), '2026-10-03');
});

test('a later added row still replaces the close day', () => {
  const url = 'https://jobs.example/acme';
  const text = [
    historyRow({ url, status: 'skipped_title', closes_at: '2026-12-01' }),
    historyRow({ url, status: 'added', closes_at: '2026-10-03' }),
    historyRow({ url, status: 'added', closes_at: '2026-11-11' }),
    historyRow({ url, status: 'skipped_experience', closes_at: '2027-01-02' }),
  ].join('\n');
  assert.equal(closeDatesByUrl(text).get(url), '2026-11-11');
});

test('a board URL takes the close day recorded on another shape of the same posting', () => {
  const embed = 'https://boards.greenhouse.io/embed/job_app?for=acme&token=8028783';
  const board = 'https://boards.greenhouse.io/acme/jobs/8028783';
  const apply = 'https://jobs.lever.co/acme/11111111-2222-3333-4444-555555555555/apply';
  const posting = 'https://jobs.lever.co/acme/11111111-2222-3333-4444-555555555555';
  const greenhouse = [
    historyRow({ url: embed, closes_at: '2026-12-01' }),
  ].join('\n');
  assert.equal(closeDateForUrl(closeDatesByUrl(greenhouse), board), '2026-12-01');
  const lever = [
    historyRow({ url: apply, closes_at: '2026-08-08' }),
  ].join('\n');
  assert.equal(closeDateForUrl(closeDatesByUrl(lever), posting), '2026-08-08');
  const both = [
    historyRow({ url: embed, closes_at: '2026-12-01' }),
    historyRow({ url: board, closes_at: '2026-12-15' }),
  ].join('\n');
  const index = closeDatesByUrl(both);
  assert.equal(closeDateForUrl(index, board), '2026-12-15');
  assert.equal(closeDateForUrl(index, embed), '2026-12-01');
});

test('a greenhouse src query does not take the close day of the bare posting', () => {
  const board = 'https://boards.greenhouse.io/acme/jobs/8028783';
  const text = historyRow({ url: board, closes_at: '2026-12-01' });
  const index = closeDatesByUrl(text);
  assert.equal(closeDateForUrl(index, `${board}?src=email`), '');
  assert.equal(closeDateForUrl(index, `${board}?src=`), '');
  assert.equal(closeDateForUrl(index, 'https://jobs.example/one?gh_jid=8028783'), '2026-12-01');
  const encoded = closeDatesByUrl(historyRow({ url: `${board}?src=a%26b`, closes_at: '2026-12-01' }));
  assert.equal(closeDateForUrl(encoded, `${board}?src=a&src=b`), '');
  assert.equal(closeDateForUrl(encoded, `${board}?src=a%26b`), '2026-12-01');
});

test('a channel param on a Workday posting takes the close day of the bare posting', () => {
  const posting = 'https://acme.wd5.myworkdayjobs.com/External/job/Remote/Analyst_R1';
  const index = closeDatesByUrl(historyRow({ url: posting, closes_at: '2026-12-01' }));
  assert.equal(closeDateForUrl(index, `${posting}?source=LinkedIn`), '2026-12-01');
  assert.equal(closeDateForUrl(index, `${posting}?src=Indeed`), '2026-12-01');
  assert.equal(closeDateForUrl(index, posting.replace('R1', 'R2') + '?src=Indeed'), '');
});

test('two known language versions do not share a close day', () => {
  const text = [
    historyRow({ url: 'https://jobs.example/role?lang=de', closes_at: '2026-07-07' }),
  ].join('\n');
  assert.equal(closeDateForUrl(closeDatesByUrl(text), 'https://jobs.example/role?lang=en'), '');
});

test('a non-observational later row can still replace an added close day', () => {
  const url = 'https://jobs.example/acme';
  const text = [
    historyRow({ url, status: 'added', closes_at: '2026-10-03' }),
    historyRow({ url, status: 'skipped_expired', closes_at: '2026-10-04' }),
  ].join('\n');
  assert.equal(closeDatesByUrl(text).get(url), '2026-10-04');
});

test('every link the URL relation calls the same posting finds the close day', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  const shapes = [
    ['https://boards.greenhouse.io/acme/jobs/4001', 'https://job-boards.greenhouse.io/acme/jobs/4001',
      'https://boards.greenhouse.io/embed/job_app?for=acme&token=4001', 'https://careers.acme.example/open?gh_jid=4001'],
    [`https://jobs.lever.co/acme/${id}`, `https://jobs.lever.co/acme/${id}/apply`, `https://jobs.lever.co/acme/${id}?lever-source[]=LinkedIn`],
    [`https://jobs.ashbyhq.com/acme/${id}`, `https://jobs.ashbyhq.com/acme/${id}/application`],
    ['https://acme.wd5.myworkdayjobs.com/External/job/Remote/Analyst_R1', 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/Analyst_R1/apply'],
    ['https://jobs.smartrecruiters.com/Acme/744000001-analyst', 'https://api.smartrecruiters.com/v1/companies/acme/postings/744000001'],
    ['https://acme.jobs.personio.de/job/12', 'https://acme.jobs.personio.com/job/12'],
    ['https://acme.peopleforce.io/careers/v/12-analyst', 'https://acme.peopleforce.io/careers/v/12/a/new'],
    ['https://careers-acme.icims.com/jobs/12/analyst/job', 'https://careers-acme.icims.com/jobs/12/analyst/job?in_iframe=1'],
    ['https://apply.workable.com/acme/j/ABC123', 'https://apply.workable.com/j/ABC123/apply'],
    ['https://www.linkedin.com/jobs/view/4000000001', 'https://www.linkedin.com/jobs/view/analyst-at-acme-4000000001'],
    ['https://jobs.careers.microsoft.com/global/en/job/12', 'https://apply.careers.microsoft.com/careers?pid=12'],
    ['https://jobs.example/a/12', 'https://jobs.example/A/12', 'http://jobs.example./a/12/#top'],
    ['https://spa.example/#/job/12', 'https://spa.example/#/jobs/12', 'https://spa.example/#/job/12?lang=de'],
  ];
  const languages = ['', 'lang=de', 'language=de-AT', 'locale=zh-Hant', 'lang=zh-CN', 'lang=zh'];
  const withLanguage = (url, param) => {
    const [page, hash] = url.split('#');
    return `${page}${param && `${page.includes('?') ? '&' : '?'}${param}`}${hash === undefined ? '' : `#${hash}`}`;
  };
  let byRelation = 0;
  for (const shape of shapes) {
    const urls = shape.flatMap((url) => languages.map((param) => withLanguage(url, param)));
    for (const dated of urls) {
      const index = closeDatesByUrl(historyRow({ url: dated, closes_at: '2026-12-01' }));
      for (const url of urls) {
        const exact = normalizeUrl(dated) === normalizeUrl(url);
        const same = postingUrlRelation(dated, url) === 'same';
        if (same && !exact) byRelation += 1;
        assert.equal(closeDateForUrl(index, url), exact || same ? '2026-12-01' : '', `${dated} -> ${url}`);
      }
    }
  }
  assert.ok(byRelation > 100, `${byRelation} pairs matched by the relation only`);
});

test('a lookup does not read every dated row again', () => {
  const RealURL = globalThis.URL;
  const parsesForOneLookup = (rows) => {
    const index = closeDatesByUrl(Array.from({ length: rows }, (_, i) => (
      historyRow({ url: `https://jobs.example/role/${i}`, closes_at: '2026-12-01' })
    )).join('\n'));
    let parses = 0;
    globalThis.URL = class extends RealURL {
      constructor(...args) { super(...args); parses += 1; }
    };
    try {
      assert.equal(closeDateForUrl(index, 'https://jobs.example/not-dated'), '');
    } finally {
      globalThis.URL = RealURL;
    }
    return parses;
  };
  const few = parsesForOneLookup(2);
  assert.ok(few > 0);
  assert.equal(parsesForOneLookup(200), few);
});

test('a close day belongs to the job named after the #, not to every job on that site', () => {
  const index = closeDatesByUrl(historyRow({ url: 'https://careers.acme.example/#/position/101', closes_at: '2026-12-01' }));
  assert.equal(closeDateForUrl(index, 'https://careers.acme.example/?utm_source=x#/position/101/'), '2026-12-01');
  assert.equal(closeDateForUrl(index, 'https://careers.acme.example/#/position/202'), '');
});
