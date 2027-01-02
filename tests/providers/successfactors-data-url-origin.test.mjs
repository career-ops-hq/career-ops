// tests/providers/successfactors-data-url-origin.test.mjs — parseTiles() checks
// the origin for protocol-relative "//host" data-url values and for relative
// paths, but an absolute https?:// data-url was taken verbatim. A tenant
// response with an off-host absolute data-url therefore became Job.url on an
// attacker host (the dedup key written to scan history, tracker and reports).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTiles } from '../../providers/successfactors.mjs';

const JOB_BASE = 'https://jobs.example.com';

const tile = (id, dataUrl) => `
  <li class="job-tile job-id-${id}" data-url="${dataUrl}">
    <a class="jobTitle-link x" href="/job/x/${id}/">Site Manager</a>
  </li>`;

test('an absolute off-host data-url is not accepted as a posting URL', () => {
  const html = tile('1', 'https://attacker.example/job/evil/1/');
  const out = parseTiles(html, JOB_BASE);
  assert.equal(out.length, 0, `off-host data-url became a posting URL: ${JSON.stringify(out)}`);
});

test('a same-origin absolute data-url is still accepted', () => {
  const html = tile('2', `${JOB_BASE}/job/Site-Manager/2/`);
  const out = parseTiles(html, JOB_BASE);
  assert.equal(out.length, 1);
  assert.equal(out[0].url, `${JOB_BASE}/job/Site-Manager/2/`);
});

test('a relative data-url still resolves against jobBase', () => {
  const out = parseTiles(tile('3', '/job/Site-Manager/3/'), JOB_BASE);
  assert.equal(out.length, 1);
  assert.equal(out[0].url, `${JOB_BASE}/job/Site-Manager/3/`);
});
