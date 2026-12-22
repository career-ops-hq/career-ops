#!/usr/bin/env node

/**
 * extract-latex-content.mjs — Detect LaTeX CV family and list editable prose slots.
 *
 * v1 families:
 *   - resumeSubheading (\\resumeItem bullets + \\textbf{Category}{: skills})
 *   - tabularx-itemize (\\item bodies inside itemize, no resume macros)
 *
 * Usage:
 *   node extract-latex-content.mjs <source.tex>
 *   node extract-latex-content.mjs <source.tex> --out manifest.json
 */

import { readFile, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { resolve, basename } from 'path';
import { buildManifest } from './lib/latex-content.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { flagValue, validateFlags } from './lib/cli-flags.mjs';

const USAGE = 'Usage: node extract-latex-content.mjs <source.tex> [--out manifest.json]';

async function main() {
  const args = process.argv.slice(2);
  // `--out ""` (a shell variable that expanded to nothing) passes requireOperand,
  // which refuses only `--out=` and a swallowed flag. Read as no --out, it printed
  // the manifest and wrote no file, at exit 0. Checked before validateFlags,
  // which exits 0 on --help.
  if (flagValue(args, '--out')?.trim() === '') {
    console.error('Error: --out requires a value');
    process.exit(1);
  }
  validateFlags(args, ['--out', '--help', '-h'], USAGE, { valueFlags: ['--out'], requireOperand: true });
  const outPath = flagValue(args, '--out');
  const outIdx = args.findIndex((arg) => arg === '--out' || arg.startsWith('--out='));
  if (outIdx !== -1) {
    args.splice(outIdx, args[outIdx] === '--out' ? 2 : 1);
  }

  const sourcePath = args[0];
  if (!sourcePath) {
    console.error(USAGE);
    process.exit(1);
  }

  const absPath = resolve(sourcePath);
  if (!existsSync(absPath)) {
    console.error(`Source not found: ${absPath}`);
    process.exit(1);
  }

  let tex;
  try {
    tex = await readFile(absPath, 'utf-8');
  } catch (err) {
    console.error(`Failed to read ${absPath}: ${err.message}`);
    process.exit(1);
  }

  const manifest = buildManifest(basename(absPath), tex);
  const json = JSON.stringify(manifest, null, 2);

  if (outPath) {
    await writeFile(resolve(outPath), json, 'utf-8');
  }
  console.log(json);
  process.exit(manifest.supported ? 0 : 1);
}

if (isMainModule(import.meta.url)) {
  main();
}
