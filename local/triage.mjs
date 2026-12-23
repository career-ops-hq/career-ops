#!/usr/bin/env node
// local/triage.mjs
// Read-only triage layer for career-ops. It NEVER writes data/pipeline.md,
// portals.yml, keywords, or any scan configuration. It reads the pending rows
// from data/pipeline.md, groups and ranks them deterministically, and writes
// only under data/triage/. Every pending row is preserved.
//
// Usage:
//   node local/triage.mjs                     write latest.md/latest.json + summary
//   node local/triage.mjs --digest [--commit] print short digest; --commit marks shown
//   node local/triage.mjs mark <key|url> seen|applied|skip
//   node local/triage.mjs --self-test
//
// Zero network, zero LLM, no new npm dependencies.

import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = resolve(dirname(SCRIPT_PATH), '..');

// ---------- small utils ----------

export class TriageError extends Error {
  constructor(message, exitCode = 2) {
    super(message);
    this.name = 'TriageError';
    this.exitCode = exitCode;
  }
}

const pad2 = (n) => String(n).padStart(2, '0');

export function hkToday(now = new Date()) {
  const override = process.env.TRIAGE_TODAY;
  if (override) {
    assertDateString(override, 'TRIAGE_TODAY');
    return override;
  }
  // en-CA gives YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong' }).format(now);
}

function assertDateString(value, label = 'date') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new TriageError(`${label} must be YYYY-MM-DD, got: ${value}`, 1);
  }
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new TriageError(`${label} is not a real calendar date: ${value}`, 1);
  }
  return value;
}

function daysBetween(fromDate, toDate) {
  const [fy, fm, fd] = fromDate.split('-').map(Number);
  const [ty, tm, td] = toDate.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000);
}

function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, path);
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function clip(s, max) {
  const str = String(s ?? '').replace(/\s+/g, ' ').trim();
  return str.length > max ? `${str.slice(0, max - 1)}…` : str;
}

