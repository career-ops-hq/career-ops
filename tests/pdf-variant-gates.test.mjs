// tests/pdf-variant-gates.test.mjs — every fact gate a content-variant run
// uses reads cv.md only, as modes/pdf.md spells it out (#6792).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformPayload } from '../ats-payload.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PDF_MODE = readFileSync(join(ROOT, 'modes', 'pdf.md'), 'utf-8').replace(/\r\n/g, '\n');

// Step 21a runs from its own number up to Step 22.
const STEP_21A = PDF_MODE.match(/^21a\. [\s\S]*?(?=^22\. )/m)?.[0] ?? '';

test('in a variant run the ATS gate uses cv.md as its only fact source, as Step 19 does (#6792)', () => {
  const gate = STEP_21A.split('\n').find((l) => l.includes('Gate it:')) ?? '';
  assert.match(gate, /variant run[^.]*`--source \"\{DATA_ROOT\}\/cv\.md\" --strict-source`/,
    'without it, a claim only article-digest.md backs is cut from the styled HTML but passes the ATS gate');
});

test('every variant fact gate in modes/pdf.md carries --strict-source (#6792)', () => {
  const lines = PDF_MODE.split('\n')
    .filter((l) => /--source \"\{DATA_ROOT\}\/cv\.md\"/.test(l));
  assert.equal(lines.length, 3);
  for (const l of lines) assert.match(l, /--source \"\{DATA_ROOT\}\/cv\.md\" --strict-source/);
});

test('variant gate commands resolve cv.md and the variant from the data root (#6792)', () => {
  const gates = PDF_MODE.split('\n').flatMap(l => l.match(/--source \"[^\"]+\" --strict-source/g) ?? []);
  assert.ok(gates.length >= 3);
  for (const g of gates) assert.match(g, /--source \"\{DATA_ROOT\}\/cv\.md\" /);
  assert.doesNotMatch(PDF_MODE, /(?<!\{DATA_ROOT\}\/)data\/cv-variants\/<name>\.md/);
});

test('Step 1 picks the variant from the evaluated archetype and falls back to cv.md (#6792)', () => {
  const step1 = PDF_MODE.split('\n').find((l) => l.startsWith('1. ')) ?? '';
  assert.match(step1, /\*\*Archetype:\*\*/);
  assert.match(step1, /archetype command below: write `\{"archetype"/);
  assert.match(PDF_MODE, /"cv-title-check\.mjs", "--archetype=" \+ p\.archetype/);
  assert.match(step1, /Variant: none \(cv\.md\)/);
  assert.match(step1, /never fall back to `cv\.md`/);
});

test('Step 1 covers a standalone run with no report (#6792)', () => {
  const step1 = PDF_MODE.split('\n').find((l) => l.startsWith('1. ')) ?? '';
  assert.match(step1, /with no report, get the JD \(Step 2\) and detect the archetype as Step 7 does/);
});

test('the ATS gate recovery re-renders the styled PDF after rebuilding its HTML (#6792)', () => {
  const gate = PDF_MODE.split('\n').find((l) => l.includes('Gate it:')) ?? '';
  assert.match(gate, /rebuild both, and re-run both gates\. Once both pass, repeat Step 21/);
});

test('Step 1 looks up the archetype only when cv.variants is configured (#6792)', () => {
  const step1 = PDF_MODE.split('\n').find((l) => l.startsWith('1. ')) ?? '';
  assert.match(step1, /With no variant named and `cv\.variants` set in `config\/profile\.yml`, read the evaluated archetype/);
  assert.match(step1, /Without `cv\.variants`, skip this lookup and use `cv\.md`/);
});

test('Step 1 has the candidate review an unverified variant bullet before tailoring (#6792)', () => {
  const step1 = PDF_MODE.split('\n').find((l) => l.startsWith('1. ')) ?? '';
  assert.match(step1, /Unverified[^.]*review[^.]*before tailoring/i);
});

test('Step 19 has an advisory metric-context finding reviewed against the bullet\'s source job before rendering (#6792)', () => {
  const step19 = PDF_MODE.match(/^19\. [\s\S]*?(?=^20\. )/m)?.[0] ?? '';
  assert.match(step19, /advisory `metric-context`[^\n]*source job[^\n]*before rendering/i);
  assert.match(step19, /supported paraphrase/i);
});

test('Step 19 removes a confirmed metric-context claim from the payload, not only the HTML, before Step 21a folds it (#6792)', () => {
  const step19 = PDF_MODE.match(/^19\. [\s\S]*?(?=^20\. )/m)?.[0] ?? '';
  assert.match(step19, /claim from the Step 17 payload, not only the HTML/,
    'an HTML-only removal comes back in the ATS copy, which is built from the payload');
  assert.match(step19, /re-run this gate before Step 21a folds/);
});

test('the ATS gate gets the advisory metric-context review, and a confirmed finding is handled like a gate failure (#6792)', () => {
  const gate = STEP_21A.split('\n').find((l) => l.includes('Gate it:')) ?? '';
  assert.match(gate, /advisory `metric-context`/);
  assert.match(gate, /confirmed finding[^.]*like a gate failure/);
});

test('a payload fix re-runs the ATS fold, so a removed claim cannot come back from the old fold (#6792)', () => {
  assert.match(STEP_21A, /fix the Step 17 payload \(not either HTML file\), re-run the fold above/);
});

const POLICY = '<meta name="career-ops-fact-policy" content="strict-source">';
function build(extra, template) {
  const dir = mkdtempSync(join(tmpdir(), 'co-policy-'));
  writeFileSync(join(dir, 'p.json'), JSON.stringify({ candidate: { name: 'Jane Doe' }, summary: 'Engineer.', experience: [{ company: 'Acme', role: 'Engineer', dates: '2020 - 2024', bullets: ['Led 4 engineers.', 'Cut costs 30%.'] }], ...extra }));
  const r = spawnSync(process.execPath, [join(ROOT, 'build-cv-html.mjs'), join(dir, 'p.json'), join(dir, 'o.html'), ...(template ? [template] : [])], {
    encoding: 'utf-8',
    // Never the developer's own profile or data root.
    env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PROFILE: '', CAREER_OPS_TRACKER: '' },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, html: r.status === 0 ? readFileSync(join(dir, 'o.html'), 'utf-8') : '' };
}

test('a payload with strict_source builds HTML that names its fact policy, and no other does (#6792)', () => {
  const strict = build({ strict_source: true });
  assert.equal(strict.status, 0, strict.out);
  assert.equal(strict.html.split(POLICY).length, 2);
  assert.doesNotMatch(strict.out, /strict_source/, 'a known root key raises no warning');
  assert.equal(strict.html.replace(`\n${POLICY}`, ''), build({}).html);
});

test('a template with no <head> cannot drop the policy in silence (#6792)', () => {
  const template = join(mkdtempSync(join(tmpdir(), 'co-policy-')), 't.html');
  writeFileSync(template, '<html><body>{{NAME}}</body></html>');
  assert.equal(build({}, template).status, 0);
  const strict = build({ strict_source: true }, template);
  assert.notEqual(strict.status, 0);
  assert.match(strict.out, /<head>/);
});

test('a CV Studio edit keeps the fact policy of the CV it edits (#6792)', { skip: !existsSync(join(ROOT, 'web', 'src')) && 'no web/ in this checkout' }, async () => {
  const { parseBlocks, renderBlocks } = await import('../web/src/lib/cv-studio/html-blocks.mjs');
  const tree = parseBlocks(build({ strict_source: true }).html);
  const bullet = tree.sections.flatMap((s) => s.items).flatMap((i) => i.bullets)[0];
  const edited = renderBlocks(tree, { text: { [bullet.id]: 'Led 40 engineers.' }, order: {}, hidden: new Set() });
  assert.match(edited, /Led 40 engineers\./);
  assert.ok(edited.includes(POLICY));
});

test('Step 17 marks the payload of a variant run (#6792)', () => {
  const step17 = PDF_MODE.split('\n').find((l) => l.startsWith('17. ')) ?? '';
  assert.match(step17, /variant run[^.]*`"strict_source": true`/);
});

test('every shipped CV template records the policy, and the ATS fold keeps it (#6792)', () => {
  for (const dir of ['templates', 'templates/ats']) {
    for (const f of readdirSync(join(ROOT, dir)).filter((n) => /^cv-template.*\.html$/.test(n))) {
      const r = build({ strict_source: true }, join(ROOT, dir, f));
      // Live markup, not text inside an HTML comment.
      const at = r.html.indexOf(POLICY);
      const before = r.html.slice(0, Math.max(at, 0));
      assert.ok(at !== -1 && before.lastIndexOf('<!--') <= before.lastIndexOf('-->'), `${f}: ${r.out}`);
    }
  }
  assert.equal(transformPayload({ strict_source: true, competencies: ['Kafka'], skills: [] }).payload.strict_source, true);
});
