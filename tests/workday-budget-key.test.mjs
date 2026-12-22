import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workdayBudgetKey, workdayTenantKey } from '../providers/workday.mjs';

test('two tenants on one myworkdaysite.com host get separate retry budgets', () => {
  const a = 'https://wd5.myworkdaysite.com/wday/cxs/acme/Ext/jobs';
  const b = 'https://wd5.myworkdaysite.com/wday/cxs/other/Ext/jobs';
  assert.notEqual(workdayBudgetKey(a), workdayBudgetKey(b));
  assert.equal(workdayTenantKey(a), workdayTenantKey(b));
});

test('a myworkdayjobs.com tenant keeps the host as its budget key', () => {
  const u = 'https://acme.wd1.myworkdayjobs.com/wday/cxs/acme/Ext/jobs';
  assert.equal(workdayBudgetKey(u), 'acme.wd1.myworkdayjobs.com');
});
