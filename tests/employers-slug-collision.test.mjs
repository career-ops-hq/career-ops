// tests/employers-slug-collision.test.mjs — the same board slug on more
// than one ATS under DIFFERENT employer names is one aggregate warning.
//
// The validator already refuses the same board twice (duplicate careers_url
// / boardIdentity). What it could not see: two unrelated companies sharing
// a generic slug ("capital", "atlas") on different ATSes. The same slug
// under the same name is a migration and stays silent. Emitted as a single
// aggregate warning (with examples) rather than one per slug: on the
// committed registry the differing-name collisions number in the hundreds
// only if counted naively, and per-slug warnings would bury every other
// finding in the step summary.
//
// Run: node --test tests/employers-slug-collision.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateRegistry } from '../seeds/employers-validate.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'employers-valid');

function copyFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'co-employers-slug-'));
  cpSync(FIXTURE, dir, { recursive: true });
  return dir;
}

function appendRow(root, rel, row) {
  const file = join(root, rel);
  let current = '';
  try { current = readFileSync(file, 'utf8'); } catch { current = ''; }
  writeFileSync(file, (current && !current.endsWith('\n') ? current + '\n' : current) + JSON.stringify(row) + '\n');
  // Every extra row names the fixture contribution, whose manifest pins its
  // row count. Bump the copy's count so the scenario isolates ONE finding
  // (the slug collision) instead of also tripping the manifest check.
  const manifestPath = join(root, 'employers', 'contributions', '2026-11-01-fixture.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.rows += 1;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
}

const greenhouseAcme = {
  ats: 'greenhouse', region: 'us', board: 'acme',
  careers_url: 'https://job-boards.greenhouse.io/acme',
  name: 'Acme', source: 'community', contribution: '2026-11-01-fixture', added: '2026-11-01',
};

const slugWarnings = (warnings) => warnings.filter((w) => /slug/i.test(w.message) && /ATS/.test(w.message));

test('the valid fixture produces no slug-collision warning', () => {
  const root = copyFixture();
  try {
    const { errors, warnings } = validateRegistry({ root });
    assert.deepEqual(errors, []);
    assert.deepEqual(slugWarnings(warnings), [], JSON.stringify(warnings, null, 2));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the same slug under the same name on a second ATS stays silent (a migration)', () => {
  const root = copyFixture();
  try {
    appendRow(root, 'employers/boards/ashby/a.ndjson', {
      ats: 'ashby', board: 'acme',
      careers_url: 'https://jobs.ashbyhq.com/acme',
      name: 'Acme', source: 'community', contribution: '2026-11-01-fixture', added: '2026-11-01',
    });
    const { errors, warnings } = validateRegistry({ root });
    assert.deepEqual(errors, [], JSON.stringify(errors, null, 2));
    assert.deepEqual(slugWarnings(warnings), [], JSON.stringify(warnings, null, 2));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the same slug under a different employer name warns once, aggregated, without becoming an error', () => {
  const root = copyFixture();
  try {
    appendRow(root, 'employers/boards/ashby/a.ndjson', {
      ats: 'ashby', board: 'acme',
      careers_url: 'https://jobs.ashbyhq.com/acme',
      name: 'Acme-widgets', source: 'community', contribution: '2026-11-01-fixture', added: '2026-11-01',
    });
    const { errors, warnings } = validateRegistry({ root });
    assert.deepEqual(errors, [], JSON.stringify(errors, null, 2));
    const hits = slugWarnings(warnings);
    assert.equal(hits.length, 1, JSON.stringify(warnings, null, 2));
    assert.match(hits[0].message, /acme/);
    assert.match(hits[0].message, /greenhouse/);
    assert.match(hits[0].message, /ashby/);
    assert.match(hits[0].message, /different employer names/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a retired row under a different name still counts (the collision is the signal)', () => {
  const root = copyFixture();
  try {
    appendRow(root, 'employers/boards/ashby/a.ndjson', {
      ats: 'ashby', board: 'acme',
      careers_url: 'https://jobs.ashbyhq.com/acme',
      name: 'Acme Widgets', source: 'community', contribution: '2026-11-01-fixture', added: '2026-11-01',
      retired: true, retired_reason: 'moved',
    });
    const { errors, warnings } = validateRegistry({ root });
    assert.deepEqual(errors, [], JSON.stringify(errors, null, 2));
    assert.equal(slugWarnings(warnings).length, 1, JSON.stringify(warnings, null, 2));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a non-string name on a colliding row is reported by its own check, not a crash', () => {
  const root = copyFixture();
  try {
    // The row's name is an object, which its own name check reports; the
    // collision grouping must skip it rather than stringify it.
    appendRow(root, 'employers/boards/ashby/a.ndjson', {
      ats: 'ashby', board: 'acme',
      careers_url: 'https://jobs.ashbyhq.com/acme',
      name: { toString: null }, source: 'community', contribution: '2026-11-01-fixture', added: '2026-11-01',
    });
    const { errors } = validateRegistry({ root });
    assert.ok(errors.some((e) => /name must be/.test(e.message)), JSON.stringify(errors, null, 2));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the same slug twice on the SAME ats is an identity error, not a slug warning', () => {
  const root = copyFixture();
  try {
    appendRow(root, 'employers/boards/greenhouse/a.ndjson', { ...greenhouseAcme });
    const { errors, warnings } = validateRegistry({ root });
    assert.ok(
      errors.some((e) => /duplicate careers_url|same board|differs only in letter case/i.test(e.message)),
      JSON.stringify(errors, null, 2),
    );
    assert.deepEqual(slugWarnings(warnings), [], 'same-ATS duplicates belong to the identity check');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