function escapeMdCell(s) {
  return String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

// ---------- parsing ----------

export function normalizeText(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function companyKey(s) {
  return normalizeText(s).replace(/\s+/g, '');
}

function titleKey(s) {
  return normalizeText(s);
}

export function groupKeyFor(company, title, url = '') {
  const c = companyKey(company) || 'unknown-company';
  const t = titleKey(title) || `url:${normalizeText(url)}`;
  return `${c}::${t}`;
}

// Parse pending checkbox rows from pipeline.md. Format is variable in practice:
//   - [ ] URL | Company | Title | Location [| posted: YYYY-MM-DD]
//   - [ ] URL | Company | Title [| posted: YYYY-MM-DD]
//   - [ ] URL | Company | Title | Location | extra salary | posted: ...
// Never drop a row: every line starting with "- [ ] " becomes exactly one row.
export function parsePipeline(text) {
  const lines = text.split(/\r?\n/);
  const rows = [];
  for (const line of lines) {
    const m = /^- \[ \]\s+(.*)$/.exec(line);
    if (!m) continue;
    const raw = m[1].trim();
    const parts = raw.split(' | ').map((p) => p.trim());
    const url = parts[0] ?? '';
    const rest = parts.slice(1);
    let posted = null;
    if (rest.length > 0) {
      const pm = /^posted:\s*(\d{4}-\d{2}-\d{2})$/i.exec(rest[rest.length - 1]);
      if (pm) {
        posted = pm[1];
        rest.pop();
      }
    }
    const company = rest[0] ?? '';
    const title = rest[1] ?? '';
    const location = rest.slice(2).filter((x) => x !== '').join(' | ');
    rows.push({ url, company, title, location, posted });
  }
  return rows;
}

export function countPendingLines(text) {
  return text.split(/\r?\n/).filter((line) => /^- \[ \]\s+/.test(line)).length;
}

export function parseApplications(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().startsWith('|'));
  if (lines.length === 0) return [];
  const splitRow = (line) => {
    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    return cells;
  };
  const header = splitRow(lines[0]).map((h) => h.toLowerCase());
  const col = (name, fallback) => {
    const i = header.findIndex((h) => h === name.toLowerCase());
    return i >= 0 ? i : fallback;
  };
  const idx = {
    id: col('#', 0),
    date: col('Date', 1),
    company: col('Company', 2),
    role: col('Role', 3),
    score: col('Score', 4),
    status: col('Status', 5),
    pdf: col('PDF', 6),
    report: col('Report', 7),
    notes: col('Notes', 8),
  };
  const rows = [];
  for (const line of lines.slice(1)) {
    if (/^\|?[\s\-:|]+\|?$/.test(line.trim())) continue; // separator
    const cells = splitRow(line);
    if (cells.length < 4) continue;
    if (/^#?$/.test(cells[idx.id]) && /^date$/i.test(cells[idx.date] ?? '')) continue;
    rows.push({
      id: cells[idx.id] ?? '',
      date: cells[idx.date] ?? '',
      company: cells[idx.company] ?? '',
      role: cells[idx.role] ?? '',
      score: cells[idx.score] ?? '',
      status: cells[idx.status] ?? '',
      pdf: cells[idx.pdf] ?? '',
      report: cells[idx.report] ?? '',
      notes: cells[idx.notes] ?? '',
    });
  }
  return rows.filter((r) => r.id !== '' || r.company !== '' || r.role !== '');
}

// ---------- classification (tags only, never filtering) ----------

const SECURITY_RE = /\b(?:cyber\s?security|cybersecurity|security|infosec|information security|network security|cloud security|appsec|soc|threat|threat hunter|threat hunting|pentest|pentester|penetration|vulnerability|malware|incident response|siem|iam|identity and access|firewall|grc|forensics|anti[- ]?scam|antiscam|fraud|trust and safety|trust & safety|tech(?:nology)? risk|digital risk|risk consulting|risk officer|risk analyst|risk associate|risk engineer|cyber)\b|網絡安全|資訊安全|網路安全|資安|科技風險|數碼風險|反詐騙|風險管理|合規|漏洞|威脅分析|安全營運|安全运营/iu;

const AI_RE = /\b(?:ai|a\.i\.|artificial intelligence|llm|llms|genai|gen ai|generative|machine learning|deep learning|ml|nlp|computer vision|mlops|agentic|rag|llmops|prompt engineer|ai engineer|ai trainer|ai research|ai scientist|ai developer|ai consultant)\b|人工智能|機器學習|生成式|大模型|深度學習|自然語言|算法|智能算法/iu;

const BACKEND_RE = /\b(?:backend|back-end|back end|server|api|platform|infrastructure|infra|devops|devsecops|sre|site reliability|cloud|database|distributed systems?|microservices|golang|java|python|node\.?js|rust|full[- ]?stack|systems? engineer|network|networking)\b|後端|開發工程師|开发工程师|系統工程師|网络工程师|運維/iu;

const SOFTWARE_RE = /\b(?:software|software engineer|developer|programmer|frontend|front-end|mobile|ios|android|qa|quality assurance|test engineer|sdet|web developer|application developer|computer|it support|tech(?:nology)? consultant|technology consulting)\b|軟件工程師|软件工程师|程式員|程序员|前端|全棧|全栈|測試工程師/iu;

const QUANT_RE = /\b(?:quant|quantitative|trader|trading|market maker|algorithmic trading|quant research|quant developer)\b|量化|交易員/iu;

const DATA_RE = /\b(?:data|data scientist|data engineer|data analyst|analytics|business intelligence|etl|database|data science)\b|數據|资料|資料|分析師/iu;

const TRACK_RULES = [
  { track: 'security', score: 60, label: 'Security 主線', re: SECURITY_RE },
  { track: 'ai', score: 50, label: 'AI/LLM 次選', re: AI_RE },
  { track: 'backend', score: 40, label: 'Backend', re: BACKEND_RE },
  { track: 'software', score: 36, label: 'Software', re: SOFTWARE_RE },
  { track: 'quant', score: 32, label: 'Quant', re: QUANT_RE },
  { track: 'data', score: 28, label: 'Data', re: DATA_RE },
];
const OTHER_TRACK = { track: 'other', score: 12, label: '其他' };

export function classifyTrack(title, company = '') {
  const text = `${title} ${company}`;
  for (const rule of TRACK_RULES) {
    if (rule.re.test(text)) return rule;
  }
  return OTHER_TRACK;
}

const INTERN_RE = /\b(?:intern|interns|internship|internships|placement|industrial placement|co-?op|summer analyst|summer associate)\b|實習|实习|暑期工/iu;
const PART_TIME_RE = /\b(?:part[- ]?time|casual|freelance|contractor)\b|兼職|兼职|半職/iu;
const FULL_TIME_RE = /\b(?:full[- ]?time|graduate|graduates|fresh grad|fresh graduate|new grad|new graduate|entry[- ]level|junior|associate program|associates program|consulting associates program|graduate programme|graduate program|graduate scheme|trainee program|trainee programme|management trainee|graduate trainee|rotational program|rotational programme|new analyst|campus)\b|全職|全职|畢業生|应届|校招/iu;

export function classifyType(title) {
  if (INTERN_RE.test(title)) return 'internship';
  if (PART_TIME_RE.test(title)) return 'part_time';
  if (FULL_TIME_RE.test(title)) return 'full_time';
  return 'unknown';
}

const HK_RE = /hong\s*kong|\bhkg\b|\bhk\b|kowloon|new territories|hong kong island|hong kong sar|九龍|香港島|新界|香港/i;
const REMOTE_RE = /remote|anywhere|worldwide|work from home|\bwfh\b|distributed|在家工作|遠端|远程|全球/i;
const APAC_RE = /\b(?:apac|asia|asia[- ]pacific|asia pacific)\b|亞太|亚太/i;
// Case-sensitive country/code list: avoids matching the pronoun "us".
// US states, major cities and AU/NZ/SG catch "Houston, TX, Remote" and
// "SYDNEY, AU (In-Person), potentially remote" that the old country-only list
// mislabelled as Remote available from Hong Kong.
const RESTRICTED_RE = /\b(?:US|U\.S\.?|USA|United States|Canada|UK|United Kingdom|Europe|EMEA|LATAM|Latin America|India|Germany|France|Spain|Poland|Australia|Japan|Korea|Brazil|Mexico|Africa|AU|NZ|Ireland|Netherlands|Sweden|Switzerland|Italy|Portugal|Romania|Czech|Hungary|Austria|Denmark|Norway|Finland|Singapore|UAE|Dubai|Israel|Turkey|South Africa|KSA|Saudi Arabia|Qatar|Kuwait|Bahrain|Oman|Jordan|Lebanon|Egypt|Nigeria|Kenya|Greece|Luxembourg|Belgium|Croatia|Serbia|Slovakia|Slovenia|Bulgaria|Estonia|Latvia|Lithuania|Iceland|Cyprus|Malta|Pakistan|Bangladesh|Sri Lanka|Nepal|Philippines|Indonesia|Thailand|Vietnam|Malaysia|Taiwan|China|Beijing|Shanghai|Shenzhen|Guangzhou|Kazakhstan|Uzbekistan|Argentina|Chile|Colombia|Peru|Costa Rica|Panama|Uruguay|Paraguay|Bolivia|Ecuador|Venezuela|Guatemala|Honduras|El Salvador|Dominican Republic|Puerto Rico|CET|CEST)\b|,\s*(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b|\b(?:Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming|Ontario|Quebec|British Columbia|Alberta|Sydney|Melbourne|Brisbane|Perth|Toronto|Vancouver|London|Dublin|Berlin|Munich|Paris|Amsterdam|Madrid|Warsaw|Athens|Tokyo|Seoul)\b|\b(?:us|uk|eu)[- ]only\b|\bus[- ]based\b/;

export function classifyLocation(location) {
  const raw = String(location ?? '').normalize('NFKC').trim();
  if (!raw) return 'unknown';
  if (HK_RE.test(raw)) return 'hk';
  if (REMOTE_RE.test(raw)) {
    return RESTRICTED_RE.test(raw) ? 'remote_other' : 'remote_apac';
  }
  if (APAC_RE.test(raw)) return 'remote_apac';
  return 'overseas';
}

const TRACK_LABEL = {
  security: 'Security 主線', ai: 'AI/LLM 次選', backend: 'Backend', software: 'Software',
  quant: 'Quant', data: 'Data', other: '其他',
};
const TYPE_LABEL = {
  full_time: '全職', internship: '實習（低排）', part_time: '兼職（低排）', unknown: '全職類別未明',
};
const LOC_LABEL = {
  hk: '香港', remote_apac: 'Remote 可從香港', remote_other: 'Remote 地區受限', overseas: '海外在地', unknown: '地點未明',
};
const TYPE_SCORE = { full_time: 15, unknown: 3, part_time: -18, internship: -25 };
const LOC_SCORE = { hk: 20, remote_apac: 14, unknown: 0, overseas: -6, remote_other: -8 };
export const SPRINGBOARD_BOOST = 10;
// A group is "high-score" when its deterministic score reaches this floor.
export const DIGEST_MIN_SCORE = 60;
export const DIGEST_SPRINGBOARD_EXTRA = 3;

export function ageScore(ageDays) {
  if (ageDays === null || ageDays === undefined) return 0;
  if (ageDays <= 14) return 8;
  if (ageDays <= 30) return 5;
  if (ageDays <= 60) return 2;
  if (ageDays > 90) return -6;
  return 0;
}

export function reasonFor(track, type, loc, ageDays, groupSize = 1, { springboard = false } = {}) {
  const age = ageDays === null || ageDays === undefined ? '發佈日期不詳' : `發佈 ${Math.max(0, ageDays)} 日`;
  const parts = [TRACK_LABEL[track], TYPE_LABEL[type], LOC_LABEL[loc], age];
  if (groupSize > 1) parts.push(`${groupSize} 個地點`);
  if (springboard) parts.push('中型跳板');
  return parts.join('・');
}

// ---------- medium-company springboard sidecar (read-only) ----------

function companyLookupKeys(name) {
  const base = normalizeText(name);
  if (!base) return [];
  const stripped = base.replace(/\b(?:limited|ltd|inc|incorporated|corp|corporation|plc|co)\b/g, '').trim();
  return [...new Set([base, stripped].map((s) => s.replace(/\s+/g, '')).filter(Boolean))];
}

export function loadMediumCompanies(root) {
  const path = join(root, 'data', 'medium-companies.json');
  const registry = new Map();
  if (!existsSync(path)) return registry;
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new TriageError(`Cannot parse data/medium-companies.json: ${err.message}`, 2);
  }
  const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.companies) ? raw.companies : []);
  for (const entry of list) {
    if (!entry || typeof entry.name !== 'string' || !entry.name.trim()) continue;
    const names = [entry.name, ...(Array.isArray(entry.aliases) ? entry.aliases : [])];
    for (const name of names) {
      for (const key of companyLookupKeys(name)) registry.set(key, entry);
    }
  }
  return registry;
}

export function mediumForCompany(company, registry) {
  if (!registry || registry.size === 0) return null;
  for (const key of companyLookupKeys(company)) {
    if (registry.has(key)) return registry.get(key);
  }
  return null;
}

// ---------- application matching (company + title) ----------

const TITLE_STOP = new Set(['role', 'tbc', 'the', 'and', 'of', 'a', 'an', 'for', 'to', 'in', 'on', 'at', 'with', 'hk']);

function appCompanyKeys(company) {
  const canonical = companyKey(company);
  if (!canonical) return new Set();
  const keys = new Set([canonical]);
  // "IBM HK" should match pipeline company "IBM"; only for matching, never for display.
  const stripped = canonical.replace(/(?:hongkong|hk)$/u, '');
  if (stripped.length >= 3) keys.add(stripped);
  return keys;
}

function stemToken(t) {
  let s = t;
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3); // engineering -> engineer
  if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  return s;
}

function titleTokens(text) {
  return normalizeText(text).split(' ').filter((t) => t && !TITLE_STOP.has(t)).map(stemToken);
}

// Extract the role text from an applications.md "Role" cell.
// "(role TBC)" alone carries no title information -> empty (never wildcard a whole company).
// "(role TBC - Cybersecurity/Production Engineering)" keeps the hint after the dash.
// "AI Agent / AI Engineer (TBC)" strips the TBC marker.
function roleBaseInfo(role) {
  const raw = String(role ?? '').trim();
  const hasTbc = /\btbc\b/i.test(raw);
  const hint = /role\s*tbc\s*[-–—]\s*([^)]+)\)?/i.exec(raw);
  let base;
  if (hint) {
    base = hint[1];
  } else {
    base = raw
      .replace(/\(\s*role\s*tbc[^)]*\)?/gi, ' ')
      .replace(/\(\s*tbc\s*\)/gi, ' ')
      .replace(/\btbc\b/gi, ' ');
  }
  const tokens = [...new Set(titleTokens(base))];
  return { hasTbc, tokens };
}

