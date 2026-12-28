// tests/plugins-bundled.test.mjs — the plugins career-ops ships: all of them load,
// none can start a program or a browser, their text stays off commercial topics, and
// an update replaces them without touching the user's own plugin files.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

import { SYSTEM_PATHS } from '../lib/update-manifest.mjs';
import { listTree } from '../lib/walk-tree.mjs';
import { auditPlugin } from '../plugin-audit.mjs';
import { discoverPlugins, loadSkill } from '../plugins/_engine.mjs';
import { parseScore } from '../plugins/notion/index.mjs';
import { USER_PATHS } from '../update-system.mjs';
import { ROOT } from './helpers.mjs';

const PLUGINS = join(ROOT, 'plugins');
const bundled = discoverPlugins([PLUGINS]);
// Nested checkouts and links are read too, so that neither can hide a file.
const sources = listTree(PLUGINS, { match: /\.mjs$/, allowNestedCheckouts: true, links: 'follow' });
/** Files whose text matches, as paths from the repo root. */
const matching = (files, pattern) => files.filter((file) => pattern.test(readFileSync(file, 'utf8'))).map((file) => relative(ROOT, file));

test('every bundled plugin is found and exports the hooks its manifest names', async () => {
  assert.deepEqual(bundled.map(({ id }) => id).sort(), ['apify', 'gmail', 'h1b-sponsor', 'notion']);
  for (const { id, dir, entry, hooks } of bundled) {
    const plugin = (await import(pathToFileURL(join(dir, entry)).href)).default;
    for (const hook of hooks) assert.ok(['function', 'object'].includes(typeof plugin[hook]), `${id}: ${hook}`);
  }
});

test('no bundled plugin can start a program or a browser', () => {
  const forbidden = /(?:\bfrom|\bimport|\b(?:import|require|getBuiltinModule)\s*\()\s*['"](?:node:)?(?:child_process|playwright(?:-core)?)['"]/;
  for (const line of [
    "import { spawn } from 'node:child_process';",
    "import{spawn}from'child_process'",
    'import "playwright";',
    "await import('node:child_process')",
    "require( 'child_process')",
    "process.getBuiltinModule('child_process')",
  ]) assert.match(line, forbidden);
  assert.ok(sources.length > bundled.length);
  assert.deepEqual(matching(sources, forbidden), []);
});

test('nothing the plugins ship talks about pricing or revenue', () => {
  const files = [
    join(PLUGINS, 'README.md'),
    join(ROOT, 'config', 'plugins.example.yml'),
    ...bundled.map(({ dir }) => join(dir, 'manifest.json')),
    ...sources,
  ];
  assert.deepEqual(files.filter((file) => !existsSync(file)), []);
  assert.deepEqual(matching(files, /\b(revenue|pricing|paywall|monetiz\w*|moat)\b/i), []);
});

test('the plugin template passes the audit a community plugin has to pass', () => {
  assert.deepEqual(auditPlugin(join(PLUGINS, '_template')).findings, []);
});

test('every bundled skill loads as bundled, with nothing flagged', () => {
  const withSkill = bundled.filter(({ skill }) => skill);
  assert.ok(withSkill.length > 0);
  for (const manifest of withSkill) {
    const { body, flags, source } = loadSkill(manifest, ROOT);
    assert.ok(body.trim(), manifest.id);
    assert.deepEqual({ flags, source }, { flags: [], source: 'bundled' }, manifest.id);
  }
});

// #1414: "4.2/5" reached Notion as 4.25.
test('the Notion export reads a tracker score with its /5 and its bold marks', () => {
  assert.deepEqual(['4.2/5', '5/5', '**4.2/5**'].map(parseScore), [4.2, 5, 4.2]);
});

test('an update replaces the plugin files and leaves the user\'s alone', () => {
  for (const path of ['plugins/', 'plugins.mjs', 'config/plugins.example.yml']) {
    assert.ok(SYSTEM_PATHS.includes(path), path);
    assert.ok(!USER_PATHS.includes(path), path);
  }
  for (const path of ['config/plugins.yml', 'plugins.local/']) {
    assert.ok(USER_PATHS.includes(path), path);
    assert.ok(!SYSTEM_PATHS.includes(path), path);
  }
});
