// tests/providers/tenstreet.test.mjs — provider-contract tests for providers/tenstreet.mjs.
// The fixture reproduces the markup of a Driver Pulse company page (checked live 2026-12-09)
// with fictional names.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — tenstreet');

const check = (cond, msg) => (cond ? pass(msg) : fail(msg));
const card = (id, title, company = 99) => `<div style="background: #fff;margin: 5px 0 0 0;" onclick="window.location='https://pulse.tenstreet.com/share_app_show_active_jobs.php?active_job_id=${id}&amp;company_id=${company}&amp;portal_user_id=0'">
 <table style="width:100%;"><tr><td><table><tr><td style="border-bottom:1px dashed #8C8C8C;"><div style="font-size:18px;">${title}</div></td></tr>
 <tr><td colspan="2">Pay teaser text that is not a description</td></tr></table></td></tr></table></div>`;
const page = (cards, name = 'Acme Freight, Inc.') => `<html><body><span id="carrier_detail_company_name">${name}</span><td>Open Jobs</td>${cards.join('')}</body></html>`;

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/tenstreet.mjs')).href);
  const p = mod.default;
  const { parseTenstreetPage } = mod;

  check(p.id === 'tenstreet', 'tenstreet.id is "tenstreet"');

  check(p.detect({ careers_url: 'https://pulse.tenstreet.com/share_app_index.php?company_id=99' })?.url === 'https://pulse.tenstreet.com/share_app_index.php?company_id=99', 'detect() claims a Driver Pulse company URL');
  check(p.detect({ api: 'https://pulse.tenstreet.com/x.php?a=1&company_id=7', careers_url: 'https://example.com' })?.url === 'https://pulse.tenstreet.com/share_app_index.php?company_id=7', 'detect() honours api: and finds company_id among other params');
  for (const [label, e] of [
    ['no company_id', { careers_url: 'https://pulse.tenstreet.com/share_app_index.php' }],
    ['non-numeric company_id', { careers_url: 'https://pulse.tenstreet.com/x.php?company_id=abc' }],
    ['other host', { careers_url: 'https://example.com/x.php?company_id=99' }],
    ['suffix-spoofed host', { careers_url: 'https://pulse.tenstreet.com.evil.example/x.php?company_id=99' }],
    ['path-spoofed host', { careers_url: 'https://evil.example/pulse.tenstreet.com/x.php?company_id=99' }],
    ['non-https', { careers_url: 'http://pulse.tenstreet.com/x.php?company_id=99' }],
    ['malformed url', { careers_url: '::' }],
    ['null url', { careers_url: null }],
    ['number url', { careers_url: 7 }],
    ['missing entry', undefined],
  ]) check(p.detect(e) === null, `detect() returns null for ${label}`);

  // normalization + redirect:'error'
  const calls = [];
  const html = page([card(10, 'OTR Driver &amp; Trainer'), card(11, 'Local Driver'), card(10, 'Duplicate'), card(12, '  '), card(13, 'Other Company', 5)]);
  const jobs = await p.fetch({ name: 'ExampleCo', careers_url: 'https://pulse.tenstreet.com/share_app_index.php?company_id=99' }, {
    sleep: async () => {},
    fetchText: async (url, opts) => { calls.push({ url, opts }); return html; },
  });
  check(jobs.length === 2, `fetch keeps one row per posting of this company (got ${jobs.length})`);
  check(jobs[0].title === 'OTR Driver & Trainer' && jobs[0].url === 'https://pulse.tenstreet.com/share_app_show_active_jobs.php?active_job_id=10&company_id=99&portal_user_id=0' && jobs[0].company === 'ExampleCo' && jobs[0].location === '', 'row is normalized, the title entity decoded, the id taken from the link');
  check(calls.length === 1 && calls[0].opts?.redirect === 'error' && calls[0].url === 'https://pulse.tenstreet.com/share_app_index.php?company_id=99', 'one request, redirect: "error"');
  check(parseTenstreetPage(html, '99').company === 'Acme Freight, Inc.', 'the carrier name is read from the page');
  check(jobs.every((j) => j.description === undefined), 'the pay teaser is not returned as a description');

  // guard: no request for a bad entry
  {
    let n = 0;
    let err = null;
    try { await p.fetch({ name: 'X', careers_url: 'https://evil.example/x.php?company_id=99' }, { fetchText: async () => { n++; return ''; } }); } catch (e) { err = e; }
    check(err && n === 0, 'a foreign host throws before any request');
  }

  // empty vs broken
  const ctxOf = (body) => ({ sleep: async () => {}, fetchText: async () => body });
  const entry = { name: 'X', careers_url: 'https://pulse.tenstreet.com/share_app_index.php?company_id=99' };
  check((await p.fetch(entry, ctxOf(page([])))).length === 0, 'a known carrier with no job blocks is an empty board');
  {
    let err = null;
    try { await p.fetch(entry, ctxOf(page(['<a href="/share_app_show_active_jobs.php?active_job_id=10&company_id=99">OTR Driver</a>']))); } catch (e) { err = e; }
    check(err && /^tenstreet: .*posting links but no card could be read/.test(err.message), 'posting links in a changed markup (anchors, no onclick cards) throw instead of reading as empty');
  }
  for (const [label, body] of [['the plain error body', 'Error: Not an active company or malformed URL.'], ['an empty body', ''], ['a page without the carrier name', '<html>' + card(1, 'T') + '</html>']]) {
    let err = null;
    try { await p.fetch(entry, ctxOf(body)); } catch (e) { err = e; }
    check(err && /^tenstreet: company 99 has no Driver Pulse page/.test(err.message), `${label} throws a descriptive error`);
  }

  // a transport error is not swallowed while probing
  const boom = new Error('HTTP 503');
  boom.status = 503;
  let seenErr = null;
  try { await p.fetch(entry, { sleep: async () => {}, maxPages: 1, fetchText: async () => { throw boom; } }); } catch (e) { seenErr = e; }
  check(seenErr === boom, 'a ctx.fetchText rejection propagates unwrapped while ctx.maxPages is set');
} catch (e) {
  fail(`tenstreet provider tests crashed: ${e.message}`);
}
