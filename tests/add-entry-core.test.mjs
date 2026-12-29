// tests/add-entry-core.test.mjs: add-entry.mjs places the entry the agent
// wrote under the right section, once, and refuses a payload it cannot place.
//
// The sibling add-entry-* suites cover payload file guards, locking, section
// aliases, Pandoc headings and role dedup. This one covers the basic contract:
// where an entry lands, what counts as the same entry, and what the CLI writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyAdd, articleDigestHasEntry, cvHasEntry, insertIntoCvSection, locateSection, normalizeKey } from '../add-entry.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const CV = `# CV -- Test

## Work Experience

### Acme -- Remote

**Engineer**
2020-2022

- Did things

## Projects

- **Existing** (OSS) -- already here

## Education

- BS CS
`;
const PAYLOAD = {
  cv: { section: 'Projects', dedupKey: 'FraudShield', entry: '- **FraudShield** (OSS) -- fraud detection' },
  articleDigest: { dedupKey: 'FraudShield', entry: '## FraudShield -- Detection\n\n**Hero metrics:** 99.7%' },
};

test('a key ignores punctuation and case', () => {
  assert.equal(normalizeKey('Fraud-Shield!'), 'fraudshield');
});

test('a section runs from its heading to the next one', () => {
  const { heading, body } = locateSection(CV, 'Projects');
  assert.equal(heading, '## Projects');
  assert.equal(body.trim(), '- **Existing** (OSS) -- already here');
});

test('an entry is appended to its section and every other line stays', () => {
  const existing = '- **Existing** (OSS) -- already here';
  assert.equal(
    insertIntoCvSection(CV, 'Projects', PAYLOAD.cv.entry),
    CV.replace(existing, `${existing}\n${PAYLOAD.cv.entry}`),
  );
});

test('a missing section is created at the end of the CV', () => {
  assert.equal(
    insertIntoCvSection(CV, 'Publications', '- **A Paper** (2026) -- venue'),
    `${CV}\n## Publications\n\n- **A Paper** (2026) -- venue\n`,
  );
});

test('an entry is found by its name, not by a substring of the text', () => {
  const cv = '# CV\n\n## Projects\n\n- **Mailer** (OSS) -- sends email digests\n';
  const digest = '# Article Digest\n\n---\n\n## Mailer -- Email digests\n\n**Hero metrics:** x\n';
  for (const [key, found] of [['Mailer', true], ['mailer!', true], ['AI', false], ['FraudShield', false]]) {
    assert.equal(cvHasEntry(cv, 'Projects', key), found, `cv.md: ${key}`);
    assert.equal(articleDigestHasEntry(digest, key), found, `article-digest.md: ${key}`);
  }
  assert.equal(cvHasEntry(CV, 'Education', 'Existing'), false, 'another section does not count');
});

test('a first add writes both targets, and the same payload again changes nothing', () => {
  const first = applyAdd(PAYLOAD, { cvText: CV, articleText: null });
  assert.deepEqual(first.result, { cv: { status: 'added', section: 'Projects' }, articleDigest: { status: 'created' } });
  assert.ok(first.cv.includes(PAYLOAD.cv.entry));
  assert.ok(first.articleDigest.endsWith(`${PAYLOAD.articleDigest.entry}\n`));

  const again = applyAdd(PAYLOAD, { cvText: first.cv, articleText: first.articleDigest });
  assert.deepEqual(again.result, { cv: { status: 'duplicate', section: 'Projects' }, articleDigest: { status: 'duplicate' } });
  assert.equal(again.cv, first.cv);
  assert.equal(again.articleDigest, first.articleDigest);
});

test('a payload that cannot be placed is refused', () => {
  const { section, dedupKey, entry } = PAYLOAD.cv;
  assert.throws(() => applyAdd({ cv: PAYLOAD.cv }, { cvText: null }), /cv\.md not found/);
  assert.throws(() => applyAdd({}, { cvText: CV }), /at least one of/);
  assert.throws(() => applyAdd({ cv: { section, entry } }, { cvText: CV }), /non-empty dedupKey/);
  assert.throws(() => applyAdd({ cv: { section, dedupKey: '-!-', entry } }, { cvText: CV }), /non-empty dedupKey/);
  assert.throws(() => applyAdd({ articleDigest: { entry } }, { cvText: CV }), /non-empty dedupKey/);
});

