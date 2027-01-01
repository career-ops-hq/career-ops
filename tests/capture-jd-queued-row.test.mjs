// JD text for a posting that is already queued without any: it is archived for
// the open row, and a stored capture is never replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { captureJd, captureName } from '../capture-jd.mjs';
import { findCaptureForUrl } from '../jd-capture.mjs';

// Isolate every Git subprocess, including production calls inheriting process.env.
for (const key of Object.keys(process.env)) {
  if (/^GIT_/i.test(key)) delete process.env[key];
}
const sandbox = mkdtempSync(path.join(tmpdir(), 'capture-jd-queued-'));
const hooks = path.join(sandbox, 'empty-hooks');
mkdirSync(hooks);
Object.assign(process.env, {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: path.join(sandbox, 'no-global-config'),
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.hooksPath',
  GIT_CONFIG_VALUE_0: hooks,
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: 'file',
  // captureJd() writes to the inbox this names, whatever dataRoot a test passes.
  CAREER_OPS_PIPELINE: '',
  // A broken server-side guard must never launch a real, potentially paid CLI.
  CAREER_OPS_CLI: path.join(sandbox, 'forbidden-evaluation'),
});
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

function scratch({ pipeline = '# Pipeline\n\n## Pending\n\n## Processed\n' } = {}) {
  const root = mkdtempSync(path.join(sandbox, 'data-'));
  mkdirSync(path.join(root, 'data'), { recursive: true });
  writeFileSync(path.join(root, 'data', 'pipeline.md'), pipeline);
  return root;
}

const readPipeline = (root) => readFileSync(path.join(root, 'data', 'pipeline.md'), 'utf-8');
const rowLines = (root) => readPipeline(root).split(/\r?\n/).filter((l) => /^\s*-\s*\[[ xX!]\]/.test(l));

const captureCli = (root, args, extra = {}) => spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'capture-jd.mjs'), ...args], {
  cwd: root, encoding: 'utf-8', input: '', env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '' }, ...extra,
});

test('text for a queued URL-only row is archived and the row drops its note', async () => {
  const root = scratch();
  const url = 'https://acme.test/jobs/url-only';
  await captureJd({ url, company: 'Acme', role: 'Engineer', dataRoot: root, date: '2026-11-12' });
  const second = await captureJd({ url, text: 'later text', company: 'Acme', role: 'Engineer', dataRoot: root, date: '2026-11-13' });
  assert.equal(second.duplicate, true);
  assert.equal(second.appended, false);
  assert.equal(second.archived, true);
  assert.ok(readFileSync(second.capture, 'utf-8').includes('later text'));
  assert.equal(findCaptureForUrl(path.join(root, 'jds'), url)?.path, second.capture);
  assert.deepEqual(rowLines(root), [`- [ ] ${url} | Acme | Engineer`]);

  const pipeline = readPipeline(root);
  const third = await captureJd({ url, text: 'replacement', dataRoot: root, date: '2026-11-14' });
  assert.equal(third.archived, false);
  assert.equal(third.capture, null);
  assert.ok(readFileSync(second.capture, 'utf-8').includes('later text'));
  assert.equal(readdirSync(path.join(root, 'jds')).length, 1);
  assert.equal(readPipeline(root), pipeline);
});

test('the archive is found from the URL the row holds, not the spelling that was pasted', async () => {
  const root = scratch();
  const rowUrl = 'https://job-boards.greenhouse.io/acme/jobs/123';
  await captureJd({ url: rowUrl, dataRoot: root });
  const second = await captureJd({ url: `${rowUrl}?gh_src=abc`, text: 'later text', dataRoot: root });
  assert.equal(findCaptureForUrl(path.join(root, 'jds'), rowUrl)?.path, second.capture);
  assert.ok(readFileSync(second.capture, 'utf-8').includes(`- **URL:** ${rowUrl}\n`));
});

test('only the note cell leaves the row; other cells, rows and CRLF endings are kept', async () => {
  const url = 'https://acme.test/jobs/annotated';
  const before = `# Pipeline\r\n\r\n## Pending\r\n\r\n- [ ] https://acme.test/jobs/other | Other | Lead | note: url only\r\n`
    + `- [ ] ${url} | Acme | Engineer | note: url only | rank: 4.1/5 — fit\r\n\r\n## Processed\r\n`;
  const root = scratch({ pipeline: before });
  await captureJd({ url, text: 'JD', dataRoot: root });
  assert.equal(readPipeline(root), before.replace('Engineer | note: url only', 'Engineer'));
});

