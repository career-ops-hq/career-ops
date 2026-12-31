#!/usr/bin/env node
// @ts-check
// validate-template-registry.mjs — deterministic shape gate for the template
// pack registry (templates-registry/<id>.json, one file per pack). Run locally
// and by the template-registry-validate CI. Shape and uniqueness only: no
// network, and no pack content is read.

import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { filenameProblem, loadRegistryFiles, validateRegistryEntry } from './lib/templates-registry.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const DEFAULT_ROOT = path.dirname(fileURLToPath(import.meta.url));

/** @returns {string[]} problems (empty = valid) */
export function validateRegistry(root) {
  const problems = [];
  const names = new Set();
  const ids = new Set();
  // One read of the directory serves every check, so the filename check and the
  // shape check judge the same entry. Per-pack-file invariants: every file parses
  // to an object, and the filename equals the entry's id. The filename IS the
  // conflict-free uniqueness guarantee: two packs cannot claim one id without
  // touching the same file. Problems are named by file, because an entry's own
  // fields are not trusted to be strings until the shape gate has passed them.
  for (const { file, entry } of loadRegistryFiles(root)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { problems.push(`${file}: not a JSON object`); continue; }
    const fp = filenameProblem(file, entry);
    if (fp) problems.push(`${file}: ${fp}`);
    for (const er of validateRegistryEntry(entry, { idRe: ID_RE })) problems.push(`${file}: ${er}`);
    if (typeof entry.name === 'string' && entry.name) {
      if (names.has(entry.name)) problems.push(`duplicate name: ${entry.name}`);
      names.add(entry.name);
    }
    if (typeof entry.id === 'string' && entry.id) {
      if (ids.has(entry.id)) problems.push(`duplicate id: ${entry.id}`);
      ids.add(entry.id);
    }
  }
  // `add` accepts an id or a name, so a string that is one entry's id and
  // another's name would name two packs.
  for (const id of ids) if (names.has(id)) problems.push(`${id}: is both an id and a name in the registry`);
  return problems;
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const usage = [
    'Usage: node validate-template-registry.mjs [--root <dir>]',
    '',
    'Shape gate for templates-registry/<id>.json. Exits 0 when every entry is valid,',
    '1 with one line per problem otherwise. No network; no pack content is read.',
  ].join('\n');
  const fail = (msg) => { process.stderr.write(`${usage}\n${msg}\n`); process.exit(2); };
  // Before validateFlags, which answers --help with exit 0: a repeated --root or a
  // positional is a usage error whatever else is on the line.
  const rootFlags = argv.filter((a) => a === '--root' || a.startsWith('--root='));
  if (rootFlags.length > 1) fail('--root given more than once');
  const operandAt = argv.indexOf('--root') + 1;
  if (argv.some((a, i) => !a.startsWith('-') && !(i === operandAt && operandAt > 0))) fail('unexpected argument');
  validateFlags(argv, ['--root', '--help', '-h'], usage, { valueFlags: ['--root'], requireOperand: true, usageExitCode: 2 });
  const rootArg = flagValue(argv, '--root');
  if (hasFlag(argv, '--root') && !rootArg?.trim()) fail('--root needs a directory');
  const root = rootArg ? path.resolve(rootArg) : DEFAULT_ROOT;
  if (!existsSync(root) || !statSync(root).isDirectory()) fail(`--root ${root} is not a directory`);
  const problems = validateRegistry(root);
  if (problems.length) { for (const p of problems) console.error(`✗ ${p}`); process.exit(1); }
  console.log('✓ template registry is valid');
  process.exit(0);
}
