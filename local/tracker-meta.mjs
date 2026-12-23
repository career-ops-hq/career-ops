#!/usr/bin/env node
// local/tracker-meta.mjs
// Sidecar metadata for applications, keyed by application id (the "#" column in
// data/applications.md). It NEVER modifies data/applications.md or
// data/applications.db. Metadata lives in data/application-meta.json and is
// written atomically (temp file + rename).
//
// Usage:
//   node local/tracker-meta.mjs get <id>
//   node local/tracker-meta.mjs set <id> [--link ...] [--jd-snapshot ...] [--cv-version ...]
//       [--source ...] [--next-step ...] [--next-step-date YYYY-MM-DD]
//       [--follow-up-drafted YYYY-MM-DD]
//   node local/tracker-meta.mjs capture <id> --url <url> [--file local.html] [--cv-version ...] [--source ...]
//   node local/tracker-meta.mjs list
//   node local/tracker-meta.mjs missing
//   node local/tracker-meta.mjs --self-test

import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = resolve(dirname(SCRIPT_PATH), '..');

export class MetaError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'MetaError';
    this.exitCode = exitCode;
  }
}

export const META_FIELDS = [
  'link', 'jd_snapshot', 'cv_version', 'source', 'next_step',
  'next_step_date', 'follow_up_drafted_on',
];
// Fields checked by `missing`. follow_up_drafted_on is optional by design:
// it is only filled once a follow-up draft has been written.
export const CORE_FIELDS = ['link', 'jd_snapshot', 'cv_version', 'source', 'next_step', 'next_step_date'];

const FLAGS = {
  '--link': 'link',
  '--jd-snapshot': 'jd_snapshot',
  '--cv-version': 'cv_version',
  '--source': 'source',
  '--next-step': 'next_step',
  '--next-step-date': 'next_step_date',
  '--follow-up-drafted': 'follow_up_drafted_on',
};
const DATE_FIELDS = new Set(['next_step_date', 'follow_up_drafted_on']);

function isRealDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function validateDateField(field, value) {
  if (value === '') return ''; // explicit clear
  if (!isRealDate(value)) {
    throw new MetaError(`${field} must be a real YYYY-MM-DD date, got: ${value}`, 1);
  }
  return value;
}

export function metaPath(root) {
  return join(root, 'data', 'application-meta.json');
}

export function parseApplications(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().startsWith('|'));
  if (lines.length === 0) return [];
  const splitRow = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  const header = splitRow(lines[0]).map((h) => h.toLowerCase());
  const col = (name, fallback) => {
    const i = header.findIndex((h) => h === name.toLowerCase());
    return i >= 0 ? i : fallback;
  };
  const idx = {
    id: col('#', 0), date: col('Date', 1), company: col('Company', 2), role: col('Role', 3),
    score: col('Score', 4), status: col('Status', 5), pdf: col('PDF', 6), report: col('Report', 7),
    notes: col('Notes', 8),
  };
  const rows = [];
  for (const line of lines.slice(1)) {
    if (/^\|?[\s\-:|]+\|?$/.test(line.trim())) continue;
    const cells = splitRow(line);
    if (cells.length < 4) continue;
    if (/^#?$/.test(cells[idx.id]) && /^date$/i.test(cells[idx.date] ?? '')) continue;
    rows.push({
      id: cells[idx.id] ?? '', date: cells[idx.date] ?? '', company: cells[idx.company] ?? '',
      role: cells[idx.role] ?? '', score: cells[idx.score] ?? '', status: cells[idx.status] ?? '',
      pdf: cells[idx.pdf] ?? '', report: cells[idx.report] ?? '', notes: cells[idx.notes] ?? '',
    });
  }
  return rows.filter((r) => r.id !== '' || r.company !== '' || r.role !== '');
}

function loadApplications(root) {
  const path = join(root, 'data', 'applications.md');
  if (!existsSync(path)) throw new MetaError(`applications.md not found at ${path}`, 2);
  return parseApplications(readFileSync(path, 'utf8'));
}

export function readMeta(root) {
  const path = metaPath(root);
  if (!existsSync(path)) return {};
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new MetaError(`Cannot parse data/application-meta.json: ${err.message}`, 2);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MetaError('data/application-meta.json must be a JSON object keyed by application id', 2);
  }
  return raw;
}

