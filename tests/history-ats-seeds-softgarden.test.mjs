// tests/history-ats-seeds-softgarden.test.mjs — a softgarden posting seeds
// the tenant's jobs widget, not itself.
//
// providers/softgarden.mjs reads any {tenant}.softgarden.io URL as the
// tenant's /{lang}/widgets/jobs page, which lists every posting. atsBoardUrlOf()
// kept the posting path (/job/<id>/<slug>), so every recorded posting became
// its own seed. Seeds are deduplicated before detect() runs, so
// `scan-ats-full.mjs --history-seeds` fetched one widget once per posting and
// spent --limit slots on the copies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atsBoardUrlOf, loadHistoryAtsSeeds } from '../history-ats-seeds.mjs';
import softgarden, { resolveWidgetUrl } from '../providers/softgarden.mjs';

const WIDGET = 'https://renk-group.softgarden.io/de/widgets/jobs';
// The posting URLs the provider itself records in scan-history.
const POSTINGS = [
  'https://renk-group.softgarden.io/job/111/slug-111?jobDbPVId=9111&l=de',
  'https://renk-group.softgarden.io/job/222/slug-222?jobDbPVId=9222&l=de',
  'https://renk-group.softgarden.io/job/333/slug-333?jobDbPVId=9333&l=de',
];

test('a softgarden posting seeds the widget the provider reads', () => {
  for (const posting of POSTINGS) {
    const seed = atsBoardUrlOf(posting, 'softgarden');
    assert.equal(seed, WIDGET);
    assert.ok(softgarden.detect({ careers_url: seed }));
    assert.equal(resolveWidgetUrl({ careers_url: seed }), WIDGET);
  }
});

test('a widget URL seeds itself', () => {
  assert.equal(atsBoardUrlOf(WIDGET, 'softgarden'), WIDGET);
  assert.equal(atsBoardUrlOf('https://acme.softgarden.io/en/widgets/jobs/', 'softgarden'), 'https://acme.softgarden.io/en/widgets/jobs');
});

test('an http:// posting is upgraded to the https widget', () => {
  assert.equal(atsBoardUrlOf('http://renk-group.softgarden.io/job/111/slug-111', 'softgarden'), WIDGET);
});

test('three postings on one tenant give one history seed', () => {
  const root = mkdtempSync(join(tmpdir(), 'history-seeds-softgarden-'));
  try {
    mkdirSync(join(root, 'data'));
    const rows = POSTINGS.map((url, i) => `${url}\t2026-12-01\tsoftgarden\tRole ${i}\tRENK\tadded`);
    writeFileSync(join(root, 'data/scan-history.tsv'), `url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n${rows.join('\n')}\n`);
    const seeds = loadHistoryAtsSeeds({ dataRoot: root, trackerPath: join(root, 'data/applications.md'), scanHistoryPath: join(root, 'data/scan-history.tsv') });
    assert.deepEqual(seeds.map(({ vendor, careersUrl }) => ({ vendor, careersUrl })), [
      { vendor: 'softgarden', careersUrl: WIDGET },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
