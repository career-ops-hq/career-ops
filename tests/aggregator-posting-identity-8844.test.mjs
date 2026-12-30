// Posting identity must survive the employer-confirmation domain additions.
// Exercise the real merge CLI with isolated trackers, not the user's data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aggregatorPostingId } from '../url-key.mjs';

const cases = [
  {
    name: 'Arbeitsagentur', domain: 'arbeitsagentur.de', id: '15158-2026286309-S',
    url: 'https://www.arbeitsagentur.de/jobsuche/jobdetail/15158-2026286309-S',
    alias: 'https://arbeitsagentur.de/jobsuche/jobdetail/15158-2026286309-S/?utm_source=fixture',
    other: 'https://www.arbeitsagentur.de/jobsuche/jobdetail/15158-2026286310-S',
  },
  {
    name: 'WTTJ company board', domain: 'welcometothejungle.com', id: 'acme/senior-engineer_abc123',
    url: 'https://www.welcometothejungle.com/en/companies/acme/jobs/senior-engineer_abc123',
    alias: 'https://welcometothejungle.com/fr/companies/acme/jobs/senior-engineer_abc123/?utm_source=fixture',
    other: 'https://www.welcometothejungle.com/en/companies/acme/jobs/senior-engineer_def456',
  },
  {
    name: 'WTTJ app', domain: 'app.welcometothejungle.com', id: 'AbCdEf12',
    url: 'https://app.welcometothejungle.com/jobs/AbCdEf12',
    alias: 'https://app.welcometothejungle.com/jobs/AbCdEf12/?utm_source=fixture',
    other: 'https://app.welcometothejungle.com/jobs/AbCdEf13',
  },
  {
    name: 'Y Combinator', domain: 'ycombinator.com', id: 'trpOGJ5',
    url: 'https://www.ycombinator.com/companies/acme/jobs/trpOGJ5-software-engineer',
    alias: 'https://ycombinator.com/companies/acme-renamed/jobs/trpOGJ5-renamed-title/?utm_source=fixture',
    other: 'https://www.ycombinator.com/companies/acme/jobs/trpOGJ6-software-engineer',
  },
  {
    name: 'Getro', domain: 'getro.com', id: '102316791',
    url: 'https://hv.getro.com/companies/acme-2/jobs/102316791-software-engineer',
    alias: 'https://another.getro.com/companies/acme-renamed/jobs/102316791-renamed-title?utm_source=fixture#content',
    other: 'https://hv.getro.com/companies/acme-2/jobs/102316792-software-engineer',
  },
  {
    name: 'AnitaB.org', domain: 'jobs.anitab.org', id: '102316791',
    url: 'https://jobs.anitab.org/companies/acme-2/jobs/102316791-software-engineer',
    alias: 'https://jobs.anitab.org/companies/acme-renamed/jobs/102316791-renamed-title?utm_source=fixture#content',
    other: 'https://jobs.anitab.org/companies/acme-2/jobs/102316792-software-engineer',
  },
  {
    name: 'Jobs4Women', domain: 'jobs4women.net', id: '1000000001',
    url: 'http://Jobs4Women.net/jobs/software-engineer-springfield-1000000001-job.html',
    alias: 'https://www.jobs4women.net/jobs/renamed-title-springfield-1000000001-job.html?utm_source=fixture',
    other: 'http://Jobs4Women.net/jobs/software-engineer-springfield-1000000002-job.html',
  },
  {
    name: 'Randstad USA', domain: 'randstadusa.com', id: '1000001-222',
    url: 'https://www.randstadusa.com/jobs/310/1000001-222/software-engineer_springfield/',
    alias: 'https://www.randstadusa.com/jobs/apply/310/1000001-222/?utm_source=fixture',
    other: 'https://www.randstadusa.com/jobs/310/1000002-222/software-engineer_springfield/',
  },
  {
    name: 'PassWP', domain: 'passwp.com', id: 'software-engineer-at-acme-abc123',
    url: 'https://passwp.com/job-listing/job/software-engineer-at-acme-abc123',
    alias: 'https://www.passwp.com/job-listing/job/software-engineer-at-acme-abc123/?utm_source=fixture',
    other: 'https://passwp.com/job-listing/job/software-engineer-at-acme-def456',
  },
  {
    name: 'JobsInForex', domain: 'jobsinforex.com', id: '1/software-engineer',
    url: 'https://www.jobsinforex.com/job/1/software-engineer/',
    alias: 'https://jobsinforex.com/job/1/software-engineer?utm_source=fixture',
    other: 'https://www.jobsinforex.com/job/2/software-engineer/',
  },
  {
    name: 'Google Jobs', domain: 'google.com', id: 'AbC-1_x==',
    url: 'https://www.google.com/search?q=software+engineer&udm=8&htidocid=AbC-1_x%3D%3D',
    alias: 'https://google.com/search?q=engineer+acme&htidocid=AbC-1_x%3D%3D&utm_source=fixture',
    other: 'https://www.google.com/search?q=software+engineer&udm=8&htidocid=AbC-2_x%3D%3D',
  },
];

