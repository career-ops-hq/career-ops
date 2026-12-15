import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveBlocklistPath, includeBlocklisted, BLOCKLIST_FILENAME, LEGACY_BLOCKLIST_FILENAME } from '../lib/blocklist-path.mjs';
import { blocklistLabel } from '../discover-ats.mjs';
import { loadBlacklist, findBlacklistEntry } from '../scan.mjs';

const table = rows => '| Company | Since | Scope | Reason |\n|---|---|---|---|\n' + rows.join('\n');

function dataRoot({ blocklist = false, blacklist = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-blocklist-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  if (blocklist) writeFileSync(join(root, 'data', BLOCKLIST_FILENAME), table(['| Blocklist Co | 2026-01-01 | company | renamed file |']), 'utf-8');
  if (blacklist) writeFileSync(join(root, 'data', LEGACY_BLOCKLIST_FILENAME), table(['| Legacy Co | 2026-01-01 | company | old file |']), 'utf-8');
  return root;
}

test('an install that never renamed the file keeps reading data/blacklist.md', () => {
  const root = dataRoot({ blacklist: true });
  assert.equal(resolveBlocklistPath(root, { env: {} }), join(root, 'data', 'blacklist.md'));
  const list = loadBlacklist(resolveBlocklistPath(root, { env: {} }));
  assert.equal(findBlacklistEntry(list, 'Legacy Co', 'https://legacy.example/1')?.reason, 'old file');
  rmSync(root, { recursive: true, force: true });
});

test('data/blocklist.md is read when it exists, alone or next to the old name', () => {
  const only = dataRoot({ blocklist: true });
  assert.equal(resolveBlocklistPath(only, { env: {} }), join(only, 'data', 'blocklist.md'));
  const list = loadBlacklist(resolveBlocklistPath(only, { env: {} }));
  assert.equal(findBlacklistEntry(list, 'Blocklist Co', 'https://blocklist.example/1')?.reason, 'renamed file');
  rmSync(only, { recursive: true, force: true });

  const both = dataRoot({ blocklist: true, blacklist: true });
  assert.equal(resolveBlocklistPath(both, { env: {} }), join(both, 'data', 'blocklist.md'));
  rmSync(both, { recursive: true, force: true });
});

test('CAREER_OPS_BLOCKLIST is an alias for CAREER_OPS_BLACKLIST, and the newer name wins', () => {
  const root = dataRoot({ blocklist: true, blacklist: true });
  assert.equal(resolveBlocklistPath(root, { env: { CAREER_OPS_BLOCKLIST: '/tmp/from-blocklist.md' } }), '/tmp/from-blocklist.md');
  assert.equal(resolveBlocklistPath(root, { env: { CAREER_OPS_BLACKLIST: '/tmp/from-blacklist.md' } }), '/tmp/from-blacklist.md');
  assert.equal(resolveBlocklistPath(root, { env: { CAREER_OPS_BLOCKLIST: '/tmp/new.md', CAREER_OPS_BLACKLIST: '/tmp/old.md' } }), '/tmp/new.md');
  rmSync(root, { recursive: true, force: true });
});

test('an empty data root resolves to the old name, so a missing list still means no filtering', () => {
  const root = dataRoot();
  const path = resolveBlocklistPath(root, { env: {} });
  assert.equal(path, join(root, 'data', 'blacklist.md'));
  assert.equal(loadBlacklist(path).size, 0);
  rmSync(root, { recursive: true, force: true });
});

test('both scanners take --include-blocklisted as the same switch as --include-blacklisted', () => {
  // The switch is what a renamed flag would break: an audit run that passes the
  // newer spelling must let matches through, not filter them.
  assert.equal(includeBlocklisted(['--include-blacklisted']), true);
  assert.equal(includeBlocklisted(['--include-blocklisted']), true);
  assert.equal(includeBlocklisted(['--dry-run']), false);
  assert.equal(includeBlocklisted([]), false);
  for (const file of ['scan.mjs', 'scan-ats-full.mjs']) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf-8');
    assert.match(source, /'--include-blocklisted'/, `${file} does not list --include-blocklisted as a known flag`);
    assert.match(source, /includeBlocklisted\(args\)/, `${file} does not honour --include-blocklisted`);
  }
});

test('every gate that reads the list names the file the install actually has', () => {
  // The scanner, the batch worker and the interactive modes all gate on the
  // same file. One of them naming only the old name is a gate that silently
  // does not run for a user who renamed it (#8638 review).
  for (const file of ['modes/auto-pipeline.md', 'modes/oferta.md', 'modes/apply.md', 'batch/batch-prompt.md', 'batch/batch-prompt-match.md']) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf-8');
    assert.match(source, /data\/blocklist\.md/, `${file} still gates only on data/blacklist.md`);
    assert.match(source, /data\/blacklist\.md/, `${file} dropped the legacy name`);
    assert.match(source, /CAREER_OPS_BLOCKLIST/, `${file} ignores the override that outranks both filenames`);
  }
});

