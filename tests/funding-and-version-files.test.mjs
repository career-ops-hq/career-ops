// tests/funding-and-version-files.test.mjs: files that outside services read
// on their own schedule, where a mistake shows up as a listing that goes stale.
//
// funding.json (fundingjson.org v1.1.0) is crawled by the funding directory,
// the updater reads VERSION, and .github/sponsors.json is rendered into every
// README.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (path) => readFileSync(join(ROOT, path), 'utf-8');

const { version, entity, projects, funding } = JSON.parse(read('funding.json'));

test('VERSION starts with a release number', () => {
  assert.match(read('VERSION').trim().split(/\s+/)[0], /^\d+\.\d+\.\d+$/);
});

test('funding.json carries the fields the directory requires', () => {
  assert.equal(version, 'v1.1.0');
  for (const key of ['type', 'role', 'name', 'email']) assert.ok(entity[key], `entity.${key}`);
  assert.ok(entity.webpageUrl?.url && entity.webpageUrl.wellKnown, 'entity.webpageUrl');
  assert.ok(projects.length > 0, 'no project listed');
  for (const project of projects) {
    for (const key of ['guid', 'name', 'description']) assert.ok(project[key], `${project.guid}: ${key}`);
    assert.ok(project.webpageUrl?.url && project.webpageUrl.wellKnown, `${project.guid}: webpageUrl`);
    assert.ok(project.repositoryUrl?.url, `${project.guid}: repositoryUrl`);
    assert.ok(Array.isArray(project.licenses) && project.licenses.length > 0, `${project.guid}: licenses`);
  }
});

// Rename a channel and a plan can keep its old id: the directory then shows a
// way to pay that goes nowhere.
test('every funding plan pays into a channel that exists', () => {
  const channels = funding.channels.map((channel) => channel.guid);
  assert.ok(channels.length > 0 && funding.plans.length > 0, 'funding.json needs a channel and a plan');
  for (const plan of funding.plans) {
    for (const channel of plan.channels ?? []) assert.ok(channels.includes(channel), `${plan.guid} pays into ${channel}`);
  }
});

// The project's own rule: a count goes stale, so its text says when it was
// counted ("counted 12 Sep 2026").
const undated = (text) => /\d[\d,.]*\+?\s*(?:GitHub\s+)?(?:stars|forks|contributors|merged pull requests|pull requests|community members|installs)/i.test(text)
  && !/counted\s+\d{1,2}\s+\w{3,}\s+\d{4}/i.test(text);

test('a description that quotes a count says when it was counted', () => {
  assert.equal(undated('72,400+ GitHub stars'), true, 'control: an undated count is caught');
  assert.equal(undated('72,400+ GitHub stars (counted 12 Sep 2026)'), false, 'control: a dated one passes');
  for (const { guid = 'entity', description } of [entity, ...projects, ...funding.plans]) {
    assert.ok(!undated(description ?? ''), `${guid}: ${description}`);
  }
});

// The directory fetches the repository's wellKnown file and looks for the
// manifest URL in it before it lists the repository as proven.
test('the repository proof file ships and names the manifest', () => {
  const proof = '.well-known/funding-manifest-urls';
  const proven = projects.filter((project) => project.repositoryUrl.wellKnown);
  for (const { guid, repositoryUrl } of proven) assert.ok(repositoryUrl.wellKnown.endsWith(`/${proof}`), `${guid}: ${repositoryUrl.wellKnown}`);
  if (proven.length > 0) {
    assert.ok(read(proof).split(/\r?\n/).includes('https://github.com/career-ops-hq/career-ops/raw/main/funding.json'));
  }
});

test('the README sponsor sections match .github/sponsors.json, and drift is caught', (t) => {
  const check = (root) => spawnSync(process.execPath, [join(root, '.github', 'scripts', 'sponsors.mjs'), '--check'], { cwd: root, encoding: 'utf-8', timeout: 60_000 });
  const checkout = check(ROOT);
  assert.equal(checkout.status, 0, describeSpawn(checkout));

  const copy = mkdtempSync(join(tmpdir(), 'career-ops-sponsors-'));
  t.after(() => rmSync(copy, { recursive: true, force: true, maxRetries: 10 }));
  mkdirSync(join(copy, '.github', 'scripts'), { recursive: true });
  for (const path of ['.github/scripts/sponsors.mjs', '.github/sponsors.json', 'docs/sponsors', 'lib/is-main-module.mjs',
    ...readdirSync(ROOT).filter((name) => /^README(\..+)?\.md$/.test(name))]) cpSync(join(ROOT, path), join(copy, path), { recursive: true });
  const { sponsors: [sponsor] } = JSON.parse(read('.github/sponsors.json'));
  for (const readme of ['README.md', 'README.es.md']) {
    const text = read(readme);
    assert.ok(text.includes(sponsor.url), `control: ${readme} links ${sponsor.url}`);
    writeFileSync(join(copy, readme), text.replaceAll(sponsor.url, 'https://example.com'));
    const drifted = check(copy);
    assert.equal(drifted.status, 1, describeSpawn(drifted));
    assert.match(drifted.stderr, new RegExp(`^${readme}: .*drifted`, 'm'));
    writeFileSync(join(copy, readme), text);
  }
});