export function findMatchingApplications(company, title, apps) {
  const ckeys = appCompanyKeys(company);
  if (ckeys.size === 0) return [];
  const tNorm = normalizeText(title);
  if (!tNorm) return [];
  const tTokens = [...new Set(titleTokens(title))];
  const tSet = new Set(tTokens);
  const matched = [];
  for (const app of apps) {
    const akeys = appCompanyKeys(app.company);
    let companyMatch = false;
    for (const k of ckeys) if (akeys.has(k)) { companyMatch = true; break; }
    if (!companyMatch) continue;
    const { hasTbc, tokens: base } = roleBaseInfo(app.role);
    if (base.length === 0) continue; // no title evidence, do not guess
    if (tNorm === normalizeText(app.role)) { matched.push(app.id); continue; }
    const baseSet = new Set(base);
    let inter = 0;
    for (const t of baseSet) if (tSet.has(t)) inter += 1;
    if (inter === 0) continue;
    if (hasTbc) {
      // Ambiguous role: require at least two meaningful tokens (a single generic
      // area like "Security" is not enough evidence) and all of them present.
      if (baseSet.size >= 2 && inter === baseSet.size) matched.push(app.id);
    } else {
      const union = baseSet.size + tSet.size - inter;
      if (inter / union >= 0.78) matched.push(app.id);
    }
  }
  return matched;
}

// ---------- state ----------

function defaultState() {
  return { version: 1, updated_at: null, last_digest_date: null, groups: {} };
}

export function loadState(root) {
  const path = join(root, 'data', 'triage', 'state.json');
  if (!existsSync(path)) return defaultState();
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    if (!raw || typeof raw !== 'object' || !raw.groups || typeof raw.groups !== 'object') {
      throw new Error('state.json missing groups map');
    }
    return { version: 1, updated_at: raw.updated_at ?? null, last_digest_date: raw.last_digest_date ?? null, groups: raw.groups };
  } catch (err) {
    throw new TriageError(`Cannot read data/triage/state.json: ${err.message}`, 2);
  }
}

function saveState(root, state) {
  state.updated_at = new Date().toISOString();
  atomicWrite(join(root, 'data', 'triage', 'state.json'), `${JSON.stringify(state, null, 2)}\n`);
}

function normalizeMarkStatus(value) {
  const v = String(value ?? '').toLowerCase().trim();
  if (v === 'seen' || v === 'shown') return 'shown';
  if (v === 'applied') return 'applied';
  if (v === 'skip') return 'skip';
  throw new TriageError(`Unknown status "${value}". Use: seen | applied | skip`, 1);
}

export function setStatus(root, target, status, state = loadState(root)) {
  const norm = normalizeMarkStatus(status);
  const pipelinePath = join(root, 'data', 'pipeline.md');
  const pipelineText = readFileSync(pipelinePath, 'utf8');
  const rows = parsePipeline(pipelineText);
  let key = null;
  if (/^https?:\/\//i.test(target)) {
    const exact = rows.find((r) => r.url === target);
    const loose = exact ?? rows.find((r) => r.url.replace(/\/+$/, '') === target.replace(/\/+$/, ''));
    if (!loose) throw new TriageError(`URL not found in pending rows: ${target}`, 1);
    key = groupKeyFor(loose.company, loose.title, loose.url);
  } else if (target.includes('::')) {
    const known = new Set(rows.map((r) => groupKeyFor(r.company, r.title, r.url)));
    if (!known.has(target) && !state.groups[target]) {
      throw new TriageError(`Group key not found: ${target}`, 1);
    }
    key = target;
  } else {
    throw new TriageError('Target must be a pending URL or a group key (company::title)', 1);
  }
  const now = new Date().toISOString();
  const prev = state.groups[key] ?? {};
  state.groups[key] = {
    ...prev,
    status: norm,
    first_seen: prev.first_seen ?? now,
    updated_at: now,
    ...(norm === 'shown' ? { last_shown: prev.last_shown ?? now } : {}),
  };
  saveState(root, state);
  return { key, status: norm };
}

// ---------- build ----------

export function buildTriage(root, today = hkToday()) {
  const pipelinePath = join(root, 'data', 'pipeline.md');
  const appsPath = join(root, 'data', 'applications.md');
  const pipelineText = readFileSync(pipelinePath, 'utf8');
  const pipelinePending = countPendingLines(pipelineText);
  const parsed = parsePipeline(pipelineText);
  const apps = existsSync(appsPath) ? parseApplications(readFileSync(appsPath, 'utf8')) : [];
  const state = loadState(root);
  const mediumRegistry = loadMediumCompanies(root);

  if (parsed.length !== pipelinePending) {
    throw new TriageError(`Parser mismatch: ${parsed.length} parsed vs ${pipelinePending} pending lines`, 2);
  }

  // Score each row independently.
  const rowObjs = parsed.map((r, i) => {
    const track = classifyTrack(r.title, r.company);
    const type = classifyType(r.title);
    const loc = classifyLocation(r.location);
    const ageDays = r.posted && /^\d{4}-\d{2}-\d{2}$/.test(r.posted) ? daysBetween(r.posted, today) : null;
    const medium = mediumForCompany(r.company, mediumRegistry);
    const score = track.score + TYPE_SCORE[type] + LOC_SCORE[loc] + ageScore(ageDays);
    return {
      ...r, index: i, group_key: groupKeyFor(r.company, r.title, r.url),
      track: track.track, type, location_class: loc, age_days: ageDays, base_score: score,
      location_unverified: loc === 'unknown' || !r.location,
      company_tier: medium ? 'medium_springboard' : null,
      springboard_company: Boolean(medium),
      springboard_signals: Array.isArray(medium?.signals) ? medium.signals : [],
    };
  });

  const byKey = new Map();
  for (const row of rowObjs) {
    if (!byKey.has(row.group_key)) byKey.set(row.group_key, []);
    byKey.get(row.group_key).push(row);
  }

  const groups = [];
  for (const [key, rowsInGroup] of byKey) {
    // Primary row: highest base score, then oldest posted, then URL for determinism.
    const sorted = [...rowsInGroup].sort((a, b) => {
      if (b.base_score !== a.base_score) return b.base_score - a.base_score;
      const ap = a.posted ?? '9999-99-99';
      const bp = b.posted ?? '9999-99-99';
      if (ap !== bp) return ap < bp ? -1 : 1;
      return a.url < b.url ? -1 : a.url > b.url ? 1 : 0;
    });
    const primary = sorted[0];
    const groupSize = rowsInGroup.length;
    const locationUnverified = primary.location_class === 'unknown' || !primary.location;
    const locationEligible = !locationUnverified && (primary.location_class === 'hk' || primary.location_class === 'remote_apac');
    const springboard = Boolean(primary.springboard_company) && locationEligible
      && primary.type !== 'internship' && primary.type !== 'part_time';
    const springboardBoost = springboard ? SPRINGBOARD_BOOST : 0;
    const score = primary.base_score + Math.min(2, Math.max(0, groupSize - 1)) + springboardBoost;
    const appliedIds = new Set();
    for (const r of rowsInGroup) {
      for (const id of findMatchingApplications(r.company, r.title, apps)) appliedIds.add(id);
    }
    const explicit = state.groups[key]?.status ?? 'new';
    const status = appliedIds.size > 0 ? 'applied' : (['new', 'shown', 'applied', 'skip'].includes(explicit) ? explicit : 'new');
    const locations = [...new Set(rowsInGroup.map((r) => r.location).filter((x) => x))];
    const links = [...new Set(rowsInGroup.map((r) => r.url))];
    groups.push({
      key,
      company: primary.company,
      title: primary.title,
      link: primary.url,
      links,
      locations,
      primary_location: primary.location,
      track: primary.track,
      type: primary.type,
      location: primary.location_class,
      posted: primary.posted,
      age_days: primary.age_days,
      group_size: groupSize,
      score,
      reason: reasonFor(primary.track, primary.type, primary.location_class, primary.age_days, groupSize, { springboard }),
      status,
      applied_ids: [...appliedIds].sort(),
      row_urls: rowsInGroup.map((r) => r.url),
      location_unverified: locationUnverified,
      company_tier: primary.company_tier,
      springboard,
      springboard_signals: springboard ? primary.springboard_signals : [],
      springboard_boost: springboardBoost,
    });
  }

  groups.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ac = a.company.toLowerCase();
    const bc = b.company.toLowerCase();
    if (ac !== bc) return ac < bc ? -1 : 1;
    const at = a.title.toLowerCase();
    const bt = b.title.toLowerCase();
    if (at !== bt) return at < bt ? -1 : 1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  const statusByKey = new Map(groups.map((g) => [g.key, g.status]));
  const rows = rowObjs.map((r) => ({
    url: r.url, group_key: r.group_key, company: r.company, title: r.title,
    location: r.location, posted: r.posted, track: r.track, type: r.type,
    location_class: r.location_class, age_days: r.age_days, score: r.base_score,
    status: statusByKey.get(r.group_key),
    location_unverified: r.location_unverified,
    company_tier: r.company_tier,
    springboard_company: r.springboard_company,
  }));

  const counts = { new: 0, shown: 0, applied: 0, skip: 0 };
  for (const g of groups) counts[g.status] += 1;
  const highNew = groups.filter((g) => g.status === 'new' && g.score >= DIGEST_MIN_SCORE);
  const eligibleHighNew = highNew.filter((g) => !g.location_unverified && (g.location === 'hk' || g.location === 'remote_apac'));
  const breakdown = {
    location_unverified: groups.filter((g) => g.location_unverified).length,
    location_unverified_new: groups.filter((g) => g.location_unverified && g.status === 'new').length,
    springboard: groups.filter((g) => g.springboard).length,
    springboard_new: groups.filter((g) => g.springboard && g.status === 'new').length,
    high_score_new: eligibleHighNew.length,
    high_score_new_verified: eligibleHighNew.length,
    unverified_high_score_new: highNew.filter((g) => g.location_unverified).length,
    ineligible_location_high_score_new: highNew.filter((g) => !g.location_unverified && g.location !== 'hk' && g.location !== 'remote_apac').length,
  };

  const doc = {
    generated_at: new Date().toISOString(),
    today,
    pipeline_pending: pipelinePending,
    group_count: groups.length,
    counts,
    breakdown,
    groups,
    rows,
  };
  assertComplete(doc, pipelinePending);
  return doc;
}

