// The pay columns tracker.mjs derives from each report on sync, and when they are rebuilt.
// Run: node --test tests/tracker-pay-sync.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { runTracker, payForReport, SALARY_COLUMNS } from '../tracker.mjs';
import { COMP_FIELDS, compFromReport, parseCompText } from '../lib/comp-fields.mjs';
import { SHIFT_FIELDS } from '../lib/shift-fields.mjs';

const ENV_KEYS = ['CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_PROFILE', 'CAREER_OPS_TRACKER', 'CAREER_OPS_TRACKER_DB'];
const saved = {};
let tmp;

before(() => {
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  tmp = mkdtempSync(join(tmpdir(), 'pay-sync-'));
});

after(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  rmSync(tmp, { recursive: true, force: true });
});

function workspace(name, { reports = {}, profile = 'compensation:\n  currency: USD\n', rows } = {}) {
  const root = join(tmp, name);
  for (const d of ['data', 'reports', 'config']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'config', 'profile.yml'), profile);
  for (const [file, text] of Object.entries(reports)) writeFileSync(join(root, 'reports', file), text);
  const lines = rows ?? Object.keys(reports).map((f, i) => `| ${i + 1} | 2026-07-01 | Acme${i} | Analyst | 4.0/5 | Evaluated | ✅ | [00${i + 1}](../reports/${f}) | |`);
  writeFileSync(join(root, 'data', 'applications.md'),
    `# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n${lines.join('\n')}\n`);
  return { root, mdPath: join(root, 'data', 'applications.md'), dbPath: join(root, 'data', 'applications.db') };
}

function summary(adv, extra = '') {
  return `# Eval\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: "Acme"\nrole: "Analyst"\nscore: 4.0\nadvertised_comp: ${adv}\n${extra}\`\`\`\n\n## D) Comp\n\nNothing posted beyond the summary.\n\n## E) Next\n`;
}

async function run(ws, command, args = []) {
  const out = []; const err = [];
  process.env.CAREER_OPS_ROOT = ws.root;
  const code = await runTracker(command, args, {
    mdPath: ws.mdPath, dbPath: ws.dbPath,
    stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) },
  });
  return { code, out: out.join(''), err: err.join('') };
}

async function rows(ws) {
  const r = await run(ws, 'query', ['--json']);
  assert.equal(r.code, 0, r.err);
  return { rows: JSON.parse(r.out), err: r.err };
}

test('an index stamped by the previous release is rebuilt on the next query', async () => {
  const ws = workspace('schema', { reports: { '001-acme.md': summary('"$150K-$200K"', 'comp_source: "jd_stated"\ncomp_min: 150000\ncomp_max: 200000\ncomp_currency: "USD"\ncomp_period: "year"\ncomp_type: "base"\n') } });
  assert.equal((await run(ws, 'sync')).code, 0);
  const db = new DatabaseSync(ws.dbPath);
  db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '3') ON CONFLICT(key) DO UPDATE SET value = '3'").run();
  db.exec('UPDATE applications SET pay_min = NULL, pay_max = NULL, salary_min = NULL');
  db.close();
  const { rows: r, err } = await rows(ws);
  assert.match(err, /index stale/);
  assert.equal(r[0].pay_min, 150000);
});

test('an index that stored an annual value for an unstated period is rebuilt', async () => {
  const ws = workspace('unstated', { reports: { '001-acme.md': summary('"$30-$35"', 'comp_source: "jd_stated"\ncomp_min: 30\ncomp_max: 35\ncomp_currency: "USD"\ncomp_period: "hour"\ncomp_type: "base"\n') } });
  assert.equal((await run(ws, 'sync')).code, 0);
  const db = new DatabaseSync(ws.dbPath);
  db.prepare("UPDATE meta SET value = '7' WHERE key = 'schema_version'").run();
  db.exec('UPDATE applications SET salary_min = 62400, salary_max = 72800');
  db.close();
  const { rows: r, err } = await rows(ws);
  assert.match(err, /index stale/);
  assert.equal(r[0].salary_min, null);
});

