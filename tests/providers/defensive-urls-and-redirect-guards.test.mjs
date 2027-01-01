import test from 'node:test';
import assert from 'node:assert/strict';

import hecklerkoch, { resolveListUrl as hkResolveListUrl } from '../../providers/hecklerkoch.mjs';
import rheinmetall, { resolveListUrl as rhmResolveListUrl } from '../../providers/rheinmetall.mjs';
import dover, { resolveBoard as doverResolveBoard } from '../../providers/dover.mjs';
import pracecz, { extractResults as praceczExtractResults, normalizeItem as praceczNormalizeItem } from '../../providers/pracecz.mjs';

const BOARD_UUID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

test('hecklerkoch handles null/bad detect inputs, normalizes URLs, and sets redirect:error', async () => {
  for (const bad of [null, undefined, 'string', {}, { api: 'https://user:pass@www.heckler-koch.com/de/Karriere/Stellenangebote' }, { api: 'https://www.heckler-koch.com:8443/de/Karriere/Stellenangebote' }]) {
    assert.equal(hecklerkoch.detect(bad), null);
    assert.equal(hkResolveListUrl(bad), null);
  }

  assert.deepEqual(
    hecklerkoch.detect({ api: 'http://heckler-koch.com./de/Karriere/Stellenangebote' }),
    { url: 'https://www.heckler-koch.com/de/Karriere/Stellenangebote' },
  );

  const seenOpts = [];
  const jobs = await hecklerkoch.fetch(
    { name: 'Heckler & Koch', api: 'https://www.heckler-koch.com/de/Karriere/Stellenangebote' },
    {
      fetchText: async (_url, opts) => {
        seenOpts.push(opts);
        return '<a href="https://karriere.heckler-koch.com/jobposting/abc123"><h3>Engineer</h3></a>';
      },
    },
  );
  assert.equal(jobs.length, 1);
  assert.equal(seenOpts[0]?.redirect, 'error');
});

test('rheinmetall handles null/bad detect inputs, sets redirect:error, and honors ctx.maxPages probe bound', async () => {
  for (const bad of [null, undefined, 42, {}, { api: 'https://u@www.rheinmetall.com/en/career/vacancies' }, { careers_url: 'https://www.rheinmetall.com:9000/en/career/vacancies' }]) {
    assert.equal(rheinmetall.detect(bad), null);
    assert.equal(rhmResolveListUrl(bad), null);
  }

  assert.deepEqual(
    rheinmetall.detect({ careers_url: 'http://rheinmetall.com./de/career' }),
    { url: 'https://www.rheinmetall.com/en/career/vacancies' },
  );

  const calls = [];
  const makeCard = (id) =>
    `<div class="flex gap-0.5 group"><a href="/en/job/dev/${id}"><div class="text-sm font-bold md:text-xl mb-2">Dev ${id}</div></a></div>`;

  const jobs = await rheinmetall.fetch(
    { name: 'Rheinmetall', api: 'https://www.rheinmetall.com/en/career/vacancies', max_pages: 5 },
    {
      maxPages: 1,
      sleep: async () => {},
      fetchText: async (url, opts) => {
        calls.push({ url, opts });
        return `<html>${makeCard(calls.length)}</html>`;
      },
    },
  );
  assert.equal(calls.length, 1, 'probe ctx.maxPages=1 must bound page walk');
  assert.equal(calls[0].opts?.redirect, 'error');
  assert.equal(jobs.length, 1);
});

test('dover survives surrogate or traversal company names returned by slug lookup and validates host strictly', async () => {
  assert.equal(doverResolveBoard({ careers_url: `https://app.dover.com./Acme/careers/${BOARD_UUID}` })?.board, BOARD_UUID);
  assert.equal(doverResolveBoard({ careers_url: `https://user@app.dover.com/Acme/careers/${BOARD_UUID}` }), null);
  assert.equal(doverResolveBoard({ careers_url: `https://app.dover.com:8443/Acme/careers/${BOARD_UUID}` }), null);
  assert.equal(doverResolveBoard({ careers_url: `https://app.dover.com/%2e%2e/careers/${BOARD_UUID}` }), null);
  assert.equal(doverResolveBoard({ careers_url: `https://app.dover.com/%252e%252e/careers/${BOARD_UUID}` })?.company, '%2e%2e');

  for (const hostileName of ['\uD800Broken', '..', '.']) {
    const jobs = await dover.fetch(
      { name: 'Acme', careers_url: 'https://app.dover.com/jobs/acme-slug' },
      {
        sleep: async () => {},
        fetchJson: async (url) => {
          if (url.includes('/careers-page-slug/')) {
            return { id: BOARD_UUID, slug: 'acme-slug', name: hostileName };
          }
          return {
            results: [{ id: 'job-1', title: 'Platform Engineer', locations: [], workplace_type: 'REMOTE', is_published: true, is_sample: false }],
            next: null,
          };
        },
      },
    );
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].url, 'https://app.dover.com/apply/acme-slug/job-1');
  }
});

test('pracecz tolerates non-JSON hydration scripts and rejects userinfo/port or bad JSON array chunks', () => {
  const validPayload = JSON.stringify([1, `14:["$","$L4",null,${JSON.stringify({
    totalItems: 1,
    currentPageItems: [{
      metadata: { advertId: 'adv-1', publishedAt: '2026-10-20T12:00:00Z' },
      advert: { title: 'Backend Engineer' },
      company: { publicName: 'Acme' },
    }],
  })}]`]);
  const html = `<html><script>self.__next_f.push([1,undefined])</script><script>self.__next_f.push(${validPayload})</script></html>`;

  const extracted = praceczExtractResults(html);
  assert.equal(extracted.totalItems, 1);
  assert.equal(extracted.items.length, 1);

  assert.throws(
    () => praceczExtractResults(`<html><script>self.__next_f.push(${JSON.stringify([1, '{"totalItems":1,"currentPageItems":[invalid]}'])})</script></html>`),
    /pracecz:/,
  );

  const baseItem = {
    metadata: { advertId: 'adv-2', publishedAt: '2026-10-20T12:00:00Z' },
    advert: { title: 'SRE' },
    company: { publicName: 'Acme' },
    extended: { careerPage: { url: 'https://acme.jobs.cz./pd/42?ref=x' } },
  };
  assert.equal(praceczNormalizeItem(baseItem)?.url, 'https://acme.jobs.cz/pd/42');

  for (const badCareer of ['https://u:p@acme.jobs.cz/pd/42', 'https://acme.jobs.cz:8443/pd/42', 'https://jobs.cz/pd/42']) {
    const out = praceczNormalizeItem({ ...baseItem, extended: { careerPage: { url: badCareer } } });
    assert.equal(out?.url, 'https://www.prace.cz/nabidka/adv-2/');
  }

  assert.equal(typeof pracecz.id, 'string');
});
