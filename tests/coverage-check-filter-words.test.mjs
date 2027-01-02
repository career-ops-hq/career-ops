import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diagnose, entryTitleFilter } from '../coverage-check.mjs';
import { NODE, ROOT } from './helpers.mjs';

const providers = new Map([
  ['greenhouse', { id: 'greenhouse', fetch() {}, detect: (e) => /greenhouse\.io/.test(e.careers_url || '') }],
]);

test('diagnose cleans global title_filter, title_filter_full, and location_filter lists', () => {
  const config = {
    title_filter: { positive: ['-', 'Rust', 'rust'], negative: ['-', '&', 'Intern'] },
    title_filter_full: { positive: ['-', 'Solidity'] },
    location_filter: { block: '-', allow: ['-', 'Remote'] },
  };
  const entries = [
    { name: 'Acme', careers_url: 'https://job-boards.greenhouse.io/acme' },
  ];
  const ctx = {
    config,
    entries,
    providers,
    history: new Map(),
    historyCompanies: new Map(),
    pipelineText: '',
    datasets: new Map([['greenhouse', new Set(['zeta'])]]),
  };

  // A stray "-" in positive/negative must not match or veto hyphenated titles.
  const kept = diagnose({
    url: 'https://job-boards.greenhouse.io/acme/jobs/1',
    company: 'Acme',
    title: 'Rust - Backend Engineer',
    location: 'Remote - US',
  }, ctx);
  assert.equal(kept.gap, 'tracked-not-seen');

  const droppedTitle = diagnose({
    url: 'https://job-boards.greenhouse.io/acme/jobs/2',
    company: 'Acme',
    title: 'Product - Manager',
    location: 'Remote - US',
  }, ctx);
  assert.equal(droppedTitle.gap, 'tracked-title-filter');

  // Reverse-sweep evidence uses cleaned title_filter_full too.
  const untracked = diagnose({
    url: 'https://job-boards.greenhouse.io/zeta/jobs/3',
    company: 'Zeta',
    title: 'Product - Manager',
    location: 'Remote',
  }, ctx);
  assert.equal(untracked.gap, 'untracked');
  assert.ok(untracked.evidence.includes('title_filter_full drops this title in the reverse sweep'));
});

test('entryTitleFilter and diagnose clean per-company title_filter before inheriting global positives', () => {
  const config = {
    title_filter: { positive: ['-', 'Rust'], negative: ['Intern'] },
  };
  const entries = [
    { name: 'Studio', careers_url: 'https://job-boards.greenhouse.io/studio', title_filter: { positive: ['Designer', 'designer'], negative: ['-', 'Intern'] } },
    { name: 'Inherit', careers_url: 'https://job-boards.greenhouse.io/inherit', title_filter: { positive: ['-'], negative: ['Temp'] } },
  ];
  const ctx = {
    config,
    entries,
    providers,
    history: new Map(),
    historyCompanies: new Map(),
    pipelineText: '',
    datasets: new Map(),
  };

  assert.deepEqual(entryTitleFilter(entries[0], config.title_filter), {
    positive: ['Designer'],
    negative: ['Intern'],
  });
  assert.deepEqual(entryTitleFilter(entries[1], config.title_filter), {
    positive: ['Rust'],
    negative: ['Temp'],
  });

  // Studio drops "-" from negative, so hyphenated Designer titles pass.
  assert.equal(diagnose({
    url: 'https://job-boards.greenhouse.io/studio/jobs/1',
    company: 'Studio',
    title: 'Designer - UX',
    location: '',
  }, ctx).gap, 'tracked-not-seen');

  // Inherit drops "-" from positive, so it falls back to global "Rust" instead of matching any "-".
  assert.equal(diagnose({
    url: 'https://job-boards.greenhouse.io/inherit/jobs/1',
    company: 'Inherit',
    title: 'Rust Engineer',
    location: '',
  }, ctx).gap, 'tracked-not-seen');
  assert.equal(diagnose({
    url: 'https://job-boards.greenhouse.io/inherit/jobs/2',
    company: 'Inherit',
    title: 'Product - Manager',
    location: '',
  }, ctx).gap, 'tracked-title-filter');
  assert.equal(diagnose({
    url: 'https://job-boards.greenhouse.io/inherit/jobs/3',
    company: 'Inherit',
    title: 'Rust Engineer Temp',
    location: '',
  }, ctx).gap, 'tracked-title-filter');
});

test('CLI coverage-check.mjs applies cleanScanConfig to portals.yml including per-company filters', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'co-cov-clean-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'data'), { recursive: true });
  const portalsYaml = `title_filter:
  positive: ["-", "Engineer", "engineer"]
  negative: ["-", "&", "Intern"]
location_filter:
  block: "-"
  allow: ["-", "Remote"]
tracked_companies:
  - name: Studio
    careers_url: https://job-boards.greenhouse.io/studio
    title_filter: &entry
      positive: ["Designer", "designer"]
      negative: ["-", "Intern"]
  - name: Inherit
    careers_url: https://job-boards.greenhouse.io/inherit
    title_filter:
      positive: ["-"]
      negative: ["Temp"]
`;
  writeFileSync(join(dir, 'portals.yml'), portalsYaml);

  const runCli = (url, company, title, location = 'Remote - EU') => {
    const res = spawnSync(
      NODE,
      [join(ROOT, 'coverage-check.mjs'), url, '--company', company, '--title', title, '--location', location, '--json'],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 60000,
        env: {
          ...process.env,
          CAREER_OPS_ROOT: dir,
          CAREER_OPS_PORTALS: '',
          CAREER_OPS_DATA_DIR: '',
          CAREER_OPS_SCAN_HISTORY: '',
          CAREER_OPS_PIPELINE: '',
          CAREER_OPS_TRACKER: '',
        },
      },
    );
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };

  assert.equal(runCli('https://job-boards.greenhouse.io/studio/jobs/1', 'Studio', 'Designer - UX').gap, 'tracked-not-seen');
  assert.equal(runCli('https://job-boards.greenhouse.io/inherit/jobs/1', 'Inherit', 'Engineer - Platform').gap, 'tracked-not-seen');
  assert.equal(runCli('https://job-boards.greenhouse.io/inherit/jobs/2', 'Inherit', 'Product - Manager').gap, 'tracked-title-filter');
  assert.equal(runCli('https://job-boards.greenhouse.io/inherit/jobs/3', 'Inherit', 'Engineer Temp').gap, 'tracked-title-filter');
  assert.equal(readFileSync(join(dir, 'portals.yml'), 'utf8'), portalsYaml);
});