test('an index stamped before the shared Machine Summary reader rereads a four-backtick report', async () => {
  // Schema 4 indexes were synced by a reader that skipped four-backtick
  // fences, so this report's pay was stored null.
  const report = summary('"$150K-$200K"', 'comp_source: "jd_stated"\ncomp_min: 150000\ncomp_max: 200000\ncomp_currency: "USD"\ncomp_period: "year"\ncomp_type: "base"\n')
    .replace('```yaml\n', '````yaml\n').replace('```\n\n## D)', '````\n\n## D)');
  const ws = workspace('fourtick', { reports: { '001-acme.md': report } });
  assert.equal((await run(ws, 'sync')).code, 0);
  const db = new DatabaseSync(ws.dbPath);
  db.prepare("UPDATE meta SET value = '4' WHERE key = 'schema_version'").run();
  db.exec('UPDATE applications SET comp_min = NULL, comp_max = NULL, pay_min = NULL, pay_max = NULL, salary_min = NULL');
  db.close();
  const { rows: r, err } = await rows(ws);
  assert.match(err, /index stale/);
  assert.deepEqual([r[0].comp_min, r[0].pay_min], [150000, 150000]);
});

const payOf = (cells, ws) => Object.fromEntries([...COMP_FIELDS, ...SALARY_COLUMNS].map((k, i) => [k, cells[i]]));

test('report links with angle brackets or parentheses resolve to the report', () => {
  const body = summary('"$150K-$200K"', 'comp_source: "jd_stated"\ncomp_min: 150000\ncomp_max: 200000\ncomp_currency: "USD"\ncomp_period: "year"\ncomp_type: "base"\n');
  const ws = workspace('links', { reports: { '023-acme role-(eu)-2026-07-15.md': body, '001-acme-(berlin)-2026-07-15.md': body, '002-plain.md': body } });
  process.env.CAREER_OPS_ROOT = ws.root;
  for (const cell of [
    "[23](<../reports/023-acme role-(eu)-2026-07-15.md> 'EU role')",
    '[1](../reports/001-acme-(berlin)-2026-07-15.md)',
    '[2](../reports/002-plain.md)',
    '[2](reports/002-plain.md)',
  ]) {
    const p = payOf(payForReport(cell, { mdPath: ws.mdPath, profile: { currency: 'USD', fxRates: {} } }));
    assert.equal(p.comp_min, 150000, cell);
  }
  assert.equal(payOf(payForReport('[2](../reports/missing.md)', { mdPath: ws.mdPath })).comp_min, null);
});

test('a report link that leaves the workspace is not read', (t) => {
  const body = summary('"$150K-$200K"', 'comp_source: "jd_stated"\ncomp_min: 150000\ncomp_max: 200000\ncomp_currency: "USD"\ncomp_period: "year"\ncomp_type: "base"\n');
  const ws = workspace('escape', { reports: { '001-inside.md': body } });
  writeFileSync(join(tmp, 'outside.md'), body);
  // A file symlink needs SeCreateSymbolicLinkPrivilege on Windows, which a
  // non-elevated account without Developer Mode lacks. The lexical cases below
  // need no link, so an EPERM drops only the symlink assertion.
  let canSymlink = true;
  try {
    symlinkSync(join(tmp, 'outside.md'), join(ws.root, 'reports', '002-link.md'));
  } catch (err) {
    if (err?.code !== 'EPERM') throw err;
    canSymlink = false;
  }
  process.env.CAREER_OPS_ROOT = ws.root;
  const comp = (cell) => payOf(payForReport(cell, { mdPath: ws.mdPath, profile: { currency: 'USD', fxRates: {} } })).comp_min;
  assert.equal(comp('[1](../reports/001-inside.md)'), 150000);
  assert.equal(comp('[1](reports/001-inside.md)'), 150000);
  assert.equal(comp('[9](../../outside.md)'), null);
  if (canSymlink) assert.equal(comp('[2](../reports/002-link.md)'), null);
  else t.diagnostic('not checked here: a symlink out of the workspace (no symlink privilege, EPERM)');
});

test('a report with only advertised_comp is read by the report parser', () => {
  const ws = workspace('backfill', { reports: {
    '001-adv.md': summary('"$150K-$200K"'),
    '002-market.md': summary('null').replace('Nothing posted beyond the summary.', 'Glassdoor estimates $95K-$110K for the title.'),
    '003-block-d.md': summary('null').replace('Nothing posted beyond the summary.', 'The JD lists a posted range of $130K-$160K.'),
  } });
  process.env.CAREER_OPS_ROOT = ws.root;
  const pay = (f) => payOf(payForReport(`[1](../reports/${f})`, { mdPath: ws.mdPath, profile: { currency: 'USD', fxRates: {} } }));
  const adv = pay('001-adv.md');
  assert.deepEqual([adv.comp_min, adv.comp_max, adv.comp_source, adv.salary_min, adv.pay_source, adv.pay_raw], [150000, 200000, 'jd_stated', 150000, 'posted range in the JD', '$150K-$200K']);
  const market = pay('002-market.md');
  assert.deepEqual([market.comp_min, market.salary_min, market.pay_source], [null, null, 'none']);
  const blockD = pay('003-block-d.md');
  assert.deepEqual([blockD.comp_min, blockD.comp_max, blockD.pay_source], [130000, 160000, 'posted range in the JD']);
});