test('the note leaves the row from behind optional columns too', async () => {
  const url = 'https://acme.test/jobs/columns';
  for (const [tail, left] of [
    ['Remote | note: url only', 'Remote'],
    ['Remote | note: url only\r', 'Remote\r'],
    ['Remote | posted: 2026-11-01 | note: url only | rank: 4.1/5', 'Remote | posted: 2026-11-01 | rank: 4.1/5'],
  ]) {
    const root = scratch({ pipeline: `## Pending\n\n- [ ] ${url} | Acme | Engineer | ${tail}\n` });
    await captureJd({ url, text: 'JD', dataRoot: root });
    assert.equal(readPipeline(root), `## Pending\n\n- [ ] ${url} | Acme | Engineer | ${left}\n`);
  }
});

test('a queued row with no note gets the archive and is not rewritten', async () => {
  const url = 'https://acme.test/jobs/scanned';
  const before = `# Pipeline\n\n## Pending\n\n- [ ] ${url} | Acme | Engineer | Remote\n`;
  const root = scratch({ pipeline: before });
  const result = await captureJd({ url, text: 'JD', dataRoot: root });
  assert.equal(result.archived, true);
  assert.equal(readPipeline(root), before);
});

test('a company or role that reads "note: url only" keeps its cell', async () => {
  const url = 'https://acme.test/jobs/odd-role';
  const before = `# Pipeline\n\n## Pending\n\n- [ ] ${url} | Acme | note: url only | Remote\n`;
  const root = scratch({ pipeline: before });
  assert.equal((await captureJd({ url, text: 'JD', dataRoot: root })).archived, true);
  assert.equal(readPipeline(root), before);

  // A report number shifts the cells by one.
  const numbered = `## Pending\n\n- [ ] #7 | ${url} | Acme | note: url only\n`;
  const other = scratch({ pipeline: numbered });
  assert.equal((await captureJd({ url, text: 'JD', dataRoot: other })).archived, true);
  assert.equal(readPipeline(other), numbered);
});

test('the note is found by where the URL sits, in every row shape the shared parser reads', async () => {
  const url = 'https://acme.test/jobs/shapes';
  for (const lead of [`[7](reports/007-acme.md) | ${url}`, `[posting](${url})`]) {
    const row = `- [ ] ${lead} | Acme | note: url only | Remote`;
    const root = scratch({ pipeline: `## Pending\n\n${row} | note: url only\n` });
    const result = await captureJd({ url, text: 'JD', dataRoot: root });
    assert.equal(result.archived, true, row);
    assert.equal(findCaptureForUrl(path.join(root, 'jds'), url)?.path, result.capture);
    assert.equal(readPipeline(root), `## Pending\n\n${row}\n`);
  }
});

test('a URL stored with markdown escapes is archived under the URL readers get back', async () => {
  const url = 'https://acme.test/jobs?team[]=eng&id=5';
  const stored = url.replace('[]', '\\[\\]');
  const root = scratch({ pipeline: `## Pending\n\n- [ ] ${stored} | Acme | note: url only | Remote | note: url only\n` });
  const result = await captureJd({ url, text: 'JD', dataRoot: root });
  assert.equal(result.archived, true);
  assert.equal(findCaptureForUrl(path.join(root, 'jds'), url)?.path, result.capture);
  assert.equal(readPipeline(root), `## Pending\n\n- [ ] ${stored} | Acme | note: url only | Remote\n`);
});

test('a retry after the row write failed drops the note and keeps the archive', async () => {
  const root = scratch();
  const url = 'https://acme.test/jobs/interrupted';
  await captureJd({ url, company: 'Acme', role: 'Engineer', dataRoot: root });
  const queued = readPipeline(root);
  const first = await captureJd({ url, text: 'original', company: 'Acme', role: 'Engineer', dataRoot: root });
  // The state an interruption between the two writes leaves: archive saved, note still there.
  writeFileSync(path.join(root, 'data', 'pipeline.md'), queued);
  const retry = await captureJd({ url, text: 'replacement', company: 'Acme', role: 'Engineer', dataRoot: root });
  assert.equal(retry.duplicate, true);
  assert.equal(retry.archived, false);
  assert.deepEqual(rowLines(root), [`- [ ] ${url} | Acme | Engineer`]);
  assert.ok(readFileSync(first.capture, 'utf-8').includes('original'));
  assert.equal(readdirSync(path.join(root, 'jds')).length, 1);
});

test('a stored PDF is no reason to drop the note: archive-posting may still be writing it', async () => {
  const root = scratch();
  const url = 'https://acme.test/jobs/pdf';
  await captureJd({ url, company: 'Acme', role: 'Engineer', dataRoot: root });
  const before = readPipeline(root);
  mkdirSync(path.join(root, 'jds'));
  const pdf = captureName({ company: 'Acme', role: 'Engineer', url, date: '2026-11-12', ext: 'pdf' });
  writeFileSync(path.join(root, 'jds', pdf), '');
  const result = await captureJd({ url, text: 'JD', dataRoot: root });
  assert.equal(result.archived, false);
  assert.equal(readPipeline(root), before);
  assert.deepEqual(readdirSync(path.join(root, 'jds')), [pdf]);
});

