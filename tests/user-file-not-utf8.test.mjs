// tests/user-file-not-utf8.test.mjs — a user file saved as UTF-16 is named and
// left alone.
//
// Notepad's "UTF-16" and `>` in Windows PowerShell 5 save text as UTF-16. Read
// as UTF-8, no line of such a file matches anything, so a tracker full of jobs
// counted as 0 entries, and a command that adds a line put UTF-8 behind the
// UTF-16 text, or wrote the whole file again with its first bytes changed.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, realpathSync, symlinkSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { pass, fail, rmSync, ownRootEnv, ROOT, NODE } from './helpers.mjs';
import { appendLedgerRows, readUserText, replaceUserFile, writeFileAtomic } from '../tracker-utils.mjs';
import { appendContact } from '../contact-extract.mjs';
import { appendToPipeline, appendToScanHistory, atomicWriteFile, loadDedupSnapshot, loadSeenUrls } from '../scan.mjs';

console.log('\na user file saved as UTF-16 is named and left alone');

const tmp = mkdtempSync(join(tmpdir(), 'co-not-utf8-'));
const check = (ok, label, detail = '') => (ok ? pass(label) : fail(`${label}: ${detail}`));

const utf16le = (text) => Buffer.from(`\uFEFF${text}`, 'utf16le');
const utf16be = (text) => Buffer.from(utf16le(text)).swap16();
const latin1 = (text) => Buffer.from(text, 'latin1');

const TRACKER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-07-01 | Acmé | Engineer | 4.2/5 | Evaluated | no | - | first |',
  '| 2 | 2026-07-02 | Globex | Analyst | 4.0/5 | Applied | no | - | second |',
  '',
].join('\n');
const FILES = {
  'data/applications.md': TRACKER,
  'data/follow-ups.md': '# Follow-ups\n\n| # | App # | Date | Company | Role | Channel | Contact | Notes |\n|---|-------|------|---------|------|---------|---------|-------|\n| 1 | 2 | 2026-07-09 | Acmé | Analyst | email | x | y |\n',
  'data/status-log.tsv': '2\t2026-07-02\tEvaluated\tApplied\tset-status\tAcmé\n',
  'data/pdf-index.tsv': '# report\tpdf\n9\toutput/Acmé.pdf\t\t\t2026-07-01\tcv\n',
  'data/agent-inbox.md': '# Agent inbox\n\n- [ ] 2026-07-01 10:00 - Acmé\n',
  'data/assessments.tsv': '# date\tcompany\n2026-07-01\tAcmé\n',
  'cv.md': '# Jane Doe\n\n## Projects\n\n**Acmé** - something\n',
};

