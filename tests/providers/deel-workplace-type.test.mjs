import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDeelBoard } from '../../providers/deel.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

// One RSC push per 400 chars, the way the jobs.deel.com page ships the flight stream.
function pageWith(stream) {
  const chunks = [];
  for (let i = 0; i < stream.length; i += 400) chunks.push(stream.slice(i, i + 400));
  const pushes = chunks.map((c) => `<script>self.__next_f.push([1,${JSON.stringify(c)}])</script>`).join('');
  return `<!DOCTYPE html><html><head><title>Acme Careers</title></head><body>${pushes}</body></html>`;
}

function posting(id, workArrangementEnum, place = 'New York') {
  return {
    id,
    title: 'Solutions Engineer',
    createdAt: '2026-09-01T10:00:00.000Z',
    job: {
      workArrangementEnum,
      jobLocations: [{ location: { name: place, country: { name: 'United States' } } }],
    },
    jobPostingPublications: [{ currentState: { stateSlug: 'published_basic', createdAt: '2026-09-03T10:00:00.000Z' } }],
  };
}

function board(postings) {
  return pageWith(`2:{"orgSlug":"acme","jobPostings":${JSON.stringify(postings)}}\n`);
}

test('Deel workArrangementEnum reaches workplaceType independently of the location text', () => {
  const jobs = parseDeelBoard(board([
    posting('11111111-1111-4111-8111-111111111111', 'REMOTE', 'Ohio'),
    posting('22222222-2222-4222-8222-222222222222', 'HYBRID'),
    posting('33333333-3333-4333-8333-333333333333', undefined),
  ]), { slug: 'acme', company: 'Acme' });

  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'hybrid', undefined]);
  assert.deepEqual(jobs.map((j) => j.location), [
    'Ohio, United States; Remote',
    'New York, United States',
    'New York, United States',
  ]);

  const remoteOnly = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  assert.deepEqual(jobs.map((j) => remoteOnly(j.workplaceType)), [true, false, false]);

  const remoteLoose = buildWorkplaceFilter({ allow: ['remote'] });
  assert.deepEqual(jobs.map((j) => remoteLoose(j.workplaceType)), [true, false, true]);
});

test('Deel postings without a known work arrangement leave workplaceType unset', () => {
  const jobs = parseDeelBoard(board([
    posting('44444444-4444-4444-8444-444444444444', ''),
    posting('55555555-5555-4555-8555-555555555555', null),
    posting('66666666-6666-4666-8666-666666666666', 'FLEXIBLE'),
    posting('77777777-7777-4777-8777-777777777777', 1),
  ]), { slug: 'acme', company: 'Acme' });

  assert.equal(jobs.length, 4);
  for (const job of jobs) assert.equal(Object.hasOwn(job, 'workplaceType'), false);
});
