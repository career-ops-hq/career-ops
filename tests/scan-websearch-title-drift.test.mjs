import { pass, fail } from './helpers.mjs';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { collectWebsearchTitleSkips, isWebsearchTitleSkip, unrecordedOffers, appendToScanHistory } from '../scan.mjs';

const url = 'https://example.com/jobs/12088702';
const history = [
  [url, '2026-11-04', 'websearch-api', 'Job at Sample Co', 'Sample Co', 'skipped_title'],
  ['https://native.example/job', '2026-11-04', 'greenhouse-api', 'Job', 'Acme', 'skipped_title'],
  ['https://location.example/job', '2026-11-04', 'websearch-api', 'Job', 'Acme', 'skipped_location'],
].map(row => row.join('\t')).join('\n');
const skipped = collectWebsearchTitleSkips(history);
for (const [label, actual, expected] of [
  ['changed websearch title cannot resurrect rejected URL', isWebsearchTitleSkip(url, 'websearch-api', skipped), true],
  ['native providers retain their dedup behavior', isWebsearchTitleSkip(url, 'greenhouse-api', skipped), false],
  ['native historical rejection stays unchanged', isWebsearchTitleSkip('https://native.example/job', 'websearch-api', skipped), false],
  ['location rejection stays unchanged', isWebsearchTitleSkip('https://location.example/job', 'websearch-api', skipped), false],
  ['URL normalization ignores tracking', isWebsearchTitleSkip(url + '?utm_source=search', 'websearch-api', skipped), true],
]) {
  if (actual === expected) pass(label); else fail(label);
}

// A LinkedIn slug URL and its bare-id URL are one posting (seenJobKey), so a
// rejection recorded under one spelling must also stop the other.
{
  const slug = 'https://www.linkedin.com/jobs/view/platform-director-at-acme-4123456789';
  const bare = 'https://www.linkedin.com/jobs/view/4123456789';
  const row = [slug, '2026-11-04', 'websearch-api', 'Platform Director', 'Acme', 'skipped_title'].join('\t');
  const linkedinSkips = collectWebsearchTitleSkips(row);
  if (isWebsearchTitleSkip(bare, 'websearch-api', linkedinSkips)) pass('a LinkedIn bare-id URL matches a recorded slug-URL title skip');
  else fail('a LinkedIn bare-id URL matches a recorded slug-URL title skip');
}

// Widening title_filter hands a rejected posting back: the pin lasts only while the
// filter still rejects the title that was recorded.
{
  const titles = new Map([[url, 'Job at Sample Co']]);
  const skips = new Set([url]);
  const reject = () => 'reject';
  const match = () => 'match';
  if (isWebsearchTitleSkip(url, 'websearch-api', skips, reject, titles)) pass('an unchanged filter keeps the WebSearch title skip');
  else fail('an unchanged filter keeps the WebSearch title skip');
  if (!isWebsearchTitleSkip(url, 'websearch-api', skips, match, titles)) pass('a filter that now matches the recorded title releases the skip');
  else fail('a filter that now matches the recorded title releases the skip');
}

