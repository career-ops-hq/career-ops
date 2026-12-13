import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs';
import { isHermesCli, resolveForcedCli } from '../rank-pipeline.mjs';

test('isHermesCli rejects mixed-case, whitespace, path, and extension variants of hermes', () => {
  for (const variant of ['hermes', 'Hermes', '  HERMES ', '/usr/local/bin/hermes', 'C:\\tools\\hermes.exe', 'hermes.cmd']) {
    assert.equal(isHermesCli(variant), true, `expected ${JSON.stringify(variant)} to be refused as hermes`);
  }
  assert.equal(isHermesCli('claude'), false);
});

test('resolveForcedCli keeps an explicit executable suffix as the bin and the candidate flags', () => {
  for (const name of ['claude.exe', 'Claude.EXE', 'codex.cmd', 'opencode.bat']) {
    const cli = resolveForcedCli(name);
    assert.equal(cli.bin, name, `${name} must be spawned as typed`);
  }
  assert.ok(resolveForcedCli('claude.exe').args('test').includes('--disallowedTools'));
  assert.ok(resolveForcedCli('codex.cmd').args('test').includes('read-only'));
  // Aliases stay canonical, with or without a suffix.
  assert.equal(resolveForcedCli('antigravity').bin, 'agy');
  assert.equal(resolveForcedCli('antigravity.exe').bin, 'agy');
  assert.equal(resolveForcedCli('claude').bin, 'claude');
});

test('resolveForcedCli preserves candidate sandbox/no-tool flags across case, alias, extension, and path variants', () => {
  const claudeUpper = resolveForcedCli('Claude');
  assert.equal(claudeUpper.bin, 'claude');
  assert.ok(claudeUpper.args('test').includes('--disallowedTools'));

  const codexWin = resolveForcedCli('C:\\bin\\codex.exe');
  assert.equal(codexWin.bin, 'C:\\bin\\codex.exe');
  assert.ok(codexWin.args('test').includes('read-only'));

  const opencodePath = resolveForcedCli('/usr/bin/opencode');
  assert.equal(opencodePath.bin, '/usr/bin/opencode');
  assert.ok(opencodePath.env?.OPENCODE_CONFIG_CONTENT);

  const agyAlias = resolveForcedCli('antigravity');
  assert.equal(agyAlias.bin, 'agy');

  const custom = resolveForcedCli('/usr/bin/custom-runner');
  assert.equal(custom.bin, '/usr/bin/custom-runner');
  assert.deepEqual(custom.args('hi'), ['-p', 'hi']);
});

test('rank-pipeline CLI refuses Hermes via CAREER_OPS_RANK_CLI variants and --cli with --url', () => {
  const root = mkdtempSync(join(tmpdir(), 'co-rank-hermes-'));
  try {
    mkdirSync(join(root, 'data'), { recursive: true });
    writeFileSync(join(root, 'data', 'pipeline.md'), '## Pending\n- [ ] https://example.test/1 | Acme | Role\n');

    const envRes = spawnSync(process.execPath, [join(ROOT, 'rank-pipeline.mjs')], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_RANK_CLI: 'Hermes' },
      timeout: 15_000,
    });
    assert.equal(envRes.status, 1);
    assert.match(envRes.stderr, /Hermes is not supported/);

    const urlRes = spawnSync(
      process.execPath,
      [join(ROOT, 'rank-pipeline.mjs'), '--url', 'https://example.test/1', '--cli', '/usr/bin/hermes.exe'],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_RANK_CLI: '' },
        timeout: 15_000,
      },
    );
    assert.equal(urlRes.status, 1);
    assert.match(urlRes.stderr, /Hermes is not supported/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
