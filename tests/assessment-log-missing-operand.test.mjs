// A value-taking flag with no operand must be refused, not given the next flag
// as its value. `add --stale --threshold 70` used to store "--threshold" as the
// stale note, drop the 70, and append that row to the append-only ledger.
import { pass, fail, ROOT, NODE } from './helpers.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

const check = (name, fn) => {
  try { fn(); pass(name); } catch (error) { fail(`${name}: ${error.message}`); }
};

function run(args) {
  const root = mkdtempSync(join(tmpdir(), 'assessment-operand-'));
  try {
    mkdirSync(join(root, 'data'));
    const result = spawnSync(NODE, [join(ROOT, 'assessment-log.mjs'), 'add', ...args], {
      cwd: root, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '' },
    });
    const log = join(root, 'data', 'assessments.tsv');
    return { result, log: existsSync(log) ? readFileSync(log, 'utf8') : null };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const base = ['--company', 'Acme', '--platform', 'eSkill', '--subject', 'Excel'];

check('a value flag followed by another flag is refused and nothing is written', () => {
  const { result, log } = run([...base, '--stale', '--threshold', '70', '--score', '80']);
  assert.ok(exitedNonZero(result), describeSpawn(result, 'expected a missing-operand rejection'));
  assert.match(result.stderr, /--stale requires a value/);
  assert.equal(log, null);
});

check('a trailing value flag with no operand is refused', () => {
  const { result, log } = run([...base, '--proof']);
  assert.ok(exitedNonZero(result), describeSpawn(result, 'expected a missing-operand rejection'));
  assert.match(result.stderr, /--proof requires a value/);
  assert.equal(log, null);
});

check('a normal add still writes its row', () => {
  const { result, log } = run([...base, '--threshold', '70', '--score', '80', '--stale', 'timer ran out']);
  assert.equal(result.status, 0, describeSpawn(result, 'expected add to succeed'));
  assert.match(log, /\tAcme\t-\teSkill\tExcel\t70\t80\ttimer ran out\n/);
});

check('the --flag=value spelling and a "-" operand still work', () => {
  const { result, log } = run([...base, '--threshold=70', '--stale', '-']);
  assert.equal(result.status, 0, describeSpawn(result, 'expected add to succeed'));
  assert.match(log, /\tAcme\t-\teSkill\tExcel\t70\t-\t\n/);
});
