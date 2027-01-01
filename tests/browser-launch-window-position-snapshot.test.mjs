import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  snapshotBrowserProcessEnv,
  withWindowPosition,
  __resetBrowserLaunchCacheForTest,
} from '../lib/browser-launch.mjs';

const POS = 'CAREER_OPS_BROWSER_WINDOW_POSITION';

test('the pre-dotenv snapshot keeps CAREER_OPS_BROWSER_WINDOW_POSITION', () => {
  const snap = snapshotBrowserProcessEnv({ [POS]: '200,-100', UNRELATED: 'ignored' }, 'linux');
  assert.deepEqual(snap, { [POS]: '200,-100' });
  const win = snapshotBrowserProcessEnv({ career_ops_browser_window_position: '1,2' }, 'win32');
  assert.deepEqual(win, { [POS]: '1,2' });
});

test('a shell window position survives the snapshot even when .env sets another', () => {
  const root = mkdtempSync(join(tmpdir(), 'co-winpos-snapshot-'));
  try {
    writeFileSync(join(root, '.env'), `${POS}=100,-50\n`);
    __resetBrowserLaunchCacheForTest();
    const shell = snapshotBrowserProcessEnv({ [POS]: ' -3840 , -143 ', UNRELATED: 'ignored' }, 'linux');
    const args = withWindowPosition(['--window-position=0,0', '--a'], { projectRoot: root, processEnv: shell });
    assert.deepEqual(args, ['--a', '--window-position=-3840,-143']);
  } finally {
    __resetBrowserLaunchCacheForTest();
    rmSync(root, { recursive: true, force: true });
  }
});
