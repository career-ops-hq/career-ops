// tests/discover-ats-crlf.test.mjs: adding boards to a CRLF portals.yml keeps it CRLF.
//
// insertIntoTrackedCompanies() (discover-ats.mjs, also used by employers-pick.mjs)
// splices snippets that end in "\n". On a portals.yml saved with CRLF, the new
// entries came out as LF lines in the middle of a CRLF file. The YAML still
// parsed, but the file had mixed endings. fix-slugs had the same bug (#8278).
//
// Run:  node --test tests/discover-ats-crlf.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { insertIntoTrackedCompanies, renderPortalEntry, splicedCorrectly } from '../discover-ats.mjs';
import { loadYaml } from '../lib/yaml-document.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = readFileSync(join(ROOT, 'templates', 'portals.example.yml'), 'utf8').replace(/\r\n/g, '\n');
const bareLf = (text) => (text.match(/(?<!\r)\n/g) || []).length;
const snippets = [
  renderPortalEntry({ name: 'Acme Robotics', careers_url: 'https://jobs.ashbyhq.com/acme' }),
  renderPortalEntry({ name: 'Globex', careers_url: 'https://boards.greenhouse.io/globex' }),
];
const tracked = (text) => loadYaml(text).tracked_companies.length;

test('a CRLF portals.yml gets CRLF entries, the same splice as its LF twin', () => {
  const lf = insertIntoTrackedCompanies(TEMPLATE, snippets);
  const crlf = insertIntoTrackedCompanies(TEMPLATE.replace(/\n/g, '\r\n'), snippets);
  assert.equal(bareLf(crlf), 0, 'no LF line inside a CRLF file');
  assert.equal(crlf, lf.replace(/\n/g, '\r\n'));
  assert.equal(splicedCorrectly(crlf, tracked(TEMPLATE) + 2), true);
});

test('an LF portals.yml stays LF', () => {
  const lf = insertIntoTrackedCompanies(TEMPLATE, snippets);
  assert.equal(lf.includes('\r'), false);
});

test('employers-pick --write keeps a CRLF portals.yml CRLF', (t) => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'co-crlf-pick-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true, maxRetries: 10 }));
  const file = join(dataRoot, 'portals.yml');
  writeFileSync(file, TEMPLATE.replace(/\n/g, '\r\n'));
  const r = spawnSync(process.execPath, [join(ROOT, 'employers-pick.mjs'), '--name', 'telefonica', '--write'], {
    cwd: dataRoot, encoding: 'utf8', timeout: 60_000, windowsHide: true,
    env: {
      ...process.env, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: file,
      CAREER_OPS_BLACKLIST: join(dataRoot, 'no-blacklist.md'), // not the developer's own, which may exclude the company
    },
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const after = readFileSync(file, 'utf8');
  assert.equal(bareLf(after), 0, 'no LF line inside a CRLF file');
  assert.ok(tracked(after) > tracked(TEMPLATE), 'boards were added');
});
