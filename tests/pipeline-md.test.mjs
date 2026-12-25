// tests/pipeline-md.test.mjs — lib/pipeline-md.mjs is the one parser of
// data/pipeline.md, and the readers built on it agree on every documented
// row shape.
//
// Run:  node --test tests/pipeline-md.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  entryLocalRef, entryPosting, entryUrl, parsePipelineEntry, pipelineEntries, pipelineUrls,
} from '../lib/pipeline-md.mjs';
import { resolvePipelinePath } from '../path-resolver.mjs';
import { extractPipelineCompanies } from '../sponsor-check.mjs';
import { ROOT } from './helpers.mjs';

const U = (n) => `https://jobs.example.com/acme/${n}`;
const posting = (line) => entryPosting(parsePipelineEntry(line));

// One line per documented shape (modes/pipeline.md, modes/oferta.md,
// scan.mjs formatPipelineOffer, reconcile-pipeline.mjs).
const SHAPES = {
  urlFirst: `- [ ] ${U(1)} | Acme | Engineer | Berlin`,
  labeledNoLocation: `- [ ] ${U(2)} | Acme | Engineer | posted: 2026-11-01`,
  reportNumber: `- [x] #143 | ${U(3)} | Acme | Engineer | 4.2/5 | PDF ✅`,
  reportLink: `- [x] [143](reports/143-acme-2026-11-01.md) | ${U(4)} | Acme | Engineer | 4.2/5 | PDF ✅`,
  preScreen: `- [x] #-- | ${U(5)} | skipped (title filter)`,
  struckOut: `- [ ] ~~${U(6)} | Acme | Engineer~~ — offer closed`,
  localJd: '- [ ] local:jds/acme-engineer.md | Acme | Engineer',
  failedFetch: `- [!] ${U(7)} — JD unavailable; paste text or provide employer URL`,
  indented: `  - [ ] ${U(8)} | Acme | Engineer`,
  capitalX: `- [X] ${U(9)} | Acme | Engineer`,
  tildeUrl: `- [ ] https://example.com/~team/jobs/(emea)/10 | Acme | Engineer`,
};

test('the URL is found wherever the shape puts it', () => {
  assert.equal(entryUrl(parsePipelineEntry(SHAPES.urlFirst)), U(1));
  assert.equal(entryUrl(parsePipelineEntry(SHAPES.reportNumber)), U(3));
  assert.equal(entryUrl(parsePipelineEntry(SHAPES.reportLink)), U(4));
  assert.equal(entryUrl(parsePipelineEntry(SHAPES.preScreen)), U(5));
  assert.equal(entryUrl(parsePipelineEntry(SHAPES.struckOut)), U(6));
  assert.equal(entryUrl(parsePipelineEntry(SHAPES.indented)), U(8));
  assert.equal(entryUrl(parsePipelineEntry(SHAPES.capitalX)), U(9));
  assert.equal(entryUrl(parsePipelineEntry(SHAPES.tildeUrl)), 'https://example.com/~team/jobs/(emea)/10');
  assert.equal(entryUrl(parsePipelineEntry(SHAPES.localJd)), null);
  assert.equal(entryLocalRef(parsePipelineEntry(SHAPES.localJd)), 'local:jds/acme-engineer.md');
});

test('the URL reads back without the scanner\'s markdown escapes', () => {
  const line = '- [ ] https://jobs.example.com/acme/Senior-PM-\\[Remote\\]-11 | Acme | PM';
  assert.equal(entryUrl(parsePipelineEntry(line)), 'https://jobs.example.com/acme/Senior-PM-[Remote]-11');
  assert.equal(posting(line).url, 'https://jobs.example.com/acme/Senior-PM-[Remote]-11');
  assert.equal(entryUrl(parsePipelineEntry('- [ ] https://jobs.example.com/acme/a\\\\b | Acme | PM')), 'https://jobs.example.com/acme/a\\b');
  assert.equal(posting(SHAPES.localJd).url, 'local:jds/acme-engineer.md');
});

test('a failed fetch, prose and a mid-line checkbox are not entries', () => {
  assert.equal(parsePipelineEntry(SHAPES.failedFetch), null);
  assert.equal(parsePipelineEntry('Paste job URLs below as `- [ ] {url}`'), null);
  assert.equal(parsePipelineEntry(`note: see - [ ] ${U(11)}`), null);
});

test('company and role are the cells after the URL; location only in the URL-first shape', () => {
  assert.deepEqual(posting(SHAPES.urlFirst), { url: U(1), company: 'Acme', role: 'Engineer', location: 'Berlin' });
  assert.deepEqual(posting(SHAPES.labeledNoLocation), { url: U(2), company: 'Acme', role: 'Engineer', location: '' });
  assert.deepEqual(posting(SHAPES.reportNumber), { url: U(3), company: 'Acme', role: 'Engineer', location: '' });
  assert.deepEqual(posting(SHAPES.reportLink), { url: U(4), company: 'Acme', role: 'Engineer', location: '' });
  assert.deepEqual(posting(SHAPES.localJd), { url: 'local:jds/acme-engineer.md', company: 'Acme', role: 'Engineer', location: '' });
  assert.equal(posting(SHAPES.capitalX)?.company, 'Acme');
});