test('a Block D line keeps the period of the range it was read from', () => {
  const ws = workspace('period', { reports: {
    '001-month.md': summary('null').replace('Nothing posted beyond the summary.', 'JD salary: Annual bonus plus base $4,000-$5,000 per month'),
  } });
  process.env.CAREER_OPS_ROOT = ws.root;
  const p = payOf(payForReport('[1](../reports/001-month.md)', { mdPath: ws.mdPath, profile: { currency: 'USD', fxRates: {} } }));
  assert.deepEqual([p.pay_min, p.pay_max, p.period_original], [48000, 60000, 'month']);
});

test('a stored period stays when Block D states it for the same range', () => {
  const stored = 'comp_source: "jd_stated"\ncomp_min: 30\ncomp_max: 35\ncomp_currency: "USD"\ncomp_period: "hour"\ncomp_type: "base"\n';
  const blockD = (line) => summary('"$30-$35"', stored).replace('Nothing posted beyond the summary.', line);
  const ws = workspace('stored-period', { reports: {
    '001-stated.md': blockD('The JD lists a posted range of $30-$35 per hour.'),
    '002-silent.md': blockD('Nothing posted beyond the summary.'),
    '003-other.md': blockD('The JD lists a posted range of $50-$60 per hour.'),
  } });
  process.env.CAREER_OPS_ROOT = ws.root;
  const pay = (f) => payOf(payForReport(`[1](../reports/${f})`, { mdPath: ws.mdPath, profile: { currency: 'USD', fxRates: {} } }));
  const stated = pay('001-stated.md');
  assert.deepEqual([stated.comp_period, stated.salary_min, stated.period_original], ['hour', 62400, 'hour']);
  for (const f of ['002-silent.md', '003-other.md']) assert.deepEqual([pay(f).comp_period, pay(f).salary_min], [null, null], f);
});

test('sync honours the CAREER_OPS_PROFILE override', async () => {
  const body = summary('"$150K-$200K"', 'comp_source: "jd_stated"\ncomp_min: 150000\ncomp_max: 200000\ncomp_currency: "USD"\ncomp_period: "year"\ncomp_type: "base"\n');
  const ws = workspace('override', { reports: { '001-acme.md': body }, profile: 'compensation:\n  currency: USD\n' });
  const other = join(tmp, 'other-profile.yml');
  writeFileSync(other, 'compensation:\n  currency: CAD\n  fx_rates:\n    USD: 1.25\n');
  process.env.CAREER_OPS_PROFILE = other;
  try {
    assert.equal((await run(ws, 'sync')).code, 0);
    const { rows: r } = await rows(ws);
    assert.equal(r[0].salary_currency, 'CAD');
    assert.equal(r[0].salary_min, 187500);
  } finally {
    delete process.env.CAREER_OPS_PROFILE;
  }
  assert.equal((await run(workspace('override2', { reports: { '001-acme.md': body } }), 'sync')).code, 0);
});

const posted = (min, max) => summary(`"$${min / 1000}K-$${max / 1000}K"`, `comp_source: "jd_stated"\ncomp_min: ${min}\ncomp_max: ${max}\ncomp_currency: "USD"\ncomp_period: "year"\ncomp_type: "base"\n`);

