import { join } from 'node:path';
import { tryAcquireDirLockSync } from './dir-lock.mjs';

// Commute 0.2 writes both outputs relative to its working directory.
export function lockCommute(root) {
  const lock = tryAcquireDirLockSync(join(root, 'data', 'commute.tsv.lock'), {
    staleMs: 60_000, createParent: true,
  });
  if (!lock) throw new Error('Another commute ingest is running. Retry when it finishes.');
  return lock;
}