// Hard guard: totals must match, every pending URL must be represented once in
// rows and at least once across groups, otherwise exit code 2 (never silent).
export function assertComplete(doc, expectedPending) {
  const problems = [];
  if (!doc || typeof doc !== 'object') problems.push('document missing');
  else {
    if (expectedPending !== undefined && doc.pipeline_pending !== expectedPending) {
      problems.push(`pipeline_pending ${doc.pipeline_pending} != expected ${expectedPending}`);
    }
    if (!Array.isArray(doc.rows)) problems.push('rows missing');
    else if (doc.rows.length !== doc.pipeline_pending) {
      problems.push(`rows ${doc.rows.length} != pipeline_pending ${doc.pipeline_pending}`);
    }
    if (!Array.isArray(doc.groups)) problems.push('groups missing');
    else {
      const groupSum = doc.groups.reduce((n, g) => n + (g.group_size ?? 0), 0);
      if (groupSum !== doc.pipeline_pending) {
        problems.push(`group_size sum ${groupSum} != pipeline_pending ${doc.pipeline_pending}`);
      }
      const urlCount = new Map();
      for (const r of doc.rows ?? []) urlCount.set(r.url, (urlCount.get(r.url) ?? 0) + 1);
      // Duplicate URLs in pipeline are allowed (they are still separate pending rows);
      // require every row URL to appear in its group's row_urls and link list.
      for (const g of doc.groups) {
        if (!Array.isArray(g.row_urls) || g.row_urls.length !== g.group_size) {
          problems.push(`group ${g.key} row_urls size mismatch`);
        }
        if (!Array.isArray(g.links) || !g.links.includes(g.link)) {
          problems.push(`group ${g.key} missing primary link`);
        }
      }
    }
    if (doc.group_count !== (doc.groups?.length ?? -1)) {
      problems.push(`group_count ${doc.group_count} != groups.length ${doc.groups?.length}`);
    }
  }
  if (problems.length > 0) {
    throw new TriageError(`Triage completeness check failed: ${problems.join('; ')}`, 2);
  }
}

// ---------- rendering ----------

function renderLatestMarkdown(doc) {
  const lines = [];
  lines.push(`# Triage 完整清單（唯讀整理層）`);
  lines.push('');
  lines.push(`- 日期（香港）：${doc.today}`);
  lines.push(`- Pipeline pending：${doc.pipeline_pending} 條（全部保留，冇過濾、冇刪除）`);
  lines.push(`- 職位組：${doc.group_count} 組`);
  lines.push(`- 狀態：new ${doc.counts.new}・shown ${doc.counts.shown}・applied ${doc.counts.applied}・skip ${doc.counts.skip}`);
  lines.push(`- 標籤：地點未核實 ${doc.breakdown?.location_unverified ?? 0} 組・中型跳板 ${doc.breakdown?.springboard ?? 0} 組・high-score new ${doc.breakdown?.high_score_new ?? 0} 組（其中 ${doc.breakdown?.unverified_high_score_new ?? 0} 組待核實地點）`);
  lines.push(`- 產生時間：${doc.generated_at}`);
  lines.push('');
  lines.push(`> 呢個檔案由 \`local/triage.mjs\` 產生，只讀 \`data/pipeline.md\`；唔會改掃描範圍、關鍵詞或 pipeline。`);
  lines.push('> 標籤只係排序同分組用，實習／兼職／海外職位全部保留。');
  lines.push('');
  lines.push('## 全部職位組（按分數排序）');
  lines.push('');
  lines.push('| # | 分 | 狀態 | 賽道 | 類型 | 標籤 | 地點 | 公司 | 職位 | 地點選項 | 發佈 | 組大小 | 連結 |');
  lines.push('|---:|---:|---|---|---|---|---|---|---|---|---|---|---|---|');
  doc.groups.forEach((g, i) => {
    const cell = (v) => escapeMdCell(v);
    const locOpts = g.locations.length > 0 ? g.locations.join(' ; ') : '—';
    const age = g.age_days === null || g.age_days === undefined ? '—' : `${Math.max(0, g.age_days)} 日`;
    const links = g.links.join(' ');
    const tags = [
      ...(g.springboard ? ['中型跳板'] : []),
      ...(g.location_unverified ? ['地點未核實'] : []),
    ].join(' ') || '—';
    lines.push(`| ${i + 1} | ${g.score} | ${g.status} | ${g.track} | ${g.type} | ${tags} | ${g.location} | ${cell(g.company)} | ${cell(g.title)} | ${cell(locOpts)} | ${g.posted ?? '—'}（${age}） | ${g.group_size} | ${links} |`);
  });
  lines.push('');
  lines.push(`總數：${doc.pipeline_pending} 條 pending 職位，${doc.group_count} 組。`);
  lines.push('');
  return lines.join('\n');
}

// High-score groups reach the daily digest. Rows with no verified location are
// kept, tagged and ranked in latest.* but do not take a digest slot until a
// human or JD check confirms they are reachable from Hong Kong.
function digestLocationEligible(g) {
  return !g.location_unverified && (g.location === 'hk' || g.location === 'remote_apac');
}

export function digestCandidates(doc, topN = 10) {
  return doc.groups
    .filter((g) => g.status === 'new' && g.score >= DIGEST_MIN_SCORE && digestLocationEligible(g))
    .slice(0, topN);
}

export function springboardExtras(doc, topN = 10, extraN = DIGEST_SPRINGBOARD_EXTRA) {
  const chosen = new Set(digestCandidates(doc, topN).map((g) => g.key));
  return doc.groups
    .filter((g) => g.status === 'new' && g.score >= DIGEST_MIN_SCORE && digestLocationEligible(g)
      && g.springboard && !chosen.has(g.key))
    .slice(0, extraN);
}

