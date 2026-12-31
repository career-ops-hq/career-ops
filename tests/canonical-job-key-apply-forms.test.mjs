// tests/canonical-job-key-apply-forms.test.mjs — the apply form of a Breezy,
// Rippling or Pinpoint posting is the same posting as the posting page (#10692).
// Checked on the CLI key and the web mirror, like canonical-job-key.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonicalJobKey, postingKey, postingUrlRelation } from '../url-key.mjs';
import { ROOT } from './helpers.mjs';

const WEB_MIRROR = join(ROOT, 'web', 'src', 'lib', 'core', 'url-key.mjs');
let webKey = null;
let webRelation = null;
if (existsSync(join(ROOT, 'web', 'src'))) {
  ({ canonicalJobKey: webKey, postingUrlRelation: webRelation } = await import(pathToFileURL(WEB_MIRROR).href));
}

const UUID = '11111111-1111-4222-8333-444455556666';

const PAIRS = [
  ['breezy', 'https://acme.breezy.hr/p/abc123def456-engineer', 'https://acme.breezy.hr/p/abc123def456-engineer/apply'],
  ['rippling', `https://ats.rippling.com/acme/jobs/${UUID}`, `https://ats.rippling.com/acme/jobs/${UUID}/apply`],
  ['pinpoint', `https://acme.pinpointhq.com/en/postings/${UUID}`, `https://acme.pinpointhq.com/en/postings/${UUID}/applications/new`],
  ['pinpoint without a locale', `https://acme.pinpointhq.com/postings/${UUID}`, `https://acme.pinpointhq.com/postings/${UUID}/applications/new`],
];

test('the apply form of a Breezy, Rippling or Pinpoint posting is the same posting', () => {
  for (const [label, posting, form] of PAIRS) {
    const key = postingKey(posting);
    assert.equal(postingKey(form), key, label);
    assert.equal(postingUrlRelation(posting, form), 'same', label);
    if (webKey) {
      assert.equal(webKey(posting), key, `web ${label}`);
      assert.equal(webKey(form), key, `web ${label}`);
      assert.equal(webRelation(posting, form), 'same', `web ${label}`);
    }
  }
});

test('two postings at one Breezy, Rippling or Pinpoint board stay two keys', () => {
  const OTHER = '22222222-2222-4222-8333-444455556666';
  const DIFFERENT = [
    ['breezy', 'https://acme.breezy.hr/p/abc123def456-engineer/apply', 'https://acme.breezy.hr/p/def456abc123-analyst/apply'],
    ['rippling', `https://ats.rippling.com/acme/jobs/${UUID}/apply`, `https://ats.rippling.com/acme/jobs/${OTHER}/apply`],
    ['pinpoint', `https://acme.pinpointhq.com/en/postings/${UUID}/applications/new`, `https://acme.pinpointhq.com/en/postings/${OTHER}/applications/new`],
  ];
  for (const [label, a, b] of DIFFERENT) {
    assert.notEqual(canonicalJobKey(a), canonicalJobKey(b), label);
    assert.equal(postingUrlRelation(a, b), 'distinct', label);
    if (webKey) assert.notEqual(webKey(a), webKey(b), `web ${label}`);
  }
});

test('a page that is not a posting path on these hosts is left alone', () => {
  assert.equal(postingUrlRelation('https://www.breezy.hr/pricing', 'https://www.breezy.hr/pricing/apply'), 'distinct');
  assert.equal(postingKey('https://ats.rippling.com/acme/jobs'), 'https://ats.rippling.com/acme/jobs');
  assert.equal(postingKey('https://www.pinpointhq.com/features'), 'https://www.pinpointhq.com/features');
});