function atomicWriteJson(path, obj) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
    renameSync(tmp, path);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore cleanup failure */ }
    throw err;
  }
}

function sortedByNumericId(ids) {
  return [...ids].sort((a, b) => {
    const an = Number(a);
    const bn = Number(b);
    if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

function writeMeta(root, meta) {
  const ordered = {};
  for (const id of sortedByNumericId(Object.keys(meta))) ordered[id] = meta[id];
  atomicWriteJson(metaPath(root), ordered);
}

function emptyRecord() {
  const rec = {};
  for (const f of META_FIELDS) rec[f] = '';
  rec.updated_at = null;
  return rec;
}

function normalizedRecord(raw) {
  const base = emptyRecord();
  if (!raw || typeof raw !== 'object') return base;
  for (const f of META_FIELDS) {
    if (typeof raw[f] === 'string') base[f] = raw[f];
  }
  if (typeof raw.updated_at === 'string') base.updated_at = raw.updated_at;
  return base;
}

export function getApplication(root, id) {
  const sid = String(id);
  const apps = loadApplications(root);
  const meta = readMeta(root);
  const inApps = apps.some((a) => a.id === sid);
  if (!inApps && !Object.prototype.hasOwnProperty.call(meta, sid)) {
    throw new MetaError(`Application id not found: ${sid}`, 1);
  }
  return normalizedRecord(meta[sid]);
}

export function setApplication(root, id, updates) {
  const sid = String(id);
  const apps = loadApplications(root);
  const app = apps.find((a) => a.id === sid);
  if (!app) throw new MetaError(`Application id not found in applications.md: ${sid}`, 1);
  if (!updates || Object.keys(updates).length === 0) {
    throw new MetaError('No fields supplied. Use --link, --jd-snapshot, --cv-version, --source, --next-step, --next-step-date, --follow-up-drafted', 1);
  }
  const meta = readMeta(root);
  const next = { ...(meta[sid] && typeof meta[sid] === 'object' ? meta[sid] : {}) };
  for (const [field, rawValue] of Object.entries(updates)) {
    if (!META_FIELDS.includes(field)) throw new MetaError(`Unknown metadata field: ${field}`, 1);
    const value = String(rawValue ?? '').trim();
    next[field] = DATE_FIELDS.has(field) ? validateDateField(field, value) : value;
  }
  next.updated_at = new Date().toISOString();
  meta[sid] = next;
  writeMeta(root, meta);
  return normalizedRecord(next);
}

function sanitizeSnapshot(raw) {
  let text = String(raw ?? '');
  if (/<[a-z][\s\S]*>/i.test(text)) {
    text = text
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|br)\s*>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'");
  }
  return text.split(/\r?\n/).map((line) => line.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n').trim();
}

function atomicWriteText(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, path);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore cleanup failure */ }
    throw err;
  }
}

/**
 * Save a JD snapshot and fill link + jd_snapshot in one step when an
 * application is logged. `file` exists for offline capture/tests; otherwise
 * the page is fetched over http(s). applications.md/db stay untouched.
 */
export async function captureApplication(root, id, { url, file, cvVersion, source }) {
  const sid = String(id);
  const apps = loadApplications(root);
  if (!apps.some((a) => a.id === sid)) throw new MetaError(`Application id not found in applications.md: ${sid}`, 1);
  let parsed;
  try {
    parsed = new URL(String(url ?? ''));
  } catch {
    throw new MetaError(`--url must be a valid http(s) URL, got: ${url ?? ''}`, 1);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new MetaError(`--url must use http or https, got: ${url}`, 1);
  let raw;
  if (file) {
    if (!existsSync(file)) throw new MetaError(`Snapshot file not found: ${file}`, 1);
    raw = readFileSync(file, 'utf8');
  } else {
    let response;
    try {
      response = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(15_000),
        headers: { 'user-agent': 'career-ops-local/1.0 (JD snapshot for application tracking)' },
      });
    } catch (err) {
      throw new MetaError(`Could not fetch ${url}: ${err.message}`, 2);
    }
    if (!response.ok) throw new MetaError(`Could not fetch ${url}: HTTP ${response.status}`, 2);
    raw = await response.text();
  }
  const body = sanitizeSnapshot(raw);
  if (!body) throw new MetaError('JD snapshot is empty after stripping HTML', 2);
  const rel = `data/jds/${sid}.txt`;
  const content = `URL: ${url}\nCaptured: ${new Date().toISOString()}\n\n${body.slice(0, 200_000)}\n`;
  atomicWriteText(join(root, rel), content);
  const updates = { link: url, jd_snapshot: rel };
  if (cvVersion !== undefined) updates.cv_version = cvVersion;
  if (source !== undefined) updates.source = source;
  return setApplication(root, sid, updates);
}

