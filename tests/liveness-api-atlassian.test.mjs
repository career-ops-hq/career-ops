// tests/liveness-api-atlassian.test.mjs — the Atlassian rung of the liveness
// ladder.
//
// An Atlassian details page answers 200 with the full posting and its Apply
// button even after the posting has left the jobs list, so the verdict comes
// from the jobs list page, not from the posting URL:
//
//   {id} in the list                                  -> active
//   every row has an id, none is {id}                 -> expired
//   page without a readable or non-empty list         -> uncertain (the browser would read Apply as active)
//   {id} not found, but a row has no readable id      -> uncertain (that row could be this posting)
//   list page answers 403/404/410/429/5xx             -> uncertain (says nothing about this posting)
//   list page request fails (network, redirect)       -> uncertain
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveAtsApi, checkLivenessViaApi, classifyAtlassianBoard, isAtsPosting } from '../liveness-api.mjs';

const BOARD = 'https://www.atlassian.com/company/careers/all-jobs';
const POSTING = 'https://www.atlassian.com/company/careers/details/25583';

// A list page shaped like the live one: the listing array sits in the
// careersGallery component of window._uniformPreloadedComposition.
const page = (ids) => {
  const value = ids.map((id) => ({ sys: { id: `sys-${id}` }, fields: { id, title: `Role ${id}`, locations: ['Remote'] } }));
  const composition = {
    slots: { content: [{ type: 'blockContainer', slots: { component: [{ type: 'careersGallery', parameters: { data: { type: 'json', value } } }] } }] },
  };
  return `<html><script>\n    window._uniformPreloadedComposition=${JSON.stringify(composition)}\n</script></html>`;
};

async function withFetch(mock, run) {
  const previous = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await run(); } finally { globalThis.fetch = previous; }
}

test('a details URL resolves to the fixed jobs list page, with the id kept only as a part', () => {
  for (const url of [POSTING, `${POSTING}/`, `${POSTING}?src=linkedin`]) {
    const resolved = resolveAtsApi(url);
    assert.equal(resolved?.ats, 'atlassian', url);
    assert.equal(resolved.apiUrl, BOARD, url);
    assert.deepEqual(resolved.parts, { id: '25583' }, url);
  }
});

test('the list page, non-numeric ids, other paths, lookalike hosts and plain http do not resolve', () => {
  for (const url of [
    BOARD,
    'https://www.atlassian.com/company/careers/details/abc',
    'https://www.atlassian.com/company/careers/details/25583/extra',
    'https://www.atlassian.com/software/jira',
    'https://atlassian.com/company/careers/details/25583',
    'https://www.atlassian.com.evil.example/company/careers/details/25583',
    'http://www.atlassian.com/company/careers/details/25583',
  ]) {
    assert.equal(isAtsPosting(url), false, url);
  }
});

test('a posting in the list answers active; the request reads the list page as HTML and refuses redirects', async () => {
  const calls = [];
  const verdict = await withFetch(async (url, opts) => {
    calls.push([String(url), opts.redirect, opts.headers.accept]);
    return new Response(page(['11', '25583']), { status: 200 });
  }, () => checkLivenessViaApi(POSTING));
  assert.equal(verdict.result, 'active');
  assert.equal(verdict.code, 'atlassian_board_listed');
  assert.deepEqual(calls, [[BOARD, 'error', 'text/html']]);
});

test('a posting missing from a non-empty list answers expired', async () => {
  const verdict = await withFetch(async () => new Response(page(['11', '12']), { status: 200 }),
    () => checkLivenessViaApi(POSTING));
  assert.equal(verdict.result, 'expired');
  assert.equal(verdict.code, 'atlassian_board_unlisted');
});

test('a numeric id in the list matches the string id from the URL', () => {
  assert.equal(classifyAtlassianBoard(page([25583]), '25583').result, 'active');
});

test('a page without a readable list, or with an empty one, answers uncertain, never active or expired', async () => {
  for (const body of ['<html><body>Maintenance</body></html>', page([]), page([null, ''])]) {
    const verdict = await withFetch(async () => new Response(body, { status: 200 }), () => checkLivenessViaApi(POSTING));
    assert.equal(verdict?.result, 'uncertain', body.slice(0, 60));
    assert.equal(verdict.code, 'atlassian_board_unreadable');
  }
});

test('a row without a readable id makes a missing posting uncertain, but a listed one stays active', () => {
  const partial = page(['11', null]);
  const missing = classifyAtlassianBoard(partial, '25583');
  assert.equal(missing.result, 'uncertain');
  assert.equal(missing.code, 'atlassian_board_partial');
  assert.equal(classifyAtlassianBoard(page(['25583', null]), '25583').result, 'active');
});

test('an error status on the list page answers uncertain, never null or expired', async () => {
  for (const status of [403, 404, 410, 429, 500, 503]) {
    const verdict = await withFetch(async () => new Response('', { status }), () => checkLivenessViaApi(POSTING));
    assert.equal(verdict?.result, 'uncertain', String(status));
    assert.match(verdict.code, /^atlassian_api_unavailable$/, String(status));
  }
});

test('a failed request for the list page answers uncertain, never null', async () => {
  for (const error of [new TypeError('fetch failed'), new TypeError('unexpected redirect'), new DOMException('aborted', 'AbortError')]) {
    const verdict = await withFetch(async () => { throw error; }, () => checkLivenessViaApi(POSTING));
    assert.equal(verdict?.result, 'uncertain', error.message);
    assert.equal(verdict.code, 'atlassian_api_unreachable', error.message);
  }
});

test('other providers still answer null on a failed request', async () => {
  const other = 'https://job-boards.greenhouse.io/example/jobs/1234567';
  assert.ok(resolveAtsApi(other), 'premise: the URL resolves to an API rung');
  const verdict = await withFetch(async () => { throw new TypeError('fetch failed'); },
    () => checkLivenessViaApi(other));
  assert.equal(verdict, null);
});
