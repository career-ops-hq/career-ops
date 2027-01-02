// Per-posting facts for the Today "Awaiting your decision" cards: when the
// scan first saw the posting, the board's own posting date, and the last
// conclusive liveness verdict.
//
// Run:  node --test tests/posting-facts.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCAN_HISTORY_COLUMNS } from '../lib/scan-history-columns.mjs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAggregatorCompanies } from '../detect-reposts.mjs';
import { postingFactsIndex, postingFactsForUrl, mergeLivenessLog, parseLivenessLog } from '../lib/posting-facts.mjs';

const row = (fields) => SCAN_HISTORY_COLUMNS.map((c) => fields[c] ?? '').join('\t');
const HEADER = SCAN_HISTORY_COLUMNS.join('\t');

test('first_seen is the earliest row for the posting, posted_at the first non-empty one', () => {
  const text = [
    HEADER,
    row({ url: 'https://boards.example.com/jobs/1', first_seen: '2026-11-10', status: 'added', posted_at: '' }),
    row({ url: 'https://boards.example.com/jobs/1?utm_source=x', first_seen: '2026-11-05', status: 'added', posted_at: '2026-11-01' }),
    row({ url: 'https://boards.example.com/jobs/2', first_seen: '2026-11-12', status: 'added' }),
  ].join('\n');
  const index = postingFactsIndex(text, '');
  const one = postingFactsForUrl(index, 'https://boards.example.com/jobs/1');
  assert.equal(one.firstSeen, '2026-11-05');
  assert.equal(one.postedAt, '2026-11-01');
  const two = postingFactsForUrl(index, 'https://boards.example.com/jobs/2');
  assert.equal(two.firstSeen, '2026-11-12');
  assert.equal(two.postedAt, '', 'no posting date from the source stays empty, never guessed');
});

test('an unknown url or a malformed date yields no facts instead of a guess', () => {
  const text = [HEADER, row({ url: 'https://a.example.com/j/1', first_seen: 'garbage', posted_at: '2026-13-45' })].join('\n');
  const index = postingFactsIndex(text, '');
  const facts = postingFactsForUrl(index, 'https://a.example.com/j/1');
  assert.equal(facts.firstSeen, '');
  assert.equal(facts.postedAt, '');
  assert.equal(postingFactsForUrl(index, 'https://nowhere.example.com/x'), null);
  assert.equal(postingFactsForUrl(index, ''), null);
});

test('a headerless history keeps its first row', () => {
  const text = row({ url: 'https://a.example.com/j/9', first_seen: '2026-11-01', status: 'added' });
  assert.equal(postingFactsForUrl(postingFactsIndex(text, ''), 'https://a.example.com/j/9').firstSeen, '2026-11-01');
});

test('rows in every shape the file has give the same facts: CRLF, short, spaced cells, a repeated bad day', () => {
  const url = 'https://boards.example.com/jobs/20';
  const short = 'https://boards.example.com/jobs/21';
  const spaced = 'https://boards.example.com/jobs/22';
  const text = [
    HEADER,
    row({ url, first_seen: 'garbage', status: 'added', posted_at: '2026-13-45' }),
    row({ url, first_seen: ' 2026-11-10 ', status: 'added', posted_at: ' 2026-11-01 ' }),
    row({ url, first_seen: 'garbage', status: 'skipped_dup', posted_at: '2026-13-45' }),
    row({ url: spaced, first_seen: '2026-11-01', status: ' added ' }),
    row({ url: spaced, first_seen: '2026-11-10', status: ' added ' }),
    row({ url, first_seen: '2026-11-10', status: 'added', posted_at: '2026-11-08' }),
    // A row from before the posted_at column, then a blank and a tabs-only line.
    `${short}\t2026-10-02\tportal\tTitle\tAcme\tadded`,
    '',
    '\t\t',
  ].join('\r\n');
  const index = postingFactsIndex(text, '');
  assert.equal(index.size, 3);
  assert.deepEqual(postingFactsForUrl(index, url), { firstSeen: '2026-11-10', postedAt: '2026-11-01', repostedAt: '2026-11-08', check: null });
  assert.deepEqual(postingFactsForUrl(index, spaced), { firstSeen: '2026-11-01', postedAt: '', repostedAt: '2026-11-10', check: null });
  assert.deepEqual(postingFactsForUrl(index, short), { firstSeen: '2026-10-02', postedAt: '', repostedAt: '', check: null });
});

