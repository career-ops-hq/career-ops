// tests/company-funded-report-location.test.mjs — the funding report is not an
// evaluation report, so it must not be written to reports/.
//
// check-jd-archive.mjs (and so verify-pipeline.mjs) reads every .md in reports/
// as an evaluation, and warned that funded-companies-{date}.md had no archived
// job description after every run.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'company-funded-report-location-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));

// Every source answers with an empty feed, so the run never touches the network.
const OFFLINE = 'data:text/javascript,globalThis.fetch=async()=>new Response("<rss></rss>")';

test('a run writes its JSON and Markdown under output/ and nothing under reports/', () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, ['--import', OFFLINE, join(ROOT, 'company-funded.mjs'), '--sources', 'techcrunch'], { cwd: root, encoding: 'utf-8', env, timeout: 30_000 });
  assert.equal(r.status, 0, describeSpawn(r));

  const written = readdirSync(join(root, 'output')).sort();
  assert.equal(written.length, 2, written.join(', '));
  assert.match(written[0], /^funded-companies-\d{4}-\d{2}-\d{2}\.json$/);
  assert.match(written[1], /^funded-companies-\d{4}-\d{2}-\d{2}\.md$/);
  assert.equal(existsSync(join(root, 'reports')), false);
});
