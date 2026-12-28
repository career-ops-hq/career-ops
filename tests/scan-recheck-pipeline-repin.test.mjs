// tests/scan-recheck-pipeline-repin.test.mjs — `scan_history.recheck_after_days`
// must actually release a row, and must not release one that is still queued.
//
// collectSeenUrls builds the seen-set from three sources. Only the first,
// scan-history.tsv, consults the age policy; pipeline.md and applications.md are
// parsed with no policy at all. Every URL in scan-history that has ever been
// queued is also in pipeline.md, so a row the TTL released was re-pinned a few
// lines later and the window freed nothing on any install with a pipeline —
// which is every install past its first run. The counter said otherwise: it was
// incremented at the release site, before the two later sources could pin the
// row again, so it reported rows as "eligible again" that the same call had
// already put back in the set.
//
// The release cannot be unconditional, and that is the other half of the
// invariant. A `- [ ]` row under ## Pending is a line the user can still pull
// from: re-scanning it appends a SECOND copy of a job already on the list. Only
// finished work — `- [x]`, or anything under ## Processed — is safe to hand back
// to the TTL, and only when scan-history is what released it. A pipeline-only
// URL has no scan-history row to have released it, so it stays pinned whatever
// its checkbox says.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pass, fail, ROOT, NODE } from './helpers.mjs';
import { collectSeenUrls, companyRoleDedupKey, loadDedupSnapshot, matchesSeenCompanyRole, seenJobKey } from '../scan.mjs';

const pin = (url) => seenJobKey(url);

console.log('\nscan.mjs — recheck_after_days survives the pipeline.md pass');

const HEADER = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation';
const DONE = 'https://boards.greenhouse.io/acme/jobs/1';
const OPEN = 'https://boards.greenhouse.io/acme/jobs/2';
const PROCESSED = 'https://jobs.lever.co/beta/3';
const PIPELINE_ONLY = 'https://jobs.ashbyhq.com/gamma/4';
const FRESH = 'https://boards.greenhouse.io/delta/5';
const PROCESSED_CHILD = 'https://jobs.lever.co/beta/6';
const NESTED_IN_PENDING = 'https://boards.greenhouse.io/epsilon/7';
const AFTER_TOP_LEVEL = 'https://jobs.lever.co/zeta/8';

// today = 2026-08-07, window = 30d. The 2026-01-01 rows are past it; the
// 2026-08-01 row is inside it.
const POLICY = { recheckAfterDays: 30, today: '2026-08-07' };

const SOURCES = {
  scanHistoryText: [
    HEADER,
    `${DONE}\t2026-01-01\tgreenhouse\tQuant\tAcme\tadded\tNY`,
    `${OPEN}\t2026-01-01\tgreenhouse\tTrader\tAcme\tadded\tNY`,
    `${PROCESSED}\t2026-01-01\tlever\tSRE\tBeta\tadded\tBerlin`,
    `${FRESH}\t2026-08-01\tgreenhouse\tAnalyst\tDelta\tadded\tRemote`,
    `${PROCESSED_CHILD}\t2026-01-01\tlever\tOps\tBeta\tadded\tBerlin`,
    `${NESTED_IN_PENDING}\t2026-01-01\tgreenhouse\tWriter\tEpsilon\tadded\tRemote`,
    `${AFTER_TOP_LEVEL}\t2026-01-01\tlever\tDesigner\tZeta\tadded\tRemote`,
    '',
  ].join('\n'),
  pipelineText: [
    '# Pipeline — Pending URLs',
    '',
    '## Pending',
    '',
    `- [ ] ${OPEN} | Acme | Trader | NY`,
    `- [x] ${DONE} | Acme | Quant | NY`,
    `- [ ] ${PIPELINE_ONLY} | Gamma | Researcher | Remote`,
    // A subdivision inside ## Pending whose name happens to start with
    // "Processed". It is still Pending: the rows under it are queued work.
    '### Processed last week, still to file',
    `- [ ] ${NESTED_IN_PENDING} | Epsilon | Writer | Remote`,
    '',
    '## Processed',
    '',
    `- [ ] ${PROCESSED} | Beta | SRE | Berlin`,
    '### Archived by retry wave',
    `- [ ] ${PROCESSED_CHILD} | Beta | Ops | Berlin`,
    '',
    // A level-1 heading outranks a section, so it ends ## Processed. The rows
    // under it are a fresh queue, not leftovers of the released section.
    '# Backlog',
    '',
    `- [ ] ${AFTER_TOP_LEVEL} | Zeta | Designer | Remote`,
    '',
  ].join('\n'),
  applicationsText: '',
};

const { seen, recheckEligible } = collectSeenUrls(SOURCES, POLICY);