test('liveness log: latest conclusive verdict per posting wins', () => {
  let log = '';
  log = mergeLivenessLog(log, [{ url: 'https://a.example.com/j/1', result: 'active', code: 'ok' }], '2026-11-20');
  log = mergeLivenessLog(log, [{ url: 'https://a.example.com/j/1?utm_source=z', result: 'expired', code: 'expired_banner', reason: 'closed' }], '2026-11-22');
  const parsed = parseLivenessLog(log);
  assert.equal(parsed.size, 1);
  assert.deepEqual(parsed.get('https://a.example.com/j/1'), { result: 'expired', day: '2026-11-22', at: '2026-11-22' });
});

test('liveness log: uncertain and unreadable verdicts never overwrite a conclusive one', () => {
  let log = mergeLivenessLog('', [{ url: 'https://a.example.com/j/1', result: 'active', code: 'ok' }], '2026-11-20');
  log = mergeLivenessLog(log, [
    { url: 'https://a.example.com/j/1', result: 'uncertain', code: 'blocked' },
    { url: 'https://a.example.com/j/2', result: 'expired', code: 'insufficient_content' },
  ], '2026-11-22');
  const parsed = parseLivenessLog(log);
  assert.deepEqual(parsed.get('https://a.example.com/j/1'), { result: 'active', day: '2026-11-20', at: '2026-11-20' });
  // An unreadable "expired" is not closure evidence: it is kept as uncertain, never as closed.
  assert.deepEqual(parsed.get('https://a.example.com/j/2'), {
    result: 'uncertain', day: '2026-11-22', at: '2026-11-22', code: 'insufficient_content',
  });
});

test('liveness log: an uncertain verdict is kept with its code while the posting has no answer (#8824)', () => {
  const url = 'https://a.example.com/j/1';
  const log = mergeLivenessLog('', [{ url, result: 'uncertain', code: 'blocked' }], '2026-11-22');
  assert.match(log, /^url\tchecked_at\tresult\tcode\n/);
  assert.ok(log.includes(`${url}\t2026-11-22\tuncertain\tblocked\n`), log);
  assert.deepEqual(postingFactsForUrl(postingFactsIndex('', log), url).check, { result: 'uncertain', day: '2026-11-22', code: 'blocked' });
});

test('liveness log: a conclusive verdict replaces an uncertain one, and an uncertain one never comes back over it', () => {
  const url = 'https://a.example.com/j/1';
  let log = mergeLivenessLog('', [{ url, result: 'uncertain', code: 'blocked' }], '2026-11-22');
  log = mergeLivenessLog(log, [{ url, result: 'active', code: 'ok' }], '2026-11-23');
  assert.deepEqual(parseLivenessLog(log).get(url), { result: 'active', day: '2026-11-23', at: '2026-11-23' });
  assert.ok(!log.includes('uncertain'), 'the uncertain row is gone once there is an answer');
  log = mergeLivenessLog(log, [{ url, result: 'uncertain', code: 'timeout' }], '2026-11-24');
  assert.deepEqual(parseLivenessLog(log).get(url), { result: 'active', day: '2026-11-23', at: '2026-11-23' });
});

test('liveness log: a conclusive verdict observed before an uncertain one still wins when committed late', () => {
  const url = 'https://a.example.com/j/1';
  let log = mergeLivenessLog('', [{ url, result: 'uncertain', code: 'blocked', checkedAt: '2026-11-23T10:00:00' }], '2026-11-23');
  log = mergeLivenessLog(log, [{ url, result: 'expired', code: 'expired_banner', checkedAt: '2026-11-23T09:00:00' }], '2026-11-23');
  assert.equal(parseLivenessLog(log).get(url).result, 'expired');
  const raw = [
    'url\tchecked_at\tresult\tcode',
    `${url}\t2026-11-20\tactive`,
    `${url}\t2026-11-22\tuncertain\tblocked`,
  ].join('\n');
  assert.equal(parseLivenessLog(raw).get(url).result, 'active', 'raw text follows the same rule');
});

test('liveness log: a newer uncertain verdict replaces an older uncertain one', () => {
  const url = 'https://a.example.com/j/1';
  let log = mergeLivenessLog('', [{ url, result: 'uncertain', code: 'blocked' }], '2026-11-22');
  log = mergeLivenessLog(log, [{ url, result: 'uncertain', code: 'timeout' }], '2026-11-23');
  assert.deepEqual(parseLivenessLog(log).get(url), { result: 'uncertain', day: '2026-11-23', at: '2026-11-23', code: 'timeout' });
  log = mergeLivenessLog(log, [{ url, result: 'uncertain', code: 'blocked', checkedAt: '2026-11-22T08:00:00' }], '2026-11-23');
  assert.equal(parseLivenessLog(log).get(url).code, 'timeout', 'an older uncertain committed late does not replace it');
});

