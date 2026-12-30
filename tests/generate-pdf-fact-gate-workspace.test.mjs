/** Candidate sources stay in the data root; artifacts belong to the tracker workspace. */
import { spawnSync } from 'child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync as fsRmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { pass, fail, rmSync, linkRepoPackage, ROOT, NODE, SANDBOX_DATA_ROOT } from './helpers.mjs';

// Under the suite's own data root, not the checkout's output/ (#5113).
const outputRoot = join(SANDBOX_DATA_ROOT, 'output');
mkdirSync(outputRoot, { recursive: true });
const base = realpathSync(mkdtempSync(join(outputRoot, 'fact-gate-workspace-test-')));
const code = join(base, 'code');       // the checkout, and the data root
const workspace = join(base, 'ext');   // where CAREER_OPS_TRACKER points
mkdirSync(code, { recursive: true });
const script = join(code, 'generate-pdf.mjs');
for (const file of [
  'generate-pdf.mjs', 'verify-cv-facts.mjs', 'cv-lexicons.mjs', 'cv-voice.mjs', 'theme-style.mjs', 'cv-experience-order.mjs',
  'tracker-utils.mjs', 'tracker-parse.mjs', 'tracker-aliases.json', 'pipeline-lock.mjs',
  'cv-sections-core.mjs', 'path-resolver.mjs',
]) copyFileSync(join(ROOT, file), join(code, file));
mkdirSync(join(code, 'lib'), { recursive: true });
for (const file of ['is-main-module.mjs', 'page-format.mjs', 'browser-launch.mjs', 'pdf-verify.mjs', 'dir-lock.mjs', 'rename-retry.mjs', 'lock-path.mjs', 'yaml-document.mjs', 'local-today.mjs', 'cv-markdown.mjs', 'cv-section-aliases.mjs']) {
  copyFileSync(join(ROOT, 'lib', file), join(code, 'lib', file));
}
linkRepoPackage(code, 'js-yaml');
const playwrightStub = join(code, 'node_modules', 'playwright');
mkdirSync(playwrightStub, { recursive: true });
writeFileSync(join(playwrightStub, 'package.json'), JSON.stringify({ name: 'playwright', type: 'module', exports: './index.js' }), 'utf-8');
writeFileSync(join(playwrightStub, 'index.js'), `
const PDF = Buffer.from('%PDF-1.7\\n1 0 obj\\n<< /Type /Catalog /Pages 2 0 R >>\\nendobj\\n2 0 obj\\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\\nendobj\\n3 0 obj\\n<< /Type /Page /Parent 2 0 R >>\\nendobj\\n%%EOF', 'latin1');
const page = () => ({ async goto() {}, async evaluate() {}, async pdf() { return PDF; }, async close() {} });
export const chromium = {
  async launch() {
    return {
      async newContext() { return { async newPage() { return page(); }, async close() {} }; },
      async newPage() { return page(); },
      async close() {},
    };
  },
};
`, 'utf-8');

for (const dir of ['data', 'output']) mkdirSync(join(workspace, dir), { recursive: true });
mkdirSync(join(code, 'data'), { recursive: true });
writeFileSync(join(workspace, 'data', 'applications.md'), '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n', 'utf-8');
writeFileSync(join(workspace, 'data', 'pdf-index.tsv'), '', 'utf-8');
writeFileSync(join(code, 'data', 'pdf-index.tsv'), '', 'utf-8');

