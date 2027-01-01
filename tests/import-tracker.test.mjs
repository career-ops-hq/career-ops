// tests/import-tracker.test.mjs — import-tracker.mjs adds the applications in
// another tracker's CSV export to applications.md, dry run by default.
//
// Every case runs the REAL CLI against a temp data root with fictional rows,
// then reads the tracker back. No real user data is used or copied.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { getBash } from './helpers.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'import-tracker.mjs');

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |';
const SEP = '|---|------|---------|------|-------|--------|-----|--------|-------|-----|';
const trackerText = (rows) => ['# Applications Tracker', '', HEADER, SEP, ...rows, ''].join('\n');
const EXISTING = [
  '| 1 | 2026-06-01 | Northwind Grocers | Data Analyst | 4.2/5 | Responded | ✅ | [1](reports/001-northwind-grocers-2026-06-01.md) | Remote | |',
  '| 2 | 2026-06-02 | Bramblewood Bank | BI Developer | 3.9/5 | Evaluated | ❌ | [2](reports/002-bramblewood-bank-2026-06-02.md) | | [example.com](https://jobs.example.com/bramblewood/77) |',
];

const TEAL_CSV = [
  'Company,Job Position,Status,Date Applied,Location,Job URL,Excitement',
  'Larkspur Analytics,"Analytics Engineer, Platform",Applied,7/3/2026,Remote,https://jobs.example.com/larkspur/1,4',
  'Quillfeather Health,Data Analyst II,Interviewing,7/14/2026,"Denver, CO",https://jobs.example.com/quillfeather/2,5',
  'Tidewater Freight,BI Developer,Not Selected,8/1/2026,,,3',
  'Saltmarsh Labs,Analytics Engineer,Negotiating,8/2/2026,,,5',
  'Fennwick Insurance,Data Analyst,Withdrawn,8/3/2026,,,1',
  'Cobaltline Energy,Senior Data Analyst,Bookmarked,,,https://jobs.example.com/cobaltline/3,2',
  'Northwind Grocers,Data Analyst,Interviewing,6/1/2026,,,4',
  'Granite Hollow Bank,BI Developer,Applied,8/5/2026,,https://jobs.example.com/bramblewood/77,3',
  'Marrowfield Foods,Analytics Engineer,Hold for later review,8/6/2026,,,3',
].join('\r\n');

