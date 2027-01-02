/**
 * detect-reposts --retain-days keeps the previous scan-history.tsv.bak when
 * writing the new backup fails.
 *
 * The prune wrote the backup with writeFileSync straight onto `.bak`, which
 * truncates the old backup before the first byte of the new one lands. A full
 * disk part-way through left a cut-off `.bak` where the last complete backup
 * had been. writeFileAtomic (tracker-utils.mjs) writes the new backup to a
 * temp file and renames it over `.bak` only once the write has finished.
 *
 * The child process preloads a stub that fails every write aimed at the
 * backup, direct or staged, after writing a few bytes, the way ENOSPC does.
 */
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, readdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { pathToFileURL } from 'url';
import { spawnSync } from 'child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NODE, ROOT } from './helpers.mjs';
import { exitedNonZero, describeSpawn } from './helpers/describe-spawn.mjs';
import { localToday } from '../lib/local-today.mjs';

const COLS = ['url', 'first_seen', 'portal', 'title', 'company', 'status', 'location'];

function row(url, firstSeen, status = 'added') {
  return [url, firstSeen, 'greenhouse', 'Senior Engineer', 'Acme', status, 'Remote'].join('\t');
}

// Fails any write whose destination names scan-history.tsv.bak: the direct
// write onto `.bak` and the staged `.scan-history.tsv.bak.<pid>...tmp` copy
// alike. Each writes a short prefix first, as a disk that fills mid-write does.
const STUB = `
import fs from 'node:fs';
import { basename } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

const isBackup = (target) => typeof target === 'string' && basename(target).includes('scan-history.tsv.bak');
const noSpace = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
const realWrite = fs.writeFileSync;
const realRead = fs.readFileSync;

fs.writeFileSync = function (target, data, ...rest) {
  if (isBackup(target)) {
    realWrite(target, Buffer.from(data).subarray(0, 8));
    throw noSpace();
  }
  return realWrite.call(this, target, data, ...rest);
};
const realCopy = fs.copyFileSync;
fs.copyFileSync = function (src, dest, ...rest) {
  if (isBackup(dest)) {
    realWrite(dest, realRead(src).subarray(0, 8));
    throw noSpace();
  }
  return realCopy.call(this, src, dest, ...rest);
};
syncBuiltinESMExports();
`;

test('a failed backup write leaves the previous scan-history.tsv.bak whole', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'co-reposts-bak-'));
  try {
    const dataDir = join(sandbox, 'data');
    mkdirSync(dataDir, { recursive: true });
    const historyPath = join(dataDir, 'scan-history.tsv');
    const history = `${[
      COLS.join('\t'),
      row('https://old.example/1', '2020-01-01'),
      row('https://new.example/1', localToday()),
    ].join('\n')}\n`;
    const previousBackup = `${COLS.join('\t')}\n${row('https://earlier.example/1', '2019-06-01')}\n`;
    writeFileSync(historyPath, history, 'utf-8');
    writeFileSync(`${historyPath}.bak`, previousBackup, 'utf-8');

    const stubDir = mkdtempSync(join(tmpdir(), 'co-reposts-stub-'));
    const stubPath = join(stubDir, 'enospc-backup.mjs');
    writeFileSync(stubPath, STUB, 'utf-8');
    try {
      const env = { ...process.env };
      for (const key of Object.keys(env)) {
        if (key.startsWith('CAREER_OPS_')) delete env[key];
      }
      env.CAREER_OPS_ROOT = sandbox;
      const result = spawnSync(NODE, ['--import', pathToFileURL(stubPath).href, join(ROOT, 'detect-reposts.mjs'), '--retain-days', '30'], {
        cwd: sandbox,
        encoding: 'utf-8',
        timeout: 30_000,
        env,
      });

      assert.ok(exitedNonZero(result), `a failed backup must fail the run\n${describeSpawn(result)}`);
      assert.match(`${result.stderr}`, /ENOSPC/, describeSpawn(result));
      assert.equal(readFileSync(`${historyPath}.bak`, 'utf-8'), previousBackup,
        'the previous backup survives a failed backup write');
      assert.equal(readFileSync(historyPath, 'utf-8'), history,
        'scan-history.tsv is not rewritten without a backup');
      assert.deepEqual(readdirSync(dataDir).filter(name => name.endsWith('.tmp')), [],
        'no staged temp file is left behind');
    } finally {
      rmSync(stubDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
