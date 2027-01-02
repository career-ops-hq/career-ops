// portals.yml save_descriptions: a full JD the board already listed is saved to
// jds/ for the new postings; a teaser is not. The real scan runs over a stubbed
// provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ROOT, NODE } from './helpers.mjs';

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CAREER_OPS_')));
const FULL = 'You will design build and operate the services behind our platform. '.repeat(20);
const job = (n, description) => ({ title: 'Engineer', url: `https://builtin.com/job/role/${n}`, company: `Acme ${n}`, location: 'Remote', description });

function scan(setting, args = [], duringFetch = '') {
  const dir = mkdtempSync(join(tmpdir(), 'save-descriptions-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'profile.yml'), '');
    writeFileSync(join(dir, 'portals.yml'), ['title_filter:', '  positive: [Engineer]', ...setting, 'job_boards:', '  - name: Built In', '    provider: builtin', '    builtin:', '      queries: ["engineer"]', '    enabled: true', ''].join('\n'));
    const jobs = [job(1, `<h2>Role</h2><p>${FULL}</p>`), job(2, 'A short teaser of the role.'), job(3, `${FULL}and more...`)];
    writeFileSync(join(dir, 'preload.mjs'), `
import provider from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers', 'builtin.mjs')).href)};
import { writeFileSync } from 'node:fs';
provider.fetch = async () => { ${duringFetch} return ${JSON.stringify(jobs)}; };
provider.enrichDate = async () => {};
globalThis.fetch = async () => { throw new Error('Unexpected network request'); };
`);
    const r = spawnSync(NODE, ['--import', pathToFileURL(join(dir, 'preload.mjs')).href, join(ROOT, 'scan.mjs'), ...args], {
      cwd: dir, encoding: 'utf-8', timeout: 60000,
      env: { ...cleanEnv(), CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: join(dir, 'portals.yml'), CAREER_OPS_PROFILE: join(dir, 'profile.yml'), CAREER_OPS_PIPELINE: '', CAREER_OPS_SCAN_HISTORY: '' },
    });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const jds = join(dir, 'jds');
    return existsSync(jds) ? readdirSync(jds).map((name) => readFileSync(join(jds, name), 'utf-8')) : [];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('save_descriptions: true saves the full description only, as text', () => {
  const files = scan(['save_descriptions: true']);
  assert.equal(files.length, 1);
  assert.match(files[0], /job\/role\/1\n[\s\S]*Acme 1[\s\S]*design build and operate/);
  assert.doesNotMatch(files[0], /<h2>|<p>/);
});

test('a posting another scan added first does not get this scan\'s description', () => {
  const row = '# Pipeline\n\n## Pending\n\n- [ ] https://builtin.com/job/role/1 | Acme 1 | Engineer\n\n## Processed\n';
  const files = scan(['save_descriptions: true'], [], `writeFileSync('data/pipeline.md', ${JSON.stringify(row)});`);
  assert.deepEqual(files, []);
});

test('a posting moved to a rediscovered URL does not take the old description along', async () => {
  const { migrateOfferToUrl, saveListedDescriptions } = await import('../scan.mjs');
  const jds = mkdtempSync(join(tmpdir(), 'save-descriptions-moved-'));
  try {
    const kept = job(1, FULL);
    await saveListedDescriptions([kept, migrateOfferToUrl(job(2, FULL), 'https://builtin.com/job/role/3')], '2026-01-01', jds);
    const files = readdirSync(jds).map((name) => readFileSync(join(jds, name), 'utf-8'));
    assert.equal(files.length, 1);
    assert.match(files[0], /job\/role\/1\n/);
  } finally {
    rmSync(jds, { recursive: true, force: true });
  }
});

test('a NUL in a listed description does not make the capture unreadable', async () => {
  const { saveListedDescriptions } = await import('../scan.mjs');
  const jds = mkdtempSync(join(tmpdir(), 'save-descriptions-nul-'));
  try {
    await saveListedDescriptions([job(1, FULL.replace(' ', ' \u0000'))], '2026-01-01', jds);
    const [name] = readdirSync(jds);
    const saved = readFileSync(join(jds, name), 'utf-8');
    assert.equal(saved.includes('\u0000'), false);
    assert.ok(saved.includes(FULL.trim()), 'the description itself is kept');
  } finally {
    rmSync(jds, { recursive: true, force: true });
  }
});

test('off by default, and never in a dry run', () => {
  assert.deepEqual(scan([]), []);
  assert.deepEqual(scan(['save_descriptions: true'], ['--dry-run']), []);
});