let workspaces = 0;
function workspace(file, bytes) {
  const root = join(tmp, `ws-${++workspaces}`);
  for (const dir of ['data', 'reports', 'output', 'config', 'batch/tracker-additions']) mkdirSync(join(root, dir), { recursive: true });
  for (const [name, text] of Object.entries(FILES)) {
    if (name !== 'data/assessments.tsv') writeFileSync(join(root, name), text);
  }
  writeFileSync(join(root, file), bytes);
  writeFileSync(join(root, 'cv.pdf'), '%PDF-1.4\n%%EOF\n');
  writeFileSync(join(root, 'entry.json'), JSON.stringify({ cv: { section: 'Projects', dedupKey: 'New', entry: '**New** - shipped' } }));
  writeFileSync(join(root, 'batch/tracker-additions/3-initech.tsv'),
    'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n3\t2026-07-05\tInitech\tDev\tEvaluated\t4.1/5\tno\t-\tn\n');
  return root;
}
function cli(root, args) {
  const env = Object.fromEntries(Object.entries(ownRootEnv()).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const run = spawnSync(NODE, [join(ROOT, args[0]), ...args.slice(1)], {
    cwd: root, encoding: 'utf8', timeout: 60_000, env: { ...env, CAREER_OPS_ROOT: root },
  });
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
}

try {
  // ── 1. The shared writers ──
  const variants = {
    'UTF-16 (little endian)': utf16le, 'UTF-16 (big endian)': utf16be,
    'UTF-16 without a byte order mark': (text) => utf16le(text).subarray(2),
  };
  for (const [encoding, encode] of Object.entries(variants)) {
    const file = join(tmp, 'notes.md');
    const bytes = encode('# Notes\n\nAcme\n');
    for (const [name, write] of Object.entries({
      appendLedgerRows: () => appendLedgerRows(file, 'row\n'),
      replaceUserFile: () => replaceUserFile(file, 'new\n'),
      writeFileAtomic: () => writeFileAtomic(file, 'new\n'),
      readUserText: () => readUserText(file),
    })) {
      writeFileSync(file, bytes);
      let error = null;
      try { write(); } catch (e) { error = e; }
      check(error?.code === 'NOT_UTF8' && error.message.includes(file) && /Make a copy of it first.*save it with the encoding UTF-8/.test(error.message)
        && readFileSync(file).equals(bytes), `${name} stops at ${encoding} and changes nothing`, `${error?.message ?? 'no error'}`);
    }
  }
  check(!readdirSync(tmp).some((name) => name.endsWith('.tmp')), 'no temporary file is left behind', readdirSync(tmp).join(', '));

  // A link that a user file is reached through can lead to a file with any name.
  for (const target of ['store.txt', 'store']) {
    const file = join(tmp, target);
    const link = join(tmp, `link-to-${target}.md`);
    const bytes = utf16le('# Notes\n');
    writeFileSync(file, bytes);
    try { symlinkSync(file, link); } catch (e) {
      // Windows needs a permission to make links. The file itself is checked below.
      if (e.code !== 'EPERM') throw e;
    }
    const path = existsSync(link) ? link : file;
    for (const [name, write] of Object.entries({
      replaceUserFile: () => replaceUserFile(path, 'new\n'),
      atomicWriteFile: () => atomicWriteFile(path, 'new\n'),
      'writeFileAtomic on the resolved path': () => writeFileAtomic(realpathSync(path), 'new\n'),
    })) {
      let error = null;
      try { write(); } catch (e) { error = e; }
      check(error?.code === 'NOT_UTF8' && readFileSync(file).equals(bytes), `${name} leaves a UTF-16 "${target}" behind a link as it was`, error?.message ?? 'no error');
    }
  }

  // ── 2. What is written as before ──
  {
    const file = join(tmp, 'fine.md');
    const before = {
      'an empty file': Buffer.alloc(0), 'a one-letter file': Buffer.from('a'),
      'UTF-8 with a byte order mark': Buffer.from('\uFEFF# Acmé\n'), 'UTF-8 that starts with an accented letter': Buffer.from('é — 日本\n'),
      'a file with a letter from an older code page': latin1('Acmé\n'),
      'a file an older version already added to': Buffer.from('\uFFFD\uFFFD#\0 \0A\0\n\0row\n'),
    };
    for (const [name, bytes] of Object.entries(before)) {
      writeFileSync(file, bytes);
      let error = null;
      try { appendLedgerRows(file, 'row\n'); replaceUserFile(file, 'new\n'); } catch (e) { error = e; }
      check(!error && readFileSync(file, 'utf8') === 'new\n', `${name} is added to and replaced`, error?.message);
    }
    writeFileSync(file, utf16le('old'));
    writeFileAtomic(file, Buffer.from('new\n'));
    check(readFileSync(file, 'utf8') === 'new\n', 'bytes replace a file in any encoding');
    const state = join(tmp, 'state.json');
    writeFileSync(state, utf16le('{}'));
    writeFileAtomic(state, '{}\n');
    check(readFileSync(state, 'utf8') === '{}\n', 'a state file is still rebuilt');
    const backup = join(tmp, 'applications.md.pre-delete.bak');
    writeFileSync(backup, utf16le('old'));
    writeFileAtomic(backup, 'new\n');
    check(readFileSync(backup, 'utf8') === 'new\n', 'an older backup is still replaced');
    writeFileSync(file, utf16le('old'));
    let taken = null;
    try { writeFileAtomic(file, 'new\n', { noReplace: true }); } catch (e) { taken = e; }
    check(taken?.code === 'EEXIST' && readFileSync(file).equals(utf16le('old')), 'noReplace still says that a UTF-16 file is there already', taken?.message ?? 'no error');
  }

  // ── 3. The commands ──
  const trackerCommands = {
    'tracker.mjs sync --check': ['tracker.mjs', 'sync', '--check'], 'tracker.mjs query': ['tracker.mjs', 'query'],
    'tracker.mjs delete': ['tracker.mjs', 'delete', '--num', '1'], 'tracker.mjs delete --dry-run': ['tracker.mjs', 'delete', '--num', '1', '--dry-run'],
    'set-status.mjs': ['set-status.mjs', '1', 'Applied'], 
    'dedup-tracker.mjs': ['dedup-tracker.mjs'], 'dedup-tracker.mjs --dry-run': ['dedup-tracker.mjs', '--dry-run'],
    'normalize-statuses.mjs': ['normalize-statuses.mjs'], 'normalize-statuses.mjs --dry-run': ['normalize-statuses.mjs', '--dry-run'],
    'fix-report-links.mjs': ['fix-report-links.mjs'], 'sync-pdf-flags.mjs': ['sync-pdf-flags.mjs'],
    'mark-pdf-ready.mjs': ['mark-pdf-ready.mjs', '1'], 'close-stale.mjs': ['close-stale.mjs'],
    'close-stale.mjs --confirm': ['close-stale.mjs', '--confirm'],
  };
  const refused = (name, file, args) => {
    const bytes = utf16le(FILES[file]);
    const root = workspace(file, bytes);
    const { status, out } = cli(root, args);
    check(status !== 0 && /saved as UTF-16/.test(out) && out.includes(file.split('/').at(-1)) && readFileSync(join(root, file)).equals(bytes),
      `${name} names ${file}, fails and leaves it as it was`, `exit ${status}, ${readFileSync(join(root, file)).equals(bytes) ? 'unchanged' : 'CHANGED'}, ${out.slice(0, 400)}`);
    return root;
  };
  for (const [name, args] of Object.entries(trackerCommands)) refused(name, 'data/applications.md', args);
  {
    const root = refused('merge-tracker.mjs with a row to add', 'data/applications.md', ['merge-tracker.mjs']);
    check(existsSync(join(root, 'batch/tracker-additions/3-initech.tsv')), 'the row that could not be merged is still waiting');
  }
  {
    // `tracker.mjs export > list.md` in Windows PowerShell 5 left this file. It is no
    // input, and it gets a copy first.
    const root = workspace('data/applications.md', TRACKER);
    const old = utf16le('an earlier export\n');
    writeFileSync(join(root, 'list.md'), old);
    const { status, out } = cli(root, ['tracker.mjs', 'export', '--out', join(root, 'list.md')]);
    check(status === 0 && readFileSync(join(root, 'list.md'), 'utf8').includes('Globex') && readFileSync(join(root, 'list.md.pre-export.bak')).equals(old),
      'tracker.mjs export replaces an earlier UTF-16 export and keeps its copy', `exit ${status}, ${out.slice(0, 300)}`);
  }
  // Read as empty, it let a job the user is still following up on be closed.
  refused('close-stale.mjs --confirm', 'data/follow-ups.md', ['close-stale.mjs', '--confirm']);
  refused('attach-pdf.mjs', 'data/pdf-index.tsv', ['attach-pdf.mjs', '1', 'cv.pdf']);
  refused('agent-inbox.mjs add', 'data/agent-inbox.md', ['agent-inbox.mjs', 'add', 'new item']);
  refused('assessment-log.mjs add', 'data/assessments.tsv',
    ['assessment-log.mjs', 'add', '--company', 'Globex', '--platform', 'HackerRank', '--subject', 'JS', '--threshold', '70', '--score', '80']);
  refused('add-entry.mjs', 'cv.md', ['add-entry.mjs', 'entry.json']);
  {
    const root = refused('set-status.mjs', 'data/status-log.tsv', ['set-status.mjs', '1', 'Applied']);
    check(readFileSync(join(root, 'data/applications.md'), 'utf8') === TRACKER, 'a status that cannot be logged is not changed in the tracker');
  }
  {
    // The status is saved. Only the follow-up is not, and the warning says why.
    const bytes = utf16le(FILES['data/follow-ups.md']);
    const root = workspace('data/follow-ups.md', bytes);
    const { status, out } = cli(root, ['set-status.mjs', '1', 'Applied']);
    check(status === 0 && /follow-up seeding failed.*follow-ups\.md is saved as UTF-16/.test(out) && readFileSync(join(root, 'data/follow-ups.md')).equals(bytes),
      'set-status.mjs saves the status and leaves a UTF-16 follow-ups.md alone', `exit ${status}, ${out.slice(0, 400)}`);
  }

  {
    // The snapshot of a source saved as UTF-16 without a mark looks like UTF-16 too.
    const root = workspace('data/applications.md', TRACKER);
    const source = join(root, 'documents/cv/master.md');
    mkdirSync(dirname(source), { recursive: true });
    const exits = [utf16le('# Jane Doe\n').subarray(2), Buffer.from('# Jane Doe\n')].map((bytes) => {
      writeFileSync(source, bytes);
      return cli(root, ['intake.mjs', '--commit', 'cv/master.md']);
    });
    check(exits.every(({ status }) => status === 0), 'intake.mjs records a source again after it was saved as UTF-8', exits.map(({ status, out }) => `exit ${status}, ${out.slice(0, 200)}`).join(' / '));
  }

  // ── 4. An index an older version made from the UTF-16 tracker holds no rows ──
  {
    const root = workspace('data/applications.md', TRACKER);
    cli(root, ['tracker.mjs', 'query']);
    writeFileSync(join(root, 'data/applications.md'), utf16le(TRACKER));
    const { status, out } = cli(root, ['tracker.mjs', 'query']);
    check(status !== 0 && /saved as UTF-16/.test(out) && !out.includes('index stale'), 'tracker.mjs query does not answer from an earlier index', `exit ${status}, ${out.slice(0, 300)}`);
  }

  // ── 5. The scanner and the contact list ──
  const offer = { url: 'https://jobs.example.com/1', company: 'Globex', title: 'Engineer', location: 'Remote', source: 'test' };
  for (const [name, text, write] of [
    ['appendToPipeline', '# Pipeline\n\n## Pending\n\n- [ ] https://jobs.example.com/9 | Acme | Dev\n',
      (file) => appendToPipeline([offer], { pipelinePath: file, scanHistoryPath: join(tmp, 'none.tsv'), historyPolicy: {} })],
    ['appendToScanHistory', 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n',
      (file) => appendToScanHistory([offer], '2026-07-01', 'added', { historyPath: file, historyPolicy: {} })],
    ['appendContact', '# name\tcompany\ttype\ttitle\tphone\temail\tlinkedin\ttracker\tnotes\nJane Doe\tAcme\trecruiter\t\t\t\t\t2\t\n',
      (file) => appendContact({ name: 'John Roe', company: 'Globex' }, file)],
  ]) {
    const file = join(tmp, name, name === 'appendToPipeline' ? 'pipeline.md' : 'rows.tsv');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, utf16le(text));
    let error = null;
    try { await write(file); } catch (e) { error = e; }
    check(error?.code === 'NOT_UTF8' && readFileSync(file).equals(utf16le(text)), `${name} leaves a UTF-16 file as it was`, error?.message ?? 'no error');
  }

  {
    // Read as empty, the history no longer knew the job, so it was queued again.
    const dir = join(tmp, 'history');
    mkdirSync(dir);
    const paths = { scanHistoryPath: join(dir, 'scan-history.tsv'), pipelinePath: join(dir, 'pipeline.md'), applicationsPath: join(dir, 'applications.md') };
    const texts = {
      scanHistoryPath: `url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n${offer.url}\t2026-07-01\ttest\tEngineer\tGlobex\tadded\n`,
      pipelinePath: '# Pipeline\n\n## Pending\n', applicationsPath: TRACKER,
    };
    for (const [key, text] of Object.entries(texts)) writeFileSync(paths[key], text);
    check(loadSeenUrls({}, paths).seen.size > 0 && loadDedupSnapshot({}, undefined, paths).seen.size > 0, 'the scan reads the three files saved as UTF-8');
    for (const [key, text] of Object.entries(texts)) {
      writeFileSync(paths[key], utf16le(text));
      for (const [name, load] of [['loadSeenUrls', () => loadSeenUrls({}, paths)], ['loadDedupSnapshot', () => loadDedupSnapshot({}, undefined, paths)]]) {
        let error = null;
        try { load(); } catch (e) { error = e; }
        check(error?.code === 'NOT_UTF8' && error.message.includes(paths[key]), `${name} stops at a UTF-16 ${paths[key].slice(dir.length + 1)}`, error?.message ?? 'no error');
      }
      writeFileSync(paths[key], text);
    }
    writeFileSync(paths.scanHistoryPath, utf16le(texts.scanHistoryPath));
    let error = null;
    try { await appendToPipeline([offer], { ...paths, historyPolicy: {} }); } catch (e) { error = e; }
    check(error?.code === 'NOT_UTF8' && readFileSync(paths.pipelinePath, 'utf8') === texts.pipelinePath,
      'appendToPipeline queues nothing while the history cannot be read', error?.message ?? 'no error');
  }

  {
    // A row an older version added behind the UTF-16 text matched, so the offer
    // counted as queued, and --index-held-add took it off the held list.
    const file = join(tmp, 'mixed.md');
    const bytes = Buffer.concat([utf16le('# Pipeline\n'), Buffer.from(`\n- [ ] ${offer.url} | Globex | Engineer\n`)]);
    writeFileSync(file, bytes);
    let error = null;
    try { await appendToPipeline([offer], { pipelinePath: file, scanHistoryPath: join(tmp, 'none.tsv'), historyPolicy: {} }); } catch (e) { error = e; }
    check(error?.code === 'NOT_UTF8' && readFileSync(file).equals(bytes), 'appendToPipeline does not call a job queued from a UTF-16 pipeline', error?.message ?? 'no error');
  }

  // ── 6. --force replaces the whole file, after a copy: any encoding will do ──
  {
    const root = join(tmp, 'onboard');
    const old = utf16le('tracked_companies: []\n');
    const answers = join(tmp, 'answers.json');
    mkdirSync(root);
    writeFileSync(answers, JSON.stringify({
      candidate: { full_name: 'Jane Doe', email: 'jane@example.com', location: 'Denver, CO' }, target_roles: ['Data Analyst'],
      compensation: { target_range: '$95K-120K', currency: 'USD', minimum: '$85K' },
      location: { country: 'United States', city: 'Denver', timezone: 'America/Denver' }, portals: { positive: ['Data Analyst'] },
    }));
    writeFileSync(join(root, 'portals.yml'), old);
    const { status, out } = cli(root, ['onboard-write.mjs', '--answers', answers, '--target', root, '--force']);
    const copy = readdirSync(root).find((name) => name.startsWith('portals.yml.bak-'));
    check(status === 0 && copy && readFileSync(join(root, copy)).equals(old) && readFileSync(join(root, 'portals.yml'), 'utf8').includes('tracked_companies'),
      'onboard-write.mjs --force still replaces a UTF-16 portals.yml and keeps its copy', `exit ${status}, ${out.slice(0, 400)}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