// A native skipped_title row for the same URL must not stop a WebSearch
// rejection from being recorded, or the URL never joins the WebSearch skip set.
{
  const header = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n';
  const nativeOnly = header + 'https://example.com/jobs/9\t2026-11-04\tgreenhouse-api\tJob\tAcme\tskipped_title\n';
  const hit = { url: 'https://example.com/jobs/9', source: 'websearch-api', title: 'Reworded', company: 'Acme' };
  const kept = unrecordedOffers([hit], 'skipped_title', nativeOnly);
  if (kept.length === 1) pass('a native skipped_title row does not block a WebSearch rejection'); else fail('unrecordedOffers dropped the WebSearch rejection');

  const both = nativeOnly + 'https://example.com/jobs/9\t2026-11-05\twebsearch-api\tJob\tAcme\tskipped_title\n';
  if (unrecordedOffers([hit], 'skipped_title', both).length === 0) pass('a recorded WebSearch rejection is not written twice');
  else fail('WebSearch rejection recorded twice');

  const dir = mkdtempSync(join(tmpdir(), 'co-wstitle-'));
  try {
    const file = join(dir, 'scan-history.tsv');
    writeFileSync(file, nativeOnly);
    await appendToScanHistory([hit], '2026-11-06', 'skipped_title', { historyPath: file });
    const text = readFileSync(file, 'utf-8');
    if (collectWebsearchTitleSkips(text).has('https://example.com/jobs/9')) pass('the written row joins the WebSearch skip set');
    else fail('appendToScanHistory skipped the WebSearch row because a native row existed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// After title_filter widens, the released posting's new rejection is recorded
// under its new title, so the next scan pins that title, not the stale one.
{
  const header = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n';
  const u = 'https://example.com/jobs/77';
  const old = header + `${u}\t2026-11-04\twebsearch-api\tOld Title\tAcme\tskipped_title\n`;
  const released = { url: u, source: 'websearch-api', title: 'New Title', company: 'Acme', retitledSkip: true };
  const plain = { ...released, retitledSkip: undefined };
  if (unrecordedOffers([released], 'skipped_title', old).length === 1) pass('a released WebSearch skip records its new rejection');
  else fail('released WebSearch rejection not recorded');
  if (unrecordedOffers([plain], 'skipped_title', old).length === 0) pass('an unreleased reworded hit is still not re-recorded');
  else fail('unreleased reworded hit re-recorded');

  const dir = mkdtempSync(join(tmpdir(), 'co-wsretitle-'));
  try {
    const file = join(dir, 'scan-history.tsv');
    writeFileSync(file, old);
    await appendToScanHistory([released], '2026-11-06', 'skipped_title', { historyPath: file });
    await appendToScanHistory([released], '2026-11-07', 'skipped_title', { historyPath: file });
    const rows = readFileSync(file, 'utf-8').trim().split('\n').filter(l => l.includes('skipped_title'));
    if (rows.length === 2 && rows[1].includes('New Title')) pass('the new title is written once, not on every scan');
    else fail(`expected 2 skipped_title rows, got ${rows.length}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The stored title carries the TSV formula escape ("- Designer" is written as
// "'- Designer"); the released-offer key must compare the decoded title.
{
  const header = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n';
  const u = 'https://example.com/jobs/88';
  const old = header + `${u}\t2026-11-04\twebsearch-api\t'- Designer\tAcme\tskipped_title\n`;
  const literal = { url: u, source: 'websearch-api', title: "'- Designer", company: 'Acme', retitledSkip: true };
  const decoded = { ...literal, title: '- Designer' };
  if (unrecordedOffers([literal], 'skipped_title', old).length === 1) pass('a literal apostrophe title is not read as the escaped older title');
  else fail('literal apostrophe title matched the escaped older title');
  if (unrecordedOffers([decoded], 'skipped_title', old).length === 0) pass('the decoded older title still dedups');
  else fail('decoded older title re-recorded');
}

// The history writer collapses whitespace in the stored title; the released-offer
// key must compare the same form, or a repeat write appends a duplicate.
{
  const header = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n';
  const u = 'https://example.com/jobs/91';
  const stored = header + `${u}\t2026-11-04\twebsearch-api\tSenior Designer\tAcme\tskipped_title\n`;
  const spaced = { url: u, source: 'websearch-api', title: 'Senior  Designer', company: 'Acme', retitledSkip: true };
  if (unrecordedOffers([spaced], 'skipped_title', stored).length === 0) pass('a title with repeated spaces matches its stored row');
  else fail('repeated-space title recorded twice');
}

// The dedup reference is the latest recorded title, the one the pin reads. A
// title that matches only an older row is a new rejection and is written again.
{
  const header = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n';
  const u = 'https://example.com/jobs/99';
  const row = (day, title) => `${u}\t${day}\twebsearch-api\t${title}\tAcme\tskipped_title\n`;
  const two = header + row('2026-11-04', 'Manager') + row('2026-11-05', 'Designer');
  const back = { url: u, source: 'websearch-api', title: 'Manager', company: 'Acme', retitledSkip: true };
  if (unrecordedOffers([back], 'skipped_title', two).length === 1) pass('a title that matches only an older WebSearch rejection is recorded again');
  else fail('returning older title was not recorded');
  if (unrecordedOffers([{ ...back, title: 'Designer' }], 'skipped_title', two).length === 0) pass('the latest recorded title still dedups');
  else fail('latest recorded title re-recorded');

  const dir = mkdtempSync(join(tmpdir(), 'co-wslatest-'));
  try {
    const file = join(dir, 'scan-history.tsv');
    writeFileSync(file, two);
    await appendToScanHistory([back], '2026-11-06', 'skipped_title', { historyPath: file });
    await appendToScanHistory([back], '2026-11-07', 'skipped_title', { historyPath: file });
    const titles = readFileSync(file, 'utf-8').trim().split('\n').slice(1).map((line) => line.split('\t')[3]);
    if (titles.join() === 'Manager,Designer,Manager') pass('appendToScanHistory writes the returning title once');
    else fail(`expected Manager,Designer,Manager, got ${titles.join()}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A location row between two title rows for one URL must not move the latest
// title pointer: the older recorded title has to stay released.
{
  const dir = mkdtempSync(join(tmpdir(), 'scan-latest-title-'));
  try {
    const { unrecordedOffersInHistory } = await import('../scan.mjs');
    const url = 'https://jobs.lever.co/acmeco/latest-title-fixture';
    const row = (title, status) => `${url}\t2026-12-01\twebsearch-api\t${title}\tAcme Co\t${status}\n`;
    const history = join(dir, 'scan-history.tsv');
    writeFileSync(history, 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n'
      + row('Manager', 'skipped_title') + row('Assistant', 'skipped_location') + row('Designer', 'skipped_title'));
    const offer = { url, source: 'websearch-api', title: 'Manager' };
    const [titleRows] = unrecordedOffersInHistory([
      ['skipped_title', [{ ...offer, retitledSkip: true }]],
      ['skipped_location', [offer]],
    ], history);
    if (titleRows.length === 1) pass('a title rejected again after a location row and another title is recorded again');
    else fail(`the returning title rejection was not recorded: ${JSON.stringify(titleRows)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