export function listApplications(root) {
  const apps = loadApplications(root);
  const meta = readMeta(root);
  const seen = new Set();
  const rows = [];
  for (const a of apps) {
    seen.add(a.id);
    rows.push({
      id: a.id, date: a.date, company: a.company, role: a.role, status: a.status, notes: a.notes,
      ...normalizedRecord(meta[a.id]),
    });
  }
  for (const id of sortedByNumericId(Object.keys(meta))) {
    if (seen.has(id)) continue;
    rows.push({ id, date: '', company: '', role: '', status: '', notes: '', ...normalizedRecord(meta[id]), orphan: true });
  }
  return rows;
}

export function missingApplications(root) {
  const apps = loadApplications(root);
  const meta = readMeta(root);
  const missing = [];
  for (const a of apps) {
    const rec = normalizedRecord(meta[a.id]);
    const lacking = CORE_FIELDS.filter((f) => !rec[f]);
    if (lacking.length > 0) {
      missing.push({ id: a.id, company: a.company, role: a.role, status: a.status, missing: lacking });
    }
  }
  return {
    applications_total: apps.length,
    complete_count: apps.length - missing.length,
    incomplete_count: missing.length,
    rows: missing,
  };
}

// ---------- CLI ----------

function parseSetArgs(args) {
  const id = args[0];
  if (!id || id.startsWith('--')) throw new MetaError('Usage: set <id> --link ... --next-step-date YYYY-MM-DD ...', 1);
  const updates = {};
  let i = 1;
  while (i < args.length) {
    const flag = args[i];
    const field = FLAGS[flag];
    if (!field) throw new MetaError(`Unknown option: ${flag}. Allowed: ${Object.keys(FLAGS).join(', ')}`, 1);
    const value = args[i + 1];
    if (value === undefined) throw new MetaError(`Missing value for ${flag}`, 1);
    updates[field] = value;
    i += 2;
  }
  return { id, updates };
}

function parseCaptureArgs(args) {
  const id = args[0];
  if (!id || id.startsWith('--')) throw new MetaError('Usage: capture <id> --url <url> [--file local.html] [--cv-version ...] [--source ...]', 1);
  const opts = {};
  let i = 1;
  while (i < args.length) {
    const flag = args[i];
    const value = args[i + 1];
    if (!['--url', '--file', '--cv-version', '--source'].includes(flag)) throw new MetaError(`Unknown option: ${flag}`, 1);
    if (value === undefined) throw new MetaError(`Missing value for ${flag}`, 1);
    opts[flag.slice(2)] = value;
    i += 2;
  }
  if (!opts.url) throw new MetaError('capture requires --url <url>', 1);
  return { id, opts };
}

async function main(argv) {
  const root = process.env.CAREER_OPS_ROOT ? resolve(process.env.CAREER_OPS_ROOT) : DEFAULT_ROOT;
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log('Usage: node local/tracker-meta.mjs get <id> | set <id> [flags] | capture <id> --url <url> [--file ...] | list | missing | --self-test');
    return 0;
  }
  if (cmd === '--self-test') return selfTest();
  if (cmd === 'get') {
    if (!rest[0]) throw new MetaError('Usage: get <id>', 1);
    console.log(JSON.stringify(getApplication(root, rest[0]), null, 2));
    return 0;
  }
  if (cmd === 'set') {
    const { id, updates } = parseSetArgs(rest);
    const rec = setApplication(root, id, updates);
    console.log(JSON.stringify({ id, ...rec }, null, 2));
    return 0;
  }
  if (cmd === 'capture') {
    const { id, opts } = parseCaptureArgs(rest);
    const rec = await captureApplication(root, id, {
      url: opts.url, file: opts.file, cvVersion: opts['cv-version'], source: opts.source,
    });
    console.log(JSON.stringify({ id, ...rec }, null, 2));
    return 0;
  }
  if (cmd === 'list') {
    console.log(JSON.stringify(listApplications(root), null, 2));
    return 0;
  }
  if (cmd === 'missing') {
    console.log(JSON.stringify(missingApplications(root), null, 2));
    return 0;
  }
  throw new MetaError(`Unknown command: ${cmd}`, 1);
}

