// tests/scan-search-native-priority.test.mjs — a native employer result is
// evaluated before a --search-queries hit on the same URL.
import { pass, fail, ROOT, NODE } from './helpers.mjs';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';

console.log('\nscan.mjs — native employer results win over search hits');

if (process.platform === 'win32') {
  pass('skipped: the fake claude is a shebang script');
} else {
  const dir = mkdtempSync(join(tmpdir(), 'scan-search-native-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'applications.md'), '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n');
    writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n');
    const portals = join(dir, 'portals.yml');
    writeFileSync(portals, `title_filter:
  positive:
    - "Platform"
search_queries:
  - name: Lever Platform
    query: 'site:jobs.lever.co "Platform"'
    enabled: true
tracked_companies:
  - name: Acme Co
    careers_url: https://acme.example/careers
    parser:
      command: node
      script: tests/fixtures/slow-native-employer.mjs
`);
    const childEnv = { ...process.env };
    for (const k of Object.keys(childEnv)) if (k.toUpperCase().startsWith('CAREER_OPS_')) delete childEnv[k];
    execFileSync(NODE, [join(ROOT, 'scan.mjs'), '--search-queries'], {
      cwd: dir,
      env: { ...childEnv, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals,
        CAREER_OPS_CLAUDE_BIN: join(ROOT, 'tests', 'fixtures', 'fake-claude-websearch.mjs') },
      encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const hist = readFileSync(join(dir, 'data', 'scan-history.tsv'), 'utf-8').split('\n')
      .find((l) => l.startsWith('https://jobs.lever.co/acmeco/platform-director-fixture')) || '';
    const portal = hist.split('\t')[2] || '';
    if (portal && !/^websearch/.test(portal)) pass(`the shared URL is recorded from the native employer (${portal})`);
    else fail(`the shared URL was claimed by the search hit: ${JSON.stringify(hist)}`);
    const searched = readFileSync(join(dir, 'data', 'scan-history.tsv'), 'utf-8').split('\n')
      .some((l) => l.startsWith('https://careers.other.example/jobs/platform-fixture\t'));
    if (searched) pass('the search ran beside the native employer');
    else fail('no search hit was recorded, so the priority check proves nothing');
  } catch (err) {
    fail(`e2e scan run failed: ${err.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The employer's location rejection also binds a search hit on the same URL,
// which carries its own, passing location.
if (process.platform !== 'win32') {
  const dir = mkdtempSync(join(tmpdir(), 'scan-search-veto-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n');
    const portals = join(dir, 'portals.yml');
    writeFileSync(portals, `title_filter:
  positive:
    - "Platform"
location_filter:
  allow:
    - "Remote"
search_queries:
  - name: Lever Platform
    query: 'site:jobs.lever.co "Platform"'
    enabled: true
tracked_companies:
  - name: Acme Co
    careers_url: https://acme.example/careers
    parser:
      command: node
      script: tests/fixtures/slow-native-employer.mjs
`);
    const childEnv = { ...process.env };
    for (const k of Object.keys(childEnv)) if (k.toUpperCase().startsWith('CAREER_OPS_')) delete childEnv[k];
    execFileSync(NODE, [join(ROOT, 'scan.mjs'), '--search-queries'], {
      cwd: dir,
      env: { ...childEnv, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals, CO_TEST_NATIVE_LOCATION: 'Berlin, Germany',
        CAREER_OPS_CLAUDE_BIN: join(ROOT, 'tests', 'fixtures', 'fake-claude-websearch.mjs') },
      encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const queued = readFileSync(join(dir, 'data', 'pipeline.md'), 'utf-8').split('\n')
      .filter((l) => l.startsWith('- [ ] ')).map((l) => l.split(' ')[3]);
    if (!queued.some((url) => url === 'https://jobs.lever.co/acmeco/platform-director-fixture')) pass('a posting the employer location rejected stays rejected when a search hit repeats it');
    else fail(`a posting the employer location rejected did not stay rejected when a search hit repeated it: ${JSON.stringify(queued)}`);
    if (queued.some((url) => url === 'https://careers.other.example/jobs/platform-fixture')) pass('a search hit with no employer rejection is still queued');
    else fail(`the unvetoed search hit is missing: ${JSON.stringify(queued)}`);
    const aggregator = queued.find((url) => /\/\/www\.(linkedin|indeed|glassdoor)\.com\//.test(url));
    if (aggregator) fail(`an aggregator search hit must be rejected, not queued: ${aggregator}`);
    else pass('a LinkedIn, Indeed, or Glassdoor search hit is rejected while the employer-site hit stays');
  } catch (err) {
    fail(`e2e scan run failed: ${err.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The rejection binds the posting, so another spelling of its URL is vetoed too.
// The first pass, with no employer to reject it, proves the search hit is queued.
if (process.platform !== 'win32') for (const employer of [false, true]) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-search-respelled-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n');
    const portals = join(dir, 'portals.yml');
    writeFileSync(portals, `title_filter:
  positive:
    - "Platform"
location_filter:
  allow:
    - "Remote"
search_queries:
  - name: Lever Platform
    query: 'site:jobs.lever.co "Platform"'
    enabled: true
${employer ? `tracked_companies:
  - name: Acme Co
    careers_url: https://acme.example/careers
    parser:
      command: node
      script: tests/fixtures/slow-native-employer.mjs
` : ''}`);
    const childEnv = { ...process.env };
    for (const k of Object.keys(childEnv)) if (k.toUpperCase().startsWith('CAREER_OPS_')) delete childEnv[k];
    execFileSync(NODE, [join(ROOT, 'scan.mjs'), '--search-queries'], {
      cwd: dir,
      env: { ...childEnv, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals, CO_TEST_NATIVE_LOCATION: 'Berlin, Germany',
        CO_TEST_NATIVE_URL: 'https://boards.greenhouse.io/acme/jobs/123', CO_TEST_CLAUDE_URL: 'https://job-boards.greenhouse.io/acme/jobs/123',
        CAREER_OPS_CLAUDE_BIN: join(ROOT, 'tests', 'fixtures', 'fake-claude-websearch.mjs') },
      encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const queued = readFileSync(join(dir, 'data', 'pipeline.md'), 'utf-8').split('\n')
      .filter((l) => l.startsWith('- [ ] ')).map((l) => l.split(' ')[3]);
    if (!employer) {
      if (queued.some((url) => url === 'https://job-boards.greenhouse.io/acme/jobs/123')) pass('the respelled search hit is queued when no employer rejects it');
      else fail(`the respelled search hit was not queued on its own: ${JSON.stringify(queued)}`);
    } else if (!queued.some((url) => url.endsWith('/acme/jobs/123'))) pass('an employer location rejection holds for another spelling of the posting URL');
    else fail(`a respelled posting the employer location rejected was queued: ${JSON.stringify(queued)}`);
  } catch (err) {
    fail(`e2e scan run failed: ${err.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A failed claude run is named by how it ended: Node's own message repeats the
// command line, and that holds the search text.
if (process.platform !== 'win32') {
  const { makeWebsearchProvider } = await import('../lib/websearch-queries.mjs');
  const saved = { bin: process.env.CAREER_OPS_CLAUDE_BIN, fail: process.env.CO_TEST_CLAUDE_FAIL };
  process.env.CAREER_OPS_CLAUDE_BIN = join(ROOT, 'tests', 'fixtures', 'fake-claude-websearch.mjs');
  process.env.CO_TEST_CLAUDE_FAIL = 'not logged in';
  try {
    const target = { name: 'search: x', searchName: 'x', query: 'private search words' };
    const message = await makeWebsearchProvider({ log: () => {} }).fetch(target).then(() => 'no error', (err) => err.message);
    if (/exit code 1/.test(message) && !message.includes('private search words')) pass('a failed search does not repeat the search text');
    else fail(`a failed search reports ${JSON.stringify(message)}`);
  } finally {
    for (const [name, value] of [['CAREER_OPS_CLAUDE_BIN', saved.bin], ['CO_TEST_CLAUDE_FAIL', saved.fail]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
}
