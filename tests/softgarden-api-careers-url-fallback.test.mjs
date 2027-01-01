// tests/softgarden-api-careers-url-fallback.test.mjs — a malformed or foreign
// `api` must not hide a valid `careers_url` (and a valid `api` still wins).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import softgarden, { resolveWidgetUrl } from '../providers/softgarden.mjs';

const WIDGET = 'https://renk-group.softgarden.io/de/widgets/jobs';

test('resolveWidgetUrl falls back to careers_url when api is not a softgarden host', () => {
  assert.equal(resolveWidgetUrl({ api: 'https://careers.example.com/jobs', careers_url: WIDGET }), WIDGET);
});

test('a malformed or non-http(s) api falls back to a valid careers_url', () => {
  for (const api of ['not a url', 'ftp://acme.softgarden.io/de/widgets/jobs', 'https://softgarden.io.evil.com/de']) {
    assert.equal(resolveWidgetUrl({ api, careers_url: WIDGET }), WIDGET, `api=${api}`);
  }
});

test('a valid api still wins over careers_url', () => {
  assert.equal(
    resolveWidgetUrl({ api: 'https://acme.softgarden.io/en/widgets/jobs', careers_url: WIDGET }),
    'https://acme.softgarden.io/en/widgets/jobs',
  );
});

test('detect reports a valid careers_url when api is unusable', () => {
  assert.deepEqual(
    softgarden.detect({ api: 'https://careers.example.com/jobs', careers_url: WIDGET }),
    { url: WIDGET },
  );
  assert.equal(softgarden.detect({ api: 'https://careers.example.com/jobs', careers_url: 'https://careers.example.com/jobs' }), null);
});

test('fetch reads the careers_url widget when api is foreign', async () => {
  let requested = null;
  const html = '<div class="matchElement" id="job_id_1"><div class="matchValue title"><a href="../../job/1/role">Role</a></div></div>';
  const ctx = { fetchText: async (url) => { requested = url; return html; } };
  const jobs = await softgarden.fetch({ name: 'RENK', api: 'https://careers.example.com/jobs', careers_url: WIDGET }, ctx);
  assert.equal(requested, WIDGET);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role');
});

test('no valid candidate still returns null', () => {
  assert.equal(resolveWidgetUrl({ api: 'https://careers.example.com/jobs', careers_url: 'https://careers.example.com/jobs' }), null);
});
