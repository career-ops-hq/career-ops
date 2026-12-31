// tests/release-pin.test.mjs: what a release ships is the tagged release.
//
// 1. The Claude Code marketplace entry once pointed at "./", so a marketplace
//    install got whatever main held, labelled with the last release's version.
//    It now names the career-ops-vX.Y.Z tag, and release-please bumps that tag
//    with every other version string.
// 2. publish-npm published on any workflow_dispatch, from any ref. A dispatch
//    from anything but a career-ops-vX.Y.Z tag now fails before the publish.
//
// Run:  node --test tests/release-pin.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { getBash, ROOT } from './helpers.mjs';

const read = (rel) => readFileSync(join(ROOT, rel), 'utf-8');
const version = JSON.parse(read('.release-please-manifest.json'))['.'];

test('the marketplace installs the career-ops release tag of this version', () => {
  const marketplace = JSON.parse(read('.claude-plugin/marketplace.json'));
  assert.equal(marketplace.plugins.length, 1);
  assert.deepEqual(marketplace.plugins[0].source, {
    source: 'github',
    repo: 'career-ops-hq/career-ops',
    ref: `career-ops-v${version}`,
  });
});

test('release-please bumps the marketplace ref with the version', () => {
  const config = JSON.parse(read('release-please-config.json'));
  const extra = config.packages['.']['extra-files'];
  assert.ok(
    extra.some((f) => f.type === 'json' && f.path === '.claude-plugin/marketplace.json' && f.jsonpath === '$.plugins[0].source.ref'),
    'release-please-config.json must bump $.plugins[0].source.ref in .claude-plugin/marketplace.json',
  );
  // release-please's json updater replaces only the version inside the string
  // (VERSION_REGEX in src/updaters/generic-json.ts), so the tag prefix survives.
  const VERSION_REGEX = /(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(-(?<preRelease>[\w.]+))?(\+(?<build>[-\w.]+))?/;
  assert.equal(`career-ops-v${version}`.replace(VERSION_REGEX, '9.8.7'), 'career-ops-v9.8.7');
});

const publish = load(read('.github/workflows/release.yml')).jobs['publish-npm'];
const guardIndex = publish.steps.findIndex((s) => s.name === 'Refuse a dispatch that is not from a career-ops release tag');
const publishIndex = publish.steps.findIndex((s) => /\bnpm publish\b/.test(s.run ?? ''));

test('publish-npm checks a dispatch ref before any other step', () => {
  assert.equal(guardIndex, 0, 'the dispatch ref check must be the first publish-npm step');
  assert.ok(publishIndex > guardIndex, 'npm publish must come after the dispatch ref check');
  assert.equal(publish.steps[guardIndex].if, "${{ github.event_name == 'workflow_dispatch' }}");
  assert.equal(publish.steps[guardIndex].env.REF, '${{ github.ref }}');
  // The version check runs for a dispatch too, against the dispatched tag.
  const versionCheck = publish.steps.find((s) => s.name === 'Check the release tag matches the scaffolder version');
  assert.equal(versionCheck.if, undefined, 'the tag/version check must run on every event');
  assert.equal(versionCheck.env.TAG, "${{ github.event_name == 'release' && github.event.release.tag_name || github.ref_name }}");
});

const guard = (ref) => spawnSync(getBash(), ['-c', publish.steps[guardIndex].run], { env: { ...process.env, REF: ref }, encoding: 'utf-8' });

for (const ref of ['refs/heads/main', 'refs/heads/career-ops-v1.41.0', 'refs/tags/web-v0.19.0', 'refs/tags/career-ops-v1.41', 'refs/tags/career-ops-v1.41.0-rc.1', 'refs/tags/x-career-ops-v1.41.0', '']) {
  test(`a dispatch from ${JSON.stringify(ref)} fails`, () => {
    const result = guard(ref);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /::error::dispatched from/);
  });
}

test('a dispatch from a career-ops-vX.Y.Z tag passes the ref check', () => {
  const result = guard(`refs/tags/career-ops-v${version}`);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
