import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../helpers/web-ts-alias-loader.mjs';
const { careerOpsRoot, pdfPathStatusForReport, pdfReadyReportNumbers } = await import('../../src/lib/career-ops.ts');
const { resolveTailoredCover } = await import('../../src/lib/apply/cover.ts');
const { resolveTailoredCv } = await import('../../src/lib/apply/cv.ts');
const { locateTailoredPdf } = await import('../../src/lib/cv-pdf-file.ts');
const { readCvDiskState } = await import('../../src/lib/read-cv-disk.ts');
const { GET } = await import('../../src/app/api/output/route.ts');
const { renderEditedPdf } = await import('../../src/lib/cv-studio/server.ts');
const { resolveArtifactWorkspace } = await import('../../src/lib/core/tracker-files.mjs');
const { resolveWorkspaceRootFor } = await import('../../../tracker-utils.mjs');
const code = path.resolve(import.meta.dirname, '../../..');
const get = file => GET({ nextUrl: new URL('http://localhost/api/output' + (file ? '?file=' + encodeURIComponent(file) : '')) });
function fixture(t, split = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-workspace-'));
  const a = path.join(dir, 'data');
  const b = split ? path.join(dir, 'workspace') : a;
  for (const root of new Set([a, b])) {
    for (const sub of ['output', 'data', 'interview-prep']) fs.mkdirSync(path.join(root, sub), { recursive: true });
    fs.writeFileSync(path.join(root, 'data/applications.md'), '# Applications\n');
    for (const file of ['acme-analyst-cover.pdf', 'cv-acme.pdf', 'cv-acme.html']) fs.writeFileSync(path.join(root, 'output', file), root === a ? 'A' : 'B');
    fs.writeFileSync(path.join(root, 'data/pdf-index.tsv'), '# report\tpdf\thtml\tformat\tdate\tkind\n42\toutput/cv-acme.pdf\toutput/cv-acme.html\ta4\t2026-01-01\tcv\n42\toutput/acme-analyst-cover.pdf\t\ta4\t2026-01-01\tcover\n');
  }
  const env = { CAREER_OPS_ROOT: a, CAREER_OPS_CODE_ROOT: code, CAREER_OPS_TRACKER: split ? path.join(b, 'data/applications.md') : undefined, CAREER_OPS_PDF_INDEX: path.join(b, 'data/pdf-index.tsv') };
  const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  for (const [k,v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  t.after(() => { for (const [k,v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } fs.rmSync(dir, { recursive:true, force:true }); });
  return { a,b,dir };
}
for (const split of [true, false]) test(`artifact readers select ${split ? 'tracker workspace, not data root' : 'ordinary unsplit root named data'}`, async t => {
  const {a,b} = fixture(t, split);
  assert.equal(careerOpsRoot(), a);
  const cv = await pdfPathStatusForReport('42');
  assert.deepEqual(cv, { status:'found', path:path.join(b,'output/cv-acme.pdf'), html:path.join(b,'output/cv-acme.html') });
  assert.deepEqual([...await pdfReadyReportNumbers(new Set([42]))], [42]);
  assert.equal(await resolveTailoredCover('Acme'), path.join(b,'output/acme-analyst-cover.pdf'));
  assert.equal(await resolveTailoredCv('Acme'), path.join(b,'output/cv-acme.pdf'));
  assert.deepEqual(await locateTailoredPdf({n:'',company:'Acme',application:'',kind:'cv'}), {file:path.join(b,'output/cv-acme.pdf')});
  assert.equal((await readCvDiskState('1','Acme')).exists, true);
  assert.equal(await (await get('output/cv-acme.html')).text(), split ? 'B' : 'A');
  assert.deepEqual((await (await get()).json()).files.map(f => f.path).sort(), ['output/acme-analyst-cover.pdf', 'output/cv-acme.html', 'output/cv-acme.pdf']);
});
test('missing workspace artifacts never fall back to identically named data-root files', async t => {
  const {b} = fixture(t);
  fs.rmSync(path.join(b,'output'), {recursive:true});
  assert.equal((await pdfPathStatusForReport('42')).status,'rejected');
  assert.deepEqual([...await pdfReadyReportNumbers(new Set([42]))], []);
  assert.equal(await resolveTailoredCover('Acme'), null);
  assert.equal(await resolveTailoredCv('Acme'), null);
  assert.equal((await locateTailoredPdf({n:'',company:'Acme',application:'',kind:'cv'})).status,404);
  assert.equal((await get('output/cv-acme.html')).status,404);
  assert.deepEqual((await (await get()).json()).files, []);
});
test('artifact paths cannot escape selected output or select inherited roots', async t => {
  const {a,b} = fixture(t);
  for (const rel of ['../data/output/cv-acme.pdf', path.join(a,'output/cv-acme.pdf'), 'output/../data/applications.md']) {
    fs.writeFileSync(path.join(b,'data/pdf-index.tsv'), `42\t${rel}\t\ta4\t2026-01-01\tcv\n`);
    assert.equal((await pdfPathStatusForReport('42')).status,'rejected');
  }
  for (const file of ['output/../data/applications.md', 'output/../../data/output/cv-acme.pdf', 'output/..\\data\\applications.md']) assert.equal((await get(file)).status,404);
  for (const file of ['__proto__/a.md','constructor/a.md']) assert.equal((await get(file)).status,403);
});

test('workspace selection mirrors the core for explicit relative and legacy tracker layouts', t => {
  const {a,b} = fixture(t);
  for (const tracker of [path.join(b,'data/applications.md'), path.join(b,'applications.md'), path.relative(code,path.join(b,'data/applications.md'))]) {
    process.env.CAREER_OPS_TRACKER = tracker;
    assert.equal(resolveArtifactWorkspace(a), resolveWorkspaceRootFor(a));
    assert.equal(resolveArtifactWorkspace(a), b);
  }
});

test('plugin-install tracker workspaces are refused without changing candidate data root', async t => {
  const {a,dir} = fixture(t);
  const prior = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(dir,'claude');
  t.after(() => { if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prior; });
  process.env.CAREER_OPS_TRACKER = path.join(dir,'claude/plugins/cache/example/1/data/applications.md');
  assert.equal(careerOpsRoot(), a);
  assert.throws(() => resolveArtifactWorkspace(a), { code:'CAREER_OPS_UNSAFE_DATA_ROOT' });
  await assert.rejects(get('output/cv-acme.html'), { code:'CAREER_OPS_UNSAFE_DATA_ROOT' });
});

test('split-root Studio export refuses before writing or invoking the renderer', async t => {
  const {a,b} = fixture(t);
  const beforeA = fs.readdirSync(path.join(a,'output'));
  const beforeB = fs.readdirSync(path.join(b,'output'));
  const result = await renderEditedPdf({ok:true, file:'cv-acme.html'}, {});
  assert.equal(result.ok, false);
  assert.match(result.error, /Candidate facts must remain in the data root/);
  assert.deepEqual(fs.readdirSync(path.join(a,'output')), beforeA);
  assert.deepEqual(fs.readdirSync(path.join(b,'output')), beforeB);
});

test('a directory junction under output cannot expose a data-root artifact', async t => {
  const {a,b} = fixture(t);
  fs.symlinkSync(path.join(a,'output'), path.join(b,'output','escape'), process.platform === 'win32' ? 'junction' : 'dir');
  fs.writeFileSync(path.join(b,'data/pdf-index.tsv'), '42\toutput/escape/cv-acme.pdf\t\ta4\t2026-01-01\tcv\n');
  assert.equal((await pdfPathStatusForReport('42')).status,'rejected');
  assert.equal((await get('output/escape/cv-acme.pdf')).status,404);
  assert.ok(!(await (await get()).json()).files.some(f => f.path.includes('escape')));
});
