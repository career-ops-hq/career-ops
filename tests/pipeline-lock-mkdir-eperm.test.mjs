// tests/pipeline-lock-mkdir-eperm.test.mjs — a non-EEXIST mkdir refusal is
// contention, not a fatal error (#2777).
//
// mkdir's "someone else already has this" answer is not portable. POSIX gives
// EEXIST; Windows gives EPERM/EACCES when the target is mid-flight, being
// created or removed by another process at that instant. acquirePipelineLock
// used to rethrow anything that was not EEXIST, so on windows-latest one of 30
// concurrent `agent-inbox add` processes died with
//
//   EPERM: operation not permitted, mkdir '…\agent-inbox.md.lock.recover'
//
// and its queued item was never appended. Two earlier attempts at that failure
// raised the retry budget instead (#2506, #2825), because a starving writer and
// a writer killed by EPERM both surface as `kept=29 of 30` and only the second
// one is a crash.
//
// Exercised here with an injected refusal in a folder that can be written, which
// is what the Windows one looks like: nothing is wrong with the folder, only
// with this moment. The contract is that acquisition RETRIES and eventually
// reports a LockTimeoutError naming what it kept hitting, instead of throwing
// the raw errno straight at the caller on the first attempt. A folder that
// really refuses writing is the other case, in tests/dir-lock.test.mjs.

import fs, { mkdtempSync, realpathSync, rmSync } from 'fs';
import { syncBuiltinESMExports } from 'module';
import { tmpdir } from 'os';
import { join } from 'path';
import { pass, fail } from './helpers.mjs';
import { acquirePipelineLock, LockTimeoutError } from '../pipeline-lock.mjs';

console.log('\n🔒 pipeline-lock: a non-EEXIST mkdir refusal is contention, not fatal');

const realMkdir = fs.mkdirSync;
for (const code of ['EPERM', 'EACCES']) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'co-lock-eperm-')));
  const pipelinePath = join(base, 'pipeline.md');
  let refused = 0;
  fs.mkdirSync = (dir, ...rest) => {
    if (!String(dir).startsWith(`${pipelinePath}.lock`)) return realMkdir(dir, ...rest);
    refused++;
    throw Object.assign(new Error(`${code}: operation not permitted, mkdir '${dir}'`), { code, path: String(dir) });
  };
  syncBuiltinESMExports();

  try {
    let thrown = null;
    try {
      await acquirePipelineLock(pipelinePath, { timeoutMs: 300, retryMs: 20, maxWaitMs: 1_500 });
    } catch (err) {
      thrown = err;
    }

    // Two mkdirs are one attempt: the lock and its recover guard.
    if (thrown instanceof LockTimeoutError && refused > 2) {
      pass(`a mkdir refused with ${code} is retried and reported as a lock timeout, not rethrown raw`);
    } else {
      fail(`expected LockTimeoutError after retrying, got ${thrown?.name}: ${thrown?.code ?? ''} ${thrown?.message ?? ''} (${refused} refusals)`);
    }

    // The trade this makes is that a genuine permissions problem on Windows
    // stops failing fast, so the timeout has to carry the reason or it becomes
    // an unexplained hang. Without this the fix would swap one silent failure
    // for another.
    if (thrown?.lastMkdirError === code) {
      pass(`the timeout names the refusal it kept hitting (${code})`);
    } else {
      fail(`timeout did not carry the mkdir errno: lastMkdirError=${JSON.stringify(thrown?.lastMkdirError)}`);
    }
  } finally {
    fs.mkdirSync = realMkdir;
    syncBuiltinESMExports();
    rmSync(base, { recursive: true, force: true });
  }
}