test('liveness log: a three-column file from an older version still reads and merges', () => {
  const old = 'url\tchecked_at\tresult\nhttps://a.example.com/j/1\t2026-11-20\tactive\n';
  assert.deepEqual(parseLivenessLog(old).get('https://a.example.com/j/1'), { result: 'active', day: '2026-11-20', at: '2026-11-20' });
  const merged = mergeLivenessLog(old, [], '2026-11-24');
  assert.equal(merged, 'url\tchecked_at\tresult\tcode\nhttps://a.example.com/j/1\t2026-11-20\tactive\n');
  const noCode = 'url\tchecked_at\tresult\nhttps://a.example.com/j/2\t2026-11-20\tuncertain\n';
  assert.deepEqual(parseLivenessLog(noCode).get('https://a.example.com/j/2'), { result: 'uncertain', day: '2026-11-20', at: '2026-11-20', code: '' });
});

test('liveness log: a code that is not a short token is dropped, not written into the TSV', () => {
  const url = 'https://a.example.com/j/1';
  const log = mergeLivenessLog('', [{ url, result: 'uncertain', code: 'bad\tcode\nrow' }], '2026-11-22');
  assert.ok(log.endsWith(`${url}\t2026-11-22\tuncertain\t\n`), log);
  assert.equal(parseLivenessLog(log).get(url).code, '');
});

test('liveness log: a newer row written after an older one still wins when parsing raw text', () => {
  const log = [
    'url\tchecked_at\tresult',
    'https://a.example.com/j/1\t2026-11-23T10:00:00\texpired',
    'https://a.example.com/j/1\t2026-11-23T09:00:00\tactive',
  ].join('\n');
  assert.deepEqual(parseLivenessLog(log).get('https://a.example.com/j/1'), {
    result: 'expired', day: '2026-11-23', at: '2026-11-23T10:00:00',
  });
});

test('liveness log: CRLF rows keep their verdict', () => {
  const raw = 'https://a.example.com/j/1?utm_source=crlf';
  const log = [
    'url\tchecked_at\tresult',
    `${raw}\t2026-11-23T10:00:00\texpired`,
  ].join('\r\n') + '\r\n';
  assert.deepEqual(parseLivenessLog(log).get('https://a.example.com/j/1'), {
    result: 'expired', day: '2026-11-23', at: '2026-11-23T10:00:00',
  });
  const merged = mergeLivenessLog(log, [], '2026-11-24');
  assert.ok(merged.includes(`${raw}\t2026-11-23T10:00:00\texpired`), `raw URL must survive the merge: ${merged}`);
});

test('liveness log: a URL with a tab or line break is not written, so it cannot forge a verdict', () => {
  const merged = mergeLivenessLog('', [
    { url: 'https://a.example.com/j/1\t2026-11-22\tactive', result: 'expired', code: 'closed' },
    { url: 'https://a.example.com/j/2\nhttps://a.example.com/j/3\t2026-11-22\tactive', result: 'uncertain', code: 'blocked' },
    { url: 'https://a.example.com/j/4\r', result: 'uncertain', code: 'blocked' },
  ], '2026-11-23');
  const log = parseLivenessLog(merged);
  assert.equal(log.has('https://a.example.com/j/1'), false);
  assert.equal(log.has('https://a.example.com/j/2'), false);
  assert.equal(log.has('https://a.example.com/j/3'), false);
  // A trailing line break is trimmed like any other edge whitespace.
  assert.deepEqual(log.get('https://a.example.com/j/4'), {
    result: 'uncertain', day: '2026-11-23', at: '2026-11-23', code: 'blocked',
  });
  assert.equal(merged.split('\n').filter(Boolean).length, 2);
});

