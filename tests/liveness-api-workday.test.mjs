import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkLivenessViaApi, classifyWorkday403, resolveAtsApi } from '../liveness-api.mjs';
import { workdayCxsUrl } from '../browser-extract.mjs';

const posting = 'https://acme.wd3.myworkdayjobs.com/en-US/External/job/Berlin/QA-Engineer_R0419758-1';

// Response bodies in the shapes Workday's per-job CXS endpoint returns.
const LIVE = { jobPostingInfo: { title: 'QA Engineer', jobReqId: 'R0419758', canApply: true, posted: true } };
const WITHDRAWN = { errorCode: 'S22', errorCaseId: 'X', httpStatus: 403, message: 'permission denied', messageParams: {} };
// A 404 comes with either body depending on the tenant; the status alone decides.
const MISSING_S21 = { errorCode: 'S21', errorCaseId: 'X', httpStatus: 404, message: 'not found: Job_Posting_Anchor_ID=QA-Engineer_R0419758-1', messageParams: {} };
const MISSING_HTTP_404 = { errorCode: 'HTTP_404', errorCaseId: 'X', httpStatus: 404, message: '', messageParams: {} };
const OTHER_CODE_403 = { errorCode: 'HTTP_403', errorCaseId: 'X', httpStatus: 403, message: '', messageParams: {} };

async function withFetch(mock, run) {
  const previous = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await run(); } finally { globalThis.fetch = previous; }
}

const json = (body, status) => async () => new Response(JSON.stringify(body), { status });

test('classifyWorkday403 reads only the S22 403 body as withdrawn', () => {
  assert.equal(classifyWorkday403(WITHDRAWN)?.result, 'expired');
  assert.equal(classifyWorkday403(WITHDRAWN)?.code, 'workday_api_withdrawn');
  assert.equal(classifyWorkday403(OTHER_CODE_403), null);
  assert.equal(classifyWorkday403({ ...WITHDRAWN, httpStatus: 401 }), null);
  assert.equal(classifyWorkday403({}), null);
  assert.equal(classifyWorkday403(null), null);
});

test('Workday 403 S22 is a withdrawn posting; any other 403 falls back to the browser', async () => {
  const withdrawn = await withFetch(json(WITHDRAWN, 403), () => checkLivenessViaApi(posting));
  assert.equal(withdrawn?.result, 'expired');
  assert.equal(withdrawn?.code, 'workday_api_withdrawn');
  const otherCode403 = await withFetch(json(OTHER_CODE_403, 403), () => checkLivenessViaApi(posting));
  assert.equal(otherCode403, null);
  const wafPage = await withFetch(async () => new Response('<html>Access denied</html>', { status: 403 }),
    () => checkLivenessViaApi(posting));
  assert.equal(wafPage, null);
});

test('Workday 200 stays live without reading the body, 404 stays expired, other errors stay inconclusive', async () => {
  const live = await withFetch(json(LIVE, 200), () => checkLivenessViaApi(posting));
  assert.equal(live?.result, 'active');
  assert.equal(live?.code, 'workday_api_ok');
  for (const body of [MISSING_S21, MISSING_HTTP_404]) {
    const missing = await withFetch(json(body, 404), () => checkLivenessViaApi(posting));
    assert.equal(missing?.result, 'expired');
    assert.equal(missing?.code, 'workday_api_gone');
  }
  const maintenance = await withFetch(json({ errorCode: 'HTTP_422', httpStatus: 422 }, 422),
    () => checkLivenessViaApi(posting));
  assert.equal(maintenance, null);
});

test('a 403 is read as a body only for providers that opt in', async () => {
  const greenhouse = await withFetch(json(WITHDRAWN, 403),
    () => checkLivenessViaApi('https://boards.greenhouse.io/acme/jobs/4567890'));
  assert.equal(greenhouse, null);
});

test('myworkdaysite.com postings resolve to the per-job CXS endpoint with or without a locale prefix', async () => {
  const expectedApi = 'https://wd5.myworkdaysite.com/wday/cxs/guidewire/external/job/India---Bangalore/Staff-Product-Security-Engineer_JR_15441';
  const scannerUrl = 'https://wd5.myworkdaysite.com/recruiting/guidewire/external/job/India---Bangalore/Staff-Product-Security-Engineer_JR_15441';
  const browserUrl = 'https://wd5.myworkdaysite.com/en-US/recruiting/Guidewire/external/job/India---Bangalore/Staff-Product-Security-Engineer_JR_15441/';

  for (const url of [scannerUrl, browserUrl]) {
    const resolved = resolveAtsApi(url);
    assert.equal(resolved?.ats, 'workday');
    assert.equal(resolved?.apiUrl, expectedApi);
    assert.equal(workdayCxsUrl(url), expectedApi);
  }

  let requestedUrl = null;
  const live = await withFetch(async (url) => {
    requestedUrl = url;
    return new Response(JSON.stringify(LIVE), { status: 200 });
  }, () => checkLivenessViaApi(browserUrl));
  assert.equal(requestedUrl, expectedApi);
  assert.equal(live?.result, 'active');
  assert.equal(live?.code, 'workday_api_ok');

  const withdrawn = await withFetch(json(WITHDRAWN, 403), () => checkLivenessViaApi(scannerUrl));
  assert.equal(withdrawn?.result, 'expired');
  assert.equal(withdrawn?.code, 'workday_api_withdrawn');

  const missing = await withFetch(json(MISSING_S21, 404), () => checkLivenessViaApi(scannerUrl));
  assert.equal(missing?.result, 'expired');
  assert.equal(missing?.code, 'workday_api_gone');

  assert.equal(resolveAtsApi('https://www.myworkdaysite.com/recruiting/guidewire/external/job/Remote/Role_R1'), null);
  assert.equal(resolveAtsApi('https://wd5.myworkdaysite.com/guidewire/external/job/Remote/Role_R1'), null);
  assert.equal(resolveAtsApi('https://wd5.myworkdaysite.com/recruiting/guidewire/external/job/Remote/Role..R1'), null);
  assert.equal(resolveAtsApi('http://wd5.myworkdaysite.com/recruiting/guidewire/external/job/Remote/Role_R1'), null);
});

test('Workday 429 and 5xx are uncertain, not a browser-fallback trigger', async () => {
  for (const status of [429, 503]) {
    const v = await withFetch(async () => new Response('busy', { status }), () => checkLivenessViaApi(posting));
    assert.equal(v?.result, 'uncertain');
    assert.equal(v?.code, 'workday_api_unavailable');
  }
});
