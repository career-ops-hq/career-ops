import { pass, fail, ROOT, NODE } from './helpers.mjs';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync,mkdirSync,} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';
console.log('\nscan.mjs — unresolved Workday locations are held for the next scan');

const TRACKER = `# Applications Tracker
| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
`;

const JOB_URL = 'https://boards.example.com/fixture/3001';


function makePortals(fixture, blockedLocation) {
  return `title_filter:
  positive:
    - "Strategic Finance"

location_filter:
  block:
    - "${blockedLocation}"

tracked_companies:
  - name: Fixture Defense
    careers_url: https://boards.example.com/fixture
    parser:
      command: node
      script: tests/fixtures/${fixture}
`;
}


const unresolvedPortals = makePortals(
  'workday-unresolved-location.mjs',
  '6 Locations',
);

const resolvedPortals = makePortals(
  'workday-resolved-location.mjs',
  'Nowhere',
);

const ENV_PATHS = [
  'CAREER_OPS_PORTALS',
  'CAREER_OPS_PROFILE',
  'CAREER_OPS_PIPELINE',
  'CAREER_OPS_SCAN_HISTORY',
  'CAREER_OPS_ROOT',
  'CAREER_OPS_DATA_DIR',
];

// Create an isolated directory for each test scenario.
function createTestEnvironment(portalsYaml) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-workday-unresolved-'));
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(
    join(dir, 'data', 'applications.md'),
    TRACKER,
  );
  const portals = join(dir, 'portals.yml');
  writeFileSync(portals, portalsYaml);
  return { dir, portals };
}

// Run the scanner without picking up paths from the real environment.
function runScan(dir, portals) {
  const env = { ...process.env };
  for (const name of ENV_PATHS) {
    delete env[name];
  }
  return execFileSync(NODE, [join(ROOT, 'scan.mjs')], {
    cwd: dir,
    env: {
      ...env,
      CAREER_OPS_ROOT: dir,
      CAREER_OPS_PORTALS: portals,
    },
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// Read the scan history and extract the fields needed by these tests.
function getHistoryRows(dir) {
  const file = join(dir, 'data', 'scan-history.tsv');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf-8')
    .split('\n')
    .slice(1)
    .filter(Boolean)
    .map((line) => {
      const [url, , , title, company, status = 'added'] = line.split('\t');
      return { url, title, company, status };
    });
}

function getPipelineUrls(markdown) {
  return new Set(
    markdown
      .split('\n')
      .map((line) =>
        line.match(/^\s*- \[[ x]\]\s+(https?:\/\/[^\s|]+)/)?.[1]
      )
      .filter(Boolean),
  );
}

{
  const { dir, portals } = createTestEnvironment(unresolvedPortals);

  try {
    // First scan: location is still unresolved.
    runScan(dir, portals);
    const firstRows = getHistoryRows(dir).filter(
      (row) => row.url === JOB_URL,
    );
    const firstPipeline = existsSync(join(dir, 'data', 'pipeline.md'))
      ? readFileSync(join(dir, 'data', 'pipeline.md'), 'utf-8')
      : '';
    if (firstRows.length === 0) {
      pass('unresolved location is not added to scan history');
    } else {
      fail(`unresolved posting was recorded: ${JSON.stringify(firstRows.map((row) => row.status))}`);
    }

    if (!getPipelineUrls(firstPipeline).has(JOB_URL)) {
      pass('unresolved posting is not added to pipeline.md');
    } else {
      fail('unresolved posting was added to pipeline.md');
    }

    // Second scan: the same posting now has a resolved location.
    writeFileSync(portals, resolvedPortals);
    runScan(dir, portals);

    const secondRows = getHistoryRows(dir).filter(
      (row) => row.url === JOB_URL,
    );

    if (secondRows.length === 1 && secondRows[0].status === 'added') {
      pass('posting is processed once its location is resolved');
    } else {
      fail(`unexpected history rows for resolved posting: ${JSON.stringify(secondRows.map((row) => row.status))}`);
    }

    const secondPipeline = existsSync(join(dir, 'data', 'pipeline.md'))
      ? readFileSync(join(dir, 'data', 'pipeline.md'), 'utf-8')
      : '';

    if (getPipelineUrls(secondPipeline).has(JOB_URL)) {
      pass('resolved posting is added to pipeline.md');
    } else {
      fail('resolved posting was not added to pipeline.md');
    }
  } catch (err) {
    fail(`unresolved-location test failed: ${err.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}