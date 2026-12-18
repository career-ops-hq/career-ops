// tests/img-to-pdf-argv-strictness.test.mjs — a malformed img-to-pdf command
// must say so, not run with part of it.
//
// parseArgs used to fill the two positional slots with whatever it was handed
// and ignore the rest, and any token starting with a dash that was not --force
// or --help landed in a positional slot. Two failures followed, both silent:
//
//   node img-to-pdf.mjs shot.png out.pdf second.png
//     converted shot.png and dropped second.png with no warning — the caller
//     passed two screenshots and got one PDF, and nothing said why.
//
//   node img-to-pdf.mjs shot.png out.pdf --forse
//     ran without --force, so the overwrite the caller asked for did not
//     happen (or the run failed on an existing output) with the typo unmentioned.
//
// Both are the shape #3565 fixed in cv-sync-check: a mistyped command that
// looks like a successful run of what the caller meant. The script now reports
// an unrecognized flag and a third path as usage errors, before it touches the
// filesystem or loads the browser.
//
// End-to-end through the real CLI, with playwright made unresolvable so a run
// that reaches conversion is unmistakable (same hook as
// img-to-pdf-without-playwright.test.mjs), plus the pure parseArgs contract.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pass, fail, NODE, ROOT } from './helpers.mjs';
import { parseArgs } from '../img-to-pdf.mjs';

console.log('\nimg-to-pdf — a malformed command is refused, not partly run');

function check(label, actual, expected) {
  if (actual === expected) pass(label);
  else fail(`${label} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// --- parseArgs: the pure contract ------------------------------------------

check('parseArgs: two paths parse',
  parseArgs(['in.png', 'out.pdf']).error, null);
check('parseArgs: --force parses',
  parseArgs(['in.png', 'out.pdf', '--force']).force, true);
check('parseArgs: an unknown flag is an error',
  /Unrecognized flag/.test(parseArgs(['--forse', 'in.png', 'out.pdf']).error ?? ''), true);
check('parseArgs: an unknown flag is never taken as the input path',
  parseArgs(['--dry-run', 'in.png', 'out.pdf']).inputPath, 'in.png');
check('parseArgs: a third path is an error',
  /One image per PDF/.test(parseArgs(['a.png', 'b.pdf', 'c.png']).error ?? ''), true);
check('parseArgs: an unknown flag outranks --help',
  /Unrecognized flag/.test(parseArgs(['--help', '--bogus']).error ?? ''), true);
check('parseArgs: --help still short-circuits missing paths',
  parseArgs(['--help']).error, null);
check('parseArgs: --self-test is a known flag',
  /Missing/.test(parseArgs(['--self-test']).error ?? ''), true);

// --- the CLI: the same two commands, end to end ----------------------------

const SIMULATE_PLAYWRIGHT_NOT_INSTALLED = 'data:text/javascript,' + encodeURIComponent(`
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(\`
export async function resolve(specifier, context, next) {
  if (specifier === 'playwright') {
    const err = new Error("Cannot find package 'playwright'");
    err.code = 'ERR_MODULE_NOT_FOUND';
    throw err;
  }
  return next(specifier, context);
}\`));
`);

function run(args) {
  const result = spawnSync(NODE, ['--import', SIMULATE_PLAYWRIGHT_NOT_INSTALLED, join(ROOT, 'img-to-pdf.mjs'), ...args], {
    encoding: 'utf-8',
    timeout: 20000,
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  return { status: result.status, text: `${result.stdout || ''}\n${result.stderr || ''}` };
}

const extraPath = run(['shot.png', 'out.pdf', 'second.png']);
check('cli: a third path exits 1', extraPath.status, 1);
check('cli: a third path says why', /One image per PDF/.test(extraPath.text), true);
check('cli: a third path never reaches conversion', /Conversion failed/.test(extraPath.text), false);

const typo = run(['shot.png', 'out.pdf', '--forse']);
check('cli: a mistyped flag exits 1', typo.status, 1);
check('cli: a mistyped flag is named', /Unrecognized flag: --forse/.test(typo.text), true);
check('cli: a mistyped flag never reaches conversion', /Conversion failed/.test(typo.text), false);

// --help answers, but not instead of a bad flag: `--help --bogus` used to print
// the usage and exit 0 without ever naming --bogus.
const helpOnly = run(['--help']);
check('cli: plain --help exits 0', helpOnly.status, 0);
const helpWithBogus = run(['--help', '--bogus']);
check('cli: --help does not hide an unknown flag', helpWithBogus.status, 1);
check('cli: --help with an unknown flag names it', /Unrecognized flag: --bogus/.test(helpWithBogus.text), true);

// The control: a well-formed command still gets as far as the image check, so
// the new guard is not swallowing valid runs. Both paths live in a fresh temp
// directory, so a file that happens to be named like the fixture in whatever
// directory the suite runs from cannot turn this into a real conversion.
const controlDir = mkdtempSync(join(tmpdir(), 'img-to-pdf-argv-control-'));
let control;
try {
  control = run([join(controlDir, 'no-such-image.png'), join(controlDir, 'out.pdf')]);
} finally {
  rmSync(controlDir, { recursive: true, force: true });
}
check('cli: a well-formed command is not refused by the argv guard', /Image not found/.test(control.text), true);
check('cli: a well-formed command reports no argv error', /Unrecognized flag|One image per PDF/.test(control.text), false);