test('mergeLivenessLog selects the URL from a conclusive row, not a newer uncertain one', () => {
  const log = [
    'url\tchecked_at\tresult',
    'https://a.example.com/j/1\t2026-11-20\tactive',
    'https://a.example.com/j/1?utm_source=uncertain\t2026-11-22\tuncertain',
  ].join('\n');
  const lines = mergeLivenessLog(log, [], '2026-11-23').split('\n')
    .filter((line) => line && !line.startsWith('url\t'));
  assert.equal(lines.length, 1);
  assert.ok(
    lines[0].startsWith('https://a.example.com/j/1\t') && !lines[0].includes('utm_source'),
    `URL must come from the conclusive row: ${lines[0]}`,
  );
});

test('facts carry the liveness verdict joined by posting url', () => {
  const log = mergeLivenessLog('', [{ url: 'https://a.example.com/j/1', result: 'active', code: 'ok' }], '2026-11-20');
  const index = postingFactsIndex('', log);
  assert.deepEqual(postingFactsForUrl(index, 'https://a.example.com/j/1').check, { result: 'active', day: '2026-11-20' });
});

test('liveness log: a late commit of an older observation keeps the newer verdict', () => {
  const url = 'https://a.example.com/j/1';
  // Sweep B saw it closed at 10:00 and committed first.
  let log = mergeLivenessLog('', [{ url, result: 'expired', code: 'expired_banner', checkedAt: '2026-11-23T10:00:00' }], '2026-11-23');
  // Sweep A saw it open at 09:00 and committed later.
  log = mergeLivenessLog(log, [{ url, result: 'active', code: 'ok', checkedAt: '2026-11-23T09:00:00' }], '2026-11-23');
  const kept = parseLivenessLog(log).get(url);
  assert.equal(kept.result, 'expired');
  assert.equal(kept.day, '2026-11-23');
  // A later observation still replaces it.
  log = mergeLivenessLog(log, [{ url, result: 'active', code: 'ok', checkedAt: '2026-11-23T11:00:00' }], '2026-11-23');
  assert.equal(parseLivenessLog(log).get(url).result, 'active');
});

test('liveness log: offset stamps order by real time across a DST change or a move west', () => {
  const url = 'https://a.example.com/j/1';
  // Open at 01:30 CDT; closed 40 minutes later at 01:10 CST, after the clocks fell back.
  let log = mergeLivenessLog('', [{ url, result: 'active', code: 'ok', checkedAt: '2026-11-01T01:30:00-05:00' }], '2026-11-01');
  log = mergeLivenessLog(log, [{ url, result: 'expired', code: 'expired_banner', checkedAt: '2026-11-01T01:10:00-06:00' }], '2026-11-01');
  assert.equal(parseLivenessLog(log).get(url).result, 'expired');
  assert.match(log, /\t2026-11-01T01:10:00-06:00\texpired\n/);
  // The earlier open check committing late does not replace the closed one.
  log = mergeLivenessLog(log, [{ url, result: 'active', code: 'ok', checkedAt: '2026-11-01T01:30:00-05:00' }], '2026-11-01');
  assert.equal(parseLivenessLog(log).get(url).result, 'expired');
  // Open at 14:00 UTC; closed at 10:00 five hours west, one hour later in real time.
  log = mergeLivenessLog('', [{ url, result: 'active', code: 'ok', checkedAt: '2026-11-23T14:00:00+00:00' }], '2026-11-23');
  log = mergeLivenessLog(log, [{ url, result: 'expired', code: 'expired_banner', checkedAt: '2026-11-23T10:00:00-05:00' }], '2026-11-23');
  assert.deepEqual(postingFactsForUrl(postingFactsIndex('', log), url).check, { result: 'expired', day: '2026-11-23' });
});

test('liveness log: an older observation from an earlier day does not replace a newer day', () => {
  const url = 'https://a.example.com/j/1';
  let log = mergeLivenessLog('', [{ url, result: 'expired', code: 'expired_banner' }], '2026-11-23');
  log = mergeLivenessLog(log, [{ url, result: 'active', code: 'ok', checkedAt: '2026-11-22T23:59:00' }], '2026-11-23');
  assert.deepEqual(postingFactsForUrl(postingFactsIndex('', log), url).check, { result: 'expired', day: '2026-11-23' });
});

test('repostedAt is the newest posted_at when it is later than the first posting date', () => {
  const url = 'https://boards.example.com/jobs/9';
  const text = [
    HEADER,
    row({ url, first_seen: '2026-10-01', status: 'added', posted_at: '2026-09-28' }),
    row({ url, first_seen: '2026-11-20', status: 'added', posted_at: '2026-11-18' }),
  ].join('\n');
  const facts = postingFactsForUrl(postingFactsIndex(text, ''), url);
  assert.equal(facts.postedAt, '2026-09-28');
  assert.equal(facts.repostedAt, '2026-11-18');
});

