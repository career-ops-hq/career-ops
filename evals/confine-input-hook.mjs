#!/usr/bin/env node
/**
 * PreToolUse hook for a recorded run (evals/record-claude.mjs): confines
 * `node company-history.mjs --input <file>` to the run's sandbox.
 *
 * The recorder allows company-history by prefix, and `--input` makes the
 * script read any file it is given and print that file's `company` string. A
 * prefix rule cannot restrict a path, and a deny glob matches shell text, so
 * `--input "/x"`, `--input=$HOME/x` or `sub/../../x` would each need a rule of
 * its own. This hook decides from the path instead, and fails closed: a
 * company-history command passes only when it is plain words (no quoting,
 * expansion or second command) and every `--input` names a file whose real
 * path is inside the sandbox. Commands that do not run company-history are
 * left to the permission rules.
 *
 * Run by the claude CLI as: node evals/confine-input-hook.mjs <sandbox>
 * with the hook event as JSON on stdin. It lives under evals/, which is never
 * copied into a sandbox, so the child cannot edit it.
 */
import { realpathSync, readFileSync } from 'fs';
import { resolve, relative, isAbsolute } from 'path';
import { isMainModule } from '../lib/is-main-module.mjs';

/**
 * Characters a plain-words command may hold: nothing the shell expands or
 * splits on. Windows adds `:` so a drive path such as `C:/sandbox/company.json`
 * passes. It never adds `\`: Git Bash drops an unquoted backslash, so
 * `.\./.\./x` would resolve inside the sandbox here but reach the script as
 * `../../x`. A backslash path cannot reach the script intact either way.
 */
const PLAIN = /^[\w./= -]*$/;
const PLAIN_WIN32 = /^[\w./= :-]*$/;

/**
 * Why a Bash command must not run in the sandbox, or null when this hook has
 * no objection.
 *
 * @param {string} command - The Bash tool's command.
 * @param {string} sandbox - The run's sandbox directory.
 * @param {string} [platform] - The host platform; Windows drive paths need `:`.
 * @returns {string|null}
 */
export function inputViolation(command, sandbox, platform = process.platform) {
  if (typeof command !== 'string') return 'Bash command is not a string';
  if (!command.replace(/['"\\]/g, '').includes('company-history')) return null;
  if (!(platform === 'win32' ? PLAIN_WIN32 : PLAIN).test(command)) {
    return 'company-history runs only as plain words here: no quotes, $, ~, globs or a second command';
  }
  const words = command.split(' ').filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    let file;
    if (words[i] === '--input') file = words[i + 1];
    else if (words[i].startsWith('--input=')) file = words[i].slice('--input='.length);
    else continue;
    if (!file) return '--input needs a file inside the sandbox';
    if (!insideSandbox(file, sandbox)) return `--input ${file} is not a file inside the sandbox`;
  }
  return null;
}

/** Whether a path, relative to the sandbox or absolute, resolves to a file inside it. */
function insideSandbox(file, sandbox) {
  let root;
  let real;
  try {
    root = realpathSync(sandbox);
    real = realpathSync(resolve(sandbox, file));
  } catch {
    return false;
  }
  const rel = relative(root, real);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

const USAGE = 'Usage: node evals/confine-input-hook.mjs <sandbox>  (PreToolUse hook for evals/record-claude.mjs; reads the hook event on stdin)';

if (isMainModule(import.meta.url)) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log(USAGE);
    process.exit(0);
  }
  const sandbox = process.argv[2];
  let reason;
  if (!sandbox) {
    reason = 'confine-input-hook: no sandbox argument';
  } else {
    try {
      const event = JSON.parse(readFileSync(0, 'utf8'));
      reason = inputViolation(event?.tool_input?.command, sandbox);
    } catch (err) {
      reason = `confine-input-hook: unreadable hook input (${err.message})`;
    }
  }
  if (reason) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
    }));
  }
}