test('the batch runner hands both worker prompts the list it resolved', () => {
  // The runner and the worker are two gates on the same list. With an override
  // or a renamed file, a worker told only the filenames checks a file the run
  // never opened, so the JD-company hit the runner could not see goes through
  // (#8638 review).
  const runner = readFileSync(new URL('../batch/batch-runner.sh', import.meta.url), 'utf-8');
  assert.match(
    runner,
    /Do-not-apply list: \$blacklist_file/,
    'batch-runner.sh does not pass the resolved list path to the worker prompt',
  );
  const resolved = runner.indexOf('Do-not-apply list: $blacklist_file');
  assert.ok(
    resolved > runner.indexOf('blacklist_file=$(blacklist_path)'),
    'the worker prompt names a list the runner did not resolve',
  );
  for (const file of ['batch/batch-prompt.md', 'batch/batch-prompt-match.md']) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf-8');
    assert.match(source, /Do-not-apply list:/, `${file} does not read the list path the runner passes`);
  }
});

test('the scan report names the list the run read, not the legacy filename', () => {
  const root = dataRoot({ blocklist: true });
  assert.equal(blocklistLabel(join(root, 'data', 'blocklist.md'), root), join('data', 'blocklist.md'));
  assert.equal(blocklistLabel('/tmp/elsewhere/my-list.md', root), '/tmp/elsewhere/my-list.md');
  rmSync(root, { recursive: true, force: true });
});

test('the batch runner resolves the list through the shared resolver, after the .env load', () => {
  const source = readFileSync(new URL('../batch/batch-runner.sh', import.meta.url), 'utf-8');
  const fn = source.slice(source.indexOf('blacklist_path()'), source.indexOf('# Print the hold line for a posting'));
  assert.ok(fn.length > 0, 'batch-runner.sh has no blacklist_path() helper');
  // One order, one implementation: the override names, the renamed file and the
  // data root's .env all resolve in the module scan.mjs itself uses, so a second
  // copy in bash cannot drift from it (#8638 review).
  assert.match(fn, /lib\/blocklist-path\.mjs/);
  assert.match(fn, /resolveBlocklistPath\(/);
  assert.match(fn, /scan\.mjs/, 'the runner never loads DATA_ROOT/.env the way the CLI does');
  assert.doesNotMatch(fn, /CAREER_OPS_BLOCKLIST|CAREER_OPS_BLACKLIST/, 'the override is resolved twice, in two languages');
  assert.doesNotMatch(source, /-f "\$DATA_ROOT\/data\/blacklist\.md" \]\] && ! blacklist_hold/, 'the gate still tests only the old path');
});

test('suggestion instructions send the row to the file the gate reads', () => {
  // A row copied into data/blacklist.md while the install renamed the list, or
  // while an override names a file elsewhere, is a suggestion the gate never
  // sees: the followup and interview modes print these instructions to the
  // user (#8638 review).
  for (const file of ['modes/followup.md', 'modes/interview-redflag.md']) {
    const lines = readFileSync(new URL(`../${file}`, import.meta.url), 'utf-8').split('\n');
    const instructions = lines.filter((line) => /copy/i.test(line) && / into /i.test(line) && line.includes('data/blacklist.md'));
    assert.ok(instructions.length > 0, `${file} has no copy instruction naming data/blacklist.md`);
    for (const line of instructions) {
      assert.match(line, /data\/blocklist\.md/, `${file} sends the suggested row to data/blacklist.md only`);
      assert.match(line, /CAREER_OPS_BLOCKLIST/, `${file} ignores the override that outranks both filenames`);
    }
  }

  // The translated modes are the deferred half of the rename: while the
  // Turkish gate reads data/blacklist.md alone, its follow-up must not point
  // the user at a file that gate never opens.
  const trGate = readFileSync(new URL('../modes/tr/auto-pipeline.md', import.meta.url), 'utf-8');
  const trLines = readFileSync(new URL('../modes/tr/followup.md', import.meta.url), 'utf-8').split('\n');
  const trInstructions = trLines.filter((line) => /kopyala/i.test(line) && line.includes('data/blacklist.md'));
  assert.ok(trInstructions.length > 0, 'modes/tr/followup.md has no copy instruction');
  if (!trGate.includes('data/blocklist.md')) {
    for (const line of trInstructions) {
      assert.ok(!line.includes('data/blocklist.md'), 'the Turkish follow-up names a list the Turkish gate does not read');
    }
  }

  const printed = readFileSync(new URL('../rejection-latency.mjs', import.meta.url), 'utf-8')
    .split('\n')
    .filter((line) => /copy manually/i.test(line) && line.includes('data/blacklist.md'));
  assert.ok(printed.length > 0, 'rejection-latency.mjs no longer prints a copy-manually instruction');
  for (const line of printed) {
    assert.match(line, /data\/blocklist\.md/, 'rejection-latency.mjs sends the suggested row to data/blacklist.md only');
    assert.match(line, /CAREER_OPS_BLOCKLIST/, 'rejection-latency.mjs ignores the override that outranks both filenames');
  }
});
