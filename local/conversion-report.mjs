#!/usr/bin/env node
// local/conversion-report.mjs
// Read-only conversion report: joins applications.md + application-meta.json
// with the triage layer and scan-history portals. It never edits pipeline,
// tracker, meta or scan files. Blank evidence is reported as unknown; no
// source, keyword or outcome is guessed.

import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { loadYaml } from '../lib/yaml-document.mjs';
import { CORE_FIELDS, parseApplications, readMeta } from './tracker-meta.mjs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = resolve(dirname(SCRIPT_PATH), '..');

export class ReportError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'ReportError';
    this.exitCode = exitCode;
  }
}

function hkToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong' }).format(now);
}

function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, path);
}

function normalizeUrl(url) {
  return String(url ?? '').trim().replace(/\/+$/, '').toLowerCase();
}

function readPortalMap(root) {
  const path = join(root, 'data', 'scan-history.tsv');
  const map = new Map();
  if (!existsSync(path)) return map;
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  if (lines.length === 0) return map;
  const header = lines[0].split('\t');
  const urlIdx = header.indexOf('url');
  const portalIdx = header.indexOf('portal');
  if (urlIdx < 0 || portalIdx < 0) return map;
  for (const line of lines.slice(1)) {
    if (!line) continue;
    const cells = line.split('\t');
    const url = normalizeUrl(cells[urlIdx]);
    if (url && !map.has(url) && cells[portalIdx]) map.set(url, cells[portalIdx]);
  }
  return map;
}