test('text with a NUL is refused before any write, for a new row and a queued one', async () => {
  const root = scratch();
  const url = 'https://acme.test/jobs/nul';
  const fresh = await captureJd({ url, text: 'JD\u0000 body', dataRoot: root });
  assert.equal(fresh.ok, false);
  assert.match(fresh.error, /NUL character/);
  assert.equal(existsSync(path.join(root, 'jds')), false);
  await captureJd({ url, dataRoot: root });
  const before = readPipeline(root);
  assert.equal((await captureJd({ url, text: 'JD\u0000 body', dataRoot: root })).ok, false);
  assert.equal(readPipeline(root), before);
  assert.equal((await captureJd({ url, text: 'JD body', dataRoot: root })).archived, true);
});

test('a NUL in a label, title or URL-derived company never reaches the row or the archive', async () => {
  const root = scratch();
  const labels = { company: 'Ac\u0000me', role: 'Engi\u0000neer' };
  const queued = 'https://acme.test/jobs/nul-label';
  await captureJd({ url: queued, dataRoot: root });
  const derived = 'https://boards.greenhouse.io/ac%00me/jobs/123';
  await captureJd({ url: derived, dataRoot: root });
  const saved = [
    await captureJd({ url: derived, text: 'JD', dataRoot: root }),
    await captureJd({ url: 'https://boards.greenhouse.io/ac%00me/jobs/456', text: 'JD', dataRoot: root }),
    await captureJd({ url: queued, text: 'JD', ...labels, dataRoot: root }),
    await captureJd({ url: 'https://acme.test/jobs/nul-new', text: 'JD', ...labels, dataRoot: root }),
    await captureJd({ url: 'https://acme.test/jobs/nul-title', text: 'JD', title: 'Engi\u0000neer at Ac\u0000me', dataRoot: root }),
  ];
  for (const { capture } of saved) assert.equal(readFileSync(capture, 'utf-8').includes('\u0000'), false, capture);
  assert.equal(readPipeline(root).includes('\u0000'), false);
});

test('a jds/ folder that cannot be listed never costs a stored capture its bytes', {
  skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'needs POSIX permissions and a non-root user' : false,
}, async () => {
  const root = scratch();
  const input = { url: 'https://acme.test/jobs/unlisted', company: 'Acme', role: 'Engineer', date: '2026-11-12', dataRoot: root };
  const first = await captureJd({ ...input, text: 'original' });
  const jdsDir = path.join(root, 'jds');
  chmodSync(jdsDir, 0o300);
  try {
    await assert.rejects(captureJd({ ...input, text: 'replacement' }), { code: 'EACCES' });
  } finally {
    chmodSync(jdsDir, 0o700);
  }
  assert.ok(readFileSync(first.capture, 'utf-8').includes('original'));
});

test('a finished copy of the row above the open one does not get the text', async () => {
  const url = 'https://acme.test/jobs/copy';
  const row = `- [ ] ${url} | Acme | Engineer | note: url only`;
  const root = scratch({ pipeline: `# Pipeline\n\n## Processed\n\n${row}\n\n## Pending\n\n${row}\n` });
  const result = await captureJd({ url, text: 'later text', dataRoot: root });
  assert.equal(result.archived, true);
  assert.deepEqual(rowLines(root), [row, `- [ ] ${url} | Acme | Engineer`]);
});

test('a link struck through after its report number is left alone; a later ~~ is not that', async () => {
  const url = 'https://acme.test/jobs/struck';
  const struck = `- [ ] #7 | ~~${url} | Acme | Engineer~~ | note: url only`;
  const root = scratch({ pipeline: `# Pipeline\n\n## Pending\n\n${struck}\n` });
  const result = await captureJd({ url, text: 'must not archive', dataRoot: root });
  assert.equal(result.duplicate, true);
  assert.equal(result.archived, false);
  assert.deepEqual(rowLines(root), [struck]);
  assert.equal(existsSync(path.join(root, 'jds')), false);

  const open = scratch({ pipeline: `# Pipeline\n\n## Pending\n\n- [ ] ${url} | Acme | ~~Lead~~ Engineer | note: url only\n` });
  assert.equal((await captureJd({ url, text: 'later text', dataRoot: open })).archived, true);
  assert.deepEqual(rowLines(open), [`- [ ] ${url} | Acme | ~~Lead~~ Engineer`]);
});

