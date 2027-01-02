// tests/builtin-workplace-type.test.mjs — builtin's job card names the
// workplace mode (Remote / Hybrid / In-Office / Remote or Hybrid) beside the
// house icon, but parseCards() only used it to build the location string and
// never set workplaceType, so workplace_filter saw every Built In posting as
// unknown. Run: node --test tests/builtin-workplace-type.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCards, parseListPage } from '../providers/builtin.mjs';
import { buildWorkplaceFilter } from '../scan.mjs';

const item = (name, url) => '{"@type":"ListItem","position":1,"name":' + JSON.stringify(name) + ',"url":' + JSON.stringify(url) + ',"description":"d"}';
const card = ({ id, title, mode, location }) => `
  <div><a href="/company/acme" class="z-1"><span>Acme</span></a></div>
  <h2><a href="/job/role/${id}" data-id="job-card-title" data-builtin-track-job-id="${id}" class="text-break">${title}</a></h2>
  <div><i class="fa-regular fa-clock fs-xs text-gray-03"></i>Yesterday</span></div>
  <div><div><i class="fa-regular fa-house-building fs-xs text-pretty-blue"></i></div> <span class="font-barlow text-gray-04">${mode}</span></div>
  <div><div><i class="fa-regular fa-location-dot fs-xs text-pretty-blue"></i></div> <div><span class="font-barlow">${location}</span></div></div>
`;
const page = (cards) => `<html><body>${cards.join('\n')}<script>{"itemListElement":[${cards
  .map((c) => {
    const id = /data-builtin-track-job-id="(\d+)"/.exec(c)[1];
    return item(`Role ${id}`, `https://builtin.com/job/role/${id}`);
  })
  .join(',')}]}</script></body></html>`;

const rows = [
  ['Remote', 'remote'],
  ['Hybrid', 'hybrid'],
  ['In-Office', 'onsite'],
  ['Remote or Hybrid', undefined],
  ['', undefined],
];

const html = page(
  rows.map(([mode], i) =>
    card({ id: String(201 + i), title: `Role ${201 + i}`, mode, location: 'Seattle, WA, USA' }),
  ),
);

test('parseCards records the card workplace mode as workplaceType', () => {
  const cards = parseCards(html);
  rows.forEach(([mode, expected], i) => {
    const entry = cards.get(String(201 + i));
    assert.equal(entry?.workplaceType, expected, JSON.stringify(mode));
  });
});

test('parseListPage carries workplaceType onto the Job and workplace_filter uses it', () => {
  const jobs = parseListPage(html);
  assert.deepEqual(jobs.map((j) => j.workplaceType), rows.map(([, expected]) => expected));
  assert.ok(jobs.every((j) => j.url.startsWith('https://builtin.com/job/role/')));
  const keep = buildWorkplaceFilter({ allow: ['remote', 'hybrid'], include_unknown: false });
  assert.deepEqual(jobs.filter((j) => keep(j.workplaceType)).map((j) => j.title), ['Role 201', 'Role 202']);
});
