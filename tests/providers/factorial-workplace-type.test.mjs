// tests/providers/factorial-workplace-type.test.mjs — workplaceType from the card workplace label.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseFactorialBoard } from '../../providers/factorial.mjs';

const ORIGIN = 'https://acme.factorial.com';
const card = ({ url, title, remote = 'false', workplace = 'Onsite' }) => `
<li class='job-offer-item w-full' data-is-remote='${remote}' data-job-postings-url='${url}' data-location-key='city:barcelona'>
<div class='mb-4'><div class='md:flex'>
<span class='md:w-3/6'><div class="text-sm sm:text-base font-bold text-gray-500 text-left factorial__headingFontFamily">${title}</div></span>
<div class='flex-grow md:w-1/6'><div class="text-sm font-normal text-gray-350 text-left">${workplace}</div></div>
</div></div></li>`;
const group = (heading, cards) => `<div data-target='job-filters.officeGroup'><h3>${heading}</h3><ul>${cards.join('')}</ul></div>`;

test('factorial board cards map the workplace label to workplaceType', () => {
  const html = group('Barcelona', [
    card({ url: `${ORIGIN}/job_posting/ops-1`, title: 'Ops Lead', workplace: 'Onsite' }),
    card({ url: `${ORIGIN}/job_posting/data-2`, title: 'Data Analyst', workplace: 'Híbrido' }),
    card({ url: `${ORIGIN}/job_posting/support-3`, title: 'Support Engineer', remote: 'true', workplace: 'Híbrido' }),
    card({ url: `${ORIGIN}/job_posting/unknown-4`, title: 'Mystery Role', workplace: 'Something New' }),
  ]);
  const jobs = parseFactorialBoard(html, ORIGIN, 'Acme');
  assert.deepEqual(jobs.map((j) => [j.title, j.workplaceType]), [
    ['Ops Lead', 'onsite'],
    ['Data Analyst', 'hybrid'],
    ['Support Engineer', 'remote'],
    ['Mystery Role', undefined],
  ]);
  assert.equal('workplaceType' in jobs[3], false);
});

test('data-is-remote true wins when the label is missing or unrecognised', () => {
  const html = group('Remote', [card({ url: `${ORIGIN}/job_posting/r-5`, title: 'Remote Role', remote: 'true', workplace: '' })]);
  assert.equal(parseFactorialBoard(html, ORIGIN, 'Acme')[0].workplaceType, 'remote');
});
