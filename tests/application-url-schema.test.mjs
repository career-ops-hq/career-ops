// tests/application-url-schema.test.mjs — optional Job.applicationUrl schema,
// provider mapping, pipeline/JSON propagation, alias deduplication, and
// backward compatibility (#10047).
//
// Run: node --test tests/application-url-schema.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  entryApplicationUrl,
  entryPosting,
  entryUrl,
  parsePipelineEntry,
} from '../lib/pipeline-md.mjs';
import {
  appendToPipeline,
  collectSeenUrls,
  formatPipelineOffer,
  isOfferSeen,
  markOfferSeen,
  offerApplicationUrl,
  seenJobKey,
} from '../scan.mjs';
import { formatLiveOfferLine } from '../scan-ats-full.mjs';
import { normalizeParserJob } from '../providers/local-parser.mjs';

test('formatPipelineOffer and pipeline-md carry optional applicationUrl while keeping legacy rows byte-identical', () => {
  const plain = {
    url: 'https://careers.acme.com/global/en/job/101/ML-Engineer',
    company: 'Acme',
    title: 'ML Engineer',
    location: 'Remote',
  };
  assert.equal(
    formatPipelineOffer(plain),
    '- [ ] https://careers.acme.com/global/en/job/101/ML-Engineer | Acme | ML Engineer | Remote',
  );

  const withApply = {
    ...plain,
    applicationUrl: 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/101/apply?utm_source=phenom',
  };
  const line = formatPipelineOffer(withApply);
  assert.equal(
    line,
    '- [ ] https://careers.acme.com/global/en/job/101/ML-Engineer | Acme | ML Engineer | Remote | apply: https://acme.wd5.myworkdayjobs.com/en-US/External/job/101/apply',
  );

  const parsed = parsePipelineEntry(line);
  assert.equal(entryUrl(parsed), plain.url);
  assert.equal(entryApplicationUrl(parsed), 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/101/apply');
  assert.deepEqual(entryPosting(parsed), {
    url: plain.url,
    company: 'Acme',
    role: 'ML Engineer',
    location: 'Remote',
  });

  // Without location/compensation, `apply:` is recognized as a labeled segment, not a location cell.
  const noLocLine = formatPipelineOffer({
    url: plain.url,
    applicationUrl: 'https://jobs.ashbyhq.com/acme/101/application',
    company: 'Acme',
    title: 'ML Engineer',
  });
  const noLocParsed = parsePipelineEntry(noLocLine);
  assert.deepEqual(entryPosting(noLocParsed), {
    url: plain.url,
    company: 'Acme',
    role: 'ML Engineer',
    location: '',
  });
  assert.equal(entryApplicationUrl(noLocParsed), 'https://jobs.ashbyhq.com/acme/101/application');
});

test('offerApplicationUrl omits missing, unsafe, or duplicate URLs', () => {
  const url = 'https://app.careerpuck.com/job-board/acme/job/2026-1';
  assert.equal(offerApplicationUrl({ url }), '');
  assert.equal(offerApplicationUrl({ url, applicationUrl: url }), '');
  assert.equal(offerApplicationUrl({ url, applicationUrl: `${url}/` }), '');
  assert.equal(offerApplicationUrl({ url, applicationUrl: 'javascript:alert(1)' }), '');
  assert.equal(
    offerApplicationUrl({ url, applicationUrl: 'https://careers-acme.icims.com/jobs/1/job' }),
    'https://careers-acme.icims.com/jobs/1/job',
  );
});

test('deduplication matches canonical and applicationUrl aliases in both directions and preserves legacy history compatibility', async () => {
  const publicUrl = 'https://app.careerpuck.com/job-board/acme/job/2026-1';
  const applyUrl = 'https://careers-acme.icims.com/jobs/1/job';

  // 1. Legacy scan-history / pipeline recorded under applyUrl deduplicates fresh { url: publicUrl, applicationUrl: applyUrl }.
  const legacyHistory = [
    'url\tfirst_seen\tportal\ttitle\tcompany\tstatus',
    `${applyUrl}\t2026-12-20\tAcme\tEngineer 1\tAcme\tadded`,
  ].join('\n');
  const { seen } = collectSeenUrls({ scanHistoryText: legacyHistory });
  assert.equal(isOfferSeen({ url: publicUrl, applicationUrl: applyUrl }, seen), true);

  // 2. Marking an offer with applicationUrl pins both canonical and application URLs for subsequent boards.
  const runSeen = new Set();
  markOfferSeen({ url: publicUrl, applicationUrl: applyUrl }, runSeen);
  assert.equal(runSeen.has(seenJobKey(publicUrl)), true);
  assert.equal(runSeen.has(seenJobKey(applyUrl)), true);
  assert.equal(isOfferSeen({ url: applyUrl }, runSeen), true);

  // 3. collectSeenUrls and appendToPipeline deduplicate against `apply:` segments and legacy applyUrl rows.
  const tmp = mkdtempSync(join(tmpdir(), 'career-ops-app-url-'));
  try {
    mkdirSync(join(tmp, 'data'), { recursive: true });
    const pipelinePath = join(tmp, 'data', 'pipeline.md');
    const historyPath = join(tmp, 'data', 'scan-history.tsv');
    writeFileSync(pipelinePath, `# Pipeline\n\n## Pending\n\n- [ ] ${applyUrl} | Acme | Engineer 1\n\n## Processed\n`);
    writeFileSync(historyPath, '');

    const writtenLegacyMatch = await appendToPipeline(
      [{ url: publicUrl, applicationUrl: applyUrl, company: 'Acme', title: 'Engineer 1' }],
      { pipelinePath, scanHistoryPath: historyPath, historyPolicy: {} },
    );
    assert.equal(writtenLegacyMatch, 0, 'legacy applyUrl row in pipeline.md prevents duplicate publicUrl insertion');

    // Fresh posting writes `apply:` segment, and a subsequent offer carrying only applyUrl is deduplicated.
    const public2 = 'https://app.careerpuck.com/job-board/acme/job/2026-2';
    const apply2 = 'https://careers-acme.icims.com/jobs/2/job';
    const writtenNew = await appendToPipeline(
      [{ url: public2, applicationUrl: apply2, company: 'Acme', title: 'Engineer 2' }],
      { pipelinePath, scanHistoryPath: historyPath, historyPolicy: {} },
    );
    assert.equal(writtenNew, 1);
    const savedText = readFileSync(pipelinePath, 'utf-8');
    assert.match(savedText, /apply: https:\/\/careers-acme\.icims\.com\/jobs\/2\/job/);

    const snap2 = collectSeenUrls({ pipelineText: savedText });
    assert.equal(isOfferSeen({ url: apply2 }, snap2.seen), true);

    const writtenAliasDup = await appendToPipeline(
      [{ url: apply2, company: 'Acme', title: 'Engineer 2' }],
      { pipelinePath, scanHistoryPath: historyPath, historyPolicy: {} },
    );
    assert.equal(writtenAliasDup, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('JSON live-offer output and local-parser normalize optional applicationUrl', () => {
  const jsonWithApply = JSON.parse(formatLiveOfferLine({
    company: 'Acme',
    title: 'Engineer',
    url: 'https://careers.acme.com/global/en/job/1/Engineer',
    applicationUrl: 'https://acme.wd5.myworkdayjobs.com/job/1/apply',
    location: 'Remote',
  }, 'phenom'));
  assert.equal(jsonWithApply.url, 'https://careers.acme.com/global/en/job/1/Engineer');
  assert.equal(jsonWithApply.applicationUrl, 'https://acme.wd5.myworkdayjobs.com/job/1/apply');

  const jsonWithoutApply = JSON.parse(formatLiveOfferLine({
    company: 'Acme',
    title: 'Engineer',
    url: 'https://careers.acme.com/global/en/job/1/Engineer',
    location: 'Remote',
  }, 'phenom'));
  assert.equal('applicationUrl' in jsonWithoutApply, false);

  const normalized = normalizeParserJob(
    { title: 'Engineer', jobUrl: '/jobs/1', applyUrl: 'https://jobs.lever.co/acme/1/apply' },
    { name: 'Acme', careers_url: 'https://acme.example/careers' },
  );
  assert.equal(normalized.url, 'https://acme.example/jobs/1');
  assert.equal(normalized.applicationUrl, 'https://jobs.lever.co/acme/1/apply');

  const unsafeApply = normalizeParserJob(
    { title: 'Engineer', url: 'https://acme.example/jobs/2', applicationUrl: 'javascript:alert(1)' },
    { name: 'Acme', careers_url: 'https://acme.example/careers' },
  );
  assert.equal(unsafeApply.url, 'https://acme.example/jobs/2');
  assert.equal('applicationUrl' in unsafeApply, false);
});