// The key used to keep only [a-z0-9], so every Japanese heading and key became
// '': the add was refused, or landed under whichever heading came first (#2849).
test('a Japanese CV keeps its sections and entries apart', () => {
  const cv = '# CV\n\n## プロジェクト\n\n- 既存\n\n## 職務経歴\n\n- 既存\n';
  const add = (cvText, section, name) => applyAdd({ cv: { section, dedupKey: name, entry: `- **${name}**` } }, { cvText });

  const project = add(cv, 'プロジェクト', 'フラウドシールド');
  assert.equal(project.result.cv.status, 'added');
  assert.equal(add(project.cv, 'プロジェクト', 'フラウドシールド').result.cv.status, 'duplicate');
  assert.equal(
    add(project.cv, '職務経歴', '別プロジェクト').cv,
    '# CV\n\n## プロジェクト\n\n- 既存\n- **フラウドシールド**\n\n## 職務経歴\n\n- 既存\n- **別プロジェクト**\n',
  );
});

test('the CLI writes only on a real run, and once', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-add-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  const cv = join(dir, 'cv.md');
  const digest = join(dir, 'article-digest.md');
  const payload = join(dir, 'payload-with-dash.json');
  writeFileSync(cv, CV);
  writeFileSync(payload, JSON.stringify(PAYLOAD));

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('CAREER_OPS_')));
  Object.assign(env, { CAREER_OPS_ROOT: dir, CAREER_OPS_CV: cv, CAREER_OPS_ARTICLE_DIGEST: digest });
  const cli = (args, input) => spawnSync(process.execPath, [join(ROOT, 'add-entry.mjs'), ...args], { cwd: dir, env, input, encoding: 'utf-8', timeout: 60_000 });
  const report = (r) => { assert.equal(r.status, 0, describeSpawn(r)); return JSON.parse(r.stdout); };
  const untouched = () => { assert.equal(readFileSync(cv, 'utf-8'), CV); assert.equal(existsSync(digest), false); };

  await t.test('--help and -h print the usage', () => {
    const [long, short] = [cli(['--help']), cli(['-h'])];
    assert.equal(long.status, 0, describeSpawn(long));
    assert.equal(short.status, 0, describeSpawn(short));
    assert.match(long.stdout, /Usage:[^]*--stdin/);
    assert.equal(short.stdout, long.stdout);
  });
  await t.test('an unknown flag is refused before the payload is read', () => {
    const r = cli([join(dir, 'missing.json'), '--sumary']);
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /unrecognized flag[^]*--sumary/);
    assert.doesNotMatch(r.stderr, /payload:/);
    untouched();
  });
  await t.test('--dry-run reports and writes nothing, from stdin or a file', () => {
    for (const r of [cli(['--stdin', '--dry-run'], JSON.stringify(PAYLOAD)), cli([payload, '--dry-run'])]) {
      assert.deepEqual(report(r), { dryRun: true, cv: { status: 'added', section: 'Projects' }, articleDigest: { status: 'created' } });
      untouched();
    }
  });
  await t.test('a real run writes both files, and a second run is a no-op', () => {
    assert.deepEqual(report(cli([payload])), { dryRun: false, cv: { status: 'added', section: 'Projects' }, articleDigest: { status: 'created' } });
    const after = [readFileSync(cv, 'utf-8'), readFileSync(digest, 'utf-8')];
    assert.ok(after[0].includes(PAYLOAD.cv.entry));
    assert.ok(after[1].includes(PAYLOAD.articleDigest.entry));

    assert.deepEqual(report(cli([payload])), { dryRun: false, cv: { status: 'duplicate', section: 'Projects' }, articleDigest: { status: 'duplicate' } });
    assert.deepEqual([readFileSync(cv, 'utf-8'), readFileSync(digest, 'utf-8')], after);
  });
});