function makeRoot({ tracker = trackerText(EXISTING), csv = TEAL_CSV, baseDir = tmpdir() } = {}) {
  const root = mkdtempSync(join(baseDir, 'import-tracker-test-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'reports'), { recursive: true });
  const trackerPath = join(root, 'data', 'applications.md');
  if (tracker !== null) writeFileSync(trackerPath, tracker);
  const csvPath = join(root, 'export.csv');
  writeFileSync(csvPath, csv);
  return { root, trackerPath, csvPath, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function run(fx, args = [], { csv = fx.csvPath, cwd, env: extra } = {}) {
  const env = { ...process.env, CAREER_OPS_ROOT: fx.root, CAREER_OPS_TRACKER: '', CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER_DB: join(fx.root, 'tracker.db') };
  delete env.CAREER_OPS_ADDITIONS;
  delete env.CAREER_OPS_BATCH_STATE;
  delete env.CAREER_OPS_REPORTS_DIR;
  delete env.CAREER_OPS_PDF_INDEX;
  Object.assign(env, extra);
  return spawnSync(process.execPath, [SCRIPT, csv, ...args], { encoding: 'utf-8', env, cwd, timeout: 60_000 });
}

function withRoot(opts, fn) {
  const fx = makeRoot(opts);
  try { return fn(fx); } finally { fx.cleanup(); }
}

function rowsOf(text) {
  return text.split('\n').filter((l) => /^\|\s*\d+\s*\|/.test(l)).map((l) => l.split('|').map((c) => c.trim()));
}

function rowFor(text, company) {
  return rowsOf(text).find((cells) => cells[3] === company);
}

test('a dry run is the default and writes nothing', () => {
  withRoot({}, (fx) => {
    const before = readFileSync(fx.trackerPath, 'utf-8');
    const r = run(fx);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.match(r.stdout, /5 to import/);
    assert.equal(readFileSync(fx.trackerPath, 'utf-8'), before, 'tracker must be byte-identical');
    assert.equal(existsSync(join(fx.root, 'batch', 'tracker-additions')), false, 'no addition files in a dry run');
  });
});

test('--confirm adds each applied row with an ISO date, a tracker state and the N/A score', () => {
  withRoot({}, (fx) => {
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const text = readFileSync(fx.trackerPath, 'utf-8');
    assert.equal(rowsOf(text).length, EXISTING.length + 5);

    const larkspur = rowFor(text, 'Larkspur Analytics');
    assert.deepEqual(larkspur.slice(2, 9), ['2026-07-03', 'Larkspur Analytics', 'Analytics Engineer, Platform', 'N/A', 'Applied', '❌', '—']);
    assert.match(larkspur[10], /\(https:\/\/jobs\.example\.com\/larkspur\/1\)/, 'posting link kept in the URL column');

    const states = Object.fromEntries(['Quillfeather Health', 'Tidewater Freight', 'Saltmarsh Labs', 'Fennwick Insurance']
      .map((c) => [c, rowFor(text, c)[6]]));
    assert.deepEqual(states, {
      'Quillfeather Health': 'Interview',
      'Tidewater Freight': 'Rejected',
      'Saltmarsh Labs': 'Offer',
      'Fennwick Insurance': 'Discarded',
    });
    assert.match(rowFor(text, 'Quillfeather Health')[9], /Interviewing/, 'the source stage stays readable in Notes');
  });
});

test('rows the tracker already holds, unapplied stages and unknown stages are not added', () => {
  withRoot({}, (fx) => {
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const text = readFileSync(fx.trackerPath, 'utf-8');
    assert.equal(rowsOf(text).filter((c) => c[3] === 'Northwind Grocers').length, 1, 'same company and role is not added twice');
    assert.equal(rowFor(text, 'Northwind Grocers')[6], 'Responded', 'an import never rewrites a tracked row');
    assert.equal(rowFor(text, 'Granite Hollow Bank'), undefined, 'same posting URL as #2 is not added');
    assert.equal(rowFor(text, 'Cobaltline Energy'), undefined, 'a bookmarked posting was never applied to');
    assert.equal(rowFor(text, 'Marrowfield Foods'), undefined, 'an unknown stage is not guessed');
    assert.match(r.stdout, /"Hold for later review"/, 'the unknown stage is named');
  });
});

test('a tracked posting is found again when the import adds a channel tag to its link', () => {
  const lever = 'https://jobs.lever.co/acme-example/5ac21346-8e0c-4494-8e7a-3eb92ff77902';
  const personio = 'https://globex-example.jobs.personio.de/job/100000';
  const generic = 'https://careers.example.com/jobs/10';
  const tracker = trackerText([
    `| 1 | 2026-06-01 | Acme Example | Data Engineer | 4.1/5 | Applied | ❌ | — | | [lever](${lever}) |`,
    `| 2 | 2026-06-02 | Globex Example | Data Engineer | 4.0/5 | Applied | ❌ | — | | [personio](${personio}) |`,
    `| 3 | 2026-06-03 | Initech Example | Data Engineer | 3.8/5 | Applied | ❌ | — | | [example](${generic}) |`,
  ]);
  const otherLever = 'https://jobs.lever.co/umbrella-example/0b5f3a6e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
  const csv = [
    'Company,Job Position,Status,Date Applied,Job URL',
    `Acme Example,Data Engineer,Applied,2026-06-01,${lever}?source=LinkedIn`,
    `Globex Example,Data Engineer,Applied,2026-06-02,${personio}?source=LinkedIn`,
    // A careers site of its own may route postings by query, so the tag stays part of its link.
    `Initech Example,Data Engineer,Applied,2026-06-03,${generic}?source=LinkedIn`,
    // Two spellings of one posting in the same file are one row.
    `Umbrella Example,Data Engineer,Applied,2026-06-04,${otherLever}`,
    `Umbrella Example,Data Engineer,Interviewing,2026-06-05,${otherLever}?source=LinkedIn`,
    // Two postings under one title stay two rows.
    'Umbrella Example,Data Engineer,Applied,2026-06-06,https://jobs.lever.co/umbrella-example/9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a',
  ].join('\n');
  withRoot({ tracker, csv }, (fx) => {
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const rows = rowsOf(readFileSync(fx.trackerPath, 'utf-8'));
    const count = (company) => rows.filter((c) => c[3] === company).length;
    assert.equal(count('Acme Example'), 1, 'a Lever link with ?source=LinkedIn is the tracked posting');
    assert.equal(count('Globex Example'), 1, 'a Personio link with ?source=LinkedIn is the tracked posting');
    assert.equal(count('Initech Example'), 2, 'a generic careers link keeps its query');
    assert.equal(count('Umbrella Example'), 2, 'one posting spelled twice is one row; a second posting is another');
  });
});

test('a language version of a tracked posting is its own row, and the preview names the linked row', () => {
  const personio = 'https://globex-example.jobs.personio.de/job/100000';
  const lever = 'https://jobs.lever.co/acme-example/5ac21346-8e0c-4494-8e7a-3eb92ff77902';
  const tracker = trackerText([
    `| 1 | 2026-06-01 | Globex Example | Data Engineer | 4.0/5 | Applied | ❌ | — | | [personio](${personio}) |`,
    '| 2 | 2026-06-02 | Acme Example | Data Engineer | 4.1/5 | Applied | ❌ | — | | |',
    `| 3 | 2026-06-03 | Acme Example | Data Engineer | 4.1/5 | Applied | ❌ | — | | [lever](${lever}) |`,
  ]);
  const csv = [
    'Company,Job Position,Status,Date Applied,Job URL',
    `Globex Example,Data Engineer,Applied,2026-06-04,${personio}?language=de`,
    `Acme Example,Data Engineer,Applied,2026-06-05,${lever}?source=LinkedIn`,
  ].join('\n');
  withRoot({ tracker, csv }, (fx) => {
    const r = run(fx);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.match(r.stdout, /1 to import/, describeSpawn(r));
    assert.match(r.stdout, /#3\b/, 'the tagged Lever link is tracked as #3, the row with its link');
    assert.doesNotMatch(r.stdout, /#2\b/, 'not as #2, the row with no link');
  });
});

test('the merge rechecks a tagged link against a row tracked after the import was planned', () => {
  const lever = 'https://jobs.lever.co/acme-example/5ac21346-8e0c-4494-8e7a-3eb92ff77902';
  const tracker = trackerText([
    `| 1 | 2026-06-01 | Acme Example | Data Engineer | 4.1/5 | Applied | ❌ | — | | [lever](${lever}) |`,
  ]);
  withRoot({ tracker, csv: 'Company,Title\n' }, (fx) => {
    // The TSV import-tracker writes for a row it planned before #1 was merged.
    const additions = join(fx.root, 'additions');
    mkdirSync(additions);
    mkdirSync(join(fx.root, 'batch'), { recursive: true });
    writeFileSync(join(fx.root, 'batch', 'batch-state.tsv'), BATCH_HEADER);
    writeFileSync(join(additions, '2-acme-example.tsv'),
      'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl\n'
      + `2\t2026-06-05\tAcme Example\tData Engineer\tApplied\tN/A\t❌\t—\tImported\t${lever}?source=LinkedIn\n`);
    const env = { ...process.env, CAREER_OPS_ROOT: fx.root, CAREER_OPS_TRACKER: fx.trackerPath, CAREER_OPS_ADDITIONS: additions,
      CAREER_OPS_BATCH_STATE: join(fx.root, 'batch', 'batch-state.tsv'), CAREER_OPS_MERGE_CSV_IMPORT: '1' };
    delete env.CAREER_OPS_DATA_DIR;
    const r = spawnSync(process.execPath, [join(ROOT, 'merge-tracker.mjs')], { encoding: 'utf-8', env, timeout: 60_000 });
    assert.equal(r.status, 0, describeSpawn(r));
    assert.match(r.stdout, /already tracked as #1/, describeSpawn(r));
    assert.equal(rowsOf(readFileSync(fx.trackerPath, 'utf-8')).length, 1);
  });
});

test('the merge recheck names the row that carries the posting link before an unlinked row', () => {
  const lever = 'https://jobs.lever.co/acme-example/5ac21346-8e0c-4494-8e7a-3eb92ff77902';
  const tracker = trackerText([
    '| 1 | 2026-06-01 | Acme Example | Data Engineer | 4.1/5 | Applied | ❌ | — | | |',
    `| 2 | 2026-06-03 | Acme Example | Data Engineer | 4.0/5 | Applied | ❌ | — | | [lever](${lever}) |`,
  ]);
  withRoot({ tracker, csv: 'Company,Title\n' }, (fx) => {
    const additions = join(fx.root, 'additions');
    mkdirSync(additions);
    mkdirSync(join(fx.root, 'batch'), { recursive: true });
    writeFileSync(join(fx.root, 'batch', 'batch-state.tsv'), BATCH_HEADER);
    writeFileSync(join(additions, '3-acme-example.tsv'),
      'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl\n'
      + `3\t2026-06-05\tAcme Example\tData Engineer\tApplied\tN/A\t❌\t—\tImported\t${lever}?source=LinkedIn\n`);
    const env = { ...process.env, CAREER_OPS_ROOT: fx.root, CAREER_OPS_TRACKER: fx.trackerPath, CAREER_OPS_ADDITIONS: additions,
      CAREER_OPS_BATCH_STATE: join(fx.root, 'batch', 'batch-state.tsv'), CAREER_OPS_MERGE_CSV_IMPORT: '1' };
    delete env.CAREER_OPS_DATA_DIR;
    const r = spawnSync(process.execPath, [join(ROOT, 'merge-tracker.mjs')], { encoding: 'utf-8', env, timeout: 60_000 });
    assert.equal(r.status, 0, describeSpawn(r));
    assert.match(r.stdout, /already tracked as #2/, describeSpawn(r));
    assert.equal(rowsOf(readFileSync(fx.trackerPath, 'utf-8')).length, 2);
  });
});

test('a stage named like an object property is an unknown stage, not a crash', () => {
  const csv = 'Company,Title,Status\nAcme Example,Analyst,constructor\nGlobex Example,Engineer,Applied\n';
  withRoot({ csv }, (fx) => {
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const text = readFileSync(fx.trackerPath, 'utf-8');
    assert.equal(rowFor(text, 'Acme Example'), undefined);
    assert.equal(rowFor(text, 'Globex Example')[6], 'Applied');
  });
});

test('a second import of the same file adds nothing', () => {
  withRoot({}, (fx) => {
    assert.equal(run(fx, ['--confirm']).status, 0);
    const once = readFileSync(fx.trackerPath, 'utf-8');
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(readFileSync(fx.trackerPath, 'utf-8'), once);
  });
});

test('confirm preserves distinct imported applications whose titles fuzzy-match', () => {
  const csv = [
    'Company,Job Position,Status,Date Applied',
    'Northwind Accounts,Corporate Relationship Account Manager Paris,Applied,2026-10-01',
    'Northwind Accounts,Corporate Relationship Account Manager London,Interviewing,2026-10-12',
  ].join('\n');
  withRoot({ csv, tracker: null }, (fx) => {
    const result = run(fx, ['--confirm']);
    assert.equal(result.status, 0, describeSpawn(result));
    const fields = () => rowsOf(readFileSync(fx.trackerPath, 'utf8'))
      .map((row) => [row[2], row[4], row[6]]);
    const expected = [
      ['2026-10-01', 'Corporate Relationship Account Manager Paris', 'Applied'],
      ['2026-10-12', 'Corporate Relationship Account Manager London', 'Interview'],
    ];
    assert.deepEqual(fields(), expected);
    assert.equal(run(fx, ['--confirm']).status, 0);
    assert.deepEqual(fields(), expected);
  });
});

test('--confirm leaves no reservation or addition file behind', () => {
  withRoot({}, (fx) => {
    assert.equal(run(fx, ['--confirm']).status, 0);
    assert.deepEqual(readdirSync(join(fx.root, 'reports')), [], 'reserved numbers are released');
    assert.equal(existsSync(join(fx.root, 'batch', 'tracker-additions')), false, 'confirm does not use the shared additions directory');
  });
});

test('--confirm does not merge or remove a TSV that was already waiting', () => {
  withRoot({}, (fx) => {
    const dir = join(fx.root, 'batch', 'tracker-additions');
    mkdirSync(dir, { recursive: true });
    const decoy = join(dir, '900-decoy-co.tsv');
    writeFileSync(decoy, 'pending decoy\n');
    const envDir = mkdtempSync(join(tmpdir(), 'import-tracker-env-'));
    const envDecoy = join(envDir, '901-other-co.tsv');
    writeFileSync(envDecoy, 'env decoy\n');
    try {
      const inherited = run(fx, ['--confirm'], { env: { CAREER_OPS_ADDITIONS: envDir } });
      assert.equal(inherited.status, 0, describeSpawn(inherited));
      assert.equal(readFileSync(decoy, 'utf-8'), 'pending decoy\n');
      assert.equal(readFileSync(envDecoy, 'utf-8'), 'env decoy\n');
      assert.ok(rowFor(readFileSync(fx.trackerPath, 'utf-8'), 'Larkspur Analytics'));
    } finally {
      rmSync(envDir, { recursive: true, force: true });
    }
  });
});

test('a relative CSV name is read from the data root', () => {
  withRoot({}, (fx) => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'import-tracker-cwd-'));
    writeFileSync(join(elsewhere, 'export.csv'), 'Company,Job Position,Status\nNot The File,Analyst,Applied\n');
    try {
      const r = run(fx, [], { csv: 'export.csv', cwd: elsewhere });
      assert.equal(r.status, 0, describeSpawn(r));
      assert.match(r.stdout, /5 to import/);
      assert.doesNotMatch(r.stdout, /Not The File/);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});

test('a fresh install with no tracker gets one holding the imported rows', () => {
  withRoot({ tracker: null }, (fx) => {
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const text = readFileSync(fx.trackerPath, 'utf-8');
    assert.equal(rowsOf(text).length, 7);
    assert.match(rowFor(text, 'Larkspur Analytics')[10], /jobs\.example\.com\/larkspur\/1/);
  });
});

test('a fresh install importing rows with no links still gets a URL column', () => {
  // The tracker outlives the import: later evaluations dedup on the URL column.
  const csv = 'Company,Title,Date Applied\nAcme Example,Analyst,2026-04-03\n';
  withRoot({ tracker: null, csv }, (fx) => {
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const text = readFileSync(fx.trackerPath, 'utf-8');
    assert.ok(text.split('\n').includes(HEADER), text);
    assert.equal(rowsOf(text).length, 1);
  });
});

test('slash dates read day first when the file proves it', () => {
  const csv = 'Company,Title,Date Applied\nAcme Example,Analyst,03/04/2026\nGlobex Example,Engineer,25/04/2026\n';
  withRoot({ csv }, (fx) => {
    assert.equal(run(fx, ['--confirm']).status, 0);
    const text = readFileSync(fx.trackerPath, 'utf-8');
    assert.equal(rowFor(text, 'Acme Example')[2], '2026-04-03');
    assert.equal(rowFor(text, 'Globex Example')[2], '2026-04-25');
  });
});

test('dotted dates read day first even when every day fits both orders', () => {
  // DD.MM.YYYY is the day-first spelling (German, Swiss, Polish, Russian ...
  // exports). Read month first, 05.11.2026 became 11 May and 12.09.2026 a date
  // in December.
  const csv = 'Company,Title,Date Applied\nAcme Example,Analyst,05.11.2026\nGlobex Example,Engineer,12.09.2026\n';
  withRoot({ csv }, (fx) => {
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const text = readFileSync(fx.trackerPath, 'utf-8');
    assert.equal(rowFor(text, 'Acme Example')[2], '2026-11-05');
    assert.equal(rowFor(text, 'Globex Example')[2], '2026-09-12');
  });
});

test('a file mixing dotted dates and month-first slash dates is refused', () => {
  const csv = 'Company,Title,Date Applied\nAcme Example,Analyst,05.11.2026\nGlobex Example,Engineer,11/25/2026\n';
  withRoot({ csv }, (fx) => {
    const before = readFileSync(fx.trackerPath, 'utf-8');
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /day\/month\/year and month\/day\/year/);
    assert.equal(readFileSync(fx.trackerPath, 'utf-8'), before);
  });
});

test('a date column mixing day-first and month-first dates is refused', () => {
  const csv = 'Company,Title,Date Applied\nAcme Example,Analyst,04/25/2026\nGlobex Example,Engineer,25/04/2026\n';
  withRoot({ csv }, (fx) => {
    const before = readFileSync(fx.trackerPath, 'utf-8');
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /day\/month\/year and month\/day\/year/);
    assert.equal(readFileSync(fx.trackerPath, 'utf-8'), before);
  });
});

test('a long date with its weekday and an ordinal day keeps its date', () => {
  // A spreadsheet's long date format leads with the weekday, and hand-typed dates
  // carry ordinals. Neither was read, so each row got the import day as its date.
  const csv = [
    'Company,Title,Date Applied',
    'Acme Example,Analyst,"Tuesday, December 1, 2026"',
    'Globex Example,Engineer,"Dec. 22nd, 2026"',
    'Initech Example,Developer,3rd Nov 2026',
    'Hooli Example,Designer,"Tue, 22 Dec 2026"',
    'Umbrella Example,Manager,"Monday, December 1, 2026"',
  ].join('\n');
  withRoot({ csv }, (fx) => {
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const text = readFileSync(fx.trackerPath, 'utf-8');
    assert.equal(rowFor(text, 'Acme Example')[2], '2026-12-01');
    assert.equal(rowFor(text, 'Globex Example')[2], '2026-12-22');
    assert.equal(rowFor(text, 'Initech Example')[2], '2026-11-03');
    assert.equal(rowFor(text, 'Hooli Example')[2], '2026-12-22');
    // 1 December 2026 is a Tuesday: the date is not guessed from a wrong weekday.
    assert.match(rowFor(text, 'Umbrella Example')[9], /no date in source/);
  });
});

test('a written-out date with a time of day keeps its date', () => {
  // The time made the date unreadable, so the row got the import day as its date.
  const csv = [
    'Company,Title,Date Applied',
    'Acme Example,Analyst,"November 3, 2026 9:15 AM"',
    'Globex Example,Engineer,"Tue, 22 Dec 2026 14:30:00"',
    'Initech Example,Developer,"Dec 1st, 2026, at 2:00 PM"',
    'Hooli Example,Designer,"November 31, 2026 9:15 AM"',
    'Umbrella Example,Tester,"November 4, 2026 9 AM"',
  ].join('\n');
  withRoot({ csv }, (fx) => {
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const text = readFileSync(fx.trackerPath, 'utf-8');
    assert.equal(rowFor(text, 'Acme Example')[2], '2026-11-03');
    assert.doesNotMatch(rowFor(text, 'Acme Example')[9], /no date in source/);
    assert.equal(rowFor(text, 'Globex Example')[2], '2026-12-22');
    assert.equal(rowFor(text, 'Initech Example')[2], '2026-12-01');
    assert.equal(rowFor(text, 'Umbrella Example')[2], '2026-11-04');
    // A day the calendar does not have stays unreadable, time or not.
    assert.match(rowFor(text, 'Hooli Example')[9], /no date in source/);
  });
});

test('a date with a month name and a two-digit year keeps its date', () => {
  // Excel's d-mmm-yy format. It was not read, so the row got the import day as its date.
  withRoot({ csv: 'Company,Title,Date Applied\nAcme Example,Analyst,23-Jul-26\n' }, (fx) => {
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const cells = rowFor(readFileSync(fx.trackerPath, 'utf-8'), 'Acme Example');
    assert.equal(cells[2], '2026-07-23');
    assert.doesNotMatch(cells[9], /no date in source/);
  });
});

test('a Huntr-style export reads its list and created date', () => {
  const csv = 'Job Title,Company,Created At,List,Source\nAnalyst,Initech Example,2026-09-14T15:04:05.000Z,Interview,LinkedIn\nEngineer,Hooli Example,2026-09-15T09:00:00.000Z,Wishlist,Indeed\n';
  withRoot({ csv }, (fx) => {
    assert.equal(run(fx, ['--confirm']).status, 0);
    const text = readFileSync(fx.trackerPath, 'utf-8');
    assert.deepEqual(rowFor(text, 'Initech Example').slice(2, 7), ['2026-09-14', 'Initech Example', 'Analyst', 'N/A', 'Interview']);
    assert.equal(rowFor(text, 'Hooli Example'), undefined);
  });
});

test('a file with no role column is refused with the headers it has', () => {
  withRoot({ csv: 'Employer,Salary\nAcme Example,100\n' }, (fx) => {
    const r = run(fx);
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /"Employer", "Salary"/);
  });
});

test('a semicolon CSV, as Excel saves it where the decimal sign is a comma, is imported', () => {
  const csv = '\uFEFF' + [
    'Company;Job Title;Status;Date Applied;Location;Job URL;Notes',
    'Müller Example GmbH;Analytics Engineer, Platform;Applied;05.11.2026;Köln;https://jobs.example.com/mueller/1;"Remote; two days on site"',
    'Exemple SA;Data Analyst;Interviewing;12.11.2026;"Lyon, France";;',
  ].join('\r\n') + '\r\n';
  withRoot({ csv }, (fx) => {
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const text = readFileSync(fx.trackerPath, 'utf-8');
    const mueller = rowFor(text, 'Müller Example GmbH');
    assert.deepEqual(mueller.slice(2, 7), ['2026-11-05', 'Müller Example GmbH', 'Analytics Engineer, Platform', 'N/A', 'Applied']);
    assert.match(mueller[9], /Remote; two days on site/, 'a quoted semicolon stays inside its cell');
    assert.match(mueller[10], /\(https:\/\/jobs\.example\.com\/mueller\/1\)/);
    assert.deepEqual(rowFor(text, 'Exemple SA').slice(2, 7), ['2026-11-12', 'Exemple SA', 'Data Analyst', 'N/A', 'Interview']);
  });
});

test('a semicolon CSV with no role column is refused with each header named', () => {
  withRoot({ csv: 'Company;Salary;Notes\nAcme Example;100;\n' }, (fx) => {
    const r = run(fx);
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /No role column found/);
    assert.match(r.stderr, /"Company", "Salary", "Notes"/);
  });
});

test('a tab-separated file is refused with the tabs named', () => {
  withRoot({ csv: 'Company\tTitle\tDate Applied\nAcme Example\tAnalyst\t2026-07-23\n' }, (fx) => {
    const r = run(fx);
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /tabs between its cells.*commas or semicolons/);
  });
});

test('a comma CSV with a tab inside one header is refused with each header named', () => {
  withRoot({ csv: 'Company\tName,Job Function\nAcme Example,Analyst\n' }, (fx) => {
    const r = run(fx);
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /No role column found\. .*"Company\tName", "Job Function"/);
  });
});

test('a semicolon CSV with commas inside a header is imported', () => {
  withRoot({ csv: 'Company;Title;Notes, contacts, links\nAcme Example;Analyst;call Sam\n' }, (fx) => {
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(rowFor(readFileSync(fx.trackerPath, 'utf-8'), 'Acme Example')[4], 'Analyst');
  });
});

test('a comma CSV stays one when its header holds more semicolons than commas', () => {
  const csv = 'Company,Title,"Notes; contacts; links; next steps"\nAcme Example,Analyst,met Sam; call back\n';
  withRoot({ csv }, (fx) => {
    const r = run(fx, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(rowFor(readFileSync(fx.trackerPath, 'utf-8'), 'Acme Example')[4], 'Analyst');
  });
});

test('a CSV that is not UTF-8 is refused instead of importing damaged names', () => {
  const files = {
    // Excel's plain "CSV" format on a Western European or American Windows.
    'Windows-1252': Buffer.from('Company,Title,Status\r\nMüller Example GmbH,Analyst,Applied\r\n', 'latin1'),
    // Without a byte order mark and accented letters, UTF-16 is valid UTF-8 with NULs in it.
    'UTF-16LE': Buffer.from('Company,Title,Status\r\nAcme Example,Analyst,Applied\r\n', 'utf16le'),
    'UTF-16BE': Buffer.from('Company,Title,Status\r\nAcme Example,Analyst,Applied\r\n', 'utf16le').swap16(),
  };
  for (const [encoding, csv] of Object.entries(files)) {
    withRoot({ csv }, (fx) => {
      const before = readFileSync(fx.trackerPath, 'utf-8');
      const r = run(fx, ['--confirm']);
      assert.equal(r.status, 1, `${encoding}: ${describeSpawn(r)}`);
      assert.match(r.stderr, /not UTF-8.*"CSV UTF-8"/, encoding);
      assert.equal(readFileSync(fx.trackerPath, 'utf-8'), before, `${encoding}: nothing is written`);
    });
  }
});

test('--confirm refuses links a tracker with no URL column cannot keep', () => {
  const noUrl = ['# Applications Tracker', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', ''].join('\n');
  const csv = [
    'Company,Job Position,Status,Date Applied,Job URL',
    'Larkspur Analytics,Analytics Engineer,Applied,7/3/2026,https://jobs.example.com/larkspur/1',
    'Larkspur Analytics,Analytics Engineer,Applied,7/9/2026,https://jobs.example.com/larkspur/2',
  ].join('\n');
  withRoot({ tracker: noUrl, csv }, (fx) => {
    const result = run(fx, ['--confirm']);
    assert.equal(result.status, 1, describeSpawn(result));
    assert.match(result.stderr, /no URL column/);
    assert.match(result.stderr, /--backfill-urls/);
    assert.doesNotMatch(result.stdout, /Run again with --confirm/);
    assert.equal(readFileSync(fx.trackerPath, 'utf-8'), noUrl, 'nothing is written');
  });
  const linkless = 'Company,Job Position,Status,Date Applied\nLarkspur Analytics,Analytics Engineer,Applied,7/3/2026\n';
  withRoot({ tracker: noUrl, csv: linkless }, (fx) => {
    const result = run(fx, ['--confirm']);
    assert.equal(result.status, 0, describeSpawn(result));
    assert.ok(rowFor(readFileSync(fx.trackerPath, 'utf-8'), 'Larkspur Analytics'));
  });
});

// One shell word as shellQuote prints it: bare, or single-quoted (a Windows or
// spaced path).
const ARG = "(?:[^\\s']+|'[^']*')";
const QUILLFEATHER_REFUSED = [
  'Company,Job Position,Status,Date Applied,Notes',
  'Larkspur Analytics,Analytics Engineer,Applied,7/3/2026,',
  'Quillfeather Health,Data Analyst II,Applied,7/14/2026,see [7](reports/007-quillfeather-health-2026-07-14.md)',
].join('\n');
const BATCH_HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n';

// Clear the failed batch entry, then run the printed re-run from another
// directory with none of the import's overrides set.
function rerunFromElsewhere(fx, retry) {
  writeFileSync(join(fx.root, 'batch', 'batch-state.tsv'), BATCH_HEADER);
  const env = { ...process.env };
  for (const name of ['CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_TRACKER', 'CAREER_OPS_BATCH_STATE', 'CAREER_OPS_ADDITIONS']) delete env[name];
  // merge-tracker also reads the CHECKOUT's batch/batch-state.tsv (#6449), which this process cannot
  // move without an override. Point it at the fixture's cleared file so a failed row left in a
  // developer's own checkout cannot refuse the row (same isolation as #4742 and #4846).
  env.CAREER_OPS_BATCH_STATE = join(fx.root, 'batch', 'batch-state.tsv');
  const rerun = spawnSync(getBash(), ['-c', retry], { encoding: 'utf-8', env, cwd: tmpdir(), timeout: 60_000 });
  assert.equal(rerun.status, 0, describeSpawn(rerun));
  assert.ok(rowFor(readFileSync(fx.trackerPath, 'utf-8'), 'Quillfeather Health'), 'the re-run adds the row to the same tracker');
}

test('a row merge refuses keeps its file and number and fails the import', () => {
  const csv = [
    'Company,Job Position,Status,Date Applied,Notes',
    'Larkspur Analytics,Analytics Engineer,Applied,7/3/2026,',
    'Quillfeather Health,Data Analyst II,Applied,7/14/2026,see [7](reports/007-quillfeather-health-2026-07-14.md)',
  ].join('\n');
  withRoot({ csv }, (fx) => {
    mkdirSync(join(fx.root, 'batch'), { recursive: true });
    writeFileSync(join(fx.root, 'batch', 'batch-state.tsv'),
      'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
      + '1\thttps://jobs.example.com/quillfeather/2\tfailed\t-\t-\t7\t-\tno JD\t0\n');
    const result = run(fx, ['--confirm']);
    assert.equal(result.status, 1, describeSpawn(result));
    const tracker = readFileSync(fx.trackerPath, 'utf-8');
    assert.ok(rowFor(tracker, 'Larkspur Analytics'), 'the other row is still added');
    assert.equal(rowFor(tracker, 'Quillfeather Health'), undefined);
    assert.match(result.stderr, /1 row\(s\) were not added: \d+-quillfeather-health\.tsv/);
    const dir = /stay in (\S+) with their numbers reserved/.exec(result.stderr)?.[1];
    assert.ok(dir, describeSpawn(result));
    try {
      const left = readdirSync(dir).filter((f) => f.endsWith('.tsv'));
      assert.equal(left.length, 1);
      assert.match(readFileSync(join(dir, left[0]), 'utf-8'), /Quillfeather Health/);
      assert.notDeepEqual(readdirSync(join(fx.root, 'reports')), [], 'the refused row keeps its reserved number');
      // The printed re-run works from another directory with none of the
      // import's overrides set: it carries the root and the script's full path.
      const retry = /then run:\n {2}(.+)\n/.exec(result.stderr)?.[1];
      assert.ok(retry, describeSpawn(result));
      assert.match(retry, new RegExp(`^CAREER_OPS_ROOT=${ARG} CAREER_OPS_ADDITIONS=${ARG} CAREER_OPS_MERGE_CSV_IMPORT=1 node ${ARG}$`));
      assert.match(retry, /merge-tracker\.mjs'?$/);
      rerunFromElsewhere(fx, retry);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('the printed re-run makes relative tracker and batch-state overrides absolute', () => {
  // Keep this disposable fixture on the codebase drive so the override is
  // relative on Windows too. Its cwd decoy stays inside the same fixture.
  withRoot({ csv: QUILLFEATHER_REFUSED, baseDir: ROOT }, (fx) => {
    mkdirSync(join(fx.root, 'batch'), { recursive: true });
    writeFileSync(join(fx.root, 'batch', 'batch-state.tsv'),
      BATCH_HEADER + '1\thttps://jobs.example.com/quillfeather/2\tfailed\t-\t-\t7\t-\tno JD\t0\n');
    const elsewhere = join(fx.root, 'elsewhere');
    mkdirSync(elsewhere, { recursive: true });
    const trackerOverride = relative(ROOT, fx.trackerPath);
    const decoy = resolve(elsewhere, trackerOverride);
    assert.notEqual(decoy, fx.trackerPath);
    mkdirSync(dirname(decoy), { recursive: true });
    const decoyText = trackerText(EXISTING);
    writeFileSync(decoy, decoyText);
    const result = run(fx, ['--confirm'], {
      cwd: elsewhere,
      // Tracker overrides are codebase-relative; batch-state remains cwd-relative.
      env: { CAREER_OPS_TRACKER: trackerOverride, CAREER_OPS_BATCH_STATE: relative(elsewhere, join(fx.root, 'batch', 'batch-state.tsv')) },
    });
    assert.equal(result.status, 1, describeSpawn(result));
    assert.equal(readFileSync(decoy, 'utf-8'), decoyText, 'initial import leaves cwd-relative decoy untouched');
    assert.equal(rowFor(readFileSync(fx.trackerPath, 'utf-8'), 'Quillfeather Health'), undefined);
    const dir = /stay in (\S+) with their numbers reserved/.exec(result.stderr)?.[1];
    assert.ok(dir, describeSpawn(result));
    try {
      const retry = /then run:\n {2}(.+)\n/.exec(result.stderr)?.[1];
      assert.ok(retry, describeSpawn(result));
      assert.doesNotMatch(retry, /CAREER_OPS_(TRACKER|BATCH_STATE)='?(data|batch)\b/);
      const trackerArgument = new RegExp(`CAREER_OPS_TRACKER=(${ARG}) `).exec(retry)?.[1];
      assert.ok([fx.trackerPath, `'${fx.trackerPath}'`].includes(trackerArgument), 'retry pins the codebase-relative tracker to its absolute path');
      assert.ok(retry.includes(join(fx.root, 'batch', 'batch-state.tsv')), 'retry pins the cwd-relative batch state');
      rerunFromElsewhere(fx, retry);
      assert.equal(readFileSync(decoy, 'utf-8'), decoyText, 'retry leaves cwd-relative decoy untouched');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