test('derived pay is rebuilt when a linked report or the profile rates change', async () => {
  const ws = workspace('fresh', { reports: { '001-acme.md': posted(150000, 200000) }, profile: 'compensation:\n  currency: CAD\n  fx_rates:\n    USD: 1.25\n' });
  assert.equal((await run(ws, 'sync')).code, 0);

  let q = await rows(ws);
  assert.doesNotMatch(q.err, /index stale/, 'nothing changed: the fast path serves the index');
  assert.equal(q.rows[0].salary_min, 187500);

  writeFileSync(join(ws.root, 'reports', '001-acme.md'), posted(160000, 210000));
  q = await rows(ws);
  assert.match(q.err, /index stale/);
  assert.deepEqual([q.rows[0].comp_min, q.rows[0].comp_max], [160000, 210000]);

  writeFileSync(join(ws.root, 'config', 'profile.yml'), 'compensation:\n  currency: CAD\n  fx_rates:\n    USD: 1.5\n');
  q = await rows(ws);
  assert.match(q.err, /index stale/);
  assert.equal(q.rows[0].salary_min, 240000);

  q = await rows(ws);
  assert.doesNotMatch(q.err, /index stale/);
});

test('a report that could not be read is retried once it can be', async (t) => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('chmod 000 does not block reads here');
  const ws = workspace('unreadable', { reports: { '001-acme.md': posted(150000, 200000) } });
  const file = join(ws.root, 'reports', '001-acme.md');
  chmodSync(file, 0o000);
  try {
    assert.equal((await run(ws, 'sync')).code, 0);
    assert.equal((await rows(ws)).rows[0].comp_min, null);
  } finally {
    chmodSync(file, 0o644);
  }
  const q = await rows(ws);
  assert.match(q.err, /index stale/);
  assert.equal(q.rows[0].comp_min, 150000);
});

