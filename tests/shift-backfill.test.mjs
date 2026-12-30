// backfill-shifts.mjs: the shift_* fields of existing reports, read from the
// saved JD (#8281).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readShiftFields } from '../lib/shift-fields.mjs';
import { captureIdentity } from '../jd-capture.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'backfill-shifts.mjs');
const report = (url) => `# Eval\n\n**URL:** ${url}\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: "A"\nscore: 4\n\`\`\`\n`;
const NIGHT = 'MLS. Schedule: Nights 11p-7a.\n';

/** Report 001 has a saved JD, 002 has none, 003 has only a PDF capture, 004 has no Machine Summary. */
function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'shift-backfill-'));
  mkdirSync(join(root, 'reports'));
  mkdirSync(join(root, 'jds'));
  const url = (n) => `https://example.com/job/${n}`;
  const rep = (n, slug) => join(root, 'reports', `00${n}-${slug}-2026-01-01.md`);
  const jd = (n, ext, text) => writeFileSync(join(root, 'jds', `2026-01-01_a_mls_${captureIdentity(url(n))}${ext}`), text);
  writeFileSync(rep(1, 'a'), report(url(1)));
  writeFileSync(rep(2, 'b'), report(url(2)));
  writeFileSync(rep(3, 'c'), report(url(3)));
  writeFileSync(rep(4, 'd'), `# Eval\n\n**URL:** ${url(4)}\n`);
  writeFileSync(join(root, 'reports', '005-RESERVED.md'), 'reserved\n');
  jd(1, '.md', `---\nurl: "${url(1)}"\nsearch_query: "day shift"\n---\n${NIGHT}`);
  jd(3, '.pdf', '%PDF-1.4 Nights 11p-7a');
  jd(4, '.txt', NIGHT);
  return { root, r1: rep(1, 'a'), r2: rep(2, 'b') };
}

function cli(args, root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('CAREER_OPS_')));
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: root, env: { ...env, CAREER_OPS_ROOT: root } });
}

function withWorkspace(name, fn) {
  test(name, async () => {
    const ws = workspace();
    try { await fn(ws); } finally { rmSync(ws.root, { recursive: true, force: true }); }
  });
}

withWorkspace('the dry run counts and writes nothing, apply writes, a second run finds nothing to do', async ({ root, r1 }) => {
  const { backfillShifts } = await import('../backfill-shifts.mjs');
  const before = readFileSync(r1, 'utf8');
  const dry = await backfillShifts(root);
  assert.deepEqual(
    [dry.total, dry.would_write, dry.no_jd, dry.no_machine_summary, dry.written, dry.stated],
    [4, 1, 2, 1, 0, 2],
  );
  assert.deepEqual(dry.by_class, { night: 2 });
  assert.equal(readFileSync(r1, 'utf8'), before);

  const done = await backfillShifts(root, { apply: true });
  assert.equal(done.written, 1);
  const fields = readShiftFields(readFileSync(r1, 'utf8'));
  assert.deepEqual([fields.shift_class, fields.shift_start, fields.shift_end], ['night', '23:00', '07:00']);
  const again = await backfillShifts(root);
  assert.deepEqual([again.would_write, again.unchanged], [0, 1]);
});

withWorkspace('a report that cannot be read is counted and the rest are still filled', async ({ root, r1 }) => {
  const { backfillShifts } = await import('../backfill-shifts.mjs');
  mkdirSync(join(root, 'reports', '000-dir-2026-01-01.md'));
  const done = await backfillShifts(root, { apply: true });
  assert.equal(done.errors.length, 1);
  assert.match(done.errors[0], /000-dir-2026-01-01\.md/);
  assert.equal(readShiftFields(readFileSync(r1, 'utf8')).shift_class, 'night');
  const r = cli([], root);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /000-dir-2026-01-01\.md/);
});

withWorkspace('--apply needs --expect, and a different count writes nothing', ({ root, r1 }) => {
  const before = readFileSync(r1, 'utf8');
  for (const [args, status] of [
    [['--apply'], 2], [['--apply', '--expect', 'one'], 2], [['--apply', '--expect'], 2], [['--expect', '1'], 2],
    [['--aply'], 2], [['--jd', 'x.txt'], 2], [['--apply', '--expect', '4'], 3],
  ]) {
    const r = cli(args, root);
    assert.equal(r.status, status, `${args.join(' ')}: ${describeSpawn(r)}`);
  }
  assert.equal(readFileSync(r1, 'utf8'), before);
  const r = cli(['--apply', '--expect=1', '--json'], root);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(JSON.parse(r.stdout).written, 1);
  assert.equal(readShiftFields(readFileSync(r1, 'utf8')).shift_class, 'night');
});

withWorkspace('--file fills one report from its saved JD, or from the JD file it is given', ({ root, r1, r2 }) => {
  const dry = cli(['--file', r1], root);
  assert.equal(dry.status, 0, describeSpawn(dry));
  assert.match(dry.stdout, /would write.*night/);
  assert.equal(readShiftFields(readFileSync(r1, 'utf8')), null);

  assert.equal(cli(['--file', r1, '--apply'], root).status, 0);
  assert.equal(readShiftFields(readFileSync(r1, 'utf8')).shift_class, 'night');

  const none = cli(['--file', r2, '--apply'], root);
  assert.equal(none.status, 0, describeSpawn(none));
  assert.match(none.stdout, /no saved JD/);
  assert.equal(readShiftFields(readFileSync(r2, 'utf8')), null);

  const jd = join(root, 'given.txt');
  writeFileSync(jd, 'Day shift, 7:00 AM - 3:30 PM.\n');
  assert.equal(cli(['--file', r2, '--jd', jd, '--apply'], root).status, 0);
  assert.equal(readShiftFields(readFileSync(r2, 'utf8')).shift_class, 'day');

  const missing = cli(['--file', join(root, 'reports', '099-none-2026-01-01.md'), '--apply'], root);
  assert.equal(missing.status, 1, describeSpawn(missing));
  assert.match(missing.stderr, /099-none/);
});

withWorkspace('--file and --jd resolve against the data root, not the working folder', ({ root }) => {
  writeFileSync(join(root, 'given.txt'), 'Day shift, 7:00 AM - 3:30 PM.\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('CAREER_OPS_')));
  const run = spawnSync(process.execPath, [SCRIPT, '--file', 'reports/002-b-2026-01-01.md', '--jd', 'given.txt', '--apply'],
    { encoding: 'utf8', cwd: tmpdir(), env: { ...env, CAREER_OPS_ROOT: root } });
  assert.equal(run.status, 0, describeSpawn(run));
  assert.match(run.stdout, /written/);
});

withWorkspace('a summary that cannot be rewritten fails the run and is left untouched', ({ root, r1 }) => {
  writeFileSync(r1, '## Machine Summary\n\n```yaml\n{score: 4}\n```\n');
  const jdFile = join(root, 'night.md');
  writeFileSync(jdFile, NIGHT);
  const before = readFileSync(r1, 'utf8');
  const run = cli(['--apply', '--file', r1, '--jd', jdFile], root);
  assert.equal(run.status, 1, describeSpawn(run));
  assert.match(run.stderr, /report left untouched/);
  assert.equal(readFileSync(r1, 'utf8'), before);
});
