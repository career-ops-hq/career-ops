import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeEmployerStats } from '../seeds/employers-stats.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCRIPT = join(ROOT, 'seeds', 'employers-stats.mjs');
const ROSTER = 'data-static/employer-maintainers.txt';
const OUTPUT = 'data-static/employers-stats.json';
const MANIFESTS = 'employers/contributions';
const BOARDS = 'employers/boards';
const BOARD_FILE = BOARDS + '/fixture/a.ndjson';
const REGENERATE = 'node seeds/employers-stats.mjs --write';

function put(root, path, text) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'employers-stats-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  put(root, ROSTER, 'maint\n');
  mkdirSync(join(root, MANIFESTS), { recursive: true });
  mkdirSync(join(root, BOARDS), { recursive: true });
  return root;
}

function manifest(root, id, fields = {}) {
  put(root, MANIFESTS + '/' + id + '.json', JSON.stringify({
    id, contributor: 'outsider', date: '2024-02-28', rows: 1, ...fields,
  }));
}

function row(contribution, added = '2024-03-01', fields = {}) {
  return { contribution, added, ...fields };
}

function boards(root, rows, path = BOARD_FILE) {
  put(root, path, rows.map((entry) => JSON.stringify(entry) + '\n').join(''));
}

function cli(root, flags = [], env = {}, nodeFlags = []) {
  const result = spawnSync(process.execPath, [...nodeFlags, SCRIPT, ...flags], {
    cwd: root,
    env: { ...process.env, TZ: 'UTC', LC_ALL: 'C', ...env },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

function success(result) {
  assert.equal(result.status, 0, result.stderr.toString());
  assert.equal(result.stderr.length, 0);
}

function failure(result, rule) {
  assert.equal(result.status, 1, result.stderr.toString());
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr.toString(), /^[^\r\n]+\n$/);
  assert.match(result.stderr.toString(), rule);
}

function rejected(root, rule) {
  failure(cli(root, ['--write']), rule);
  assert.equal(existsSync(join(root, OUTPUT)), false);
}

function checkFails(root) {
  const result = cli(root, ['--check']);
  failure(result, /data-static\/employers-stats\.json/);
  assert.ok(result.stderr.toString().includes(REGENERATE));
  return result;
}

const noOutside = { rows: 0, batches: 0, contributors: 0, since: null };

test('1. Only maintainer batches leave the outside figures empty', (t) => {
  const root = fixture(t);
  manifest(root, 'batch', { contributor: 'maint' });
  boards(root, [row('batch')]);
  assert.deepEqual(computeEmployerStats(root), {
    ...noOutside, as_of: '2024-03-01', boards_added_7d: 1, last_board_added_on: '2024-03-01',
  });
});

test('2. An all-retired outside batch contributes to none of the figures', (t) => {
  const root = fixture(t);
  manifest(root, 'kept', { contributor: 'maint' });
  manifest(root, 'retired');
  boards(root, [row('kept'), row('retired', '2024-03-02', { retired: true })]);
  assert.deepEqual(computeEmployerStats(root), {
    ...noOutside, as_of: '2024-03-01', boards_added_7d: 1, last_board_added_on: '2024-03-01',
  });
});

test('3. Distinct outside batches can credit the same account with different casing', (t) => {
  const root = fixture(t);
  manifest(root, 'a', { contributor: 'Outsider' });
  manifest(root, 'z', { contributor: 'outsider', date: '2024-02-27' });
  boards(root, [row('a'), row('z')]);
  assert.deepEqual(computeEmployerStats(root), {
    rows: 2, batches: 2, contributors: 1, since: '2024-02-27',
    as_of: '2024-03-01', boards_added_7d: 2, last_board_added_on: '2024-03-01',
  });
});

test('4. A community batch credited to a maintainer is classified by the roster', (t) => {
  const root = fixture(t);
  manifest(root, 'batch', { contributor: 'maint', source: 'community' });
  boards(root, [row('batch', '2024-03-01', { source: 'community' })]);
  assert.deepEqual(computeEmployerStats(root), {
    ...noOutside, as_of: '2024-03-01', boards_added_7d: 1, last_board_added_on: '2024-03-01',
  });
});

test('5. The window includes six days before its end and excludes seven days before', (t) => {
  const root = fixture(t);
  manifest(root, 'batch', { date: '2024-02-23', rows: 3 });
  boards(root, [row('batch', '2024-02-23'), row('batch', '2024-02-24'), row('batch')]);
  assert.equal(computeEmployerStats(root).boards_added_7d, 2);
});

test('6. The newest retired row sets neither date field', (t) => {
  const root = fixture(t);
  manifest(root, 'batch', { rows: 2 });
  boards(root, [row('batch', '2024-04-01', { retired: true }), row('batch')]);
  const stats = computeEmployerStats(root);
  assert.equal(stats.as_of, '2024-03-01');
  assert.equal(stats.last_board_added_on, '2024-03-01');
});

test('7. All retired rows leave both date fields empty and the window count zero', (t) => {
  const root = fixture(t);
  manifest(root, 'batch');
  boards(root, [row('batch', '2024-03-01', { retired: true })]);
  assert.deepEqual(computeEmployerStats(root), {
    ...noOutside, as_of: null, boards_added_7d: 0, last_board_added_on: null,
  });
});

const exactBytes = Buffer.from(
  '{\n' +
  '  "rows": 2,\n' +
  '  "batches": 2,\n' +
  '  "contributors": 1,\n' +
  '  "since": "2024-03-03",\n' +
  '  "as_of": "2024-03-11",\n' +
  '  "boards_added_7d": 3,\n' +
  '  "last_board_added_on": "2024-03-11"\n' +
  '}\n',
);

function orderedFixture(t) {
  const root = fixture(t);
  manifest(root, 'z', { date: '2024-03-05' });
  manifest(root, 'M', { contributor: 'maint', date: '2024-03-03', rows: 2 });
  manifest(root, 'a', { date: '2024-03-03' });
  boards(root, [row('M', '2024-03-04'), row('M', '2024-03-05')], BOARDS + '/fixture/z.ndjson');
  boards(root, [row('a', '2024-03-06')]);
  boards(root, [row('z', '2024-03-11')], BOARDS + '/other/a.ndjson');
  return root;
}

const fakeClock = `
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [0])); }
    static now() { return 0; }
  };
`;

const reverseEnumeration = `
  import fs, { readdirSync } from 'node:fs';
  import { syncBuiltinESMExports } from 'node:module';
  const readDirectory = readdirSync;
  fs.readdirSync = (...args) => readDirectory(...args).reverse();
  syncBuiltinESMExports();
`;

function preload(root, name, source) {
  const path = name + '.mjs';
  put(root, path, source);
  return ['--import', join(root, path)];
}

function assertExactModes(root, env = {}, nodeFlags = []) {
  const printed = cli(root, [], env, nodeFlags);
  success(printed);
  assert.deepEqual(printed.stdout, exactBytes);
  const written = cli(root, ['--write'], env, nodeFlags);
  success(written);
  assert.equal(written.stdout.length, 0);
  assert.deepEqual(readFileSync(join(root, OUTPUT)), exactBytes);
}

test('8. A fixture copy without git metadata yields the same bytes with noisy inputs', (t) => {
  const root = orderedFixture(t);
  put(root, '.git/HEAD', 'ref: refs/heads/fixture\n');
  const original = cli(root);
  success(original);
  assert.deepEqual(original.stdout, exactBytes);

  const copy = fixture(t);
  cpSync(join(root, 'employers'), join(copy, 'employers'), { recursive: true });
  put(copy, 'employers/inbox/invalid.ndjson', 'invalid\n');
  boards(copy, [row('M', '2024-03-05'), row('M', '2024-03-04')], BOARDS + '/fixture/z.ndjson');
  assert.equal(existsSync(join(copy, '.git')), false);
  assertExactModes(copy, { TZ: 'Pacific/Kiritimati' }, preload(copy, 'override', fakeClock + reverseEnumeration));
});

test('9. Missing, unreadable, empty and malformed rosters fail before writing', (t) => {
  const root = fixture(t);
  rmSync(join(root, ROSTER));
  rejected(root, /roster/);
  mkdirSync(join(root, ROSTER));
  rejected(root, /roster/);
  rmSync(join(root, ROSTER), { recursive: true });
  for (const roster of ['', '# Comment only\n', 'maint\n@invalid\n', 'măint\n', 'maint--other\n']) {
    put(root, ROSTER, roster);
    rejected(root, /roster/);
  }
});

test('10. A retired orphan and an unlinked manifest fail before writing', (t) => {
  const root = fixture(t);
  boards(root, [row('missing', '2024-03-01', { retired: true })]);
  rejected(root, /row/);
  boards(root, []);
  manifest(root, 'unlinked', { rows: 0 });
  rejected(root, /manifest/);
});

test('11. Free-text sentinels stay out of JSON and both diagnostic streams', (t) => {
  const root = fixture(t);
  const id = 'sentinel-manifest';
  const fields = {
    contributor: 'sentinel-contributor', signed_by: 'sentinel-signature',
    attribution: 'sentinel-attribution', on_behalf_of: 'sentinel-representative', origin: 'sentinel-origin',
  };
  put(root, ROSTER, 'sentinel-roster\n');
  boards(root, [row(id, '2024-03-01', { name: 'sentinel-row-name' })]);
  manifest(root, id, fields);

  function noLeak(result) {
    for (const bytes of [result.stdout, result.stderr, readFileSync(join(root, OUTPUT))]) {
      assert.doesNotMatch(bytes.toString(), /sentinel-/);
    }
  }

  const write = cli(root, ['--write']);
  success(write);
  noLeak(write);
  const print = cli(root);
  success(print);
  noLeak(print);
  const check = cli(root, ['--check']);
  success(check);
  noLeak(check);

  const before = readFileSync(join(root, OUTPUT));
  put(root, ROSTER, 'sentinel-contributor\n');
  noLeak(checkFails(root));
  put(root, ROSTER, 'sentinel-roster!\n');
  const invalidRoster = cli(root, ['--write']);
  failure(invalidRoster, /roster/);
  noLeak(invalidRoster);
  put(root, ROSTER, 'sentinel-roster\n');
  put(root, MANIFESTS + '/' + id + '.json', 'sentinel-invalid-json');
  const invalidManifest = cli(root, ['--write']);
  failure(invalidManifest, /manifest/);
  noLeak(invalidManifest);
  manifest(root, id, fields);
  put(root, BOARD_FILE, 'sentinel-invalid-row\n');
  const invalidRow = cli(root, ['--write']);
  failure(invalidRow, /row/);
  noLeak(invalidRow);
  assert.deepEqual(readFileSync(join(root, OUTPUT)), before);
});

test('12. Check detects missing, whitespace-only and stale bytes', (t) => {
  const root = fixture(t);
  checkFails(root);
  assert.equal(existsSync(join(root, OUTPUT)), false);
  success(cli(root, ['--write']));
  success(cli(root, ['--check']));
  const before = readFileSync(join(root, OUTPUT), 'utf8');
  put(root, OUTPUT, before + '\n');
  checkFails(root);
  put(root, OUTPUT, before);
  manifest(root, 'new-batch');
  boards(root, [row('new-batch')]);
  checkFails(root);
  success(cli(root, ['--write']));
  success(cli(root, ['--check']));
});

test('13. The generator runs on the live registry and prints the published shape', () => {
  // The figures are computed by whoever publishes them, so no committed file can go stale between batches.
  const result = cli(ROOT);
  success(result);
  const figures = JSON.parse(result.stdout.toString());
  assert.deepEqual(Object.keys(figures), [
    'rows', 'batches', 'contributors', 'since', 'as_of', 'boards_added_7d', 'last_board_added_on',
  ]);
  for (const key of ['rows', 'batches', 'contributors', 'boards_added_7d']) {
    assert.ok(Number.isSafeInteger(figures[key]) && figures[key] >= 0, key);
  }
  for (const key of ['since', 'as_of', 'last_board_added_on']) {
    assert.ok(figures[key] === null || /^\d{4}-\d{2}-\d{2}$/.test(figures[key]), key);
  }
  assert.equal(figures.last_board_added_on, figures.as_of);
  assert.ok(figures.boards_added_7d === 0 || figures.as_of !== null);
});

test('14. A partly retired outside batch from another source counts only active rows', (t) => {
  const root = fixture(t);
  manifest(root, 'batch', { rows: 2, source: 'manual' });
  boards(root, [
    row('batch', '2024-02-28', { retired: true, source: 'manual' }),
    row('batch', '2024-03-01', { retired: false, source: 'manual' }),
  ]);
  assert.deepEqual(computeEmployerStats(root), {
    rows: 1, batches: 1, contributors: 1, since: '2024-02-28',
    as_of: '2024-03-01', boards_added_7d: 1, last_board_added_on: '2024-03-01',
  });
});

test('15. Maintainer matching ignores case and accepts roster comments', (t) => {
  const root = fixture(t);
  put(root, ROSTER, '# Roster\r\n\r\n  Maint # Account\r\n');
  manifest(root, 'batch', { contributor: 'maint' });
  boards(root, [row('batch')]);
  assert.deepEqual(computeEmployerStats(root), {
    ...noOutside, as_of: '2024-03-01', boards_added_7d: 1, last_board_added_on: '2024-03-01',
  });
});

test('16. Editing the roster alone reclassifies a past batch', (t) => {
  const root = fixture(t);
  manifest(root, 'batch');
  boards(root, [row('batch')]);
  success(cli(root, ['--write']));
  const before = readFileSync(join(root, OUTPUT));
  assert.equal(JSON.parse(before).rows, 1);
  put(root, ROSTER, 'maint\noutsider\n');
  checkFails(root);
  success(cli(root, ['--write']));
  const after = readFileSync(join(root, OUTPUT));
  assert.notDeepEqual(after, before);
  assert.deepEqual(JSON.parse(after), {
    ...noOutside, as_of: '2024-03-01', boards_added_7d: 1, last_board_added_on: '2024-03-01',
  });
});

test('17. Null manifests with or without links and mismatched identifiers fail', (t) => {
  const root = fixture(t);
  put(root, MANIFESTS + '/batch.json', 'null');
  rejected(root, /manifest/);
  boards(root, [row('batch')]);
  rejected(root, /manifest/);
  manifest(root, 'batch', { id: 'mismatch' });
  rejected(root, /manifest/);
});

test('18. Impossible and noncanonical dates fail in rows and manifests', (t) => {
  const root = fixture(t);
  for (const date of ['2026-02-30', '2024-3-01', '2024-03-01\n']) {
    manifest(root, 'batch', { date });
    boards(root, [row('batch')]);
    rejected(root, /manifest/);
    manifest(root, 'batch');
    boards(root, [row('batch', date, { retired: true })]);
    rejected(root, /row/);
  }
});

test('19. Default and check modes preserve bytes and mtime', (t) => {
  const root = fixture(t);
  success(cli(root));
  assert.equal(existsSync(join(root, OUTPUT)), false);
  success(cli(root, ['--write']));
  const path = join(root, OUTPUT);
  utimesSync(path, 1, 1);
  const before = readFileSync(path);
  const mtime = statSync(path).mtimeMs;
  success(cli(root));
  success(cli(root, ['--check']));
  assert.deepEqual(readFileSync(path), before);
  assert.equal(statSync(path).mtimeMs, mtime);

  put(root, OUTPUT, before.toString() + '\n');
  utimesSync(path, 1, 1);
  checkFails(root);
  assert.deepEqual(readFileSync(path), Buffer.concat([before, Buffer.from('\n')]));
  assert.equal(statSync(path).mtimeMs, mtime);
});

test('20. Exact CLI bytes survive independent environment, input order and inbox changes', (t) => {
  const root = orderedFixture(t);
  assertExactModes(root);
  assertExactModes(root, { TZ: 'Pacific/Kiritimati' });
  assertExactModes(root, { TZ: 'America/New_York' });
  assertExactModes(root, { LC_ALL: 'sv_SE.UTF-8' });
  assertExactModes(root, {}, preload(root, 'clock', fakeClock));
  assertExactModes(root, {}, preload(root, 'reverse', reverseEnumeration));
  put(root, 'employers/inbox/invalid.ndjson', 'invalid\n');
  assertExactModes(root);
});

test('21. Retiring the newest day moves the window back and can increase the count', (t) => {
  const root = fixture(t);
  manifest(root, 'older', { date: '2024-02-24', rows: 3 });
  manifest(root, 'newer', { date: '2024-03-02' });
  const older = [row('older', '2024-02-24'), row('older', '2024-02-24'), row('older')];
  boards(root, [...older, row('newer', '2024-03-02')]);
  const before = computeEmployerStats(root);
  assert.equal(before.as_of, '2024-03-02');
  assert.equal(before.boards_added_7d, 2);

  boards(root, [...older, row('newer', '2024-03-02', { retired: true })]);
  assert.deepEqual(computeEmployerStats(root), {
    rows: 3, batches: 1, contributors: 1, since: '2024-02-24',
    as_of: '2024-03-01', boards_added_7d: 3, last_board_added_on: '2024-03-01',
  });
});

test('Manifest validation rejects invalid contributors and mismatched total row counts', (t) => {
  const root = fixture(t);
  boards(root, [row('batch'), row('batch', '2024-03-02', { retired: true })]);
  manifest(root, 'batch', { rows: 2, contributor: 'outside--account' });
  rejected(root, /manifest/);
  manifest(root, 'batch', { rows: 1 });
  rejected(root, /manifest/);
  manifest(root, 'batch', { rows: '2' });
  rejected(root, /manifest/);
});

test('An empty registry with a populated roster has empty figures', (t) => {
  const root = fixture(t);
  rmSync(join(root, 'employers'), { recursive: true });
  mkdirSync(join(root, 'employers', 'contributions'), { recursive: true });
  mkdirSync(join(root, 'employers', 'boards'), { recursive: true });
  assert.deepEqual(computeEmployerStats(root), {
    ...noOutside, as_of: null, boards_added_7d: 0, last_board_added_on: null,
  });
});

test('A missing registry directory fails instead of reporting zeros', (t) => {
  for (const dir of ['contributions', 'boards']) {
    const root = fixture(t);
    rmSync(join(root, 'employers', dir), { recursive: true, force: true });
    assert.throws(() => computeEmployerStats(root));
  }
});
