// tests/tracker-parse-report-path-segment.test.mjs — a report link is a link into
// the reports/ directory, not any path with "reports/" in it.
//
// The row-evidence test accepted `/reports\//` anywhere in the destination, so a
// pasted header carrying `[Report](docs/annual-reports/guide.md)` counted as a
// tracker row: in a tracker with no Date column it kept the table alive, and the
// example rows under it were read as applications (coderabbit on #10433/#10434).
import { pass, fail } from './helpers.mjs';
import { trackerRowLines } from '../tracker-parse.mjs';

console.log('\ntracker-parse.mjs — a report link is a path segment, not a substring');

const OPTS = { allowTabs: true, allowIndentation: true };

function rowsFor(cell) {
  const lines = [
    '| # | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|',
    '| 1 | Acme | Eng | 4.2/5 | Evaluated | ❌ | [1](reports/1.md) | fit |',
    `| 2024 | Beta | Eng | — | Evaluated | ❌ | ${cell} | fit |`,
    '|---|---|---|---|---|---|---|---|',
    '| 2025 | Gamma | Eng | 4/5 | Evaluated | ❌ | [2025](reports/2025.md) | fit |',
  ];
  return trackerRowLines(lines, OPTS).filter((line) => !line.includes('---'));
}

for (const [name, cell] of [
  ['a docs path containing reports/', '[Report](docs/annual-reports/guide.md)'],
  ['a nested docs path', '[Report](docs/reports/guide.md)'],
  // Emphasis comes off the label, not the destination: `re_ports/` only looks
  // like a report path once the underscore is gone.
  ['a destination that only reads as reports/ after emphasis is stripped', '[Report](re_ports/x.md)'],
]) {
  const rows = rowsFor(cell);
  if (rows.length === 1) pass(`a header with ${name} ends the tracker`);
  else fail(`a header with ${name} kept the table alive: rows=${rows.length}, want 1`);
}

for (const [name, cell] of [
  ['a report-root path', '[Report](reports/009-x.md)'],
  ['a parent-relative report path', '[Report](../reports/009-x.md)'],
  ['a dot-relative report path', '[Report](./reports/009-x.md)'],
]) {
  const rows = rowsFor(cell);
  if (rows.length === 3) pass(`${name} is still row evidence`);
  else fail(`${name} stopped being row evidence: rows=${rows.length}, want 3`);
}