test('repostedAt falls back to a later added sighting when the board gave no posting date', () => {
  const url = 'https://boards.example.com/jobs/10';
  const text = [
    HEADER,
    row({ url, first_seen: '2026-10-01', status: 'added' }),
    row({ url, first_seen: '2026-10-15', status: 'skipped_dup' }),
    row({ url, first_seen: '2026-11-20', status: 'added' }),
  ].join('\n');
  assert.equal(postingFactsForUrl(postingFactsIndex(text, ''), url).repostedAt, '2026-11-20');
});

test('a posting seen once, or only repeated as skipped_dup, has no repostedAt', () => {
  const once = 'https://boards.example.com/jobs/11';
  const dup = 'https://boards.example.com/jobs/12';
  const text = [
    HEADER,
    row({ url: once, first_seen: '2026-10-01', status: 'added', posted_at: '2026-09-30' }),
    row({ url: dup, first_seen: '2026-10-01', status: 'added' }),
    row({ url: dup, first_seen: '2026-11-01', status: 'skipped_dup' }),
  ].join('\n');
  const index = postingFactsIndex(text, '');
  assert.equal(postingFactsForUrl(index, once).repostedAt, '');
  assert.equal(postingFactsForUrl(index, dup).repostedAt, '');
});

test('a skipped_dup row that carries a newer posted_at sets no repostedAt', () => {
  const url = 'https://boards.example.com/jobs/13';
  const text = [
    HEADER,
    row({ url, first_seen: '2026-10-01', status: 'added', posted_at: '2026-09-30' }),
    row({ url, first_seen: '2026-11-01', status: 'skipped_dup', posted_at: '2026-10-28' }),
  ].join('\n');
  assert.equal(postingFactsForUrl(postingFactsIndex(text, ''), url).repostedAt, '');
});

test('a skipped_dup row that comes first does not date the first posting', () => {
  const url = 'https://boards.example.com/jobs/14';
  const text = [
    HEADER,
    row({ url, first_seen: '2026-11-25', status: 'skipped_dup', posted_at: '2026-11-20' }),
    row({ url, first_seen: '2026-11-02', status: 'added', posted_at: '2026-11-01' }),
    row({ url, first_seen: '2026-11-16', status: 'added', posted_at: '2026-11-15' }),
  ].join('\n');
  const facts = postingFactsForUrl(postingFactsIndex(text, ''), url);
  assert.equal(facts.postedAt, '2026-11-01');
  assert.equal(facts.repostedAt, '2026-11-15');
});

test('a skipped_dup posted_at never becomes the posting date when no eligible row has one', () => {
  const url = 'https://boards.example.com/jobs/15';
  const text = [
    HEADER,
    row({ url, first_seen: '2026-10-01', status: 'added' }),
    row({ url, first_seen: '2026-11-20', status: 'added' }),
    row({ url, first_seen: '2026-11-30', status: 'skipped_dup', posted_at: '2026-11-30' }),
  ].join('\n');
  const facts = postingFactsForUrl(postingFactsIndex(text, ''), url);
  assert.equal(facts.postedAt, '');
  assert.equal(facts.repostedAt, '2026-11-20');
});

test('two jobs named only after the # keep their own dates and liveness', () => {
  const a = 'https://careers.acme.example/#/position/101';
  const b = 'https://careers.acme.example/#/position/202';
  const history = [
    HEADER,
    row({ url: a, first_seen: '2026-11-01', status: 'added', posted_at: '2026-10-30' }),
    row({ url: b, first_seen: '2026-11-20', status: 'added' }),
  ].join('\n');
  const log = mergeLivenessLog('', [{ url: a, result: 'expired', code: 'expired_banner' }], '2026-11-21');
  const index = postingFactsIndex(history, log);
  assert.equal(postingFactsForUrl(index, a).firstSeen, '2026-11-01');
  assert.equal(postingFactsForUrl(index, b).firstSeen, '2026-11-20');
  assert.equal(postingFactsForUrl(index, b).postedAt, '');
  assert.equal(postingFactsForUrl(index, a).check?.result, 'expired');
  assert.equal(postingFactsForUrl(index, b).check, null, 'a closed job does not close its neighbour');
});

