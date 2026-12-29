#!/usr/bin/env node

/**
 * verify-pdf.mjs — run the generate-pdf.mjs verification on a PDF already on disk (#1926).
 *
 * generate-pdf.mjs checks every PDF before it is indexed. A PDF that was copied,
 * renamed or edited afterwards is a different file; run this on the exact file
 * you are about to upload.
 *
 * It checks what an ATS parser depends on: the file parses, is not encrypted,
 * embeds its fonts with Unicode maps, and carries selectable text. It cannot
 * tell who produced the file. Producer/Creator are printed as metadata only:
 * any tool can write them.
 *
 * Usage:
 *   node verify-pdf.mjs <file.pdf> [--json] [--min-text=N]
 *
 * Exit codes: 0 verified · 1 failed, or a usage error · 2 one or more Poppler
 * tools (pdfinfo, pdffonts, pdftotext) not found on PATH, so the check is
 * incomplete; what could be checked found no problem.
 */

import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { isMainModule } from './lib/is-main-module.mjs';
import { MIN_TEXT_CHARS, POPPLER_INSTALL_HINT, verifyPdfFile } from './lib/pdf-verify.mjs';

const USAGE = 'Usage: node verify-pdf.mjs <file.pdf> [--json] [--min-text=N]';

/**
 * @param {string[]} argv
 * @returns {{file: string, json: boolean, minTextChars: number} | {error: string} | {help: true}}
 */
export function parseArgs(argv) {
  let file = '';
  let json = false;
  let minTextChars = MIN_TEXT_CHARS;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--json') json = true;
    else if (arg.startsWith('--min-text=')) {
      const value = arg.slice('--min-text='.length);
      if (!/^\d+$/.test(value)) return { error: `--min-text must be a whole number, got "${value}"` };
      minTextChars = Number(value);
    } else if (arg.startsWith('-')) return { error: `Unknown option: ${arg}` };
    else if (file) return { error: 'Give exactly one PDF file' };
    else file = arg;
  }
  if (!file) return { error: 'Give the PDF file to verify' };
  return { file, json, minTextChars };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  if (args.error) {
    console.error(`${args.error}\n${USAGE}`);
    return 1;
  }
  const file = resolve(args.file);
  if (!existsSync(file) || !statSync(file).isFile()) {
    console.error(`Not a file: ${file}`);
    return 1;
  }

  const result = await verifyPdfFile(file, { minTextChars: args.minTextChars });
  if (args.json) {
    console.log(JSON.stringify({ file, ...result }, null, 2));
  } else if (result.status === 'verified') {
    const d = result.details;
    console.log(`✅ ${file}`);
    console.log(`   ${d.pages} page(s), ${d.fonts.length} embedded font(s) with Unicode maps, ${d.textChars} text characters, not encrypted`);
    console.log(`   Producer (metadata, not proof of origin): ${d.metadata.producer || '(none)'}`);
    for (const warning of result.warnings || []) console.log(`   Poppler noted: ${warning}`);
  } else if (result.status === 'unavailable') {
    console.error(`⚠️  Not verified: ${result.missing.join(', ')} not found on PATH. ${POPPLER_INSTALL_HINT}`);
  } else {
    console.error(`❌ ${file}`);
    for (const error of result.errors) console.error(`   - ${error}`);
    if (result.missing?.length) console.error(`   (${result.missing.join(', ')} not found on PATH, so the checks that need ${result.missing.length > 1 ? 'them' : 'it'} did not run)`);
  }
  if (result.status === 'verified') return 0;
  return result.status === 'unavailable' ? 2 : 1;
}

if (isMainModule(import.meta.url)) {
  main().then((code) => process.exit(code), (err) => {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  });
}