test('sync reads the profile once, so the fingerprint and the salary rows share one snapshot', () => {
  const src = readFileSync(new URL('../tracker.mjs', import.meta.url), 'utf8');
  const sync = src.slice(src.indexOf('const payProfile = readProfileTarget();'));
  assert.match(sync, /payInputsHash\(apps\.map\(\(a\) => a\.report\), ctx\.mdPath, payProfile\)/);
  assert.match(sync, /const payCtx = \{ profile: payProfile,/);
  assert.equal(sync.slice(0, sync.indexOf('payCtx')).split('readProfileTarget()').length, 2);
});

test('a posted summary with an unstated period drops the stored hour and gets no annual value', () => {
  const report = summary('"$30-$35"', 'comp_source: "jd_stated"\ncomp_min: 30\ncomp_max: 35\ncomp_currency: "USD"\ncomp_period: "hour"\ncomp_type: "base"\n');
  const ws = workspace('unstated-hour', { reports: { '001-acme.md': report } });
  const r = payOf(payForReport('[001](../reports/001-acme.md)', { mdPath: ws.mdPath }), ws);
  assert.deepEqual([r.comp_min, r.comp_max, r.comp_period], [30, 35, null]);
  assert.deepEqual([r.salary_min, r.salary_max], [null, null]);
});

test('a range with a period and no currency keeps the posted bounds', () => {
  const ws = workspace('monthly', { reports: { '001-acme.md': summary('null').replace('Nothing posted beyond the summary.', 'The JD lists a posted range of 4k - 5k per month.') } });
  process.env.CAREER_OPS_ROOT = ws.root;
  const p = payOf(payForReport('[1](../reports/001-acme.md)', { mdPath: ws.mdPath, profile: { currency: 'USD', fxRates: {} } }));
  assert.deepEqual([p.pay_min, p.pay_max, p.pay_mid, p.period_original, p.pay_usd_min], [4000, 5000, 4500, 'month', null]);
});

test('a stored period stays when Block D writes the currency code before the range', () => {
  const report = summary('"$30-$35"', 'comp_source: "jd_stated"\ncomp_min: 30\ncomp_max: 35\ncomp_currency: "USD"\ncomp_period: "hour"\ncomp_type: "base"\n')
    .replace('Nothing posted beyond the summary.', 'JD salary: USD 30-35 per hour.');
  const ws = workspace('block-d-code', { reports: { '001-acme.md': report } });
  const r = payOf(payForReport('[001](../reports/001-acme.md)', { mdPath: ws.mdPath }), ws);
  assert.deepEqual([r.comp_min, r.comp_max, r.comp_period], [30, 35, 'hour']);
});

test('a posted summary with a period and no currency keeps the posted bounds', () => {
  const ws = workspace('monthly-structured', { reports: { '001-acme.md': summary('"4k - 5k per month"', 'comp_source: "jd_stated"\ncomp_min: 48000\ncomp_max: 60000\ncomp_currency: null\ncomp_period: "year"\ncomp_type: "base"\n') } });
  process.env.CAREER_OPS_ROOT = ws.root;
  const p = payOf(payForReport('[1](../reports/001-acme.md)', { mdPath: ws.mdPath, profile: { currency: 'USD', fxRates: {} } }));
  assert.deepEqual([p.pay_min, p.pay_max, p.pay_mid, p.period_original, p.salary_min, p.pay_usd_min], [4000, 5000, 4500, 'month', null, null]);
});

test('a small non-pay range does not replace the one posted salary', () => {
  const salary = parseCompText('Equipment 30–35 USD; base salary 120,000 USD');
  assert.deepEqual([salary?.min, salary?.max], [120000, 120000]);
  const rate = parseCompText('30–35 USD; sign-on bonus 5,000 USD');
  assert.deepEqual([rate?.min, rate?.max], [30, 35]);
});

test('a bonus the size of a salary does not replace the posted rate', () => {
  for (const text of ['Base $30-$35; annual bonus $20,000', 'Base $30-$35; $25,000 sign-on bonus']) {
    const got = parseCompText(text);
    assert.deepEqual([got?.min, got?.max, got?.period], [30, 35, null], text);
  }
});

test('a component added after the salary does not disown it', () => {
  for (const text of ['Equipment 30-35 USD; base salary 120,000 USD plus equity', '30-35 USD; salary 120,000 USD and annual bonus',
    '30-35 USD; salary 120,000 USD with stock', '30-35 USD; 120,000 USD + RSUs',
    '30-35 USD; salary 120,000 USD plus vested stock', '30-35 USD; salary 120,000 USD and vested RSUs']) {
    const got = parseCompText(text);
    assert.deepEqual([got?.min, got?.max], [120000, 120000], text);
  }
  for (const text of ['30-35 USD; 120,000 USD annual bonus', '30-35 USD; 120,000 USD in equity', '30-35 USD; bonus and commission 120,000 USD',
    '30-35 USD; $25,000+ sign-on bonus', '30-35 USD; 120,000 USD performance and retention bonus', '30-35 USD; 120,000 USD and up in equity']) {
    const got = parseCompText(text);
    assert.deepEqual([got?.min, got?.max], [30, 35], text);
  }
});

test('a stock grant qualified by its vesting schedule is not the salary', () => {
  for (const text of ['Base $30-$35; $120,000 with a four-year vesting schedule in stock', 'Base $30-$35; $120,000 with vesting over four years in RSUs']) {
    const got = parseCompText(text);
    assert.deepEqual([got?.min, got?.max], [30, 35], text);
  }
});

test('a code before a range that parses without it is still read', () => {
  const found = compFromReport('# Report\n\n## D) Comp and Demand\n\nJD salary: EUR 4000-5k per month.\n\n## E) Next\n');
  assert.equal(found.fields?.comp_currency, 'EUR');
});

const SHIFT_YAML = 'shift_class: "night"\nshift_start: "23:00"\nshift_end: "07:00"\nshift_weekend: "every 3rd"\nshift_employment: "FT"\nshift_fte: 0.9\nshift_raw: "Nights 11p-7a"\n';

test('the shift fields of a report are in the index, and a report without them gives nulls (#8281)', async () => {
  const ws = workspace('shift', { reports: { '001-a.md': summary('null', SHIFT_YAML), '002-b.md': summary('null') } });
  const { rows: r } = await rows(ws);
  const shiftOf = (row) => SHIFT_FIELDS.map((k) => row[k]);
  assert.deepEqual(shiftOf(r.find((row) => row.id === 1)), ['night', '23:00', '07:00', 'every 3rd', 'FT', 0.9, 'Nights 11p-7a']);
  assert.deepEqual(shiftOf(r.find((row) => row.id === 2)), SHIFT_FIELDS.map(() => null));
  writeFileSync(join(ws.root, 'reports', '002-b.md'), summary('null', SHIFT_YAML.replace('"night"', '"evening"')));
  assert.equal((await rows(ws)).rows.find((row) => row.id === 2).shift_class, 'evening');
});

test('a hand-edited shift value that is not a string or a number does not stop the sync', async () => {
  const ws = workspace('shift-odd', { reports: { '001-a.md': summary('null', 'shift_class: [day, night]\nshift_fte: true\n') } });
  const { rows: r } = await rows(ws);
  assert.deepEqual([r[0].shift_class, r[0].shift_fte, r[0].shift_weekend], [null, null, 'not stated']);
});