// Listed again under a new URL (#10753): detect-reposts.mjs's rules.
const listing = (url, day, { title = 'Widget Engineer', company = 'Acme', posted = '' } = {}) =>
  row({ url, first_seen: day, portal: 'x', title, company, status: 'added', posted_at: posted });
const factsFor = (lines, options) => {
  const index = postingFactsIndex([HEADER, ...lines].join('\n'), '', options);
  return (url) => postingFactsForUrl(index, url);
};
const FIRST = 'https://jobs.example.com/acme/1111';
const SECOND = 'https://jobs.example.com/acme/2222';

test('a role listed again under a new URL marks only the later listing', () => {
  const of = factsFor([listing(FIRST, '2026-10-01'), listing(SECOND, '2026-11-05')]);
  assert.equal(of(FIRST).repostedAt, '');
  assert.equal(of(FIRST).relisted, undefined);
  assert.equal(of(SECOND).repostedAt, '2026-11-05');
  assert.equal(of(SECOND).relisted, true);
});

test('a relisting is dated by the board when it gave a day', () => {
  const of = factsFor([listing(FIRST, '2026-10-01'), listing(SECOND, '2026-11-05', { posted: '2026-11-03' })]);
  assert.equal(of(SECOND).repostedAt, '2026-11-03');
  assert.equal(of(SECOND).relisted, true);
});

test('no relisting mark outside detect-reposts rules', () => {
  const cases = {
    'same day': [listing(FIRST, '2026-10-01'), listing(SECOND, '2026-10-01')],
    'outside the window': [listing(FIRST, '2026-05-01'), listing(SECOND, '2026-11-05')],
    'another source': [listing(FIRST, '2026-10-01'), listing('https://board.example.org/acme/2222', '2026-11-05')],
    'another title': [listing(FIRST, '2026-10-01'), listing(SECOND, '2026-11-05', { title: 'Widget Engineer Berlin' })],
    'tracking-param twin': [listing(FIRST, '2026-10-01'), listing(`${FIRST}?utm_source=x`, '2026-11-05')],
  };
  for (const [name, lines] of Object.entries(cases)) {
    const of = factsFor(lines);
    for (const line of lines) assert.equal(of(line.split('\t')[0]).relisted, undefined, name);
  }
});

test('an aggregator company is never marked as relisting', () => {
  const lines = [listing(FIRST, '2026-10-01'), listing(SECOND, '2026-11-05')];
  assert.equal(factsFor(lines, { aggregators: new Set(['acme']) })(SECOND).relisted, undefined);
});

test('relisting: false leaves new-URL listings unmarked', () => {
  const lines = [listing(FIRST, '2026-10-01'), listing(SECOND, '2026-11-05')];
  assert.equal(factsFor(lines, { relisting: false })(SECOND).relisted, undefined);
});

test('strict aggregator loading throws on a broken portals.yml only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'portals-'));
  try {
    const file = join(dir, 'portals.yml');
    assert.equal(loadAggregatorCompanies(file, { strict: true }).size, 0);
    for (const fine of ['', '# nothing yet\n']) {
      writeFileSync(file, fine);
      assert.equal(loadAggregatorCompanies(file, { strict: true }).size, 0);
    }
    for (const broken of ['tracked_companies: [', '- a list\n']) {
      writeFileSync(file, broken);
      assert.throws(() => loadAggregatorCompanies(file, { strict: true }));
      assert.equal(loadAggregatorCompanies(file).size, 0);
    }
    // A read failure other than "no such file" is not "no aggregators".
    assert.throws(() => loadAggregatorCompanies(dir, { strict: true }), { code: 'EISDIR' });
    assert.equal(loadAggregatorCompanies(dir).size, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('jobs named only after the # follow the relisting rules of any other link', () => {
  const a = 'https://careers.acme.example/#/position/101';
  const b = 'https://careers.acme.example/#/position/202';
  const other = factsFor([listing(a, '2026-10-01'), listing(b, '2026-11-05', { title: 'Data Analyst' })]);
  assert.equal(other(b).relisted, undefined, 'another job is not a relisting');
  assert.equal(other(b).repostedAt, '');
  const twin = factsFor([listing(a, '2026-10-01'), listing(`${a}?utm_source=x`, '2026-11-05')]);
  assert.equal(twin(a).relisted, undefined, 'the same link is not a new URL');
  const again = factsFor([listing(a, '2026-10-01'), listing(b, '2026-11-05')]);
  assert.equal(again(a).relisted, undefined);
  assert.equal(again(b).relisted, true);
});