if (!seen.has(pin(DONE))) {
  pass('a `- [x]` row past the window is released — the TTL is not undone by pipeline.md');
} else {
  fail('a `- [x]` row past the window is still pinned: recheck_after_days is a no-op');
}

if (!seen.has(pin(PROCESSED))) {
  pass('a row under ## Processed is released too, whatever its checkbox says');
} else {
  fail('a row under ## Processed is still pinned: the heading is not being read');
}

if (!seen.has(pin(PROCESSED_CHILD))) {
  pass('a row under a child heading of ## Processed is still released');
} else {
  fail('a row under a child heading of ## Processed was pinned: nested processed headings are not being retained');
}

if (seen.has(pin(NESTED_IN_PENDING))) {
  pass('a `### Processed…` subdivision inside ## Pending does not release its rows');
} else {
  fail('a row under a nested `### Processed…` heading inside ## Pending was released: the heading level is being ignored, so queued work is handed back to the scanner and duplicated');
}

if (seen.has(pin(AFTER_TOP_LEVEL))) {
  pass('a `#` heading ends ## Processed — a section cannot outlive a shallower heading');
} else {
  fail('a row under a `#` heading following ## Processed was released: the processed state leaked past a heading that outranks the section, so queued work is handed back to the scanner and duplicated');
}

if (seen.has(pin(OPEN))) {
  pass('an actionable `- [ ]` row stays pinned — rescanning it would duplicate a queued job');
} else {
  fail('an actionable `- [ ]` row was released: the next scan appends a second copy of it');
}

if (seen.has(pin(PIPELINE_ONLY))) {
  pass('a pipeline-only URL stays pinned — nothing released it, so nothing may un-pin it');
} else {
  fail('a pipeline-only URL was released, which no scan-history row ever authorised');
}

if (seen.has(pin(FRESH))) {
  pass('a row inside the window is untouched by any of this');
} else {
  fail('a row inside the recheck window was released');
}

if (recheckEligible === 3) {
  pass('the counter reports the 3 rows that are genuinely rescannable, not the 4 released');
} else {
  fail(`recheckEligible is ${recheckEligible}, want 3 — it must be counted against the finished set, after pipeline.md and applications.md have had their say`);
}

// applications.md pins unconditionally: an applied job must never be re-offered,
// and there is no checkbox there to distinguish finished work from open work.
const applied = collectSeenUrls(
  { ...SOURCES, applicationsText: `| 1 | 2026-02-01 | Acme | Quant | 4/5 | Applied | ✅ | [1](reports/001.md) | ${DONE} |` },
  POLICY,
);
if (applied.seen.has(pin(DONE)) && applied.recheckEligible === 2) {
  pass('a released row that applications.md pins is neither rescanned nor counted as eligible');
} else {
  fail(`applications.md pin leaked: seen=${applied.seen.has(pin(DONE))} eligible=${applied.recheckEligible} (want true/2)`);
}

// ── A ticked row lets go of its company and title with its URL ──────────────
// Freeing the URL is half of it: the same `- [x]` line went on blocking its
// company and title, so a job the user ticked off never came back while its
// title stayed the same. Only a row that was merely ticked may let go. An
// evaluated or tracked job must stay away, and the tracker often records
// neither the URL nor the requisition, so the pipeline row can be all that says so.
const check = (ok, good, bad) => (ok ? pass(good) : fail(bad));
const inSandbox = (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-recheck-'));
  try {
    mkdirSync(join(dir, 'data'));
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const TRACKER = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |
|---|------|---------|------|-------|--------|-----|--------|-------|-----|
`;
const tracked = (role, { url = '', company = 'Acme' } = {}) => `${TRACKER}| 143 | 2026-02-01 | ${company} | ${role} | 4.2/5 | Applied | ✅ | [143](reports/143-acme-2026-02-01.md) | | ${url} |\n`;
const HISTORY_COLUMNS = `${HEADER}\tfingerprint\tposted_at\ttrust_score\ttrust_flags\tnormalized_company\trequisition_id`;
const historyRow = ({ date = '2026-01-01', status = 'added', url = DONE } = {}) => `${url}\t${date}\tgreenhouse\tQuant\tAcme\t${status}\tNY\t\t\t\t\tacme\tR-1`;
// A row with a Telegram post seeds no company and title of its own.
const TELEGRAM = 'https://t.me/devjobs/123';
const TICKED = `- [x] ${DONE} | Acme | Quant | NY`;
const key = companyRoleDedupKey('Acme', 'Quant');

const snapshotOf = ({ history = [historyRow()], rows = [TICKED], tracker = TRACKER, report = null, reports = null, policy = POLICY, canonicalize = undefined }) => inSandbox((dir) => {
  const paths = {
    scanHistoryPath: join(dir, 'data', 'scan-history.tsv'),
    pipelinePath: join(dir, 'data', 'pipeline.md'),
    applicationsPath: join(dir, 'data', 'applications.md'),
    reportsDir: join(dir, 'reports'),
  };
  writeFileSync(paths.scanHistoryPath, [HISTORY_COLUMNS, ...history, ''].join('\n'));
  writeFileSync(paths.pipelinePath, `# Pipeline\n\n## Pending\n\n${rows.join('\n')}\n`);
  if (tracker !== null) writeFileSync(paths.applicationsPath, tracker);
  if (report) {
    mkdirSync(paths.reportsDir);
    writeFileSync(join(paths.reportsDir, '143-acme-2026-02-01.md'), report);
  }
  if (reports) reports(paths.reportsDir);
  return loadDedupSnapshot(policy, canonicalize, paths);
});

