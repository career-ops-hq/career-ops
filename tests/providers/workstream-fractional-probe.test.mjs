// A positive fractional ctx.maxPages (a health-probe bound such as 0.5)
// must read one page. Before the fix, workstream only recognised integer
// bounds, so 0.5 walked every page of the board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import workstream from '../../providers/workstream.mjs';

const HEX = 'abcd1234';
const BASE = `https://www.workstream.us/j/${HEX}/acme`;
const card = (n, title) => `<div class="position-card mb16px pointer" onclick="location.href='${BASE}/place-1/role-${n}-0000000${n % 10}?locale=en'"><div class="flex"><span><a class="no-underline b" href="${BASE}/place-1/role-${n}-0000000${n % 10}?locale=en">${title}</a></span></div><div class="position-address mute fz13px">1 Main St, Springfield, IL</div><div class="position-short-desc">teaser</div></div>`;
const page = (cards, total) => `<html><head><title>Acme Careers and Jobs</title></head><body><script>var totalPages = ${total};</script>${cards.join('')}<a href="${BASE}/locations?locale=en">Locations</a></body></html>`;
const ENTRY = { name: 'ExampleCo', careers_url: BASE };

test('workstream fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async (url) => {
      calls.push(url);
      return page([card(1, 'Role 1')], 50);
    },
  };
  const jobs = await workstream.fetch(ENTRY, ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0], `${BASE}/positions`);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role 1');
});
