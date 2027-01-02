// Regression coverage for root scaffold negations matching user data at deeper
// paths (and for updater-managed installs that retain their old patterns).
import { execFileSync, spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { fail, pass, ROOT } from './helpers.mjs';

const userDirectories = ['jds', 'output', 'documents', 'interview-prep'];
const canonicalIgnore = readFileSync(join(ROOT, '.gitignore'), 'utf8');
const legacyIgnore = canonicalIgnore.replace(
  /^!\/(data|output|jds|interview-prep|documents)\/$/gm,
  '!$1/',
);

function checkIgnored(root, file) {
  const result = spawnSync('git', ['-C', root, 'check-ignore', '--quiet', file], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`git check-ignore failed for ${file}: ${result.stderr || result.status}`);
  }
  return result.status === 0;
}

function verifyIgnoreRules(label, contents) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-gitignore-'));
  try {
    writeFileSync(join(root, '.gitignore'), contents);
    execFileSync('git', ['init', '--quiet', root]);

    for (const name of userDirectories) {
      const userFile = `data/${name}/private.md`;
      const userFilePath = join(root, userFile);
      mkdirSync(join(root, 'data', name), { recursive: true });
      writeFileSync(userFilePath, 'synthetic user data');
      if (checkIgnored(root, userFile)) pass(`${label}: ${userFile} stays ignored`);
      else fail(`${label}: ${userFile} is visible to git`);

      const scaffold = `${name}/.gitkeep`;
      const scaffoldPath = join(root, scaffold);
      mkdirSync(join(root, name), { recursive: true });
      writeFileSync(scaffoldPath, '');
      if (!checkIgnored(root, scaffold)) pass(`${label}: ${scaffold} remains available to track`);
      else fail(`${label}: ${scaffold} is ignored`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  verifyIgnoreRules('fresh checkout', canonicalIgnore);
  verifyIgnoreRules('legacy updater install', legacyIgnore);
} catch (error) {
  fail(`nested user-data ignore checks crashed: ${error.stack || error.message}`);
}

// A nested data root (CAREER_OPS_ROOT=private/) lives inside the checkout:
// its output/, data/ and reports/ must be ignored at any depth, while the
// tracked source directories sharing those names and the root scaffolds stay
// visible (#10720).
{
  const root = mkdtempSync(join(tmpdir(), 'career-ops-gitignore-nested-root-'));
  try {
    writeFileSync(join(root, '.gitignore'), canonicalIgnore);
    execFileSync('git', ['init', '--quiet', root]);
    const cases = [
      ['private/output/gemini-pipeline-eval-20261231T120000Z.md', true],
      ['private/data/applications.md', true],
      ['private/reports/001-acme.md', true],
      ['data/.gitkeep', false],
      ['output/.gitkeep', false],
      ['reports/.gitkeep', false],
      ['dashboard/internal/data/new_file.go', false],
      ['web/src/app/output/new_page.tsx', false],
      ['web/src/app/api/output/route.ts', false],
    ];
    for (const [file, expected] of cases) {
      const actual = checkIgnored(root, file);
      if (actual === expected) pass(`nested data root: ${file} ${expected ? 'is ignored' : 'stays visible to git'}`);
      else fail(`nested data root: ${file} is ${actual ? 'ignored' : 'not ignored'}, expected ${expected ? 'ignored' : 'visible'}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
