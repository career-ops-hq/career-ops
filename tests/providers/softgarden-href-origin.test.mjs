// tests/providers/softgarden-href-origin.test.mjs — parseWidget() resolves the
// widget anchor's href with new URL(href, widgetUrl). For an absolute href that
// keeps the href's host, and the code only checked the scheme — so a widget
// page carrying an off-host anchor became Job.url on an attacker host (the
// dedup key in scan history/tracker/reports). It also kept plain http: posting
// links, unlike the rest of the board URL handling which upgrades to https.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWidget } from '../../providers/softgarden.mjs';

const WIDGET_URL = 'https://acme.softgarden.io/en/widgets/jobs';
const card = (href) => `<div class="matchElement" id="job_id_7"><div class="matchValue title"><a href="${href}">Engineer</a></div></div>`;

test('an absolute off-host widget anchor is not accepted as a posting URL', () => {
  const rows = parseWidget(card('https://attacker.example/job/x'), WIDGET_URL);
  assert.equal(rows.length, 0, `off-host href became a posting URL: ${JSON.stringify(rows)}`);
});

test('a same-origin http: anchor is upgraded to https', () => {
  const rows = parseWidget(card('http://acme.softgarden.io/job/x'), WIDGET_URL);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, 'https://acme.softgarden.io/job/x');
});

test('a relative ../../job/ href still resolves against the widget path', () => {
  const rows = parseWidget(card('../../job/7/x'), WIDGET_URL);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, 'https://acme.softgarden.io/job/7/x');
});
