import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  MAX_REGISTER_CSV_BYTES,
  REGISTER_CONTENT_API,
  fetchRegisterCsv,
  pickRegisterCsvUrl,
  refreshCache,
} from '../sponsor-check.mjs';
import { providerFetchContext } from '../providers/_ip-guard.mjs';

const ASSET = 'https://assets.publishing.service.gov.uk/media';

function validCsv(rowCount = 1050) {
  const rows = Array.from({ length: rowCount }, (_, i) => `Acme ${i} Ltd,London,,Worker (A rating),Skilled Worker`);
  return ['Organisation Name,Town/City,County,Type & Rating,Route', ...rows].join('\n');
}

function makeTrackedStream(chunks) {
  let pulls = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      if (pulls >= chunks.length) {
        controller.close();
        return;
      }
      const chunk = chunks[pulls++];
      controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
    },
    cancel() {
      cancelled = true;
    },
  }, { highWaterMark: 0 });
  return { body, stats: () => ({ pulls, cancelled }) };
}

test('MAX_REGISTER_CSV_BYTES is a positive finite bound', () => {
  assert.equal(typeof MAX_REGISTER_CSV_BYTES, 'number');
  assert.ok(Number.isFinite(MAX_REGISTER_CSV_BYTES) && MAX_REGISTER_CSV_BYTES > 10 * 1024 * 1024);
});

test('pickRegisterCsvUrl normalizes trailing dots and rejects userinfo URLs', () => {
  const picked = pickRegisterCsvUrl({
    details: {
      attachments: [
        { url: 'https://assets.publishing.service.gov.uk./media/reg.csv', content_type: 'text/csv', filename: 'reg.csv' },
      ],
    },
  });
  assert.equal(picked.url, 'https://assets.publishing.service.gov.uk/media/reg.csv');

  assert.throws(
    () =>
      pickRegisterCsvUrl({
        details: {
          attachments: [
            { url: 'https://user:pass@www.gov.uk/media/reg.csv', content_type: 'text/csv' },
          ],
        },
      }),
    /unexpected host/,
  );
});

test('fetchRegisterCsv runs inside providerFetchContext and cancels redirect response bodies', async () => {
  const redirectStream = makeTrackedStream(['moved permanently']);
  const requested = [];
  const contexts = [];

  const fetchImpl = async (url, init) => {
    requested.push(url);
    assert.equal(init.redirect, 'manual');
    contexts.push(providerFetchContext.getStore());
    if (url === `${ASSET}/old/reg.csv`) {
      return new Response(redirectStream.body, {
        status: 302,
        headers: { location: `${ASSET}/new/reg.csv` },
      });
    }
    return new Response('ok,csv', { status: 200 });
  };

  const { res, url } = await fetchRegisterCsv(`${ASSET}/old/reg.csv`, { fetchImpl });
  assert.equal(url, `${ASSET}/new/reg.csv`);
  assert.equal(await res.text(), 'ok,csv');
  assert.deepEqual(requested, [`${ASSET}/old/reg.csv`, `${ASSET}/new/reg.csv`]);
  assert.equal(redirectStream.stats().cancelled, true, 'redirect body must be cancelled before next hop');
  assert.deepEqual(
    contexts.map((c) => c?.targetHost),
    ['assets.publishing.service.gov.uk', 'assets.publishing.service.gov.uk'],
  );
});

