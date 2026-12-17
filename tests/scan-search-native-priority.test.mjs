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
  } catch (err) {
    fail(`e2e scan run failed: ${err.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
