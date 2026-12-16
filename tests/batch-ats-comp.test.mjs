// tests/batch-ats-comp.test.mjs — the scanner's ATS salary reaches the report
// when the posting text states no pay (#3391).
//
// sync-batch-input.mjs carries the pipeline row's compensation cell into the
// batch notes as `ats_comp=<cell>`; batch-runner.sh's apply_ats_comp() writes
// it into the report's comp_* fields through applyAtsComp (lib/comp-fields.mjs).
// The runner half runs the REAL function extracted from batch/batch-runner.sh.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { lineCompensation, parsePending } from '../sync-batch-input.mjs';
import { applyAtsComp } from '../lib/comp-fields.mjs';
import { loadMachineSummary } from '../lib/machine-summary.mjs';

const SRC = readFileSync(join(ROOT, 'batch/batch-runner.sh'), 'utf-8').replace(/\r\n/g, '\n');
const FN = SRC.match(/^apply_ats_comp\(\) \{\n[\s\S]*?\n\}\n/m);

function report(summary) {
  return `# Evaluation: Example Co - Data Analyst\n\n**URL:** https://jobs.example.com/1\n\n## Machine Summary\n\n\`\`\`yaml\n${summary}\n\`\`\`\n`;
}

test('lineCompensation reads the 5th positional cell only', () => {
  assert.equal(lineCompensation('https://jobs.example.com/1 | Example Co | Analyst | Remote | 120000-160000 USD'), '120000-160000 USD');
  assert.equal(lineCompensation('https://jobs.example.com/1 | Example Co | Analyst |  | 120000-160000 USD | posted: 2026-01-02'), '120000-160000 USD');
  assert.equal(lineCompensation('https://jobs.example.com/1 | Example Co | Analyst | Remote'), '');
  assert.equal(lineCompensation('https://jobs.example.com/1 | Example Co | Analyst | Remote | posted: 2026-01-02'), '');
  assert.equal(lineCompensation('https://jobs.example.com/1 | Example Co | Analyst | Remote | competitive'), '');
});

test('parsePending carries the compensation cell into notes after the labels', () => {
  const md = [
    '## Pending',
    '- [ ] https://jobs.example.com/1 | Example Co | Analyst | Remote | 120000-160000 USD | note: curated',
    '- [ ] https://jobs.example.com/2 | Example Co | Engineer |  | 90000 USD',
    '- [ ] https://jobs.example.com/3 | Example Co | Designer | Remote',
    '',
  ].join('\n');
  const notes = parsePending(md).map((e) => e.notes);
  assert.deepEqual(notes, ['note: curated | ats_comp=120000-160000 USD', 'ats_comp=90000 USD', '']);
});

test('applyAtsComp fills a report that states no pay', () => {
  const next = applyAtsComp(report('score: 4.1\nadvertised_comp: null'), '120000-160000 USD');
  assert.ok(next);
  const ms = loadMachineSummary(next);
  assert.equal(ms.comp_min, 120000);
  assert.equal(ms.comp_max, 160000);
  assert.equal(ms.comp_currency, 'USD');
  assert.equal(ms.comp_source, 'jd_stated');
});

test('applyAtsComp keeps a report whose own text states pay', () => {
  assert.equal(applyAtsComp(report('advertised_comp: "$100,000 - $110,000 per year"'), '120000-160000 USD'), null);
  assert.equal(applyAtsComp(report('comp_min: 100000\ncomp_max: 110000\ncomp_currency: "USD"\ncomp_period: "year"\ncomp_type: "base"\ncomp_source: "jd_stated"'), '120000-160000 USD'), null);
});

test('applyAtsComp ignores a cell with no figure and a report with no Machine Summary', () => {
  assert.equal(applyAtsComp(report('advertised_comp: null'), 'competitive'), null);
  assert.equal(applyAtsComp('# Evaluation\n\nno summary here\n', '120000-160000 USD'), null);
});

