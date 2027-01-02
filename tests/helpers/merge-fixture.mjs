// tests/helpers/merge-fixture.mjs — a throwaway tracker to run mergeTracker() on, in this process.
//
// Suites that check what a merge does to the table use this instead of starting
// merge-tracker.mjs once per case. Rows come back as { Column: cell }, read by
// the fixture's own header, so an assertion names the column it means and a
// value that lands one cell over cannot pass.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { format } from 'node:util';
import { mergeTracker } from '../../merge-tracker.mjs';

// The merge reads a few of these itself, and hands its environment to sync-pdf-flags.mjs.
for (const key of Object.keys(process.env)) if (key.startsWith('CAREER_OPS_')) delete process.env[key];

export const COLUMNS = ['#', 'Date', 'Company', 'Role', 'Score', 'Status', 'PDF', 'Report', 'Notes'];

const line = (cells) => `| ${cells.join(' | ')} |`;
const cellsOf = (row) => row.split('|').slice(1, -1).map((cell) => cell.trim());

/** A report cell as the tracker holds it, relative to data/. */
export const trackerLink = (num, file) => `[${num}](../reports/${file}.md)`;

/** One headerless addition: status before score, as the batch contract has it. */
export function addition({ num, date = '2026-01-05', company, role, status = 'Evaluated', score, pdf = '❌', report = '—', notes = 'new', via }) {
  return [num, date, company, role, status, score, pdf, report, notes, ...(via ? [`via=${via}`] : [])].join('\t') + '\n';
}

/**
 * A data root with a tracker of `columns` holding `rows` (arrays of cells).
 * Every report a row or an addition links exists.
 *
 * @param {import('node:test').TestContext} t
 */
export function trackerFixture(t, { columns = COLUMNS, rows = [] } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'merge-fixture-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tracker = join(root, 'data', 'applications.md');
  const additionsDir = join(root, 'additions');
  const write = (path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  const writeReportsIn = (text) => {
    for (const [, file] of text.matchAll(/reports\/([^)\s]+\.md)/g)) write(`reports/${file}`, '# fixture\n');
  };
  const table = [line(columns), `|${columns.map(() => '---').join('|')}|`, ...rows.map(line)].join('\n');
  write('data/applications.md', `# Applications Tracker\n\n${table}\n`);
  writeReportsIn(table);

  const text = () => readFileSync(tracker, 'utf8');
  return {
    root,
    tracker,
    write,
    text,
    /** The data rows, each as { Column: cell }. Every row must be as wide as the header. */
    rows() {
      return text().split('\n').filter((l) => /^\|\s*\d+\s*\|/.test(l)).map((l) => {
        const cells = cellsOf(l);
        assert.equal(cells.length, columns.length, `the row is not as wide as the header: ${l}`);
        return Object.fromEntries(columns.map((name, i) => [name, cells[i]]));
      });
    },
    /** Merges `additions` ({ file: content }) and returns what the merge printed. */
    async merge(additions = {}, flags = {}) {
      mkdirSync(additionsDir, { recursive: true });
      for (const [file, content] of Object.entries(additions)) {
        writeFileSync(join(additionsDir, file), content);
        writeReportsIn(content);
      }
      const printed = [];
      const log = (...parts) => { printed.push(format(...parts)); };
      const code = await mergeTracker({
        appsFile: tracker,
        dataRoot: root,
        additionsDir,
        batchStateFile: join(root, 'batch-state.tsv'),
        lockDir: join(root, 'tracker.lock'),
        flags: { allowHeaderless: true, ...flags },
        logger: { log, info: log, warn: log, error: log },
      });
      assert.equal(code, 0, printed.join('\n'));
      return printed.join('\n');
    },
  };
}

/** `rows` with only these columns, for a short deepEqual. */
export const only = (rows, ...names) => rows.map((row) => names.map((name) => row[name]));
