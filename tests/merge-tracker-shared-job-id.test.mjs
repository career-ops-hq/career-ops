// A new row that carries the job ID of an existing row is added and named in a
// warning: two employer URLs can publish one opening. Fictional data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeTracker } from '../merge-tracker.mjs';
import { sharedPostingId } from '../tracker-parse.mjs';

const UUID = '11111111-1111-4111-8111-111111111111';
const OTHER_UUID = '22222222-2222-4222-8222-222222222222';
const WORKDAY = 'https://exampleco.wd1.myworkdayjobs.com/External/job/Remote/Product-Lead_JR-024565';
const CAREERS = 'https://jobs.exampleco.test/en/job/remote/product-lead/47263/103170829808';

async function merge({ oldUrl, oldNotes = 'first', newUrl, newNotes = 'second', role = 'Product Lead' }) {
  const root = mkdtempSync(join(tmpdir(), 'tracker-shared-id-'));
  const warnings = [];
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'batch', 'tracker-additions'), { recursive: true });
    const tracker = join(root, 'data', 'applications.md');
    writeFileSync(tracker, [
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
      '|---|---|---|---|---|---|---|---|---|---|',
      `| 101 | 2026-10-01 | ExampleCo | Product Lead | 3.7/5 | Applied | ❌ | — | ${oldNotes} | ${oldUrl} |`, '',
    ].join('\n'));
    writeFileSync(join(root, 'batch', 'tracker-additions', '102-exampleco.tsv'), [
      'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl',
      `102\t2026-10-02\tExampleCo\t${role}\tEvaluated\t4.0/5\t❌\t—\t${newNotes}\t${newUrl}`, '',
    ].join('\n'));
    const code = await mergeTracker({
      appsFile: tracker, dataRoot: root,
      logger: { log() {}, warn: (line) => warnings.push(line), error() {} },
    });
    assert.equal(code, 0);
    const rows = readFileSync(tracker, 'utf8').split('\n').filter((line) => /^\| \d+ \|/.test(line));
    return { rows, warning: warnings.find((line) => line.includes('same opening')) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('the same req ID on two employer URLs adds the row and names the existing one', async () => {
  const { rows, warning } = await merge({
    oldUrl: WORKDAY, oldNotes: 'req JR-024565', newUrl: CAREERS, newNotes: 'req JR-024565',
  });
  assert.equal(rows.length, 2);
  const cells = rows[0].split('|').map((cell) => cell.trim());
  assert.equal(cells[6], 'Applied', 'the submitted row keeps its status');
  assert.equal(cells[10], WORKDAY, 'the submitted row keeps its URL');
  assert.match(warning ?? '', /#102 .*#101 .*job ID 024565/);
});

test('an ID that only the two URLs carry is enough', async () => {
  const { rows, warning } = await merge({
    oldUrl: `https://jobs.ashbyhq.com/exampleco/${UUID}`,
    newUrl: `https://www.exampleco.test/careers?ashby_jid=${UUID}`,
  });
  assert.equal(rows.length, 2);
  assert.ok(warning?.includes(UUID));
});

test('different IDs, or a different role, stay quiet', async () => {
  const other = await merge({
    oldUrl: WORKDAY, oldNotes: 'req JR-024565', newUrl: WORKDAY.replace('024565', '024566'), newNotes: 'req JR-024566',
  });
  assert.equal(other.rows.length, 2);
  assert.equal(other.warning, undefined);

  const role = await merge({
    oldUrl: WORKDAY, oldNotes: 'req JR-024565', newUrl: CAREERS, newNotes: 'req JR-024565', role: 'Payroll Accountant',
  });
  assert.equal(role.rows.length, 2);
  assert.equal(role.warning, undefined);
});

test('sharedPostingId reads weak and shared numbers as no evidence', () => {
  const url = (a, b) => sharedPostingId({ url: a }, { url: b });
  // A board ID in the path is shared by every posting on that board.
  const board = `https://recruiting.example.test/JobBoard/${UUID}/OpportunityDetail?opportunityId=`;
  assert.equal(url(board + OTHER_UUID, board + '33333333-3333-4333-8333-333333333333'), null);
  // A feed or client number is not a posting.
  assert.equal(url('https://a.example.test/job/x?feedId=353401', 'https://b.example.test/job/y?feedId=353401'), null);
  // A ZIP code is not a posting.
  assert.equal(url('https://a.example.test/job/Lead-NC-27560/1435553500', 'https://a.example.test/job/Lead-NC-27560/1435540900'), null);
  // A date after a label, and a missing or unreadable URL.
  assert.equal(sharedPostingId({ notes: 'posting: 2026-10-01' }, { notes: 'posting: 2026-10-01' }), null);
  assert.equal(sharedPostingId({}, { url: '—' }), null);
  // Two req IDs that differ are two postings, whatever their URLs share.
  const posting = `https://jobs.example.test/job/${UUID}`;
  assert.equal(sharedPostingId({ url: posting, notes: 'req JR-024565' }, { url: posting, notes: 'req JR-024566' }), null);
  // A req ID on one side only leaves the decision to the URLs.
  assert.equal(sharedPostingId({ url: posting, notes: 'req JR-024565' }, { url: posting }), UUID);
  // One ID written with and without its label.
  assert.equal(sharedPostingId({ notes: 'req JR-024565' }, { notes: 'req 024565' }), '024565');
});