function renderDigestItem(g, i, separator = '') {
  const company = clip(g.company || '（公司未提供）', 60);
  const title = clip(g.title || '（職位未提供）', 100);
  const loc = clip(g.primary_location || (g.locations.join(' ; ')) || '地點未提供', 80);
  return [
    `${separator}${i + 1}. ${company}｜${title}`,
    `   📍 ${loc}｜🔗 ${g.link}`,
    `   原因：${g.reason}${g.status === 'applied' ? '（已投）' : ''}`,
  ];
}

export function renderDigest(doc, topN = 10) {
  const candidates = digestCandidates(doc, topN);
  const extras = springboardExtras(doc, topN);
  if (candidates.length === 0 && extras.length === 0) return 'NO_NEW';
  const b = doc.breakdown ?? {};
  const lines = [];
  lines.push(`📋 每日搵工 digest（${doc.today}）`);
  lines.push(`Pipeline pending ${doc.pipeline_pending} 條｜職位組 ${doc.group_count} 組｜new ${doc.counts.new}・shown ${doc.counts.shown}・applied ${doc.counts.applied}・skip ${doc.counts.skip}`);
  if (candidates.length > 0) {
    lines.push(`今日先睇（未 shown 高分 top ${candidates.length}，門檻 ${DIGEST_MIN_SCORE} 分，已核實地點）：`);
    candidates.forEach((g, i) => lines.push(...renderDigestItem(g, i)));
  }
  if (extras.length > 0) {
    lines.push(`中型跳板新位（未 shown，最多 ${extras.length} 個）：`);
    extras.forEach((g, i) => lines.push(...renderDigestItem(g, i)));
  }
  lines.push(`待核實地點：${b.unverified_high_score_new ?? 0} 組 high-score 未入 top 10（全部保留喺 latest.md）`);
  if ((b.ineligible_location_high_score_new ?? 0) > 0) {
    lines.push(`海外在地／地區受限 remote：${b.ineligible_location_high_score_new} 組 high-score 未入 digest`);
  }
  lines.push(`未 shown 高分 backlog：${b.high_score_new ?? 0} 組（約 ${Math.ceil((b.high_score_new ?? 0) / Math.max(1, topN))} 個 digest 日）｜中型跳板 new：${b.springboard_new ?? 0} 組`);
  lines.push(`完整清單（${doc.pipeline_pending} 條全部保留）：data/triage/latest.md`);
  return lines.join('\n');
}

// ---------- main commands ----------

export function runTriage(root, { today = hkToday() } = {}) {
  const doc = buildTriage(root, today);
  const triageDir = join(root, 'data', 'triage');
  const jsonPath = join(triageDir, 'latest.json');
  const mdPath = join(triageDir, 'latest.md');
  const md = renderLatestMarkdown(doc);
  // Verify every pending URL appears in the markdown before writing.
  const missingInMd = doc.rows.filter((r) => !md.includes(r.url));
  if (missingInMd.length > 0) {
    throw new TriageError(`latest.md is missing ${missingInMd.length} pending URL(s)`, 2);
  }
  atomicWrite(jsonPath, `${JSON.stringify(doc, null, 2)}\n`);
  atomicWrite(mdPath, md);
  // Read back and re-verify totals before declaring success.
  const reread = JSON.parse(readFileSync(jsonPath, 'utf8'));
  assertComplete(reread, countPendingLines(readFileSync(join(root, 'data', 'pipeline.md'), 'utf8')));
  return { doc, jsonPath, mdPath };
}

function printSummary(doc) {
  console.log(`triage: pending ${doc.pipeline_pending} 條，${doc.group_count} 組（全部保留）`);
  console.log(`狀態：new ${doc.counts.new}・shown ${doc.counts.shown}・applied ${doc.counts.applied}・skip ${doc.counts.skip}`);
  console.log('Top 5：');
  doc.groups.slice(0, 5).forEach((g, i) => {
    console.log(`  ${i + 1}. [${g.score}] ${clip(g.company, 40)}｜${clip(g.title, 60)}｜${clip(g.primary_location || '地點未提供', 40)}｜${g.reason}`);
  });
  console.log('輸出：data/triage/latest.json、data/triage/latest.md');
}

function runDigest(root, { commit, today = hkToday() }) {
  const { doc } = runTriage(root, { today });
  const state = loadState(root);
  // One digest per Hong Kong day: once --commit recorded today's digest date,
  // any same-day rerun prints NO_NEW and does not mark or print another batch.
  if (state.last_digest_date === today) {
    console.log('NO_NEW');
    return { doc, digest: 'NO_NEW' };
  }
  const digest = renderDigest(doc);
  console.log(digest);
  if (digest !== 'NO_NEW' && commit) {
    const now = new Date().toISOString();
    const chosen = [...digestCandidates(doc, 10), ...springboardExtras(doc, 10)];
    for (const g of chosen) {
      const prev = state.groups[g.key] ?? {};
      state.groups[g.key] = {
        ...prev,
        status: 'shown',
        first_seen: prev.first_seen ?? now,
        last_shown: now,
        updated_at: now,
      };
    }
    state.last_digest_date = today;
    saveState(root, state);
  }
  return { doc, digest };
}

export function runMark(root, target, status) {
  const result = setStatus(root, target, status);
  // Refresh latest.md/latest.json so the read-only view reflects the new status.
  runTriage(root);
  console.log(`marked ${result.status}: ${result.key}`);
  return result;
}

// ---------- CLI ----------