function mergePair(url, incoming) {
  const root = mkdtempSync(join(tmpdir(), 'posting-identity-8844-'));
  const additions = join(root, 'additions');
  const tracker = join(root, 'data', 'applications.md');
  mkdirSync(additions);
  mkdirSync(join(root, 'data'));
  writeFileSync(tracker, [
    '# Applications Tracker', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|---|---|---|---|---|---|---|---|---|',
    `| 1 | 2026-06-01 | Acme | Software Engineer | 4.0/5 | Evaluated | ❌ | [1](reports/1-acme.md) | fixture | ${url} |`, '',
  ].join('\n'));
  writeFileSync(join(additions, '2-acme.tsv'), [
    '2', '2026-06-03', 'Acme', 'Software Engineer', 'Evaluated', '4.1/5', '❌',
    '[2](reports/2-acme.md)', 'fixture', incoming,
  ].join('\t'));
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker,
    CAREER_OPS_ADDITIONS: additions, CAREER_OPS_BATCH_STATE: join(root, 'unused-batch-state.tsv'), CAREER_OPS_PDF_INDEX: '' };
  delete env.CAREER_OPS_DATA_DIR;
  delete env.CAREER_OPS_CODE_ROOT;
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('../merge-tracker.mjs', import.meta.url)), '--allow-headerless'],
      { env, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
    return readFileSync(tracker, 'utf8').split('\n')
      .filter(line => /^\|\s*\d+\s*\|/.test(line))
      .map(line => line.split('|').map(cell => cell.trim()));
  } finally {
    // mkdtempSync creates this exact fixture under tmpdir; no user paths enter it.
    rmSync(root, { recursive: true, force: true });
  }
}

for (const board of cases) {
  test(`${board.name}: extract posting identity and preserve aliases`, () => {
    const expected = { domain: board.domain, id: board.id };
    assert.deepEqual(aggregatorPostingId(board.url), expected);
    assert.deepEqual(aggregatorPostingId(board.alias), expected);
    assert.notDeepEqual(aggregatorPostingId(board.other), expected);
  });

  test(`${board.name}: distinct requisitions do not overwrite the existing evaluation`, () => {
    const rows = mergePair(board.url, board.other);
    assert.equal(rows.length, 2, 'two requisitions need two tracker rows');
    const original = rows.find(cells => cells[1] === '1');
    const added = rows.find(cells => cells[1] === '2');
    assert.equal(original[5], '4.0/5');
    assert.match(original[8], /1-acme\.md/);
    assert.equal(added[5], '4.1/5');
    assert.match(added[8], /2-acme\.md/);
  });

  test(`${board.name}: aliases update one row instead of inserting or skipping`, () => {
    const rows = mergePair(board.url, board.alias);
    assert.equal(rows.length, 1);
    assert.equal(rows[0][5], '4.1/5', 'the new evaluation actually merged');
    assert.match(rows[0][8], /2-acme\.md/);
  });
}

test('Arbeitsagentur: decode references exactly like its liveness API', () => {
  assert.deepEqual(aggregatorPostingId('https://www.arbeitsagentur.de/jobsuche/jobdetail/ABC%252F123'),
    { domain: 'arbeitsagentur.de', id: 'ABC/123' });
  assert.deepEqual(aggregatorPostingId('https://www.arbeitsagentur.de/jobsuche/jobdetail/ABC%2f123'),
    { domain: 'arbeitsagentur.de', id: 'ABC/123' });
  assert.deepEqual(aggregatorPostingId('https://www.arbeitsagentur.de/jobsuche/jobdetail/ABC%2525'),
    { domain: 'arbeitsagentur.de', id: 'ABC%25' });
  assert.equal(aggregatorPostingId('https://www.arbeitsagentur.de/jobsuche/jobdetail/%ZZ'), null);
});

test('WTTJ: scope slugs to their company and do not equate app IDs with website slugs', () => {
  const a = aggregatorPostingId(cases[1].url);
  const otherCompany = aggregatorPostingId(cases[1].url.replace('/acme/', '/another-company/'));
  assert.notEqual(a.id, otherCompany.id);
  assert.notEqual(a.domain, aggregatorPostingId(cases[2].url).domain);
});

test('unknown URL shapes and lookalike hosts provide no guessed identity', () => {
  for (const url of [
    'https://www.arbeitsagentur.de/jobsuche/',
    'https://www.welcometothejungle.com/en/companies/acme/jobs',
    'https://app.welcometothejungle.com/jobs',
    'https://www.ycombinator.com/companies/acme/jobs',
    'https://hv.getro.com/companies/acme/jobs',
    'https://hv.getro.com/companies/acme/jobs/software-engineer',
    'https://notgetro.com/companies/acme/jobs/102316791-software-engineer',
    'https://www.ycombinator.com.evil.example/companies/acme/jobs/trpOGJ5-engineer',
  ]) assert.equal(aggregatorPostingId(url), null, url);
});
