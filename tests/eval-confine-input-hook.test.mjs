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

  // posting-guard.mjs: --in inside sandbox, --out only to unprotected files under sandbox tmp/.
  writeFileSync(join(sandbox, 'tmp', 'jd.txt'), 'Engineer role');
  writeFileSync(join(sandbox, 'tmp', 'existing.txt'), 'old');
  writeFileSync(join(sandbox, 'tmp', 'evil.mjs'), 'export {}');
  writeFileSync(join(outside, 'jd.txt'), 'Outside JD');
  check(ok('node posting-guard.mjs --in tmp/jd.txt --out tmp/jd.clean.txt --verdict')
    && ok('node posting-guard.mjs --in=tmp/jd.txt --out=tmp/run-1/jd.clean.txt --verdict')
    && ok(`node posting-guard.mjs --in ${abs(sandbox, 'tmp', 'jd.txt')} --out ${abs(sandbox, 'tmp', 'existing.txt')} --verdict`),
  'posting-guard passes with --in inside sandbox and --out under sandbox tmp/');
  check(!ok(`node posting-guard.mjs --in ${abs(outside, 'jd.txt')} --out tmp/jd.clean.txt`)
    && !ok('node posting-guard.mjs --in ../outside/jd.txt --out tmp/jd.clean.txt')
    && !ok('node posting-guard.mjs --in missing.txt --out tmp/jd.clean.txt')
    && !ok('node posting-guard.mjs --in'),
  'posting-guard refuses --in outside sandbox, missing files and missing operand');
  check(!ok(`node posting-guard.mjs --in tmp/jd.txt --out ${abs(outside, 'clean.txt')}`)
    && !ok('node posting-guard.mjs --in tmp/jd.txt --out reports/clean.txt')
    && !ok('node posting-guard.mjs --in tmp/jd.txt --out clean.txt')
    && !ok('node posting-guard.mjs --in tmp/jd.txt --out tmp/../reports/clean.txt')
    && !ok('node posting-guard.mjs --in tmp/jd.txt --out tmp')
    && !ok('node posting-guard.mjs --in tmp/jd.txt --out'),
  'posting-guard refuses --out outside sandbox tmp/, at tmp itself, or missing operand');
  for (const protectedOut of [
    'tmp/evil.mjs', 'tmp/sub/evil.js', 'tmp/evil.cjs', 'tmp/sub/package.json',
    'tmp/.env', 'tmp/.env.local', 'tmp/.career-ops-data', 'tmp/node_modules/x.txt', 'tmp/.claude/x.txt',
  ]) {
    check(!ok(`node posting-guard.mjs --in tmp/jd.txt --out ${protectedOut}`),
      `posting-guard refuses --out to protected path ${protectedOut}`);
  }
  if (canSymlink) {
    mkdirSync(join(sandbox, 'reports'), { recursive: true });
    writeFileSync(join(sandbox, 'reports', '001.md'), 'report');
    symlinkSync(join(outside, 'jd.txt'), join(sandbox, 'tmp', 'in-link.txt'));
    symlinkSync(join(outside, 'clean.txt'), join(sandbox, 'tmp', 'out-dangling.txt'));
    symlinkSync(join(outside, 'jd.txt'), join(sandbox, 'tmp', 'out-outside.txt'));
    symlinkSync(join(sandbox, 'reports', '001.md'), join(sandbox, 'tmp', 'out-reports.txt'));
    symlinkSync(join(sandbox, 'tmp', 'evil.mjs'), join(sandbox, 'tmp', 'out-protected.txt'));
    symlinkSync(outside, join(sandbox, 'tmp', 'escape_dir'));
    symlinkSync(join(sandbox, 'tmp', 'existing.txt'), join(sandbox, 'tmp', 'out-ok.txt'));
    check(!ok('node posting-guard.mjs --in tmp/in-link.txt --out tmp/clean.txt'),
      'posting-guard refuses --in symlink pointing outside sandbox');
    check(!ok('node posting-guard.mjs --in tmp/jd.txt --out tmp/out-dangling.txt')
      && !ok('node posting-guard.mjs --in tmp/jd.txt --out tmp/out-outside.txt')
      && !ok('node posting-guard.mjs --in tmp/jd.txt --out tmp/out-reports.txt')
      && !ok('node posting-guard.mjs --in tmp/jd.txt --out tmp/out-protected.txt')
      && !ok('node posting-guard.mjs --in tmp/jd.txt --out tmp/escape_dir/clean.txt'),
    'posting-guard refuses --out symlinks escaping tmp/ or targeting protected files');
    check(ok('node posting-guard.mjs --in tmp/jd.txt --out tmp/out-ok.txt'),
      'posting-guard allows --out symlink targeting an unprotected file inside tmp/');
  }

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
  const guardDenied = run(`node posting-guard.mjs --in tmp/jd.txt --out ${abs(outside, 'clean.txt')} --verdict`);
  check(guardDenied.status === 0 && JSON.parse(guardDenied.stdout || '{}').hookSpecificOutput?.permissionDecision === 'deny',
    'the hook answers an outside posting-guard --out with a PreToolUse deny', guardDenied.stdout + guardDenied.stderr);
  const guardAllowed = run('node posting-guard.mjs --in tmp/jd.txt --out tmp/jd.clean.txt --verdict');
  check(guardAllowed.status === 0 && guardAllowed.stdout === '',
    'the hook stays silent on an inside posting-guard --in and tmp/ --out', guardAllowed.stdout + guardAllowed.stderr);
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