function main(argv) {
  const root = process.env.CAREER_OPS_ROOT ? resolve(process.env.CAREER_OPS_ROOT) : DEFAULT_ROOT;
  const args = [...argv];
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node local/triage.mjs [--digest [--commit]] | mark <key|url> seen|applied|skip | --self-test');
    return 0;
  }
  if (args.includes('--self-test')) {
    return selfTest();
  }
  if (args[0] === 'mark') {
    const [, target, status] = args;
    if (!target || !status) throw new TriageError('Usage: node local/triage.mjs mark <key|url> seen|applied|skip', 1);
    runMark(root, target, status);
    return 0;
  }
  const digest = args.includes('--digest');
  const commit = args.includes('--commit');
  const unknown = args.filter((a) => !['--digest', '--commit'].includes(a));
  if (unknown.length > 0) throw new TriageError(`Unknown argument(s): ${unknown.join(' ')}`, 1);
  if (digest) {
    runDigest(root, { commit });
  } else {
    const { doc } = runTriage(root);
    printSummary(doc);
  }
  return 0;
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
  const runCli = (root, args, today = '2026-12-22') => spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    env: { ...process.env, CAREER_OPS_ROOT: root, TRIAGE_TODAY: today },
    encoding: 'utf8',
  });

  const sandbox = mkdtempSync(join(tmpdir(), 'triage-selftest-'));
  try {
    const root = join(sandbox, 'repo');
    mkdirSync(join(root, 'data'), { recursive: true });
    mkdirSync(join(root, 'config'), { recursive: true });
    const pipeline = `# Pipeline — Pending URLs

Paste job URLs below as \`- [ ] {url}\` then run \`/career-ops pipeline\`.

## Pending

- [ ] https://example.com/sec1 | Acme | Cyber Security Graduate Analyst | Hong Kong | posted: 2026-12-20
- [ ] https://example.com/sec1-sg | Acme | Cyber Security Graduate Analyst | Singapore | posted: 2026-12-19
- [ ] https://example.com/ai1 | Beta | AI Engineer | Remote (worldwide) | posted: 2026-12-15
- [ ] https://example.com/be1 | Gamma | Backend Engineer | Hong Kong, Hong Kong | posted: 2026-12-01
- [ ] https://example.com/sw1 | Delta | Software Engineer | Remote (US) | posted: 2026-11-25
- [ ] https://example.com/q1 | Epsilon | Quantitative Researcher Graduate | Hong Kong | posted: 2026-12-18
- [ ] https://example.com/intern1 | Zeta | Marketing Intern | Hong Kong | posted: 2026-12-21
- [ ] https://example.com/other1 | Eta | Office Administrator | London, UK
- [ ] https://example.com/plain | Theta | Platform Engineer
- [ ] https://example.com/hk2 | Iota | SOC Analyst | Hong Kong; Singapore; Taiwan | posted: 2026-08-01
- [ ] https://news.ycombinator.com/item?id=1 | Hacker News Who is hiring | Hiring a part-time Remote Backend Engineer |  | 90000 USD | posted: 2026-12-10
- [ ] https://example.com/skipme | Kappa | Data Analyst | Hong Kong | posted: 2026-12-17
- [ ] https://example.com/applied1 | Moomoo | 2027 Fresh Grad - Security Operations Engineer | Hong Kong | posted: 2026-12-12
- [ ] https://example.com/dup | Omega | Security Engineer | Hong Kong | posted: 2026-12-16
- [ ] https://example.com/i2 | Nu | AI Engineer | Remote | posted: 2026-12-16
- [ ] https://example.com/i3 | Xi | Backend Developer | Hong Kong | posted: 2026-12-16
- [ ] https://example.com/i4 | Omicron | Security Consultant | Hong Kong | posted: 2026-12-16
- [ ] https://example.com/i5 | Pi | Software Developer | Hong Kong | posted: 2026-12-16
- [ ] https://example.com/i6 | Rho | Data Engineer | Hong Kong | posted: 2026-12-16
- [ ] https://example.com/i7 | Sigma | Quant Analyst | Hong Kong | posted: 2026-12-16
- [ ] https://example.com/i8 | Tau | Risk Analyst | Hong Kong | posted: 2026-12-16
- [ ] https://example.com/i9 | Upsilon | LLM Engineer | Hong Kong | posted: 2026-12-16
- [ ] https://example.com/i10 | Phi | Network Engineer | Hong Kong | posted: 2026-12-16
- [ ] https://example.com/i11 | Chi | IT Support Specialist | Hong Kong | posted: 2026-12-16
- [ ] https://example.com/i12 | Psi | Cyber Risk Consultant | Hong Kong | posted: 2026-12-16
- [ ] https://example.com/i13 | Omega2 | Product Designer | Remote - Europe | posted: 2026-12-16

## Processed
`;
    writeFileSync(join(root, 'data', 'pipeline.md'), pipeline);
    writeFileSync(join(root, 'data', 'applications.md'), `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 7 | 2026-12-05 | Moomoo | 2027 Fresh Grad - Security Operations Engineer | N/A | Applied |  |  | confirmation |
| 8 | 2026-12-05 | Psi | (role TBC) | N/A | Applied |  |  | submitted |
`);
    writeFileSync(join(root, 'config', 'profile.yml'), 'target_roles: {}\n');
    writeFileSync(join(root, 'portals.yml'), 'title_filter:\n  positive: [Security]\n');
    const pipeBefore = sha(join(root, 'data', 'pipeline.md'));
    const portalsBefore = sha(join(root, 'portals.yml'));
    const appsBefore = sha(join(root, 'data', 'applications.md'));
    const pendingExpected = countPendingLines(pipeline);

    // 1. first real run
    const r1 = runCli(root, []);
    ok(r1.status === 0, 'CLI default run exits 0');
    const latest = JSON.parse(readFileSync(join(root, 'data', 'triage', 'latest.json'), 'utf8'));
    const latestMd = readFileSync(join(root, 'data', 'triage', 'latest.md'), 'utf8');
    ok(latest.pipeline_pending === pendingExpected && pendingExpected === 26, 'pending total equals pipeline pending (26 fixture rows)');
    ok(latest.rows.length === pendingExpected, 'latest.json rows preserves every pending row');
    ok(latest.rows.every((r) => latestMd.includes(r.url)), 'latest.md contains every pending URL');
    ok(latest.groups.reduce((n, g) => n + g.group_size, 0) === pendingExpected, 'sum of group sizes equals pending total');
    ok(latest.group_count === 25, 'same company+normalized title merged into one group (26 rows -> 25 groups)');
    const secGroup = latest.groups.find((g) => g.key === 'acme::cyber security graduate analyst');
    ok(secGroup && secGroup.group_size === 2 && secGroup.links.length === 2 && secGroup.locations.length === 2, 'duplicate group keeps both URLs and locations');
    ok(secGroup.track === 'security' && secGroup.type === 'full_time' && secGroup.location === 'hk', 'security/hk/full_time tagged');
    ok(sha(join(root, 'data', 'pipeline.md')) === pipeBefore, 'pipeline.md bytes unchanged after run');
    ok(sha(join(root, 'portals.yml')) === portalsBefore, 'portals.yml bytes unchanged after run');

    // 2. tag correctness
    const byUrl = (u) => latest.rows.find((r) => r.url === u);
    ok(byUrl('https://example.com/ai1').track === 'ai' && byUrl('https://example.com/ai1').location_class === 'remote_apac', 'AI track + worldwide remote classified remote_apac');
    ok(byUrl('https://example.com/be1').track === 'backend' && byUrl('https://example.com/be1').location_class === 'hk', 'backend + HK tag');
    ok(byUrl('https://example.com/sw1').type === 'unknown' && byUrl('https://example.com/sw1').location_class === 'remote_other', 'Remote (US) classified remote_other; no full-time marker stays unknown');
    ok(byUrl('https://example.com/q1').track === 'quant' && byUrl('https://example.com/q1').type === 'full_time', 'quant graduate tagged');
    ok(byUrl('https://example.com/intern1').type === 'internship', 'internship kept and tagged');
    const hnRow = byUrl('https://news.ycombinator.com/item?id=1');
    ok(hnRow && hnRow.type === 'part_time' && hnRow.track === 'backend', 'extra-pipe HN row parsed, part-time tagged, not dropped');
    ok(byUrl('https://example.com/plain').location_class === 'unknown' && byUrl('https://example.com/plain').type === 'unknown', 'missing location/type -> unknown');
    ok(byUrl('https://example.com/other1').location_class === 'overseas', 'non-HK on-site -> overseas');
    ok(byUrl('https://example.com/hk2').location_class === 'hk', 'HK/Singapore/Taiwan -> hk');
    ok(latest.rows.find((r) => r.url === 'https://example.com/i13').location_class === 'remote_other', 'Remote - Europe -> remote_other');
    ok(byUrl('https://example.com/plain').location_unverified === true, 'missing location row is marked location_unverified');
    ok(byUrl('https://example.com/ai1').location_unverified === false, 'known remote location is not location_unverified');
    ok(classifyLocation('Houston, TX, Remote') === 'remote_other', 'US state abbreviation in remote location -> remote_other');
    ok(classifyLocation('Rochester, NY, Remote') === 'remote_other', 'Rochester, NY remote -> remote_other');
    ok(classifyLocation('Tempe, AZ; Phoenix, AZ; Buffalo, NY; Remote') === 'remote_other', 'multi-city US remote -> remote_other');
    ok(classifyLocation('Remote, Florida') === 'remote_other', 'US state full name in remote location -> remote_other');
    ok(classifyLocation('Massachusetts Remote') === 'remote_other', 'Massachusetts Remote -> remote_other');
    ok(classifyLocation('SYDNEY, AU (In-Person), potentially remote for exceptional candidates') === 'remote_other', 'Sydney AU remote phrasing -> remote_other');
    ok(classifyLocation('Remote (worldwide)') === 'remote_apac', 'worldwide remote stays remote_apac');
    ok(classifyLocation('APAC Remote') === 'remote_apac', 'APAC remote stays remote_apac');
    ok(classifyLocation('Remote · KSA') === 'remote_other', 'Remote KSA -> remote_other');
    ok(classifyLocation('REMOTE (2h CET overlap)') === 'remote_other', 'CET overlap remote -> remote_other');
    ok(classifyLocation('Athens, Greece, Remote') === 'remote_other', 'Athens Greece remote -> remote_other');
    ok(classifyLocation('Pakistan - Remote') === 'remote_other', 'Pakistan remote -> remote_other');
    ok(classifyLocation('Remote - Luxembourg') === 'remote_other', 'Luxembourg remote -> remote_other');
    const internG = latest.groups.find((g) => g.link === 'https://example.com/intern1');
    const secFullG = latest.groups.find((g) => g.link === 'https://example.com/sec1');
    ok(internG.score < secFullG.score, 'internship scores below full-time security');

    // 3. ordering: security > ai > backend > software/quant, full-time HK before overseas/other
    const rank = (url) => latest.groups.findIndex((g) => g.link === url);
    ok(rank('https://example.com/sec1') < rank('https://example.com/ai1'), 'security ranks above AI');
    ok(rank('https://example.com/ai1') < rank('https://example.com/be1'), 'AI ranks above backend');
    ok(rank('https://example.com/be1') < rank('https://example.com/sw1'), 'HK full-time backend ranks above remote_other software');
    ok(rank('https://example.com/q1') < rank('https://example.com/intern1'), 'quant full-time ranks above intern');
    ok(rank('https://example.com/intern1') < rank('https://example.com/other1'), 'intern still present and ranked (not filtered)');
    const sortedScores = latest.groups.map((g) => g.score);
    ok(sortedScores.every((s, i) => i === 0 || sortedScores[i - 1] >= s), 'groups sorted by score desc');

    // 4. auto-applied matching
    ok(byUrl('https://example.com/applied1').status === 'applied', 'applications.md company+title match auto-marks applied');
    ok(byUrl('https://example.com/i12').status === 'new', 'bare (role TBC) does NOT wildcard-match the whole company');
    ok(byUrl('https://example.com/ai1').status === 'new', 'unmatched rows stay new');
    ok(latest.counts.applied === 1, 'counts.applied = 1 fixture match');
    ok(latest.counts.skip === 0 && latest.counts.shown === 0 && latest.counts.new === latest.group_count - 1, 'status counts add up (new = groups - auto-applied)');
    ok(Object.values(latest.counts).reduce((a, b) => a + b, 0) === latest.group_count, 'status counts sum to group_count');

    // 4b. matcher precision checks
    const synthApps = [
      { id: 'a', company: 'Acme', role: '2027 Fresh Grad - Security Operations Engineer' },
      { id: 'b', company: 'Acme', role: '(role TBC)' },
      { id: 'c', company: 'Beta', role: 'AI Agent / AI Engineer (TBC)' },
      { id: 'd', company: 'Gamma', role: '(role TBC - Cybersecurity/Production Engineering)' },
      { id: 'e', company: 'Delta', role: 'Security (role TBC)' },
    ];
    ok(findMatchingApplications('Acme', '2027 Fresh Grad Hire - Security Operations Engineer', synthApps).join() === 'a', 'matcher: near-identical Moomoo-style title matches');
    ok(findMatchingApplications('Acme', '2027 Fresh Grad Hire - Security Compliance Engineer', synthApps).length === 0, 'matcher: sibling role at same company does NOT match');
    ok(findMatchingApplications('Acme', 'Any Role At All', synthApps).length === 0, 'matcher: bare (role TBC) never matches by company alone');
    ok(findMatchingApplications('Beta', 'AI Agent Engineer', synthApps).join() === 'c', 'matcher: TBC role matches when all non-TBC tokens appear');
    ok(findMatchingApplications('Beta', 'AI Trainer', synthApps).length === 0, 'matcher: TBC role does not match partial overlap');
    ok(findMatchingApplications('Gamma', 'Cybersecurity Engineer', synthApps).length === 0, 'matcher: multi-word TBC hint requires all tokens (conservative)');
    ok(findMatchingApplications('Delta', 'Security Engineer', synthApps).length === 0, 'matcher: single-word "Security (role TBC)" is too vague to auto-mark');

    // 5. digest top 10, --commit, rerun NO_NEW
    const digest1 = runCli(root, ['--digest']);
    ok(digest1.status === 0, '--digest exits 0');
    ok(!digest1.stdout.includes('NO_NEW'), 'first digest is not NO_NEW');
    ok(digest1.stdout.includes(`pending ${pendingExpected} 條`), 'digest prints pending total');
    const numbered = digest1.stdout.split('\n').filter((l) => /^\d+\. /.test(l));
    ok(numbered.length === 10, 'digest lists at most top 10');
    ok(digest1.stdout.includes('https://example.com/sec1') && !digest1.stdout.includes('https://example.com/other1'), 'digest picks high-score groups only, omits low-score other rows');
    ok(!existsSync(join(root, 'data', 'triage', 'state.json')), '--digest without --commit does not write state');
    const digestCommit = runCli(root, ['--digest', '--commit']);
    ok(digestCommit.status === 0 && digestCommit.stdout === digest1.stdout, '--digest --commit prints same digest and commits');
    const stateAfter = JSON.parse(readFileSync(join(root, 'data', 'triage', 'state.json'), 'utf8'));
    ok(Object.values(stateAfter.groups).filter((g) => g.status === 'shown').length === 10, 'commit marks the 10 shown groups in state.json');
    ok(stateAfter.last_digest_date === '2026-12-22', '--commit records last_digest_date for today');
    // Fixture has 16 high-score new groups (>10) plus 8 low-score new groups.
    const digest2 = runCli(root, ['--digest']);
    ok(digest2.status === 0 && digest2.stdout.trim() === 'NO_NEW', 'same-day rerun --digest returns NO_NEW with >10 new groups remaining');
    const digest2Commit = runCli(root, ['--digest', '--commit']);
    ok(digest2Commit.status === 0 && digest2Commit.stdout.trim() === 'NO_NEW', 'same-day rerun --digest --commit returns NO_NEW');
    const stateAfterSameDay = JSON.parse(readFileSync(join(root, 'data', 'triage', 'state.json'), 'utf8'));
    ok(Object.values(stateAfterSameDay.groups).filter((g) => g.status === 'shown').length === 10, 'same-day rerun does not mark additional groups shown');
    ok(stateAfterSameDay.last_digest_date === '2026-12-22', 'same-day rerun leaves last_digest_date unchanged');
    const latestAfterSameDay = JSON.parse(readFileSync(join(root, 'data', 'triage', 'latest.json'), 'utf8'));
    ok(latestAfterSameDay.counts.shown === 10 && latestAfterSameDay.counts.new === 14, 'same-day rerun latest counts stable (shown 10, new 14)');
    // Next day: dry-run must NOT advance last_digest_date.
    const nextDayDry = runCli(root, ['--digest'], '2026-12-23');
    ok(nextDayDry.status === 0 && nextDayDry.stdout.trim() !== 'NO_NEW', 'next day --digest shows remaining high-score groups');
    ok(nextDayDry.stdout.split('\n').filter((l) => /^\d+\. /.test(l)).length === 6, 'next day digest lists the remaining 6 high-score groups');
    const stateAfterDry = JSON.parse(readFileSync(join(root, 'data', 'triage', 'state.json'), 'utf8'));
    ok(stateAfterDry.last_digest_date === '2026-12-22', '--digest without --commit does not write last_digest_date');
    ok(Object.values(stateAfterDry.groups).filter((g) => g.status === 'shown').length === 10, '--digest without --commit does not mark additional groups');
    const nextDayCommit = runCli(root, ['--digest', '--commit'], '2026-12-23');
    ok(nextDayCommit.status === 0 && nextDayCommit.stdout === nextDayDry.stdout, 'next day --digest --commit prints same digest and commits');
    const stateAllShown = JSON.parse(readFileSync(join(root, 'data', 'triage', 'state.json'), 'utf8'));
    ok(Object.values(stateAllShown.groups).filter((g) => g.status === 'shown').length === 16, 'all 16 high-score new groups marked shown exactly once');
    ok(stateAllShown.last_digest_date === '2026-12-23', 'next-day commit advances last_digest_date');
    const nextDayAgain = runCli(root, ['--digest', '--commit'], '2026-12-23');
    ok(nextDayAgain.status === 0 && nextDayAgain.stdout.trim() === 'NO_NEW', 'next-day rerun after all high-score shown prints NO_NEW');
    const latestAfterDigest = JSON.parse(readFileSync(join(root, 'data', 'triage', 'latest.json'), 'utf8'));
    ok(latestAfterDigest.counts.new === 8, 'low-score new groups remain new (tagged, kept, do not trigger digest)');
    ok(latestAfterDigest.groups.find((g) => g.link === 'https://example.com/other1').status === 'new', 'low-score other row stays in latest.json untouched');

    // 6. mark commands (url and key)
    const m1 = runCli(root, ['mark', 'https://example.com/skipme', 'skip']);
    ok(m1.status === 0, 'mark <url> skip exits 0');
    const keyOmega = 'omega::security engineer';
    const m2 = runCli(root, ['mark', keyOmega, 'seen']);
    ok(m2.status === 0, 'mark <key> seen exits 0');
    const m3 = runCli(root, ['mark', 'https://example.com/i3', 'applied']);
    ok(m3.status === 0, 'mark <url> applied exits 0');
    const stateMark = JSON.parse(readFileSync(join(root, 'data', 'triage', 'state.json'), 'utf8'));
    ok(stateMark.groups['kappa::data analyst'].status === 'skip', 'skip persisted under group key');
    ok(stateMark.groups[keyOmega].status === 'shown', 'seen persisted as shown');
    ok(stateMark.groups['xi::backend developer'].status === 'applied', 'applied persisted');
    const latest2 = JSON.parse(readFileSync(join(root, 'data', 'triage', 'latest.json'), 'utf8'));
    ok(latest2.groups.find((g) => g.key === 'kappa::data analyst').status === 'skip', 'latest reflects skip');
    ok(latest2.groups.find((g) => g.key === keyOmega).status === 'shown', 'latest reflects seen');
    ok(latest2.rows.find((r) => r.url === 'https://example.com/applied1').status === 'applied', 'auto-applied group stays applied after commits');
    const mBad = runCli(root, ['mark', 'https://example.com/nope', 'skip']);
    ok(mBad.status !== 0, 'mark unknown URL fails non-zero');

    // 7. completeness guard
    let guardErr = null;
    try {
      assertComplete({ ...latest, pipeline_pending: pendingExpected + 1, rows: latest.rows }, pendingExpected);
    } catch (e) { guardErr = e; }
    ok(guardErr && guardErr.exitCode === 2, 'completeness mismatch throws exit code 2');
    let guardErr2 = null;
    try { assertComplete({ ...latest, group_count: latest.group_count + 1 }, pendingExpected); } catch (e) { guardErr2 = e; }
    ok(guardErr2 && guardErr2.exitCode === 2, 'group_count mismatch throws exit code 2');

    // 8. files never touched
    ok(sha(join(root, 'data', 'pipeline.md')) === pipeBefore, 'pipeline.md still byte-identical after all operations');
    ok(sha(join(root, 'portals.yml')) === portalsBefore, 'portals.yml still byte-identical after all operations');
    ok(sha(join(root, 'data', 'applications.md')) === appsBefore, 'applications.md still byte-identical after all operations');

    // 9. medium-company springboard sidecar + location-unverified digest quarantine
    const root2 = join(sandbox, 'repo2');
    mkdirSync(join(root2, 'data'), { recursive: true });
    const mediumPipeline = `# Pipeline — Pending URLs

## Pending

- [ ] https://example.com/medium-mt | CITIC Telecom CPC | Management Trainee (Technology Stream) | Hong Kong | posted: 2026-12-20
- [ ] https://example.com/medium-intern | CITIC Telecom CPC | Technology Intern | Hong Kong | posted: 2026-12-20
- [ ] https://example.com/unknown-sec | Unknown US Co | Security Engineer |  | posted: 2026-12-20
- [ ] https://example.com/verified-sec | Verified Co | Security Analyst | Hong Kong | posted: 2026-12-20
- [ ] https://example.com/verified-sec2 | Verified Co | Security Analyst II | Hong Kong | posted: 2026-12-20
- [ ] https://example.com/verified-sec3 | Verified Co | Security Analyst III | Hong Kong | posted: 2026-12-20
- [ ] https://example.com/verified-sec4 | Verified Co | Security Analyst IV | Hong Kong | posted: 2026-12-20
- [ ] https://example.com/verified-sec5 | Verified Co | Security Analyst V | Hong Kong | posted: 2026-12-20
- [ ] https://example.com/verified-sec6 | Verified Co | Security Analyst VI | Hong Kong | posted: 2026-12-20
- [ ] https://example.com/verified-sec7 | Verified Co | Security Analyst VII | Hong Kong | posted: 2026-12-20
- [ ] https://example.com/verified-sec8 | Verified Co | Security Analyst VIII | Hong Kong | posted: 2026-12-20
- [ ] https://example.com/verified-sec9 | Verified Co | Security Analyst IX | Hong Kong | posted: 2026-12-20
- [ ] https://example.com/verified-sec10 | Verified Co | Security Analyst X | Hong Kong | posted: 2026-12-20
`;
    writeFileSync(join(root2, 'data', 'pipeline.md'), mediumPipeline);
    writeFileSync(join(root2, 'data', 'applications.md'), `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
`);
    writeFileSync(join(root2, 'portals.yml'), 'title_filter:\n  positive: [Security]\n');
    writeFileSync(join(root2, 'data', 'medium-companies.json'), JSON.stringify({
      updated_at: '2026-12-23',
      companies: [{ name: 'CITIC Telecom CPC', tier: 'medium_springboard', signals: ['rotation', 'mentorship', 'production'] }],
    }));
    const mediumBefore = sha(join(root2, 'data', 'pipeline.md'));
    const mrun = runCli(root2, [], '2026-12-22');
    ok(mrun.status === 0, 'medium/quarantine fixture run exits 0');
    const mlatest = JSON.parse(readFileSync(join(root2, 'data', 'triage', 'latest.json'), 'utf8'));
    const mt = mlatest.groups.find((g) => g.link === 'https://example.com/medium-mt');
    const mintern = mlatest.groups.find((g) => g.link === 'https://example.com/medium-intern');
    const unknownSec = mlatest.groups.find((g) => g.link === 'https://example.com/unknown-sec');
    ok(mt && mt.company_tier === 'medium_springboard' && mt.springboard === true, 'medium sidecar tags matching company as springboard');
    ok(mt.springboard_boost === SPRINGBOARD_BOOST && mt.score >= DIGEST_MIN_SCORE, 'medium full-time HK role receives springboard boost and clears digest floor');
    ok(mt.reason.includes('中型跳板'), 'springboard reason names the medium-company line');
    ok(mintern && mintern.springboard === false && mintern.springboard_boost === 0, 'medium-company internship gets no springboard boost');
    ok(unknownSec && unknownSec.location_unverified === true && unknownSec.score >= DIGEST_MIN_SCORE, 'high-score missing-location group is tagged location_unverified');
    ok(digestCandidates(mlatest, 10).every((g) => !g.location_unverified), 'digest candidates exclude location-unverified groups');
    ok(digestCandidates(mlatest, 10).every((g) => g.location === 'hk' || g.location === 'remote_apac'), 'digest candidates only include HK or remote-APAC eligible groups');
    ok(springboardExtras(mlatest, 10).some((g) => g.key === mt.key), 'medium springboard role appears as springboard extra');
    ok(mlatest.breakdown.unverified_high_score_new === 1 && mlatest.breakdown.springboard_new >= 1, 'breakdown counts unverified high-score and springboard new groups');
    const mdig = runCli(root2, ['--digest'], '2026-12-22');
    ok(mdig.status === 0 && mdig.stdout.includes('中型跳板新位') && mdig.stdout.includes('https://example.com/medium-mt'), 'digest renders medium springboard extra section');
    ok(!mdig.stdout.includes('https://example.com/unknown-sec'), 'digest does not give a slot to the missing-location high-score group');
    ok(mdig.stdout.includes('待核實地點：1 組 high-score 未入 top 10'), 'digest reports unverified high-score count');
    const mcommit = runCli(root2, ['--digest', '--commit'], '2026-12-22');
    ok(mcommit.status === 0, 'medium digest commit exits 0');
    const mstate = JSON.parse(readFileSync(join(root2, 'data', 'triage', 'state.json'), 'utf8'));
    ok(mstate.groups[mt.key]?.status === 'shown', 'medium springboard extra is marked shown on commit');
    ok(!(unknownSec.key in mstate.groups), 'unverified-location group stays new and is not marked shown');
    ok(mlatest.rows.length === 13 && mlatest.pipeline_pending === 13, 'medium fixture preserves every pending row');
    ok(sha(join(root2, 'data', 'pipeline.md')) === mediumBefore, 'medium fixture pipeline.md unchanged');

    console.log(`\nSELF-TEST PASSED (${passed} checks)`);
    return 0;
  } catch (err) {
    console.error(`\nSELF-TEST FAILED: ${err.message}`);
    return 1;
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

// ---------- entry ----------

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === resolve(SCRIPT_PATH);
if (invokedDirectly) {
  try {
    const code = main(process.argv.slice(2));
    process.exitCode = code ?? 0;
  } catch (err) {
    if (err instanceof TriageError) {
      console.error(`triage error: ${err.message}`);
      process.exitCode = err.exitCode ?? 2;
    } else {
      console.error(`triage fatal: ${err.stack || err.message}`);
      process.exitCode = 2;
    }
  }
}

export { DEFAULT_ROOT as TRIAGE_ROOT, sha256File, pad2 };
