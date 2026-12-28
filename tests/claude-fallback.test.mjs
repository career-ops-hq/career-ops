// tests/claude-fallback.test.mjs: a `claude` call that hits the usage limit
// retries once on CLAUDE_CODE_OAUTH_TOKEN_FALLBACK and keeps using it until the
// reset time the primary printed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT, getBash } from './helpers.mjs';
import { isUsageLimitText, parseResetMs } from '../lib/claude-fallback.mjs';

const skip = process.platform === 'win32' ? 'the fake CLI is a POSIX shebang script' : false;
const WRAPPER = join(ROOT, 'scripts', 'claude-fallback.mjs');
const LIMIT = "You've hit your weekly limit · resets 3pm (UTC)";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'claude-fallback-'));
  const calls = join(dir, 'calls.log');
  const fake = join(dir, 'claude');
  writeFileSync(fake, `#!${process.execPath}
const fs = require('fs');
const t = process.env.CLAUDE_CODE_OAUTH_TOKEN;
if (process.env.CLAUDE_CODE_OAUTH_TOKEN_FALLBACK) throw new Error('the fallback variable reached the CLI');
fs.appendFileSync(${JSON.stringify(calls)}, t + '\\n');
if (process.env.FAKE_HELPER) { require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 12000)'], { stdio: 'inherit' }); setInterval(() => {}, 1000); console.log('ready'); }
else if (process.env.FAKE_STUBBORN) { process.on('SIGTERM', () => {}); setTimeout(() => {}, 12000); console.log('ready'); }
else if (process.env.FAKE_HANG) { const idle = setInterval(() => {}, 1000); process.on('SIGTERM', () => { fs.appendFileSync(${JSON.stringify(calls)}, 'stopped\\n'); clearInterval(idle); }); console.log('ready'); }
else if (process.env.FAKE_FAIL === 'other') { console.error('boom'); process.exitCode = 2; }
else if (process.env.FAKE_SLOW_LIMIT && t === 'primary-token') setTimeout(() => { console.log('usage limit reached'); process.exitCode = 1; }, 500);
else if (t === 'primary-token' || process.env.FAKE_ALWAYS_LIMIT) { console.log(${JSON.stringify(LIMIT)}); process.exitCode = 1; }
else console.log('ok:' + t);
`);
  chmodSync(fake, 0o755);
  const state = join(dir, 'state.json');
  const run = (env) => spawnSync(process.execPath, [WRAPPER, fake, '-p', 'x'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, CAREER_OPS_CLAUDE_FALLBACK_STATE: state, CLAUDE_CODE_OAUTH_TOKEN: 'primary-token', ...env },
  });
  const callList = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []);
  return { dir, fake, state, run, callList };
}

test('usage-limit text is recognised, other failures are not', () => {
  assert.equal(isUsageLimitText(LIMIT), true);
  assert.equal(isUsageLimitText('Claude usage limit reached. Your limit will reset at 3pm'), true);
  for (const line of ['5-hour limit reached ∙ resets 3pm', 'You’ve hit your Opus limit', "You've reached your Fable limit", "You've hit your org's monthly spend limit", "You're out of usage credits"]) {
    assert.equal(isUsageLimitText(line), true, line);
  }
  assert.equal(isUsageLimitText('API Error: 500 internal'), false);
  assert.equal(isUsageLimitText('Error: 429 Too Many Requests'), false);
});

test('reset time parses to the moment the line names, or null', () => {
  const now = Date.UTC(2026, 11, 17, 12, 0);
  const t = parseResetMs(LIMIT, now);
  assert.equal(t, Date.UTC(2026, 11, 17, 15, 0));
  assert.equal(parseResetMs('resets Dec 22, 3:30pm (America/Chicago)', now), Date.UTC(2026, 11, 22, 21, 30));
  assert.equal(parseResetMs('Claude usage limit reached. Your limit will reset at 3pm (UTC).', now), t, '"reset at" wording');
  assert.equal(parseResetMs('resets 9am (UTC)', now), Date.UTC(2026, 11, 18, 9, 0), 'an earlier hour is tomorrow');
  assert.equal(parseResetMs('Claude AI usage limit reached|' + (now / 1000 + 600), now), now + 600_000);
  const local = new Date(now);
  local.setHours(local.getHours() + 2, 0, 0, 0);
  const hour = local.getHours();
  assert.equal(parseResetMs(`resets ${hour % 12 || 12}${hour < 12 ? 'am' : 'pm'}`, now), local.getTime(), 'no zone means local time');
  assert.equal(parseResetMs('resets Dec 1, 3pm (UTC)', now), null, 'a past date is not a year away');
  assert.equal(parseResetMs('resets 3pm (Not/AZone)', now), null);
  assert.equal(parseResetMs('no reset here', now), null);
});