for (const links of [true, false]) {
  test(`text saved from another inbox meanwhile is never replaced (hard links: ${links})`, async () => {
    const root = scratch();
    const jds = path.join(root, 'jds');
    const url = 'https://acme.test/jobs/two-inboxes';
    const labels = { company: 'Acme', role: 'Engineer', date: '2026-11-13' };
    await captureJd({ url, ...labels, dataRoot: root });
    const name = captureName({ url, ...labels });
    const { openSync, linkSync } = fs;
    // The other inbox has its own lock, so its save can land after this one looked.
    fs.openSync = (file, ...rest) => {
      if (String(file).startsWith(path.join(jds, name))) writeFileSync(path.join(jds, name), 'the other text');
      return openSync(file, ...rest);
    };
    if (!links) fs.linkSync = () => { throw Object.assign(new Error('no hard links'), { code: 'EPERM' }); };
    syncBuiltinESMExports();
    let result;
    try {
      result = await captureJd({ url, text: 'this text', ...labels, dataRoot: root });
    } finally {
      Object.assign(fs, { openSync, linkSync });
      syncBuiltinESMExports();
    }
    assert.equal(result.archived, false);
    assert.equal(result.capture, null);
    assert.equal(readFileSync(path.join(jds, name), 'utf-8'), 'the other text');
    assert.deepEqual(readdirSync(jds), [name], 'no temp file is left');
    assert.deepEqual(rowLines(root), [`- [ ] ${url} | Acme | Engineer`]);
  });
}

test('on a disk without hard links the text is saved whole, never copied to its final name', async () => {
  const root = scratch();
  const url = 'https://acme.test/jobs/no-links';
  await captureJd({ url, dataRoot: root });
  const { linkSync, copyFileSync } = fs;
  fs.linkSync = () => { throw Object.assign(new Error('no hard links'), { code: 'EPERM' }); };
  // A copy that stops halfway leaves a cut-off file that lookup takes for the saved text.
  fs.copyFileSync = (from, to) => {
    writeFileSync(to, readFileSync(from, 'utf-8').slice(0, 20));
    throw Object.assign(new Error('copy interrupted'), { code: 'EIO' });
  };
  syncBuiltinESMExports();
  let result;
  try {
    result = await captureJd({ url, text: 'later text', dataRoot: root });
  } finally {
    Object.assign(fs, { linkSync, copyFileSync });
    syncBuiltinESMExports();
  }
  assert.ok(readFileSync(result.capture, 'utf-8').includes('later text'));
  assert.deepEqual(readdirSync(path.join(root, 'jds')), [path.basename(result.capture)]);
});

test('a URL-only duplicate of a queued row is still a no-op', async () => {
  const root = scratch();
  const url = 'https://acme.test/jobs/twice';
  await captureJd({ url, dataRoot: root });
  const before = readPipeline(root);
  const second = await captureJd({ url, text: '  \n', dataRoot: root });
  assert.equal(second.archived, false);
  assert.equal(second.capture, null);
  assert.equal(existsSync(path.join(root, 'jds')), false);
  assert.equal(readPipeline(root), before);
});

test('--commit records the archive and the edited row; the CLI says the text was saved', () => {
  const root = scratch();
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf-8' });
  git('init'); git('config', 'user.email', 'jane@example.com'); git('config', 'user.name', 'Jane Smith');
  const url = 'https://acme.test/jobs/commit-text';
  assert.equal(captureCli(root, ['--url', url, '--commit']).status, 0);
  const second = captureCli(root, ['--url', url, '--text-file', '-', '--commit'], { input: 'later text' });
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /already in the pipeline: https:\/\/acme\.test\/jobs\/commit-text/);
  assert.match(second.stdout, /jd\s+\S.*\.md/);
  assert.match(second.stdout, /commit\s+[0-9a-f]{7}/);
  const changed = git('show', '--name-only', '--format=', 'HEAD').stdout.trim().split('\n');
  assert.equal(changed.length, 2, changed.join());
  assert.ok(changed.includes('data/pipeline.md') && changed.some((f) => /^jds\/.*\.md$/.test(f)));

  // A retry that only repairs the row saved nothing, so it commits nothing: the
  // stored description may come from another tool and not be in Git.
  const stored = readdirSync(path.join(root, 'jds'))[0];
  writeFileSync(path.join(root, 'jds', stored), `${readFileSync(path.join(root, 'jds', stored), 'utf-8')}edited\n`);
  const pipelineFile = path.join(root, 'data', 'pipeline.md');
  writeFileSync(pipelineFile, readPipeline(root).replace(/^(- \[ \].*)$/m, '$1 | note: url only'));
  git('commit', '-qm', 'interrupted', '--', 'data/pipeline.md');
  const retry = captureCli(root, ['--url', url, '--text-file', '-', '--commit'], { input: 'later text' });
  assert.equal(retry.status, 0, retry.stderr);
  assert.doesNotMatch(retry.stdout, /^\s+(?:jd|commit)\s/m);
  assert.doesNotMatch(readPipeline(root), /url only/);
  assert.equal(git('log', '-1', '--format=%s').stdout.trim(), 'interrupted');
});
