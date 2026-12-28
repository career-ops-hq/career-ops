import { pass, fail } from './helpers.mjs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as archive from '../archive-posting.mjs';

const { archiveExitCode, isStorageError } = archive;

console.log('\narchive-posting — --failures-ok exit code');

const cases = [
  [2, {}, 1, 'failed postings exit 1 without the flag'],
  [2, { failuresOk: true }, 0, 'failed postings exit 0 with the flag'],
  [0, {}, 0, 'no failures exit 0'],
  [0, { failuresOk: true }, 0, 'no failures exit 0 with the flag'],
  [2, { failuresOk: true, storageFailed: 1 }, 1, 'a storage failure exits 1 with the flag'],
];
for (const [failed, opts, want, label] of cases) {
  const got = archiveExitCode(failed, opts);
  if (got === want) pass(label);
  else fail(`${label}: got ${got}`);
}

// jds/ that cannot be created is a fault of this install, not of the posting.
const dir = mkdtempSync(join(tmpdir(), 'archive-storage-'));
writeFileSync(join(dir, 'jds'), '');
let thrown;
try { mkdirSync(join(dir, 'jds'), { recursive: true }); } catch (err) { thrown = err; }
rmSync(dir, { recursive: true, force: true });
if (isStorageError(thrown)) pass('a failed jds/ write is a storage error');
else fail(`not a storage error: ${thrown?.code}`);
if (!isStorageError(new Error('refusing to archive: HTTP 404'))) pass('a refused posting is not a storage error');
else fail('a refused posting counted as a storage error');

// A symlink loop at jds/ and a locked file are faults of this install too.
for (const code of ['ELOOP', 'EBUSY']) {
  if (isStorageError(Object.assign(new Error(code), { code }))) pass(`${code} is a storage error`);
  else fail(`${code} not counted as a storage error`);
}

// A dead browser is a crash of the step, not a posting that cannot be archived.
const gone = () => Promise.reject(new Error('Target page, context or browser has been closed'));
const targets = [{ url: 'https://jobs.example.test/acme/1' }, { url: 'https://jobs.example.test/acme/2' }];
const tally = async connected => archive.archiveTargets({ isConnected: () => connected }, targets, gone);
const alive = await tally(true).catch(() => null);
if (alive?.failed === 2) pass('a closed posting is counted and the next one still runs');
else fail(`live browser: ${JSON.stringify(alive)}`);
const lost = await tally(false).then(() => false, () => true);
if (lost && archive.archiveTargets) pass('a disconnected browser is fatal');
else fail('a disconnected browser was counted as a failed posting');