function runApply(files, notes, { modesBefore = {}, modesAfter = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'batch-ats-comp-'));
  try {
    for (const [name, body] of Object.entries(files)) writeFileSync(join(root, name), body);
    for (const [name, mode] of Object.entries(modesBefore)) chmodSync(join(root, name), mode);
    const script = [
      'set -euo pipefail',
      'umask 022',
      'REPORTS_DIR=$1',
      'PROJECT_DIR=$2',
      FN[0],
      'apply_ats_comp 042 "$3"',
      'echo done',
    ].join('\n');
    const scriptFile = join(root, 'run-apply.sh');
    writeFileSync(scriptFile, script);
    const r = spawnSync(getBash(), [scriptFile, root, ROOT, notes], { encoding: 'utf8', timeout: 20000 });
    assert.ifError(r.error);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(r.stdout.trim(), 'done');
    for (const [name, mode] of Object.entries(modesAfter)) {
      assert.equal(statSync(join(root, name)).mode & 0o777, mode, name);
    }
    return Object.fromEntries(Object.keys(files).map((name) => [name, readFileSync(join(root, name), 'utf8')]));
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('apply_ats_comp is defined in batch-runner.sh', () => {
  assert.ok(FN, 'could not find apply_ats_comp() in batch/batch-runner.sh: this test needs updating');
});

test('apply_ats_comp writes the notes figure into the numbered report only', { skip: !FN }, () => {
  const blank = report('advertised_comp: null');
  const out = runApply({ '042-example-co-2026-01-01.md': blank, '042-RESERVED.md': '', '043-other-2026-01-01.md': blank },
    'note: curated | ats_comp=120000-160000 USD');
  assert.equal(loadMachineSummary(out['042-example-co-2026-01-01.md']).comp_min, 120000);
  assert.equal(out['042-RESERVED.md'], '');
  assert.equal(out['043-other-2026-01-01.md'], blank);
});

test('apply_ats_comp preserves owner-only permissions when rewriting a report', {
  skip: !FN || process.platform === 'win32',
}, () => {
  const name = '042-example-co-2026-01-01.md';
  const blank = report('advertised_comp: null');
  const out = runApply({ [name]: blank }, 'ats_comp=CHF 4000-5000/month; 6000-7000 (14 salaries)', {
    modesBefore: { [name]: 0o600 },
    modesAfter: { [name]: 0o600 },
  });
  assert.equal(loadMachineSummary(out[name]).comp_max, 98000);
});

test('apply_ats_comp leaves conflicting advertised salary counts untouched', { skip: !FN }, () => {
  const name = '042-example-co-2026-01-01.md';
  for (const qualifier of ['', ' (DOE)']) {
    const conflict = report(`advertised_comp: "CHF 4000-5000/month x14; CHF 6000-7000/month x13${qualifier}"\ncomp_source: none`);
    const out = runApply({ [name]: conflict }, 'ats_comp=120000-160000 USD');
    assert.equal(out[name], conflict);
  }
  assert.ok(applyAtsComp(report('advertised_comp: DOE'), '120000-160000 USD'));
});

test('apply_ats_comp leaves unresolved mixed-currency counted pay untouched', { skip: !FN }, () => {
  const name = '042-example-co-2026-01-01.md';
  const disclosure = report('advertised_comp: "$4000–$5000 per month x14, €6000–€7000 per month (DOE)"\ncomp_source: none');
  const out = runApply({ [name]: disclosure }, 'ats_comp=120000-160000 USD');
  assert.equal(out[name], disclosure);
});

test('apply_ats_comp leaves the report alone without ats_comp in the notes', { skip: !FN }, () => {
  const blank = report('advertised_comp: null');
  const out = runApply({ '042-example-co-2026-01-01.md': blank }, 'note: curated');
  assert.equal(out['042-example-co-2026-01-01.md'], blank);
});

test('apply_ats_comp reads the appended cell, not ats_comp= text inside a note', { skip: !FN }, () => {
  const blank = report('advertised_comp: null');
  const out = runApply({ '042-example-co-2026-01-01.md': blank },
    'note: previous ats_comp=90000 USD | ats_comp=120000-160000 USD');
  assert.equal(loadMachineSummary(out['042-example-co-2026-01-01.md']).comp_min, 120000);
});

test('apply_ats_comp ignores ats_comp= that appears only inside a note', { skip: !FN }, () => {
  const blank = report('advertised_comp: null');
  const out = runApply({ '042-example-co-2026-01-01.md': blank }, 'note: previous ats_comp=90000 USD');
  assert.equal(out['042-example-co-2026-01-01.md'], blank);
});

test('applyAtsComp keeps a comp_source none report whose Block D has an unattributed range', () => {
  const md = `${report('advertised_comp: null\ncomp_source: none')}\n## Block D\n\nRange $100K-$130K mentioned in an old thread.\n`;
  assert.equal(applyAtsComp(md, '120000-160000 USD'), null);
});

test('applyAtsComp still fills a comp_source none report with no pay text', () => {
  const md = `${report('advertised_comp: null\ncomp_source: none')}\n## Block D\n\nNo pay stated.\n`;
  assert.notEqual(applyAtsComp(md, '120000-160000 USD'), null);
});