// Does the next scan take the job again? Asked the way main() asks: the URL,
// then the role with the requisition id the board gives.
const comesBack = ({ url = DONE, ...setup }) => {
  const snapshot = snapshotOf(setup);
  return !snapshot.seen.has(pin(url)) && !matchesSeenCompanyRole({
    key,
    baseKey: key,
    seen: snapshot.seenCompanyRoles,
    requisitions: snapshot.seenCompanyRoleRequisitions,
    locatedRequisitions: snapshot.locatedRequisitionsByBase,
  }, ['R-1']);
};
// As the scanner saw it, and as sanitizePipelineUrl writes it into a row.
const BRACKETS = 'https://jobs.example.com/view?id[]=7';
const ESCAPED = 'https://jobs.example.com/view?id\\[\\]=7';
const BRACKET_JOB = { url: BRACKETS, history: [historyRow({ url: BRACKETS })], rows: [`- [x] ${ESCAPED} | Acme | Quant | NY`] };

for (const [label, setup] of [
  ['ticked off without an evaluation', {}],
  ['the same, under ## Processed with an open box', { rows: ['## Processed', '', `- [ ] ${DONE} | Acme | Quant | NY`] }],
  ['the same, with a report about another posting', { report: `# Evaluation\n\n**URL:** ${OPEN}\n` }],
  ['the same, with a tracker row for another company', { tracker: tracked('Quant', { company: 'Globex' }) }],
  ['the same, with brackets in its URL', BRACKET_JOB],
  ['the same, with its Telegram post ticked off too', { history: [historyRow(), historyRow({ url: TELEGRAM })], rows: [TICKED, `- [x] ${TELEGRAM} | Acme | Quant | NY`] }],
]) {
  check(comesBack(setup), `comes back after the window: ${label}`, `still blocked after the window: ${label}`);
}

for (const [label, setup] of [
  ['no window is set', { policy: { today: POLICY.today } }],
  ['a cooldown has ended but no window is set', { history: [historyRow({ status: 'cooldown:refused:2026-02-01' })], policy: { today: POLICY.today } }],
  ['the window has not passed', { history: [historyRow({ date: '2026-08-01' })] }],
  ['it was found again inside the window', { history: [historyRow(), historyRow({ date: '2026-08-01' })] }],
  ['scan-history has no row for it', { history: [] }],
  ['its scan-history date cannot be read', { history: [historyRow({ date: 'unknown' })] }],
  ['it is queued again', { rows: [TICKED, `- [ ] ${DONE} | Acme | Quant | NY`] }],
  ['it was evaluated: a report number leads the row', { rows: [`- [x] #143 | ${DONE} | Acme | Quant | 4.2/5 | PDF ✅`] }],
  ['it was evaluated: a report link leads the row', { rows: [`- [x] [143](reports/143-acme-2026-02-01.md) | ${DONE} | Acme | Quant | 4.2/5 | PDF ❌`] }],
  ['it was evaluated, and the tracker words the title differently', { rows: [`- [x] #143 | ${DONE} | Acme | Quant | 4.2/5 | PDF ✅`], tracker: tracked('Researcher, Quantitative') }],
  ['it was evaluated by a runner that only ticks the row', { report: `# Evaluation\n\n**URL:** ${DONE}?utm_source=x\n` }],
  ['that runner copied the URL with the row\'s escapes', { ...BRACKET_JOB, report: `# Evaluation\n\n**URL:** ${ESCAPED}\n` }],
  ['its report and tracker row name the employer URL and another title', { tracker: tracked('Researcher, Quantitative', { url: OPEN }), report: `# Evaluation\n\n**URL:** ${OPEN}\n` }],
  ['the tracker has another title and no URL', { tracker: tracked('Researcher, Quantitative') }],
  ['the tracker is not there', { tracker: null }],
  ['the tracker has another job at the company', { tracker: tracked('Analyst', { url: OPEN }) }],
  ['the tracker has another job at the company, under a Telegram post', { tracker: tracked('Analyst', { url: TELEGRAM }) }],
  ['the tracker names the company by an alias', { tracker: tracked('Quant', { url: OPEN, company: 'Acme Trading' }), canonicalize: (name) => (/^acme/i.test(name) ? 'acme' : String(name)) }],
  ['its report names the URL inline, in angle brackets', { report: `# Evaluation\n\n**Score:** 2.1/5 | **URL:** <${DONE}> | **Legitimacy:** High\n` }],
  ['it was evaluated from its Telegram post: a report number leads that row', { rows: [TICKED, `- [x] #143 | ${TELEGRAM} | Acme | Quant | 4.2/5 | PDF ✅`] }],
  ['it was evaluated from its Telegram post by a runner that only ticks the row', { history: [historyRow(), historyRow({ url: TELEGRAM })], rows: [TICKED, `- [x] ${TELEGRAM} | Acme | Quant | NY`], report: `# Evaluation\n\n**URL:** ${TELEGRAM}\n` }],
  ['a batch run skipped it', { rows: [`- [x] SKIP | ${DONE} | Acme | Quant | N/A | PDF ❌`] }],
  ['the tracker has the title, under another URL', { tracker: tracked('Quant', { url: OPEN }) }],
  ['the tracker has the URL under another title', { tracker: tracked('Researcher, Quantitative', { url: DONE }) }],
  ['the reports folder is a link to one that is gone', { reports: (dir) => symlinkSync(`${dir}-gone`, dir, 'junction') }],
  ['a report cannot be read', { reports: (dir) => mkdirSync(join(dir, '143-acme.md'), { recursive: true }) }],
]) {
  check(!comesBack(setup), `stays away: ${label}`, `came back although ${label}`);
}