test('pre-screen discards, struck-out and indented rows name no posting', () => {
  assert.equal(posting(SHAPES.preScreen), null);
  assert.equal(posting(SHAPES.struckOut), null);
  assert.equal(posting(SHAPES.indented), null);
  const struck = parsePipelineEntry(SHAPES.struckOut);
  assert.equal(struck.expired, true);
  assert.deepEqual(struck.cells, [U(6), 'Acme', 'Engineer']);
  assert.equal(parsePipelineEntry('- [ ] ~~https://x.example/1 | unclosed').expired, true);
});

test('a no-break space or BOM before the checkbox reads as an indented entry', () => {
  for (const prefix of ['\u00a0', '\ufeff']) {
    const entry = parsePipelineEntry(`${prefix}- [ ] ${U(12)} | Acme | Engineer`);
    assert.equal(entryUrl(entry), U(12));
    assert.equal(entry.indented, true);
    assert.equal(entryPosting(entry), null);
  }
});

test('a CRLF line parses like its LF form', () => {
  assert.deepEqual(parsePipelineEntry(`${SHAPES.urlFirst}\r`), parsePipelineEntry(SHAPES.urlFirst));
});

const FILE = [
  '# Pipeline',
  '',
  '## Pending',
  '',
  SHAPES.urlFirst,
  SHAPES.capitalX,
  SHAPES.struckOut,
  SHAPES.localJd,
  '### Later',
  `- [ ] ${U(20)} | Beta | Analyst`,
  '',
  '## Procesadas',
  '',
  `- [ ] ${U(21)} | Gamma | Lead`,
  SHAPES.reportNumber,
  '',
  '# Backlog',
  `- [ ] ${U(22)} | Delta | Director`,
  '',
].join('\r\n');

test('sections follow heading depth, in any language pipeline-sections knows', () => {
  const byUrl = new Map(pipelineEntries(FILE).map((e) => [entryUrl(e) ?? entryLocalRef(e), e]));
  assert.equal(byUrl.get(U(1)).section, 'pending');
  assert.equal(byUrl.get(U(20)).section, 'pending', 'a ### heading subdivides, it does not end Pending');
  assert.equal(byUrl.get(U(21)).section, 'processed', 'a localized Processed heading counts');
  assert.equal(byUrl.get(U(22)).section, null, 'a # heading ends the section');
  assert.equal(byUrl.get(U(1)).finished, false);
  assert.equal(byUrl.get(U(9)).finished, true, 'a checked row is finished');
  assert.equal(byUrl.get(U(21)).finished, true, 'an open row under Processed is finished');
  assert.equal(byUrl.get(U(22)).finished, false, 'an open row outside any section is still queued');
  assert.equal(byUrl.get(U(1)).index, 4);
});

test('pipelineUrls lists every entry URL once, in file order', () => {
  assert.deepEqual(pipelineUrls(FILE), [U(1), U(9), U(6), U(20), U(21), U(3), U(22)]);
});

test('the readers built on the module agree on the same file', () => {
  // sponsor-check: every row that names a posting, report-led rows included.
  const companies = extractPipelineCompanies(FILE).map((c) => c.company).sort();
  assert.deepEqual(companies, ['Acme', 'Beta', 'Delta', 'Gamma']);
  const acme = extractPipelineCompanies(FILE).find((c) => c.company === 'Acme');
  assert.deepEqual(acme.rows.map((r) => r.url), [U(1), U(9), 'local:jds/acme-engineer.md', U(3)]);
});

test('resolvePipelinePath honours CAREER_OPS_PIPELINE, trimmed, else data/pipeline.md', () => {
  const prev = process.env.CAREER_OPS_PIPELINE;
  try {
    delete process.env.CAREER_OPS_PIPELINE;
    assert.equal(resolvePipelinePath('/data'), join('/data', 'data', 'pipeline.md'));
    process.env.CAREER_OPS_PIPELINE = '  ';
    assert.equal(resolvePipelinePath('/data'), join('/data', 'data', 'pipeline.md'));
    process.env.CAREER_OPS_PIPELINE = ' /lanes/b.md ';
    assert.equal(resolvePipelinePath('/data'), '/lanes/b.md');
  } finally {
    if (prev === undefined) delete process.env.CAREER_OPS_PIPELINE;
    else process.env.CAREER_OPS_PIPELINE = prev;
  }
});

// Readers that moved onto the module keep no checkbox regex and no path of
// their own. Writers join this list as they move.
const READERS = [
  'coverage-check.mjs',
  'doctor.mjs',
  'employers-gap.mjs',
  'learn.mjs',
  'lib/linkedin-mail-drop.mjs',
  'linkedin-import.mjs',
  'plugins.mjs',
  'plugins/gmail/index.mjs',
  'scan.mjs',
  'sponsor-check.mjs',
];

test('migrated readers carry no private pipeline.md parser or path', () => {
  for (const file of READERS) {
    const src = readFileSync(join(ROOT, file), 'utf8');
    // `\[[ xX]\]`, `\[([ xX])\]`, `\[[^\]]*\]` after a dash, `-\s*\[`.
    assert.doesNotMatch(src, /\\\[\(?\[[ ^]|-\\s\*\\\[/, `${file} has its own checkbox regex`);
    assert.doesNotMatch(src, /['"]data\/pipeline\.md['"]\s*[),]|'data', 'pipeline\.md'/, `${file} resolves pipeline.md itself`);
    assert.doesNotMatch(src, /process\.env\.CAREER_OPS_PIPELINE\s*(\?\.trim\(\))?\s*\|\|/, `${file} reads CAREER_OPS_PIPELINE itself`);
  }
});
