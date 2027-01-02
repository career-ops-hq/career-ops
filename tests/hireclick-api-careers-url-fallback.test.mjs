// tests/hireclick-api-careers-url-fallback.test.mjs — a malformed or foreign
// `api` must not hide a valid `careers_url` (and a valid `api` still wins).
import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../providers/hireclick.mjs';

const BOARD = 'https://acme.hireclick.com/jobboard/jobboard.aspx';
const OTHER = 'https://other.hireclick.com';
const ACME = { url: 'https://acme.hireclick.com/jobboard/jobboard.aspx' };

test('detect falls back to a valid hireclick careers_url when api is not a tenant board', () => {
  assert.deepEqual(provider.detect({ api: 'https://example.com/jobs', careers_url: BOARD }), ACME);
  assert.deepEqual(provider.detect({ api: 'not a url', careers_url: BOARD }), ACME);
  assert.deepEqual(provider.detect({ api: 'http://acme.hireclick.com/', careers_url: BOARD }), ACME);
  assert.deepEqual(provider.detect({ api: 'https://hireclick.com/', careers_url: BOARD }), ACME);
});

test('a valid api still wins, and api-only entries still detect', () => {
  assert.deepEqual(provider.detect({ api: OTHER, careers_url: BOARD }), { url: 'https://other.hireclick.com/jobboard/jobboard.aspx' });
  assert.deepEqual(provider.detect({ api: BOARD }), ACME);
});

test('an entry with no valid hireclick candidate is not detected', () => {
  assert.equal(provider.detect({ api: 'https://example.com/', careers_url: 'https://example.com/' }), null);
  assert.equal(provider.detect({}), null);
});

test('fetch reads the careers_url tenant when api is not a hireclick tenant', async () => {
  const GUID = '9B27CA21-4D06-4051-9221-6E805C00E333';
  const urls = [];
  const ctx = {
    sleep: async () => {},
    fetchText: async (url) => {
      urls.push(url);
      return `<html><input type="hidden" id="hdnOrgGuid" value="${GUID}" /></html>`;
    },
    fetchJson: async (url) => {
      urls.push(url);
      return JSON.stringify({ Settings: {}, JobList: [{ JobTitle: 'Line Cook', JobURL: 'https://acme.hireclick.com/jb/line-cook/view/1', JobCity: 'Springfield' }] });
    },
  };
  const jobs = await provider.fetch({ name: 'Acme', api: 'https://example.com/jobs', careers_url: BOARD }, ctx);
  assert.equal(urls[0], 'https://acme.hireclick.com/jobboard/jobboard.aspx');
  assert.ok(urls[1].startsWith('https://acme.hireclick.com/api/Controllers/JobBoard/GetSettingsAndJobs?orgGUID='));
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Line Cook');
});
