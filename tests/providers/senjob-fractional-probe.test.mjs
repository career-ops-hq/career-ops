import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/senjob.mjs';

test('senjob: a fractional ctx.maxPages reads one page', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async () => {
      calls.push(1);
      const page = calls.length;
      const id = page * 100 + 1;
      return `<table><tr><td><a href="https://senjob.com/jobseekers/role-${page}_e_${id}.html">Role ${page}</a><span style="display:none;">2026-12-01</span></td></tr></table>`;
    },
  };
  const jobs = await provider.fetch({ provider: 'senjob', name: 'Senjob' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
});