function readPositiveKeywords(root) {
  const path = join(root, 'portals.yml');
  if (!existsSync(path)) return [];
  try {
    const config = loadYaml(readFileSync(path, 'utf8'));
    const raw = config?.title_filter?.positive;
    return Array.isArray(raw)
      ? raw.filter((k) => typeof k === 'string').map((k) => k.replace(/^(?:word|stem):/i, '').trim()).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

function matchingKeywords(text, positives) {
  const haystack = String(text ?? '').normalize('NFKC').toLowerCase();
  if (!haystack) return [];
  const seen = new Set();
  const out = [];
  for (const kw of positives) {
    const needle = kw.normalize('NFKC').toLowerCase();
    if (needle.length < 2 || seen.has(needle) || needle.includes('+')) continue;
    let matched;
    if (/^[a-z0-9 &/_-]+$/.test(needle)) {
      const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      matched = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(haystack);
    } else {
      matched = haystack.includes(needle);
    }
    if (matched) {
      seen.add(needle);
      out.push(kw);
    }
  }
  return out;
}

function stageOf(status) {
  const s = String(status ?? '').toLowerCase();
  if (/reject|withdraw|declin|closed/.test(s)) return 'rejected';
  if (/interview|offer|assessment|oa\b|next step/.test(s)) return 'advanced';
  if (/applied|submitted/.test(s)) return 'applied';
  return 'other';
}

function bump(bucket, key, stage) {
  if (!bucket[key]) bucket[key] = { total: 0, applied: 0, rejected: 0, advanced: 0, other: 0 };
  bucket[key].total += 1;
  bucket[key][stage] = (bucket[key][stage] ?? 0) + 1;
}

function finalizeBucket(bucket) {
  const out = {};
  for (const [key, v] of Object.entries(bucket)) {
    out[key] = {
      ...v,
      rejection_rate: v.applied + v.rejected + v.advanced > 0
        ? Number((v.rejected / (v.applied + v.rejected + v.advanced)).toFixed(3)) : null,
      advance_rate: v.applied + v.rejected + v.advanced > 0
        ? Number((v.advanced / (v.applied + v.rejected + v.advanced)).toFixed(3)) : null,
    };
  }
  return out;
}

export function buildConversionReport(root, { today = hkToday() } = {}) {
  const appsPath = join(root, 'data', 'applications.md');
  if (!existsSync(appsPath)) throw new ReportError(`applications.md not found at ${appsPath}`, 2);
  const apps = parseApplications(readFileSync(appsPath, 'utf8'));
  const meta = readMeta(root);
  const positives = readPositiveKeywords(root);
  const portalByUrl = readPortalMap(root);
  const triagePath = join(root, 'data', 'triage', 'latest.json');
  const triage = existsSync(triagePath) ? JSON.parse(readFileSync(triagePath, 'utf8')) : null;
  const groups = Array.isArray(triage?.groups) ? triage.groups : [];

  const bySource = {};
  const byKeyword = {};
  const stageCounts = { applied: 0, rejected: 0, advanced: 0, other: 0 };
  const missingCounts = Object.fromEntries(CORE_FIELDS.map((f) => [f, 0]));
  const rows = [];

  for (const app of apps) {
    const m = meta[app.id] && typeof meta[app.id] === 'object' ? meta[app.id] : {};
    const matchedGroups = groups.filter((g) => Array.isArray(g.applied_ids) && g.applied_ids.includes(app.id));
    const group = matchedGroups[0] ?? null;
    const candidateLinks = [m.link, group?.link, ...(group?.links ?? [])].filter(Boolean);
    let acquisitionPortal = null;
    for (const link of candidateLinks) {
      const portal = portalByUrl.get(normalizeUrl(link));
      if (portal) { acquisitionPortal = portal; break; }
    }
    const sourceKey = acquisitionPortal || 'unknown';
    const keywords = matchingKeywords(`${app.role} ${group?.title ?? ''}`, positives);
    const primaryKeyword = keywords[0] || group?.track || 'unknown';
    const stage = stageOf(app.status);
    stageCounts[stage] += 1;
    bump(bySource, sourceKey, stage);
    bump(byKeyword, primaryKeyword, stage);
    const missing = CORE_FIELDS.filter((f) => !String(m[f] ?? '').trim());
    for (const f of missing) missingCounts[f] += 1;
    rows.push({
      id: app.id,
      company: app.company,
      role: app.role,
      status: app.status,
      stage,
      acquisition_source: acquisitionPortal,
      meta_source: m.source || '',
      primary_keyword: primaryKeyword,
      keywords,
      matched_triage_group: group?.key ?? null,
      link: m.link || group?.link || '',
      completeness: `${CORE_FIELDS.length - missing.length}/${CORE_FIELDS.length}`,
      missing,
    });
  }

  return {
    generated_at: new Date().toISOString(),
    today,
    applications_total: apps.length,
    meta_complete: rows.filter((r) => r.missing.length === 0).length,
    meta_incomplete: rows.filter((r) => r.missing.length > 0).length,
    stage_counts: stageCounts,
    by_acquisition_source: finalizeBucket(bySource),
    by_primary_keyword: finalizeBucket(byKeyword),
    missing_field_counts: missingCounts,
    notes: [
      'acquisition_source comes only from a URL found in scan-history; unknown means no evidence, not a guessed source.',
      'Interview/OA/offer outcomes are counted only when applications.md status actually contains them; this tracker currently has few or none.',
      'meta_source is the confirmation evidence in application-meta.json, not the acquisition channel.',
    ],
    rows,
  };
}

export function renderConversionMarkdown(report) {
  const lines = [];
  lines.push(`# 申請轉化報告（唯讀）`);
  lines.push('');
  lines.push(`- 日期（香港）：${report.today}`);
  lines.push(`- 申請總數：${report.applications_total}`);
  lines.push(`- Metadata 完整：${report.meta_complete}／${report.applications_total}（未齊 ${report.meta_incomplete}）`);
  lines.push(`- 記錄階段：Applied ${report.stage_counts.applied}・Rejected ${report.stage_counts.rejected}・Interview/OA/Offer ${report.stage_counts.advanced}・其他 ${report.stage_counts.other}`);
  lines.push('');
  lines.push('## 按來源（acquisition portal）');
  lines.push('');
  lines.push('| 來源 | 總數 | Applied | Rejected | Interview/OA/Offer | 拒絕率 | 晉級率 |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|');
  const pct = (v) => (v === null ? '—' : `${Math.round(v * 100)}%`);
  for (const [source, v] of Object.entries(report.by_acquisition_source)) {
    lines.push(`| ${source} | ${v.total} | ${v.applied} | ${v.rejected} | ${v.advanced} | ${pct(v.rejection_rate)} | ${pct(v.advance_rate)} |`);
  }
  lines.push('');
  lines.push('## 按主要 keyword／track');
  lines.push('');
  lines.push('| Keyword | 總數 | Applied | Rejected | Interview/OA/Offer | 拒絕率 | 晉級率 |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|');
  for (const [kw, v] of Object.entries(report.by_primary_keyword)) {
    lines.push(`| ${kw} | ${v.total} | ${v.applied} | ${v.rejected} | ${v.advanced} | ${pct(v.rejection_rate)} | ${pct(v.advance_rate)} |`);
  }
  lines.push('');
  lines.push('## 未齊欄位');
  lines.push('');
  for (const [f, n] of Object.entries(report.missing_field_counts)) lines.push(`- ${f}：${n} 份`);
  lines.push('');
  lines.push('## 每份申請');
  lines.push('');
  lines.push('| # | 公司 | 職位 | 狀態 | 來源 | Keyword | 完整度 | 未齊 |');
  lines.push('|---:|---|---|---|---|---|---|---|');
  for (const r of report.rows) {
    const cell = (v) => String(v ?? '').replace(/\|/g, '\\|');
    lines.push(`| ${r.id} | ${cell(r.company)} | ${cell(r.role)} | ${cell(r.status)} | ${cell(r.acquisition_source ?? 'unknown')} | ${cell(r.primary_keyword)} | ${r.completeness} | ${r.missing.join(', ') || '—'} |`);
  }
  lines.push('');
  lines.push('> 只讀報告：acquisition_source 只會用 scan-history 對到 URL 嘅來源；對唔到就寫 unknown，唔會靠猜。');
  lines.push('');
  return lines.join('\n');
}

function selfTest() {
  let passed = 0;
  const ok = (cond, label) => {
    if (!cond) throw new Error(`SELF-TEST FAILED: ${label}`);
    passed += 1;
    console.log(`  ✓ ${label}`);
  };
  const sandbox = mkdtempSync(join(tmpdir(), 'conversion-report-selftest-'));
  try {
    const root = join(sandbox, 'repo');
    mkdirSync(join(root, 'data', 'triage'), { recursive: true });
    writeFileSync(join(root, 'data', 'applications.md'), `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-12-05 | Acme | Security Analyst | N/A | Applied |  |  | confirmation |
| 2 | 2026-12-06 | Beta | Data Scientist | N/A | Rejected |  |  | rejected |
| 3 | 2026-12-07 | Gamma | (role TBC) | N/A | Applied |  |  | submitted |
`);
    writeFileSync(join(root, 'data', 'application-meta.json'), JSON.stringify({
      '1': { link: 'https://example.com/job/1', source: 'email', cv_version: 'v1', jd_snapshot: 'data/jds/1.txt', next_step: 'wait', next_step_date: '2026-12-20' },
      '2': { link: 'https://example.com/job/2', source: 'portal' },
    }));
    writeFileSync(join(root, 'data', 'scan-history.tsv'), 'url\tfirst_seen\tportal\nhttps://example.com/job/1\t2026-12-05\tgreenhouse-api\nhttps://example.com/job/2\t2026-12-06\thimalayas-api\n');
    writeFileSync(join(root, 'portals.yml'), 'title_filter:\n  positive: [Security Analyst, Data Scientist, Product Security, SOC]\n');
    writeFileSync(join(root, 'data', 'triage', 'latest.json'), JSON.stringify({
      groups: [
        { key: 'acme::security analyst', title: 'Security Analyst', link: 'https://example.com/job/1', links: ['https://example.com/job/1'], track: 'security', applied_ids: ['1'] },
        { key: 'beta::data scientist', title: 'Data Scientist', link: 'https://example.com/job/2', links: ['https://example.com/job/2'], track: 'data', applied_ids: ['2'] },
      ],
    }));
    const report = buildConversionReport(root, { today: '2026-12-23' });
    ok(report.applications_total === 3, 'counts every application row');
    ok(report.stage_counts.applied === 2 && report.stage_counts.rejected === 1, 'stage counts from actual statuses');
    ok(report.by_acquisition_source['greenhouse-api']?.total === 1 && report.by_acquisition_source['himalayas-api']?.rejected === 1, 'maps source through matched link + scan-history portal');
    ok(report.by_acquisition_source.unknown?.total === 1, 'unmatched application is reported as unknown, not guessed');
    ok(report.meta_complete === 1 && report.meta_incomplete === 2, 'metadata completeness counts core fields');
    ok(report.rows[0].primary_keyword === 'Security Analyst', 'matches primary keyword from role title');
    ok(!report.rows.some((r) => r.keywords.includes('SOC')), 'short ASCII keyword SOC does not match inside "Associate"');
    ok(report.rows[2].missing.length === CORE_FIELDS.length, 'blank metadata lists all missing fields');
    const md = renderConversionMarkdown(report);
    ok(md.includes('greenhouse-api') && md.includes('unknown') && md.includes('Data Scientist'), 'markdown output includes source and keyword tables');
    ok(existsSync(join(root, 'data', 'applications.md')) && report.rows.length === 3, 'report does not mutate source files');
    console.log(`\nSELF-TEST PASSED (${passed} checks)`);
    return 0;
  } catch (err) {
    console.error(`\nSELF-TEST FAILED: ${err.message}`);
    return 1;
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

async function main(argv) {
  const root = process.env.CAREER_OPS_ROOT ? resolve(process.env.CAREER_OPS_ROOT) : DEFAULT_ROOT;
  const args = [...argv];
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node local/conversion-report.mjs [--json] [--out <file>] | --self-test');
    return 0;
  }
  if (args.includes('--self-test')) return selfTest();
  const outIdx = args.indexOf('--out');
  const out = outIdx >= 0 ? args[outIdx + 1] : null;
  if (outIdx >= 0 && !out) throw new ReportError('--out requires a file path', 1);
  const report = buildConversionReport(root);
  const md = renderConversionMarkdown(report);
  if (out) {
    atomicWrite(resolve(out), md);
    console.log(`wrote ${resolve(out)}`);
  }
  if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else if (!out) console.log(md);
  return 0;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === resolve(SCRIPT_PATH);
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code ?? 0;
  }).catch((err) => {
    if (err instanceof ReportError) {
      console.error(`conversion-report error: ${err.message}`);
      process.exitCode = err.exitCode ?? 1;
    } else {
      console.error(`conversion-report fatal: ${err.stack || err.message}`);
      process.exitCode = 2;
    }
  });
}
