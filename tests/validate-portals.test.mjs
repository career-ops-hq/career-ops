// tests/validate-portals.test.mjs — what validate-portals accepts, rejects and
// warns about in a portals.yml.
//
// The rules run in process on the exported validatePortalsConfig(). The CLI
// around them is covered in cli-flag-validation.test.mjs (the shipped example
// exits 0) and validate-portals-job-boards.test.mjs (an error exits 1 and is
// printed). Only the provider-plugin ids need a process here: the CLI loads
// them itself, from plugins/.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validatePortalsConfig } from '../validate-portals.mjs';
import { NODE, ROOT, rmSync } from './helpers.mjs';

const ACME = { name: 'Acme', careers_url: 'https://jobs.lever.co/acme' };
const config = (overrides = {}) => ({ title_filter: { positive: ['AI'] }, tracked_companies: [ACME], ...overrides });

const CASES = [
  {
    name: 'a minimal portals file is clean',
    config: config({ title_filter: { positive: ['AI'], negative: ['Intern'] } }),
  },
  {
    name: 'an unknown explicit provider is an error',
    config: config({ tracked_companies: [{ ...ACME, provider: 'missing-provider' }] }),
    errors: ['tracked_companies[0].provider: unknown provider "missing-provider"'],
  },
  {
    name: 'an empty title or location keyword is an error',
    config: config({ title_filter: { positive: ['AI', '   '] }, location_filter: { allow: ['Remote', '   '] } }),
    errors: ['title_filter.positive[1]: keyword must not be empty', 'location_filter.allow[1]: keyword must not be empty'],
  },
  {
    // An empty keyword would match every description.
    name: 'an empty content_filter keyword is an error',
    config: config({ content_filter: { positive: ['rust', '   '] } }),
    errors: ['content_filter.positive[1]: keyword must not be empty'],
  },
  {
    name: 'an empty visa_filter keyword and a non-boolean require_mention are errors',
    config: config({ visa_filter: { require_mention: 'yes', positive: ['h-1b', '   '] } }),
    errors: ['visa_filter.require_mention: must be a boolean when set', 'visa_filter.positive[1]: keyword must not be empty'],
  },
  {
    name: 'enabled companies whose names differ only in case and spacing are a duplicate warning',
    config: config({ tracked_companies: [ACME, { name: ' acme ', careers_url: 'https://jobs.lever.co/acme2' }] }),
    warnings: ['tracked_companies[1].name: duplicate enabled company name also seen at tracked_companies[0].name'],
  },
  {
    // Dead config: a keyword that is not in title_filter.positive never fires (#1636).
    name: 'a by_title_keyword key that matches no title_filter.positive keyword is a warning',
    config: config({ title_filter: { positive: ['AI Engineer'] }, content_filter: { by_title_keyword: { 'AI Enginer': { positive: ['gpt'] } } } }),
    warnings: [/^content_filter\.by_title_keyword.*AI Enginer/],
  },
];

for (const { name, config: portals, errors = [], warnings = [] } of CASES) {
  test(name, async () => {
    const result = await validatePortalsConfig(portals, { providerIds: new Set(['lever']) });
    for (const [kind, expected] of Object.entries({ errors, warnings })) {
      const got = result[kind].map((issue) => `${issue.path}: ${issue.message}`);
      assert.equal(got.length, expected.length, `${kind}: ${JSON.stringify(got)}`);
      expected.forEach((want, i) => (want instanceof RegExp ? assert.match(got[i], want) : assert.equal(got[i], want)));
    }
  });
}

test('the CLI accepts the id of a bundled provider plugin', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'co-validate-portals-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'portals.yml');
  writeFileSync(file, 'title_filter:\n  positive: ["AI"]\ntracked_companies:\n  - name: "Apify Source"\n    provider: "apify"\n');
  const r = spawnSync(NODE, [join(ROOT, 'validate-portals.mjs'), '--file', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /^0 errors/m);
});
