import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCareerOpsRoot } from '../path-resolver.mjs';

// The local-parser adapter consumes stdout and discards stderr on success.
// Leave a run-scoped diagnostic so "reachable" never implies a complete feed.
export const pageLog = join(getCareerOpsRoot(), 'data', 'parser-output', 'page-check.log');

export function checkedPages(source, jobs, total, ended, reason = '') {
  const status = ended && jobs.size === total && jobs.size > 0 ? 'complete' : 'partial';
  const line = `${new Date().toISOString()} ${source} ${status} ${jobs.size}/${total} ${reason}`.trim();
  if (process.env.HK_SCOPE_AUDIT === '1') appendFileSync(pageLog, `${line}\n`);
  if (!jobs.size || (status === 'partial' && process.env.HK_SCOPE_AUDIT !== '1')) {
    throw new Error(line);
  }
  return [...jobs.values()];
}