test('refreshCache refuses Content API redirects off GOV.UK without fetching target', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sponsor-ssrf-api-'));
  try {
    const requested = [];
    const redirStream = makeTrackedStream(['redirecting']);
    const fetchImpl = async (url, init) => {
      requested.push({ url, redirect: init.redirect });
      return new Response(redirStream.body, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      });
    };

    await assert.rejects(
      refreshCache({ cacheDir: dir, csvPath: join(dir, 'r.csv'), metaPath: join(dir, 'r.json'), fetchImpl }),
      /unexpected host/,
    );
    assert.deepEqual(requested, [{ url: REGISTER_CONTENT_API, redirect: 'manual' }]);
    assert.equal(redirStream.stats().cancelled, true, 'rejected API redirect body must be cancelled');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refreshCache cancels non-2xx error bodies instead of leaving streams open', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sponsor-cancel-err-'));
  try {
    const errStream = makeTrackedStream(['upstream error']);
    const fetchImpl = async () => new Response(errStream.body, { status: 503 });

    await assert.rejects(
      refreshCache({ cacheDir: dir, csvPath: join(dir, 'r.csv'), metaPath: join(dir, 'r.json'), fetchImpl }),
      /HTTP 503/,
    );
    assert.equal(errStream.stats().cancelled, true);

    const csvErrStream = makeTrackedStream(['csv missing']);
    const fetchCsvErr = async (url) => {
      if (url === REGISTER_CONTENT_API) {
        return Response.json({
          public_updated_at: '2026-10-27T09:00:00Z',
          details: { attachments: [{ url: `${ASSET}/r.csv`, content_type: 'text/csv', filename: 'r.csv' }] },
        });
      }
      return new Response(csvErrStream.body, { status: 404 });
    };

    await assert.rejects(
      refreshCache({ cacheDir: dir, csvPath: join(dir, 'r.csv'), metaPath: join(dir, 'r.json'), fetchImpl: fetchCsvErr }),
      /HTTP 404/,
    );
    assert.equal(csvErrStream.stats().cancelled, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refreshCache refuses oversized Content-Length before pulling chunks and stops oversized streams early', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sponsor-cap-'));
  try {
    const declaredStream = makeTrackedStream(['AAAA', 'BBBB']);
    const fetchDeclared = async () =>
      new Response(declaredStream.body, {
        status: 200,
        headers: { 'content-length': '9999999' },
      });

    await assert.rejects(
      refreshCache({ cacheDir: dir, csvPath: join(dir, 'r.csv'), metaPath: join(dir, 'r.json'), maxApiBytes: 1024, fetchImpl: fetchDeclared }),
      (err) => err?.code === 'response_too_large',
    );
    assert.equal(declaredStream.stats().pulls, 0, 'must abort on declared Content-Length before reading stream');
    assert.equal(declaredStream.stats().cancelled, true);

    const infiniteCsvChunks = Array.from({ length: 20 }, () => 'X'.repeat(512));
    const streamed = makeTrackedStream(infiniteCsvChunks);
    const fetchStreamed = async (url) => {
      if (url === REGISTER_CONTENT_API) {
        return Response.json({
          public_updated_at: '2026-10-27T09:00:00Z',
          details: { attachments: [{ url: `${ASSET}/r.csv`, content_type: 'text/csv', filename: 'r.csv' }] },
        });
      }
      return new Response(streamed.body, { status: 200 });
    };

    await assert.rejects(
      refreshCache({ cacheDir: dir, csvPath: join(dir, 'r.csv'), metaPath: join(dir, 'r.json'), maxCsvBytes: 1024, fetchImpl: fetchStreamed }),
      (err) => err?.code === 'response_too_large',
    );
    assert.ok(streamed.stats().pulls < 5, `expected early abort, pulled ${streamed.stats().pulls} chunks`);
    assert.equal(streamed.stats().cancelled, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refreshCache writes CSV and metadata atomically without leaving temp files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sponsor-atomic-'));
  try {
    const csv = validCsv();
    const fetchImpl = async (url) => {
      if (url === REGISTER_CONTENT_API) {
        return Response.json({
          public_updated_at: '2026-10-27T09:00:00Z',
          details: { attachments: [{ url: `${ASSET}/reg.csv`, content_type: 'text/csv', filename: 'reg.csv' }] },
        });
      }
      return new Response(csv, { status: 200 });
    };

    const { meta } = await refreshCache({
      cacheDir: dir,
      csvPath: join(dir, 'register.csv'),
      metaPath: join(dir, 'register.meta.json'),
      fetchImpl,
    });
    assert.equal(meta.rowCount, 1050);
    assert.deepEqual(readdirSync(dir).sort(), ['register.csv', 'register.meta.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
