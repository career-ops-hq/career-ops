// #10610: the scanner names the keyword that matched a title, so Explore can
// label each card with it instead of working it out again.
//
// The six titles and keywords are the issue's table. The sweep runs for real
// against a stubbed Ashby board: the only substitution is the provider's fetch.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pass, fail, rmSync, ROOT, NODE } from './helpers.mjs';

console.log('\nscan-ats-full — matched title keyword in --json and live offer lines');

const CASES = [
  { title: 'Data Analyst', keyword: 'data' },
  { title: 'TECNICO CONTROL DE PRODUCCION', keyword: 'Producción' },
  { title: 'Support Intern', keyword: 'word:intern' },
  { title: 'Agentic Platform Lead', keyword: 'stem:agent' },
  { title: 'Director of Engineering', keyword: 'director + engineering' },
  { title: 'Maintenance Manager', keyword: 'Manager' },
];

const POSITIVE = ['data', 'Producción', 'word:intern', 'stem:agent', 'director + engineering', 'AI', 'Manager'];

const PORTALS = `title_filter:\n  positive:\n${POSITIVE.map((k) => `    - ${JSON.stringify(k)}`).join('\n')}\n`;

function childEnv(dir) {
  return {
    ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PROFILE: '',
    CAREER_OPS_PORTALS: '', CAREER_OPS_PIPELINE: '', CAREER_OPS_SCAN_HISTORY: '',
    CAREER_OPS_TRACKER: '', CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0', CAREER_OPS_HOST_PACING: '0',
  };
}

function prepare(dir) {
  writeFileSync(join(dir, 'portals.yml'), PORTALS, 'utf-8');
  mkdirSync(join(dir, 'data', 'cache', 'ats-companies'), { recursive: true });
  writeFileSync(join(dir, 'data', 'cache', 'ats-companies', 'ashby.json'), JSON.stringify(['sandbox-co-0']), 'utf-8');
  writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n## Pendientes\n', 'utf-8');
  const preload = join(dir, 'preload.mjs');
  const jobs = CASES.map((c, i) => ({
    title: c.title, url: `https://jobs.ashbyhq.com/sandbox/${i + 1}`,
    company: 'Sandbox Co', location: 'Remote',
  }));
  writeFileSync(preload, `
import provider from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers', 'ashby.mjs')).href)};
provider.fetchListing = undefined;
provider.fetch = async () => ${JSON.stringify(jobs)};
globalThis.fetch = async () => { throw new Error('Unexpected network request'); };
`, 'utf-8');
  return preload;
}

function check(label, ok, detail = '') {
  if (ok) pass(label); else fail(`${label}${detail ? `: ${detail}` : ''}`);
}

const expected = Object.fromEntries(CASES.map((c) => [c.title, c.keyword]));

{
  const dir = mkdtempSync(join(tmpdir(), 'ats-full-matched-keyword-'));
  try {
    const preload = prepare(dir);
    const r = spawnSync(NODE, [
      '--import', pathToFileURL(preload).href, join(ROOT, 'scan-ats-full.mjs'),
      '--ats', 'ashby', '--limit', '1', '--since', '7', '--include-undated', '--dry-run', '--json',
    ], { cwd: dir, encoding: 'utf-8', timeout: 30_000, env: childEnv(dir) });
    let out = {};
    try { out = JSON.parse(r.stdout); } catch { /* reported below */ }
    const got = Object.fromEntries((out.offers || []).map((o) => [o.title, o.matchedKeyword]));
    const okJson = r.status === 0
      && CASES.every((c) => got[c.title] === c.keyword);
    check('--json offers carry matchedKeyword for all six titles', okJson,
      `status=${r.status} got=${JSON.stringify(got)} expected=${JSON.stringify(expected)}\n${(r.stderr || '').slice(-600)}`);

    const live = (r.stderr || '').split(/\r?\n/)
      .filter((l) => l.includes('"kind":"offer"'))
      .map((l) => { try { return JSON.parse(l.slice(l.indexOf('{'))); } catch { return null; } })
      .filter(Boolean);
    const gotLive = Object.fromEntries(live.map((o) => [o.title, o.matchedKeyword]));
    const okLive = live.length === CASES.length
      && CASES.every((c) => gotLive[c.title] === c.keyword);
    check('live offer lines carry matchedKeyword for all six titles', okLive,
      `live=${JSON.stringify(gotLive)}\n${(r.stderr || '').slice(-600)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
