import { pass, fail } from './helpers.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

console.log('\narchive-posting — --pipeline reads the CAREER_OPS_PIPELINE inbox');

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'archive-posting.mjs');
const root = mkdtempSync(join(tmpdir(), 'career-ops-archive-lane-'));
try {
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'data', 'pipeline.md'), '- [ ] https://jobs.example.com/default | Acme | Default\n');
  const lane = join(root, 'data', 'lane.md');
  writeFileSync(lane, '- [ ] https://jobs.example.com/lane | Globex | Lane\n');
  const run = spawnSync(process.execPath, [script, '--pipeline', '--dry-run'], {
    encoding: 'utf8',
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_PIPELINE: lane },
  });
  const out = `${run.stdout}${run.stderr}`;
  // The dry run prints each posting it processes on its own line. Compared as
  // whole lines, so no URL is ever matched as a substring.
  const lines = out.split(/\r?\n/).map((line) => line.trim());
  const processed = (name) => lines.some((line) => line === `🔗  https://jobs.example.com/${name}`);
  if (run.status === 0 && !run.error && processed('lane') && !processed('default')) pass('archive --pipeline reads the lane inbox');
  else fail(`archive --pipeline read the wrong inbox: ${out.slice(0, 300)}`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
