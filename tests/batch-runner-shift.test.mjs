// The batch runner's two shift steps (#8281): the `Parsed shift:` line in the
// worker's job message, and the shift_* fields in the report it wrote. The bash
// functions are taken from batch-runner.sh, so the test cannot drift from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { readShiftFields } from '../lib/shift-fields.mjs';

const SRC = readFileSync(join(ROOT, 'batch/batch-runner.sh'), 'utf8').replace(/\r\n/g, '\n');
const slash = (p) => p.replace(/\\/g, '/');
const REPORT = '# Acme\n\n## Machine Summary\n\n```yaml\ncompany: "Acme"\nscore: 4\n```\n';
const NIGHT = 'MLS. Schedule: Nights 11p-7a.\n';

function run(name, args, { root, project = ROOT }) {
  const fn = SRC.match(new RegExp(`\\n${name}\\(\\) \\{[\\s\\S]*?\\n\\}\\n`));
  assert.ok(fn, `${name}() is missing from batch-runner.sh`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('CAREER_OPS_')));
  const r = spawnSync(getBash(), ['-c', `set -euo pipefail\n${fn[0]}\n${name} "$@"`, 'harness', ...args.map(slash)], {
    encoding: 'utf8',
    env: { ...env, PROJECT_DIR: slash(project), REPORTS_DIR: slash(join(root, 'reports')), CAREER_OPS_ROOT: root },
  });
  assert.equal(r.status, 0, describeSpawn(r));
  return r.stdout;
}

function withRoot(name, fn) {
  test(name, () => {
    const root = mkdtempSync(join(tmpdir(), 'batch-shift-'));
    try {
      mkdirSync(join(root, 'reports'));
      mkdirSync(join(root, 'config'));
      const jd = join(root, 'batch-jd-1');
      writeFileSync(jd, NIGHT);
      fn({ root, jd });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

withRoot('a shift rule in the profile gives the worker the parsed shift', ({ root, jd }) => {
  assert.equal(run('parsed_shift_note', [jd], { root }), '', 'no profile, no line');
  writeFileSync(join(root, 'config', 'profile.yml'), 'dealbreakers:\n  - 1st shift only\n');
  assert.match(run('parsed_shift_note', [jd], { root }), /^Parsed shift: night\. .*Nights 11p-7a.*1st shift only/);
  writeFileSync(jd, '');
  assert.equal(run('parsed_shift_note', [jd], { root }), '', 'the worker fetches the JD itself');
});

withRoot('the report of the offer gets the shift of the JD the worker read', ({ root, jd }) => {
  const mine = join(root, 'reports', '042-acme-2026-01-01.md');
  const other = join(root, 'reports', '043-acme-2026-01-01.md');
  writeFileSync(mine, REPORT);
  writeFileSync(other, REPORT);
  run('fill_report_shift', ['042', jd], { root });
  assert.equal(readShiftFields(readFileSync(mine, 'utf8')).shift_class, 'night');
  assert.equal(readFileSync(other, 'utf8'), REPORT);
  // The text a worker fetched and cleaned itself is the one it evaluated.
  writeFileSync(`${jd}.clean.txt`, 'Day shift.\n');
  run('fill_report_shift', ['042', jd], { root });
  assert.equal(readShiftFields(readFileSync(mine, 'utf8')).shift_class, 'day');
});

withRoot('no JD, no report, or an install without the scripts changes nothing and fails nothing', ({ root, jd }) => {
  run('fill_report_shift', ['042', jd], { root });
  const mine = join(root, 'reports', '042-acme-2026-01-01.md');
  writeFileSync(mine, REPORT);
  run('fill_report_shift', ['042', jd], { root, project: root });
  assert.equal(run('parsed_shift_note', [jd], { root, project: root }), '');
  writeFileSync(jd, '');
  run('fill_report_shift', ['042', jd], { root });
  assert.equal(readFileSync(mine, 'utf8'), REPORT);
});

test('the runner adds the line outside match mode and fills the report before it deletes the JD', () => {
  assert.match(SRC, /if \[\[ "\$\{MODE:-full\}" != "match" \]\]; then\n\s+shift_note=\$\(parsed_shift_note "\$jd_file"\)/);
  const fill = SRC.indexOf('fill_report_shift "$report_num" "$jd_file"');
  assert.ok(fill > 0 && fill < SRC.indexOf('if archive_guarded_jd "$report_num" "$jd_file"; then'));
  assert.match(readFileSync(join(ROOT, 'batch/batch-prompt.md'), 'utf8'), /`Parsed shift:` line/);
});
