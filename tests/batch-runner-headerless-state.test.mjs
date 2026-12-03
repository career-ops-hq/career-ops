import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { ROOT, rmSync, getBash } from './helpers.mjs';

const runner = readFileSync(join(ROOT, 'batch/batch-runner.sh'), 'utf8').replace(/\r\n/g, '\n');
const functionCode = (name) => {
  const match = runner.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'));
  assert.ok(match, `runner function ${name}`);
  return match[0];
};

const work = mkdtempSync(join(tmpdir(), 'career-batch-headerless-'));
try {
  const stateFile = join(work, 'batch-state.tsv');
  const header = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries';
  const row = '1\thttps://example.test/1\tcompleted\tstart\tend\t001\t4.0\t-\t0';
  writeFileSync(stateFile, `${row}\n`);
  const script = `set -euo pipefail
STATE_FILE="$STATE_FILE_FOR_TEST"
STATE_FILE_MODE=644
${functionCode('init_state')}
${functionCode('update_state_unlocked')}
init_state
update_state_unlocked 1 https://example.test/1 completed start end 001 4.0 - 0
update_state_unlocked 1 https://example.test/1 completed start end 001 4.0 - 0
`;
  execFileSync(getBash(), ['-c', script], {
    env: { ...process.env, STATE_FILE_FOR_TEST: stateFile },
    encoding: 'utf8',
    timeout: 30000,
  });

  const actual = readFileSync(stateFile, 'utf8');
  assert.equal(actual, `${header}\n${row}\n`, `headerless state should be repaired before updates; actual state:\n${actual}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
