// tests/scan-rediscover-url.test.mjs: `scan.mjs --rediscover-404` searches the
// web for a posting whose URL died, and takes a result only from the company's
// own careers host. scan-verify-api.test.mjs covers when it runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractCareersUrlDomain, pickRediscoveredUrl } from '../scan.mjs';

const DOMAIN = 'job-boards.greenhouse.io';
const POSTING = `https://${DOMAIN}/acme/456`;

test('the careers host comes from a URL that parses', () => {
  for (const [url, host] of [[`https://${DOMAIN}/anthropic`, DOMAIN], [null, null], ['', null], ['not-a-url', null]]) {
    assert.equal(extractCareersUrlDomain(url), host, String(url));
  }
});

for (const [name, hrefs, expected] of [
  ['the first result on the host', ['https://duckduckgo.com/l/?uddg=ad', 'https://other-board.lever.co/acme/123', POSTING, `https://${DOMAIN}/acme/789`], POSTING],
  // DuckDuckGo wraps every result in its own redirect. Unread, each result
  // looks like duckduckgo.com and nothing is ever found.
  ['a result behind a DuckDuckGo redirect', [`//duckduckgo.com/l/?uddg=${encodeURIComponent(POSTING)}`], POSTING],
  ['a redirect on a DuckDuckGo subdomain', [`https://html.duckduckgo.com/l/?uddg=${encodeURIComponent(POSTING)}`], POSTING],
  ['no redirect from a look-alike host', [`https://evil-duckduckgo.com/l/?uddg=${encodeURIComponent(POSTING)}`], null],
  ['no look-alike of the careers host', [`https://${DOMAIN}.attacker.com/x`, `https://evil-${DOMAIN}/x`], null],
  ['nothing from another host', ['https://elsewhere.com/x'], null],
  ['nothing from no results', [], null],
  ['a match after a result that does not parse', ['http://', POSTING], POSTING],
]) {
  test(`rediscovery takes ${name}`, () => assert.equal(pickRediscoveredUrl(hrefs, DOMAIN), expected));
}

test('without a careers host nothing is taken', () => {
  assert.equal(pickRediscoveredUrl([POSTING], null), null);
});