const cvDoc = (bullet) => `<!doctype html>\n<html>\n  <body>\n    <main><h1>Jordan Example</h1><p>${bullet}</p></main>\n  </body>\n</html>\n`;
// A owns facts and disclosure decisions. B deliberately contradicts each one.
mkdirSync(join(code, 'config'), { recursive: true });
mkdirSync(join(workspace, 'config'), { recursive: true });
writeFileSync(join(code, 'cv.md'), '# Jordan Example\n\n- Led a team of 4 engineers.\n\n## Experience\n\n### Secret Labs -- Austin\n<!-- visibility: hidden -->\n- Built services.\n\n### Pending Labs -- Austin\n<!-- visibility: ask -->\n- Built tools.\n');
writeFileSync(join(code, 'article-digest.md'), '- Reduced latency by 30%.\n');
writeFileSync(join(code, 'voice-dna.md'), 'Spearheaded service delivery.\n');
writeFileSync(join(code, 'config', 'cv-facts.json'), JSON.stringify({ forbidden_phrases: ['ninja rockstar'], allow_metrics: [], allow_facts: [], warn_phrases: [] }));
writeFileSync(join(workspace, 'cv.md'), '# Jordan Example\n\n- Led a team of 40 engineers.\n- Worked at Secret Labs and Pending Labs.\n');
writeFileSync(join(workspace, 'article-digest.md'), '- Reduced latency by 90%.\n');
writeFileSync(join(workspace, 'voice-dna.md'), 'Leveraged service delivery.\n');
writeFileSync(join(workspace, 'config', 'cv-facts.json'), JSON.stringify({ forbidden_phrases: [], allow_metrics: ['40', '90%'], allow_facts: ['Secret Labs', 'Pending Labs'], warn_phrases: [] }));
const claims = {
  honest: 'Led a team of 4 engineers.', inflated: 'Led a team of 40 engineers.',
  digest: 'Reduced latency by 30%.', badDigest: 'Reduced latency by 90%.',
  hidden: 'Previously at Secret Labs.', ask: 'Previously at Pending Labs.',
  forbidden: 'A ninja rockstar.', voice: 'Spearheaded service delivery.', badVoice: 'Leveraged service delivery.',
};
for (const [name, claim] of Object.entries(claims)) writeFileSync(join(workspace, `${name}.html`), cvDoc(claim));

function render(name, { root = code, tracker = join(workspace, 'data', 'applications.md'), target = workspace } = {}) {
  const output = join(target, 'output', `${name}.pdf`);
  fsRmSync(output, { force: true });
  const result = spawnSync(NODE, [script, join(target, `${name}.html`), output], {
    cwd: code, encoding: 'utf-8', timeout: 30_000,
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_PROFILE: '', CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: tracker },
  });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}`, rendered: existsSync(output) };
}
function check(result, allowed, label) {
  const expected = allowed ? result.status === 0 && result.rendered && /Fact check passed/.test(result.output)
    : result.status !== 0 && !result.rendered && /(?:Fact|Voice) check failed/.test(result.output);
  if (expected) pass(label);
  else fail(`${label}: status=${result.status} rendered=${result.rendered}\n${result.output}`);
}

try {
  for (const name of ['honest', 'digest', 'voice']) check(render(name), true, `${name}: candidate data root authorizes the render`);
  for (const name of ['inflated', 'badDigest', 'hidden', 'ask', 'forbidden', 'badVoice']) check(render(name), false, `${name}: conflicting workspace cannot authorize the claim`);
  fsRmSync(join(workspace, 'cv.md'));
  check(render('inflated'), false, 'absent workspace CV cannot skip the data-root gate');
  const manifest = join(workspace, 'batch.json');
  writeFileSync(manifest, JSON.stringify(['honest', 'inflated', 'hidden', 'ask'].map(name => ({ input: `${name}.html`, output: `output/batch-${name}.pdf` }))));
  const batch = spawnSync(NODE, [script, `--batch=${manifest}`], {
    cwd: code, encoding: 'utf-8', timeout: 30_000,
    env: { ...process.env, CAREER_OPS_ROOT: code, CAREER_OPS_PROFILE: '', CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: join(workspace, 'data', 'applications.md') },
  });
  const rows = JSON.parse(readFileSync(`${manifest}.results.json`, 'utf-8'));
  if (batch.status === 1 && rows[0].ok && rows.slice(1).every(row => !row.ok && /Fact check failed/.test(row.error))
      && existsSync(join(workspace, 'output', 'batch-honest.pdf'))
      && ['inflated', 'hidden', 'ask'].every(name => !existsSync(join(workspace, 'output', `batch-${name}.pdf`)))) pass('batch uses A fact gate with no B CV and publishes only valid entries');
  else fail(`split-root batch: ${JSON.stringify(rows)}\n${batch.stdout}${batch.stderr}`);
  const index = readFileSync(join(workspace, 'data', 'pdf-index.tsv'), 'utf-8');
  if (index.includes('output/honest.pdf') && index.includes('output/batch-honest.pdf') && !/inflated|badDigest|hidden|ask|forbidden|badVoice/.test(index)
      && readFileSync(join(code, 'data', 'pdf-index.tsv'), 'utf-8') === '' && !existsSync(join(code, 'output'))) pass('validated PDFs and index remain exclusively in tracker workspace B');
  else fail(`artifact ownership: ${index}`);
  writeFileSync(join(code, 'honest.html'), cvDoc(claims.honest));
  check(render('honest', { tracker: '', target: code }), true, 'unsplit candidate rendering stays supported');
} finally {
  rmSync(base, { recursive: true, force: true });
}
