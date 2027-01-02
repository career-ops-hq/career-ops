// tests/providers/radancy-href-origin.test.mjs — a Radancy result card's href
// is resolved with new URL(href, origin), which keeps an absolute href's host.
// resolvePostingUrl() only checked the scheme, so a board response carrying an
// absolute off-host href (https://attacker.example/job/...) became job.url, and
// radancy.enrichDate() then fetched that URL on the next hop of the scan
// (enrichDate fetches job.url for JSON-LD datePosted; every Radancy row is
// undated). Keep posting URLs on the board's own origin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseResults } from '../../providers/radancy.mjs';

const ORIGIN = 'https://jobs.example.com';

const card = (id, href) =>
  '<li class="search-results-list__item job-list-01-list__item">' +
  '<div class="search-results-list__content">' +
  `<h5 class="search-results-list__job-title"><a class="search-results-list__job-link job-card-brand-hover--x" href="${href}" data-job-id="${id}" id="job-${id}">Engineer</a></h5>` +
  '<ul class="search-results-list__job-info-list"><li class="search-results-list__job-info job-list-01-list__job-info--location"><i class="icon"></i> <span>Berlin, Germany</span> </li></ul>' +
  '</li>';

test('an absolute off-host href is not accepted as a posting URL', () => {
  const html = '<html>' + card('1', 'https://attacker.example/job/steal/1') + '</html>';
  const rows = parseResults(html, ORIGIN);
  assert.equal(rows.length, 0, `off-host href became a posting URL: ${JSON.stringify(rows)}`);
});

test('a same-origin absolute href is still accepted', () => {
  const html = '<html>' + card('2', `${ORIGIN}/job/berlin/engineer/1/2`) + '</html>';
  const rows = parseResults(html, ORIGIN);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, `${ORIGIN}/job/berlin/engineer/1/2`);
});

test('a relative href still resolves against the board origin', () => {
  const html = '<html>' + card('3', '/job/berlin/engineer/1/3') + '</html>';
  const rows = parseResults(html, ORIGIN);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, `${ORIGIN}/job/berlin/engineer/1/3`);
});