// ---------- self-test ----------

function selfTest() {
  let passed = 0;
  const ok = (cond, label) => {
    if (!cond) throw new Error(`SELF-TEST FAILED: ${label}`);
    passed += 1;
    console.log(`  ✓ ${label}`);
  };
  const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
  const runCli = (root, args) => spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf8',
  });
  const sandbox = mkdtempSync(join(tmpdir(), 'tracker-meta-selftest-'));
  try {
    const root = join(sandbox, 'repo');
    mkdirSync(join(root, 'data'), { recursive: true });
    const appsText = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 3 | 2026-12-05 | Jane Street | (role TBC - Cybersecurity/Production Engineering) | N/A | Applied |  |  | confirmation email Dec 5 |
| 7 | 2026-12-05 | Moomoo | 2027 Fresh Grad - Security Operations Engineer | N/A | Applied |  |  | Workable confirmation Dec 5 |
| 9 | 2026-12-06 | Binance | Data Scientist | N/A | Rejected |  |  | user reported rejection |
`;
    const appsPath = join(root, 'data', 'applications.md');
    writeFileSync(appsPath, appsText);
    const appsBefore = sha(appsPath);

    const get0 = runCli(root, ['get', '3']);
    ok(get0.status === 0, 'get existing id with no meta exits 0');
    ok(JSON.parse(get0.stdout).follow_up_drafted_on === '', 'empty record has blank follow_up_drafted_on');

    const list0 = JSON.parse(runCli(root, ['list']).stdout);
    ok(list0.length === 3 && list0[0].id === '3' && list0[2].id === '9', 'list returns all applications rows in id order');
    ok(list0.every((r) => 'follow_up_drafted_on' in r), 'list exposes follow_up_drafted_on for each row');

    const miss0 = JSON.parse(runCli(root, ['missing']).stdout);
    ok(miss0.applications_total === 3 && miss0.incomplete_count === 3, 'missing counts all rows incomplete initially');
    ok(miss0.rows[0].missing.join(',') === CORE_FIELDS.join(','), 'missing lists all required fields');

    const badDate = runCli(root, ['set', '3', '--next-step-date', '2026-02-30']);
    ok(badDate.status !== 0 && /YYYY-MM-DD/.test(badDate.stderr), 'invalid calendar date rejected');
    const badFmt = runCli(root, ['set', '3', '--follow-up-drafted', '22/12/2026']);
    ok(badFmt.status !== 0, 'non-ISO date rejected');
    const badId = runCli(root, ['set', '999', '--source', 'x']);
    ok(badId.status !== 0 && /not found/.test(badId.stderr), 'unknown application id rejected');
    const badFlag = runCli(root, ['set', '3', '--bogus', 'x']);
    ok(badFlag.status !== 0, 'unknown flag rejected');
    ok(!existsSync(join(root, 'data', 'application-meta.json')), 'failed writes leave no meta file');

    const set1 = runCli(root, ['set', '3', '--link', 'https://example.com/job/3', '--source', 'company portal', '--next-step-date', '2026-12-15', '--next-step', 'follow up if no reply', '--cv-version', 'CV_v2', '--jd-snapshot', 'jds/example.md', '--follow-up-drafted', '2026-12-22']);
    ok(set1.status === 0, 'set with all fields exits 0');
    const g1 = JSON.parse(runCli(root, ['get', '3']).stdout);
    ok(g1.link === 'https://example.com/job/3' && g1.cv_version === 'CV_v2' && g1.jd_snapshot === 'jds/example.md', 'get returns persisted values');
    ok(g1.source === 'company portal' && g1.next_step === 'follow up if no reply' && g1.next_step_date === '2026-12-15' && g1.follow_up_drafted_on === '2026-12-22', 'all date/string fields persisted');
    ok(typeof g1.updated_at === 'string' && !Number.isNaN(Date.parse(g1.updated_at)), 'updated_at is ISO timestamp');

    const set2 = runCli(root, ['set', '3', '--next-step', 'send follow-up']);
    const g2 = JSON.parse(runCli(root, ['get', '3']).stdout);
    ok(g2.next_step === 'send follow-up' && g2.cv_version === 'CV_v2' && g2.link === 'https://example.com/job/3', 'partial set merges and keeps other fields');
    ok(g2.updated_at >= g1.updated_at, 'updated_at refreshes on set');

    const miss1 = JSON.parse(runCli(root, ['missing']).stdout);
    const row3 = miss1.rows.find((r) => r.id === '3');
    ok(!row3, 'row 3 no longer in missing after core fields complete');
    ok(miss1.complete_count === 1 && miss1.incomplete_count === 2, 'missing summary counts update');

    const setRejected = runCli(root, ['set', '9', '--source', 'portal', '--follow-up-drafted', '2026-12-30']);
    ok(setRejected.status === 0, 'set works on rejected row too (metadata only)');

    // capture: saves a sanitised JD snapshot and fills link + jd_snapshot
    const htmlPath = join(sandbox, 'job.html');
    writeFileSync(htmlPath, '<html><head><style>.x{color:red}</style><script>alert(1)</script></head><body><h1>Security Analyst</h1><p>Requirements &amp; duties</p></body></html>');
    const cap = runCli(root, ['capture', '3', '--url', 'https://example.com/job/3', '--file', htmlPath, '--cv-version', 'CV_v3']);
    ok(cap.status === 0, 'capture with local file exits 0');
    const gCap = JSON.parse(runCli(root, ['get', '3']).stdout);
    const snap = readFileSync(join(root, gCap.jd_snapshot), 'utf8');
    ok(gCap.link === 'https://example.com/job/3' && gCap.jd_snapshot === 'data/jds/3.txt', 'capture fills link and jd_snapshot');
    ok(snap.includes('Security Analyst') && snap.includes('Requirements & duties') && !snap.includes('alert(1)') && !snap.includes('color:red'), 'snapshot keeps readable text and strips scripts/styles');
    ok(snap.startsWith('URL: https://example.com/job/3\nCaptured: '), 'snapshot records source URL and capture time');
    ok(gCap.cv_version === 'CV_v3' && gCap.source === 'company portal', 'capture keeps cv_version and existing fields');
    const badCapUrl = runCli(root, ['capture', '3', '--url', 'file:///etc/passwd', '--file', htmlPath]);
    ok(badCapUrl.status !== 0, 'capture rejects non-http(s) URL');
    ok(sha(appsPath) === appsBefore, 'applications.md byte-identical after capture');

    const rawMeta = JSON.parse(readFileSync(join(root, 'data', 'application-meta.json'), 'utf8'));
    ok(rawMeta['3'].link === 'https://example.com/job/3' && !('id' in rawMeta['3']), 'meta file keyed by application id, fields only');
    ok(Object.keys(rawMeta).join(',') === '3,9', 'meta keys ordered numerically');
    const dataEntries = readdirSync(join(root, 'data'));
    ok(!dataEntries.some((f) => f.includes('.tmp-')), 'no leftover temp files after atomic writes');
    ok(dataEntries.includes('application-meta.json') && dataEntries.includes('applications.md'), 'data dir has meta + applications only');
    ok(sha(appsPath) === appsBefore, 'applications.md byte-identical after all operations');

    console.log(`\nSELF-TEST PASSED (${passed} checks)`);
    return 0;
  } catch (err) {
    console.error(`\nSELF-TEST FAILED: ${err.message}`);
    return 1;
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === resolve(SCRIPT_PATH);
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code ?? 0;
  }).catch((err) => {
    if (err instanceof MetaError) {
      console.error(`tracker-meta error: ${err.message}`);
      process.exitCode = err.exitCode ?? 1;
    } else {
      console.error(`tracker-meta fatal: ${err.stack || err.message}`);
      process.exitCode = 2;
    }
  });
}

export { DEFAULT_ROOT as META_ROOT };
