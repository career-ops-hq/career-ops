// tests/tracker-links-parens.test.mjs — Bug 4 regression: normalizeReportLink
// must not truncate report paths that contain parentheses in the filename.
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from './helpers.mjs';

console.log('\ntracker-links — parentheses in report filenames');

const { normalizeReportLink } = await import(
  pathToFileURL(join(ROOT, 'tracker-links.mjs')).href
);

const trackerDir = join(ROOT, 'data');
const repoRoot = ROOT;

// Plain filename — must still work after the regex change.
{
  const input = '[42](reports/042-acme-2026-08-31.md)';
  const result = normalizeReportLink(input, trackerDir, repoRoot);
  if (result.includes('042-acme-2026-08-31.md')) pass('plain filename preserved');
  else fail(`plain filename mangled: ${result}`);
}

// Filename with one level of parentheses — was truncated by the old [^)] class.
{
  const input = '[42](reports/042-acme-(senior)-2026-08-31.md)';
  const result = normalizeReportLink(input, trackerDir, repoRoot);
  if (result.includes('042-acme-(senior)-2026-08-31.md')) pass('filename with parens preserved');
  else fail(`filename with parens truncated: "${result}"`);
}

// Non-report link — must be left untouched.
{
  const input = '[company](https://example.com)';
  const result = normalizeReportLink(input, trackerDir, repoRoot);
  if (result === input) pass('non-report link left untouched');
  else fail(`non-report link modified: ${result}`);
}

// Multiple links in one cell — both should normalize correctly.
{
  const input = '[42](reports/042-foo-(bar)-2026-08-01.md) [43](reports/043-baz-2026-08-02.md)';
  const result = normalizeReportLink(input, trackerDir, repoRoot);
  if (result.includes('042-foo-(bar)-2026-08-01.md') && result.includes('043-baz-2026-08-02.md')) {
    pass('multiple links with and without parens both normalize correctly');
  } else {
    fail(`multi-link normalization failed: "${result}"`);
  }
}

// Two levels of parentheses — the single-level pattern did not match, so the
// link was returned unchanged instead of being made relative to the tracker.
{
  const input = '[42](reports/042-acme-(senior-(eu))-2026-08-31.md)';
  const want = '[42](../reports/042-acme-(senior-(eu))-2026-08-31.md)';
  const result = normalizeReportLink(input, trackerDir, repoRoot);
  if (result === want) pass('filename with two levels of parens normalizes');
  else fail(`two nested levels left unnormalized: "${result}"`);
}

// An unclosed "](" earlier in the cell must not stop a later valid link from
// being normalized — the contract is to rewrite every report link.
{
  const input = '[note](unfinished [42](reports/042-acme-2026-08-31.md)';
  const want = '[note](unfinished [42](../reports/042-acme-2026-08-31.md)';
  const result = normalizeReportLink(input, trackerDir, repoRoot);
  if (result === want) pass('a later report link still normalizes after an unclosed one');
  else fail(`unclosed link blocked a later one: "${result}"`);
}

// Whole table rows reach this function, so the destination scan must stop at a
// cell boundary. A stray ')' in a later cell (here the ":)" smiley) must not
// close an opener in an earlier cell and swallow a report link between them.
{
  const input = '| [note](unfinished ((draft)) | [42](reports/042-acme-2026-08-31.md) | Follow up :) |';
  const want = '| [note](unfinished ((draft)) | [42](../reports/042-acme-2026-08-31.md) | Follow up :) |';
  const result = normalizeReportLink(input, trackerDir, repoRoot);
  if (result === want) pass('a stray ) in a later cell does not swallow a report link');
  else fail(`cell boundary crossed: "${result}"`);
}
