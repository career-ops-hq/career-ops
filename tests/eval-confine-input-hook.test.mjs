// tests/eval-confine-input-hook.test.mjs — the recorder's hook that keeps company-history --input in the sandbox ($0, no CLI calls)
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import { pass, fail, warn, ROOT, NODE } from './helpers.mjs';
import { inputViolation } from '../evals/confine-input-hook.mjs';

const check = (ok, msg, detail = '') => (ok ? pass(msg) : fail(`${msg}${detail ? ` — ${detail}` : ''}`));

console.log('\nevals/confine-input-hook.mjs tests');

const base = mkdtempSync(join(tmpdir(), 'confine-input-'));
try {
  const sandbox = join(base, 'sandbox');
  const outside = join(base, 'outside');
  mkdirSync(join(sandbox, 'tmp'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(sandbox, 'company.json'), '{"company": "inside"}');
  writeFileSync(join(sandbox, 'tmp', 'company.json'), '{"company": "inside"}');
  writeFileSync(join(outside, 'company.json'), '{"company": "outside"}');
  // A file symlink needs SeCreateSymbolicLinkPrivilege on Windows, which a
  // non-elevated account without Developer Mode lacks. Only the symlink case
  // needs one, so an EPERM skips that case instead of aborting every check.
  let canSymlink = true;
  try {
    symlinkSync(join(outside, 'company.json'), join(sandbox, 'link.json'));
  } catch (err) {
    if (err?.code !== 'EPERM') throw err;
    canSymlink = false;
  }
  const ok = (cmd) => inputViolation(cmd, sandbox) === null;
  // The shell drops an unquoted backslash, so an absolute path is written with forward slashes everywhere.
  const abs = (...parts) => join(...parts).replaceAll('\\', '/');

  check(ok('node company-history.mjs --input company.json') && ok('node company-history.mjs --input tmp/company.json')
    && ok('node company-history.mjs --input ./tmp/../company.json'),
  'a sandbox-relative --input passes, as the oferta flow writes it');
  check(ok(`node company-history.mjs --input ${abs(sandbox, 'company.json')}`) && ok('node company-history.mjs --input=company.json'),
    'an absolute path inside the sandbox and the --input= form pass');

  check(!ok(`node company-history.mjs --input ${abs(outside, 'company.json')}`)
    && !ok(`node company-history.mjs --input=${abs(outside, 'company.json')}`),
  'an absolute path outside the sandbox is refused, in both forms');
  check(!ok('node company-history.mjs --input ../outside/company.json') && !ok('node company-history.mjs --input tmp/../../outside/company.json'),
    'a .. path that climbs out of the sandbox is refused');
  if (canSymlink) check(!ok('node company-history.mjs --input link.json'), 'a symlink inside the sandbox that points out of it is refused');
  else warn('not checked here: a symlink inside the sandbox that points out of it (no symlink privilege, EPERM)');
  check(!ok('node company-history.mjs --input missing.json') && !ok('node company-history.mjs --input') && !ok('node company-history.mjs --input .'),
    'a missing file, a missing operand and the sandbox root itself are refused');

  // A Windows drive path needs `:`; only Windows lets it through to the path check.
  const plainWords = /plain words/;
  const shellSyntax = (cmd, platform) => plainWords.test(inputViolation(cmd, sandbox, platform) ?? '');
  const drivePath = 'node company-history.mjs --input C:/sandbox/company.json';
  check(!shellSyntax(drivePath, 'win32') && shellSyntax(drivePath, 'linux'),
    'a Windows drive path reaches the path check on Windows and is refused as shell syntax elsewhere');
  // Git Bash drops an unquoted backslash: `.\./.\./x` resolves inside the sandbox on Windows but runs as `../../x`.
  check(shellSyntax('node company-history.mjs --input .\\./.\\./outside/company.json', 'win32')
    && shellSyntax('node company-history.mjs --input C:\\sandbox\\company.json', 'win32')
    && shellSyntax('node company-history.mjs --in\\put ../outside/company.json', 'win32'),
  'a backslash is refused on Windows too, since the shell would rewrite the path');

  for (const cmd of [
    `node company-history.mjs --input "${join(outside, 'company.json')}"`,
    "node company-history.mjs --input '../outside/company.json'",
    'node company-history.mjs --input $HOME/company.json',
    'node company-history.mjs --input ~/company.json',
    "node company-history.mjs --inp''ut ../outside/company.json",
    'node company-history.mjs --input `pwd`/company.json',
    'node company-history.mjs --input company.json; cat /etc/passwd',
    'node company-history.mjs --company "Acme"',
  ]) {
    check(!ok(cmd), `a company-history command with shell syntax is refused: ${cmd}`);
  }
  check(ok('node company-history.mjs --company Acme') && ok('node merge-tracker.mjs') && ok('node doctor.mjs --target /elsewhere'),
    'plain company-history calls without --input, and other commands, are left to the permission rules');

  // The CLI runs the file as a hook: event on stdin, sandbox in argv, a deny decision on stdout.
  const hook = join(ROOT, 'evals', 'confine-input-hook.mjs');
  const run = (command, args = [sandbox]) => spawnSync(NODE, [hook, ...args],
    { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' });
  const denied = run(`node company-history.mjs --input ${abs(outside, 'company.json')}`);
  const decision = JSON.parse(denied.stdout || '{}').hookSpecificOutput;
  check(denied.status === 0 && decision?.hookEventName === 'PreToolUse' && decision?.permissionDecision === 'deny',
    'the hook answers an outside --input with a PreToolUse deny', denied.stdout + denied.stderr);
  const allowed = run('node company-history.mjs --input company.json');
  check(allowed.status === 0 && allowed.stdout === '', 'the hook stays silent on an inside --input', allowed.stdout + allowed.stderr);
  const noSandbox = run('node merge-tracker.mjs', []);
  check(JSON.parse(noSandbox.stdout || '{}').hookSpecificOutput?.permissionDecision === 'deny',
    'without a sandbox argument the hook denies every call', noSandbox.stdout + noSandbox.stderr);
  for (const flag of ['--help', '-h']) {
    const help = run('node merge-tracker.mjs', [flag]);
    check(help.status === 0 && help.stdout.startsWith('Usage: node evals/confine-input-hook.mjs') && !help.stdout.includes('hookSpecificOutput'),
      `${flag} prints usage, exits 0 and writes no decision`, help.stdout + help.stderr);
  }
} catch (e) {
  fail(`confine-input-hook tests crashed: ${e.stack || e.message}`);
} finally {
  rmSync(base, { recursive: true, force: true });
}