// The row's own URL was never recorded, so no window released it, and the same
// role at another URL must still find its company and title taken.
check(snapshotOf({ history: [] }).seenCompanyRoles.has(key) && !snapshotOf({}).seenCompanyRoles.has(key),
  'only the row whose URL was released lets go of its company and title',
  'a ticked row let go of its company and title although its URL was not released');

// Through the CLI: once per window, and never for a job that was applied to.
try {
  inSandbox((dir) => {
    const portals = join(dir, 'portals.yml');
    const pipeline = join(dir, 'data', 'pipeline.md');
    const history = join(dir, 'data', 'scan-history.tsv');
    const applications = join(dir, 'data', 'applications.md');
    const writePortals = (window) => writeFileSync(portals, `${window}title_filter:
  positive:
    - "Strategic Finance"
tracked_companies:
  - name: Fixture Defense
    careers_url: https://boards.example.com/fixture
    parser:
      command: node
      script: tests/fixtures/three-city-board.mjs
`);
    const outside = Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('CAREER_OPS_'));
    const env = { ...Object.fromEntries(outside), CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals };
    const edit = (file, from, to) => writeFileSync(file, readFileSync(file, 'utf-8').replace(from, to));
    const tick = () => edit(pipeline, '- [ ] http', '- [x] http');
    const queuedAfterScan = () => {
      execFileSync(NODE, [join(ROOT, 'scan.mjs')], { cwd: dir, env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
      return readFileSync(pipeline, 'utf-8').split('\n').filter((line) => line.startsWith('- [ ] http')).length;
    };

    writeFileSync(applications, TRACKER);
    writePortals('');
    const queued = [queuedAfterScan()];
    // Ticked off today, but found long before the window.
    tick();
    edit(history, /\t\d{4}-\d{2}-\d{2}\t/g, '\t2020-01-01\t');
    queued.push(queuedAfterScan());
    writePortals('scan_history:\n  recheck_after_days: 30\n');
    const applied = '| 1 | 2026-02-01 | Fixture Defense | Head of Finance | 4.2/5 | Applied | ✅ | — | | |\n';
    writeFileSync(applications, TRACKER + applied);
    queued.push(queuedAfterScan());
    writeFileSync(applications, TRACKER);
    const report = join(dir, 'reports', '001-fixture-defense-2026-02-01.md');
    mkdirSync(join(dir, 'reports'), { recursive: true });
    writeFileSync(report, `# Evaluation\n\n**URL:** ${readFileSync(pipeline, 'utf-8').match(/- \[x\] (http\S+)/)[1]}\n`);
    queued.push(queuedAfterScan());
    rmSync(report);
    queued.push(queuedAfterScan());
    tick();
    queued.push(queuedAfterScan());
    check(queued.join() === '1,0,0,0,1,0',
      'scan.mjs queues a ticked job once more per window: not without one, not while tracked or reported, not again once re-ticked',
      `queued rows per scan: ${queued.join()} (first, no window, tracked, reported, past the window, ticked again; want 1,0,0,0,1,0)`);
  });
} catch (err) {
  fail(`recheck scan runs failed: ${err.message}`);
}
