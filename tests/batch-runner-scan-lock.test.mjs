// The scheduled runner releases the shared scan lock before scoring, and scoring
// fetches postings. Each offer holds the lock while it fetches.
import { existsSync, readFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { ROOT, pass, fail, rmSync, getBash } from './helpers.mjs';

console.log('\nBatch: shared scan lock around posting requests');

const src = readFileSync(join(ROOT, 'batch/batch-runner.sh'), 'utf8').replace(/\r\n/g, '\n');
const helpers = src.match(/^board_lock_acquire\(\) \{[\s\S]*?^board_lock_release\(\) \{[\s\S]*?\n\}\n/m)?.[0] ?? '';
const fn = (name) => src.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, 'm'))?.[0] ?? '';
// The trap the runner sets for an offer, with what it calls.
const stop = `${fn('end_processes')}${fn('remove_offer_files')}${fn('stop_offer')}OFFER_TEMP_FILES=()\n`;
const offerTrap = fn('process_offer').match(/^  trap stop_offer .*$/m)?.[0] ?? '';
const check = (name, ok, detail = '') => (ok ? pass(name) : fail(`${name} ${detail}`));

// The requests sit between the two calls, in this order.
const at = (text) => src.indexOf(text);
const order = [at('  if ! board_lock_acquire; then'), at('curl --silent --show-error'), at('liveness_gate_check "$url") ||'),
  at('node "$PROJECT_DIR/fetch-jd.mjs"'), at('node "$PROJECT_DIR/browser-extract.mjs"'), at('  # Release once no request for the posting remains.')];
check('every posting request runs between acquire and release', order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1])), String(order));

const bash = getBash();
if (spawnSync(bash, ['-c', 'command -v flock']).status === 0) {
  const dir = mkdtempSync(join(tmpdir(), 'board-lock-'));
  const lock = join(dir, 'scan.lock');
  const mark = join(dir, 'sent');
  const sh = (body, env = {}) => spawnSync(bash, ['-c', `set -euo pipefail\n${helpers}\n${body}`], {
    env: { ...process.env, LOCK: lock, MARK: mark, CAREER_OPS_SCAN_LOCK_FILE: lock, CAREER_OPS_SCAN_LOCK_WAIT_MINUTES: '', ...env },
    timeout: 30_000,
    killSignal: 'SIGKILL', // the offer trap ignores TERM
  }).status;
  // Another open of the file stands for another process.
  const holder = 'exec 7>>"$LOCK"; flock 7\n';
  try {
    check('the lock is held until release', sh('board_lock_acquire; ! flock -n "$LOCK" true; board_lock_release; flock -n "$LOCK" true') === 0);
    // With the lock held elsewhere and no wait allowed, any attempt to take it fails.
    check('no lock is taken without CAREER_OPS_SCAN_LOCK_FILE',
      sh(`${holder}board_lock_acquire; board_lock_release`, { CAREER_OPS_SCAN_LOCK_FILE: '', CAREER_OPS_SCAN_LOCK_WAIT_MINUTES: '0' }) === 0);
    check('a busy lock gives up after the limit', sh(`${holder}board_lock_acquire`, { CAREER_OPS_SCAN_LOCK_WAIT_MINUTES: '0' }) === 1);
    check('a fraction of a minute is honored', sh(`${holder}board_lock_acquire`, { CAREER_OPS_SCAN_LOCK_WAIT_MINUTES: '0.02' }) === 1);
    check('a lock that cannot be opened is refused', sh('board_lock_acquire', { CAREER_OPS_SCAN_LOCK_FILE: dir }) === 1);
    check('a waiter gets the lock once the holder lets go',
      sh(`${holder}{ sleep 2; flock -u 7; } &\nboard_lock_acquire 7>&-; ! flock -n "$LOCK" true`) === 0);
    // A step timeout sends TERM to the runner's shell while it waits.
    const stopped = sh(`${holder}( sleep 2; kill -TERM $$ ) 7>&- &\n${stop}${offerTrap}\nboard_lock_acquire 7>&-; touch "$MARK"`);
    check('a stop during the wait sends no request', offerTrap !== '' && stopped === 130 && !existsSync(mark), `status ${stopped}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