test('limit on the primary retries once on the fallback and remembers it', { skip }, () => {
  const f = fixture();
  try {
    const r = f.run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'fallback-token' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), 'ok:fallback-token');
    assert.deepEqual(f.callList(), ['primary-token', 'fallback-token']);
    assert.ok(JSON.parse(readFileSync(f.state, 'utf8')).until > Date.now());
    assert.doesNotMatch(readFileSync(f.state, 'utf8') + r.stderr, /primary-token|fallback-token/, 'no token is written or printed');
    const r2 = f.run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'fallback-token' });
    assert.equal(r2.stdout.trim(), 'ok:fallback-token');
    assert.deepEqual(f.callList(), ['primary-token', 'fallback-token', 'fallback-token']);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('a state file that cannot be replaced leaves no temp file behind', { skip }, () => {
  const f = fixture();
  try {
    mkdirSync(f.state);
    const r = f.run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'fallback-token' });
    assert.equal(r.status, 0);
    assert.deepEqual(readdirSync(f.dir).filter((n) => n.startsWith('state.json.')), []);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('an elapsed reset time goes back to the primary', { skip }, () => {
  const f = fixture();
  try {
    writeFileSync(f.state, JSON.stringify({ until: Date.now() - 1000 }));
    f.run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'fallback-token' });
    assert.equal(f.callList()[0], 'primary-token');
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('no fallback token keeps today\'s behavior', { skip }, () => {
  const f = fixture();
  try {
    const r = f.run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: '' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /hit your weekly limit/);
    assert.deepEqual(f.callList(), ['primary-token']);
    assert.equal(existsSync(f.state), false);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('a failure that is not the usage limit never switches token', { skip }, () => {
  const f = fixture();
  try {
    const r = f.run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'fallback-token', FAKE_FAIL: 'other' });
    assert.equal(r.status, 2);
    assert.deepEqual(f.callList(), ['primary-token']);
    assert.equal(existsSync(f.state), false);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('both accounts at the limit surface the limit once, exit nonzero', { skip }, () => {
  const f = fixture();
  try {
    const r = f.run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'fallback-token', FAKE_ALWAYS_LIMIT: '1' });
    assert.equal(r.status, 1);
    assert.deepEqual(f.callList(), ['primary-token', 'fallback-token']);
    assert.equal((r.stdout.match(/weekly limit/g) || []).length, 1);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('a stop signal reaches the CLI, and a stopped call is never retried', { skip }, async () => {
  const f = fixture();
  try {
    const child = spawn(process.execPath, [WRAPPER, f.fake, '-p', 'x'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH, CAREER_OPS_CLAUDE_FALLBACK_STATE: f.state, CAREER_OPS_CLAUDE_FALLBACK_HOLD_MS: '1',
        CLAUDE_CODE_OAUTH_TOKEN: 'primary-token', CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'fallback-token', FAKE_HANG: '1',
      },
    });
    await once(child.stdout, 'data');
    child.kill('SIGTERM');
    const [code] = await once(child, 'close');
    assert.equal(code, 143);
    assert.deepEqual(f.callList(), ['primary-token', 'stopped']);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('batch-runner starts claude through the wrapper only when a fallback token is set', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-fallback-batch-'));
  try {
    for (const d of ['batch', 'scripts', 'lib', 'bin', 'reports', 'data']) mkdirSync(join(dir, d));
    for (const f of ['batch/batch-runner.sh', 'scripts/claude-fallback.mjs', 'lib/claude-fallback.mjs', 'lib/rename-retry.mjs']) copyFileSync(join(ROOT, f), join(dir, f));
    writeFileSync(join(dir, 'batch', 'batch-prompt.md'), 'Fixture prompt for {{URL}}\n');
    writeFileSync(join(dir, 'batch', 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://example.com/1\tfixture\t-\n');
    writeFileSync(join(dir, 'reserve-report-num.mjs'), "if (!process.argv.includes('--release')) console.log('001');\n");
    for (const s of ['merge-tracker', 'reconcile-pipeline', 'verify-pipeline']) writeFileSync(join(dir, `${s}.mjs`), '');
    const calls = join(dir, 'calls.log');
    writeFileSync(join(dir, 'bin', 'curl'), '#!/usr/bin/env bash\nexit 1\n');
    writeFileSync(join(dir, 'bin', 'claude'), `#!/usr/bin/env bash
echo "$CLAUDE_CODE_OAUTH_TOKEN" >> '${calls}'
[[ "$CLAUDE_CODE_OAUTH_TOKEN" == primary-token ]] && echo "${LIMIT}"
exit 1
`);
    for (const b of ['curl', 'claude']) chmodSync(join(dir, 'bin', b), 0o755);
    const run = (token) => {
      rmSync(calls, { force: true });
      rmSync(join(dir, 'batch', 'batch-state.tsv'), { force: true });
      const r = spawnSync(getBash(), [join(dir, 'batch', 'batch-runner.sh'), '--max-retries', '1'], {
        cwd: dir, encoding: 'utf8', timeout: 60_000,
        env: {
          ...process.env, PATH: `${join(dir, 'bin')}${delimiter}${process.env.PATH}`, HOME: dir,
          CAREER_OPS_CLAUDE_FALLBACK_STATE: join(dir, 'state.json'), CLAUDE_CODE_OAUTH_TOKEN: 'primary-token', CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: token,
        },
      });
      assert.ok(existsSync(calls), `${r.stdout}\n${r.stderr}`);
      return { calls: readFileSync(calls, 'utf8').trim().split('\n'), state: readFileSync(join(dir, 'batch', 'batch-state.tsv'), 'utf8') };
    };
    const off = run('');
    assert.deepEqual(off.calls, ['primary-token']);
    assert.match(off.state, /paused_rate_limit/);
    const on = run('fallback-token');
    assert.deepEqual(on.calls, ['primary-token', 'fallback-token']);
    assert.doesNotMatch(on.state, /paused_rate_limit/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('resolveCliLaunch routes claude through the wrapper only when a fallback token is set', async () => {
  const { resolveCliLaunch } = await import('../lib/agent-launch.mjs');
  const on = resolveCliLaunch('claude', ['-p', 'x'], { platform: 'linux', env: { CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 't' } });
  assert.equal(on.args[0], WRAPPER);
  assert.deepEqual(on.args.slice(1), ['claude', '-p', 'x']);
  assert.deepEqual(resolveCliLaunch('claude', ['-p', 'x'], { platform: 'linux', env: {} }), { command: 'claude', args: ['-p', 'x'] });
  assert.deepEqual(resolveCliLaunch('codex', ['x'], { platform: 'linux', env: { CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 't' } }), { command: 'codex', args: ['x'] });
});

test('a second limit on the fallback still leaves a line the batch pauses on', { skip }, () => {
  const f = fixture();
  try {
    const r = f.run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'fallback-token', FAKE_ALWAYS_LIMIT: '1' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /both accounts hit a usage limit/);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('a reset time is read across a daylight-saving change', () => {
  assert.equal(parseResetMs('resets 3am (America/New_York)', Date.UTC(2027, 2, 14, 5)), Date.UTC(2027, 2, 14, 7));
});

test('tomorrow is the next calendar day in the named zone, not 24 hours on', () => {
  assert.equal(parseResetMs('resets 9am (America/New_York)', Date.UTC(2027, 2, 13, 15)), Date.UTC(2027, 2, 14, 13));
});

test('a missing binary reads like the shim swap the batch retries', { skip }, () => {
  const f = fixture();
  try {
    const r = spawnSync(process.execPath, [WRAPPER, join(f.dir, 'claude-gone')], { encoding: 'utf8', env: { PATH: process.env.PATH, CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'x', CAREER_OPS_CLAUDE_FALLBACK_STATE: f.state } });
    assert.equal(r.status, 127);
    assert.match(r.stderr, /claude:.*not found/);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('a later stored reset is not replaced by an earlier one', { skip }, async () => {
  const f = fixture();
  try {
    const later = Date.now() + 5 * 3_600_000;
    // The stored reset lands after the call has already chosen the primary.
    const child = spawn(process.execPath, [WRAPPER, f.fake], { env: { PATH: process.env.PATH, CAREER_OPS_CLAUDE_FALLBACK_STATE: f.state, CLAUDE_CODE_OAUTH_TOKEN: 'primary-token', CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'x', FAKE_SLOW_LIMIT: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    while (f.callList().length === 0) await new Promise((r) => setTimeout(r, 20));
    writeFileSync(f.state, JSON.stringify({ until: later }));
    await once(child, 'close');
    assert.equal(JSON.parse(readFileSync(f.state, 'utf8')).until >= later, true);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('a CLI that ignores the forwarded TERM is killed by the wrapper', { skip }, async () => {
  const f = fixture();
  try {
    const child = spawn(process.execPath, [WRAPPER, f.fake], { env: { PATH: process.env.PATH, CAREER_OPS_CLAUDE_FALLBACK_STATE: f.state, CLAUDE_CODE_OAUTH_TOKEN: 'primary-token', CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'x', CAREER_OPS_CLAUDE_FALLBACK_HOLD_MS: '100', FAKE_STUBBORN: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    await once(child.stdout, 'data');
    const sent = Date.now();
    child.kill('SIGTERM');
    const kill = setTimeout(() => child.kill('SIGKILL'), 9000);
    const [code] = await once(child, 'close');
    clearTimeout(kill);
    assert.equal(code, 143);
    assert.ok(Date.now() - sent < 9000);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('a helper holding the CLI\'s output does not keep a stopped wrapper open', { skip }, async () => {
  const f = fixture();
  try {
    const child = spawn(process.execPath, [WRAPPER, f.fake], { env: { PATH: process.env.PATH, CAREER_OPS_CLAUDE_FALLBACK_STATE: f.state, CLAUDE_CODE_OAUTH_TOKEN: 'primary-token', CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'x', CAREER_OPS_CLAUDE_FALLBACK_HOLD_MS: '100', FAKE_HELPER: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    await once(child.stdout, 'data');
    child.kill('SIGTERM');
    const kill = setTimeout(() => child.kill('SIGKILL'), 9000);
    const [code] = await once(child, 'close');
    clearTimeout(kill);
    assert.equal(code, 143);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});
