// The scheduled runner releases the shared scan lock before scoring, and scoring
// prefetches postings. Each of those requests takes the lock for itself.
import { readFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { ROOT, pass, fail, rmSync, getBash } from './helpers.mjs';

console.log('\nBatch: shared scan lock around posting requests');

const src = readFileSync(join(ROOT, 'batch/batch-runner.sh'), 'utf8').replace(/\r\n/g, '\n');
const helper = src.match(/^with_board_lock\(\) \{[\s\S]*?\n\}\n/m)?.[0] ?? '';
const check = (name, ok, detail = '') => (ok ? pass(name) : fail(`${name} ${detail}`));

for (const [name, call] of [
  ['curl prefetch', /\$\{BOARD_LOCK:-\} curl --silent/],
  ['liveness check', /\$\{BOARD_LOCK:-\} liveness_gate_check "\$url"/],
  ['fetch-jd', /\$\{BOARD_LOCK:-\} node "\$PROJECT_DIR\/fetch-jd\.mjs"/],
]) check(`${name} takes the lock`, call.test(src));
check('the call sites go through the helper', /^BOARD_LOCK=with_board_lock$/m.test(src));

const bash = getBash();
if (spawnSync(bash, ['-c', 'command -v flock']).status === 0) {
  const dir = mkdtempSync(join(tmpdir(), 'board-lock-'));
  try {
    // A second, non-blocking attempt fails while the helper holds the lock.
    const probe = (env) => spawnSync(bash, ['-c', `${helper}\nwith_board_lock flock -n "$LOCK" true`], {
      env: { ...process.env, LOCK: join(dir, 'scan.lock'), ...env },
    }).status;
    check('the lock is held during the request', probe({ CAREER_OPS_SCAN_LOCK_FILE: join(dir, 'scan.lock') }) === 1);
    check('no lock is taken without CAREER_OPS_SCAN_LOCK_FILE', probe({ CAREER_OPS_SCAN_LOCK_FILE: '' }) === 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
