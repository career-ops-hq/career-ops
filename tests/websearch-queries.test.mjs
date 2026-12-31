// tests/websearch-queries.test.mjs — `scan.mjs --search-queries` executor.
// Offline: the claude runner is injected; no process is spawned.
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { readFileSync } from 'fs';

console.log('\nwebsearch-queries — headless search_queries executor');

{
  const m = await import(pathToFileURL(join(ROOT, 'lib/websearch-queries.mjs')).href);
  const { argValue, toolNames } = await import(pathToFileURL(join(ROOT, 'lib/claude-invocation.mjs')).href);
  const check = (ok, msg, detail) => (ok ? pass(msg) : fail(`${msg}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`));

  // CLI support: claude only, and a clear message for any other configured CLI
  check(m.unsupportedSearchCli(undefined) === null && m.unsupportedSearchCli('claude') === null, 'no configured CLI, or claude, is supported');
  check(/CAREER_OPS_CLI=codex/.test(m.unsupportedSearchCli('codex') || ''), 'another configured CLI gets a message naming it', m.unsupportedSearchCli('codex'));
  check(/CAREER_OPS_CLI=claude/.test(m.unsupportedSearchCli('codex') || '') && !/unset/i.test(m.unsupportedSearchCli('codex') || ''), 'the advice sets CAREER_OPS_CLI=claude for the run, since unsetting it falls back to the value remembered in .env', m.unsupportedSearchCli('codex'));

  // Windows npm shim: claude resolves to the script npm wrapped, run by node
  {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('fs');
    const { tmpdir } = await import('os');
    const { win32 } = await import('path');
    const dir = mkdtempSync(join(tmpdir(), 'co-websearch-shim-'));
    try {
      const cli = join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
      mkdirSync(join(dir, 'node_modules', '@anthropic-ai', 'claude-code'), { recursive: true });
      writeFileSync(cli, '');
      writeFileSync(join(dir, 'claude.cmd'), '@ECHO off\r\n"%~dp0\\node.exe" "%~dp0\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
      writeFileSync(join(dir, 'claude.ps1'), [
        '#!/usr/bin/env pwsh',
        '$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent',
        '& "$basedir/node$exe"  "$basedir/node_modules/@anthropic-ai/claude-code/cli.js" $args',
        'exit $LASTEXITCODE',
        '',
      ].join('\n'));
      const env = { PATH: dir + win32.delimiter + join(dir, 'missing'), PATHEXT: '.COM;.EXE;.BAT;.CMD' };
      const launch = m.claudeLaunch(['-p', 'q'], { platform: 'win32', env });
      check(launch.command === process.execPath && launch.args[0] === cli && launch.args.slice(1).join(' ') === '-p q',
        'on Windows the claude npm shim resolves to its script, run by node', launch);
      const posix = m.claudeLaunch(['-p', 'q'], { platform: 'linux', env: { CAREER_OPS_CLAUDE_BIN: '/x/fake' } });
      check(posix.command === '/x/fake' && posix.args.join(' ') === '-p q', 'elsewhere CAREER_OPS_CLAUDE_BIN or claude is passed through', posix);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  // A CLI that ignores SIGTERM must still end at the timeout, or it holds its
  // slot and the scan waits for it. A shebang script does not start on Windows.
  if (process.platform !== 'win32') {
    const { mkdtempSync, writeFileSync, rmSync } = await import('fs');
    const { tmpdir } = await import('os');
    const dir = mkdtempSync(join(tmpdir(), 'co-websearch-stuck-'));
    const before = process.env.CAREER_OPS_CLAUDE_BIN;
    try {
      const bin = join(dir, 'claude');
      writeFileSync(bin, "#!/usr/bin/env node\nprocess.on('SIGTERM', () => {});\nsetTimeout(() => {}, 8000);\n", { mode: 0o755 });
      process.env.CAREER_OPS_CLAUDE_BIN = bin;
      const started = Date.now();
      const err = await m.runClaude(['-p', 'q'], { timeout: 1500 }).then(() => null, (e) => e);
      check(err?.killed === true && Date.now() - started < 6000, 'a claude run that ignores SIGTERM ends at the timeout', { ms: Date.now() - started, killed: err?.killed });
    } finally {
      if (before === undefined) delete process.env.CAREER_OPS_CLAUDE_BIN;
      else process.env.CAREER_OPS_CLAUDE_BIN = before;
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // searchQueryTargets
  const targets = m.searchQueryTargets({
    search_queries: [
      { name: 'Lever Platform', query: 'site:jobs.lever.co "Platform"', enabled: true },
      { name: 'Off', query: 'x', enabled: false },
      { name: 'Empty', query: '   ' },
      { query: 'no name query' },
      null,
    ],
  });
  {
    const skipUrl = (url) => /^https:\/\/([a-z]+\.)*board\.example(\/|$)/.test(url);
    const only = (query) => m.searchesOnlySkippedSites(query, skipUrl);
    check(only('site:board.example/jobs "Engineer"') && only('(site:www.board.example OR site:board.example) x'), 'a query limited to skipped sites is recognised');
    check(!only('site:board.example OR site:jobs.lever.co x') && !only('"Engineer" remote -site:board.example') && !only('website:board.example'),
      'a query that can reach another site is not');
    check(!only('site:board.example OR "Platform Engineer"') && !only('(site:board.example | "Engineer") remote'), 'an unrestricted OR alternative keeps the query');
    check(only('site:board.example ("Engineer" OR "Developer")') && only('site:board.example "Research OR Development"') && only('site:board.example "Engineer" OR "Developer" Ankara OR Istanbul'), 'an OR inside a site-limited query does not keep it');
    check(!only('site:board.example OR S') && !only('(site:board.example OR "Engineer") remote'), 'a literal term is never read as a site');
    check(only('site:board.example (site:board.example OR "Platform Engineer")'), 'a site limit outside a group still holds');
    check(!only("site:board.example OR site:'jobs.lever.co'"), 'a quoted site operand the host check cannot read limits nothing');
    check(!only(`${'('.repeat(20000)}site:board.example${')'.repeat(20000)}`), 'a query nested past the limit is run, not parsed');
  }
  check(targets.length === 1, 'searchQueryTargets keeps only queries with enabled: true and a non-empty query', targets);
  check(targets[0].name === 'search: Lever Platform' && targets[0].query === 'site:jobs.lever.co "Platform"', 'target name is prefixed, query verbatim', targets[0]);
  check(m.searchQueryTargets({ search_queries: [{ query: 'no name query', enabled: true }] })[0].searchName === 'no name query', 'an unnamed query is named by its query text');
  check(m.searchQueryTargets({}).length === 0 && m.searchQueryTargets(null).length === 0, 'missing search_queries yields no targets');
  {
    const multi = m.searchQueryTargets({ search_queries: [{ query: 'site:jobs.lever.co\n"Platform"\tengineer', enabled: true }, { name: 'two\nline\tname', query: 'q', enabled: true }] });
    check(multi.every((t) => !/[\r\n\t]/.test(t.name) && !/[\r\n\t]/.test(t.searchName)), 'a target label carries no newline or tab', multi);
    check(multi[0].query === 'site:jobs.lever.co\n"Platform"\tengineer', 'the query text keeps its newline and tab', multi[0]);
  }

  {
    const dup = m.searchQueryTargets({ search_queries: [{ name: 'Acme', query: 'q1', enabled: true }, { name: 'Acme ', query: 'q2', enabled: true }, { name: 'Acme', query: 'q3', enabled: true }, { name: 'Other', query: 'q4', enabled: true }] });
    const names = dup.map((t) => t.name);
    check(new Set(names).size === names.length, 'queries that share a label get distinct portal-health names, so one failing query cannot mark the other', names);
    check(dup[0].name === 'search: Acme' && dup.every((t) => t.searchName.trim() === t.searchName) && dup[1].searchName === 'Acme' && dup[3].name === 'search: Other', 'the first label and every searchName stay as written', dup);
  }

  {
    const t = m.searchQueryTargets({ search_queries: [{ name: 'Acme', query: 'q1', enabled: true }, { name: 'Acme', query: 'q2', enabled: true }, { name: 'Acme (2)', query: 'q3', enabled: true }] });
    const names = t.map((x) => x.name);
    check(names[2] === 'search: Acme (2)', 'a literal "Acme (2)" keeps its label when an earlier duplicate needs a suffix, and the inserted duplicate refuses to take it', names);
    check(names[1] === 'search: Acme (3)' && new Set(names).size === 3, 'the duplicate takes the next free suffix', names);
  }

  // argv: WebSearch only, the rest denied by name, no MCP
  const args = m.buildClaudeArgs('q', 'haiku');
  const allowed = toolNames(argValue(args, '--allowedTools'));
  const denied = toolNames(argValue(args, '--disallowedTools'));
  check(allowed.length === 1 && allowed[0] === 'WebSearch', 'only WebSearch is allowed', allowed);
  check(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'WebFetch', 'Task'].every((t) => denied.includes(t)), 'write tools, Bash, WebFetch and Task are denied by name', denied);
  check(args.includes('--strict-mcp-config') && !args.some((a) => a.startsWith('--mcp-config')), 'no MCP server is loaded');
  check(argValue(args, '-p').includes('q') && argValue(args, '--output-format') === 'json', 'prompt carries the query; output is json');
  check(JSON.parse(argValue(args, '--settings') || '{}').disableAllHooks === true, 'the search runs none of the user hooks');
  check(Number(argValue(args, '--max-turns')) <= 3, 'turns are bounded', argValue(args, '--max-turns'));
  check(argValue(args, '--tools') === 'WebSearch', '--tools removes Read/Glob/Grep, which --allowedTools alone leaves available', argValue(args, '--tools'));
  check(m.parseSearchResult('[{"title":"t","url":"https://www.jooble.org/jdp/1","company":"c"},{"title":"t","url":"https://jobs.lever.co/acme/1"}]',
    { skipUrl: (u) => new URL(u).hostname === 'www.jooble.org' }).map((j) => j.company).join() === 'acme', 'skipUrl drops aggregator hits');

  // parseSearchResult
  const parsed = m.parseSearchResult(`Here you go:
[
  {"title":"Director, Platform","url":"https://jobs.lever.co/acme/abc","company":"","location":"Remote"},
  {"title":"Head of Platform","url":"https://example.com/jobs/1","company":"Example Co"},
  {"title":"No company","url":"https://example.com/jobs/2","company":""},
  {"title":"Plain http","url":"http://jobs.lever.co/acme/x","company":"Acme"},
  {"title":"","url":"https://jobs.lever.co/acme/y","company":"Acme"},
  {"title":"Creds","url":"https://u:p@jobs.lever.co/acme/z","company":"Acme"},
  {"title":"Director, Platform","url":"https://jobs.lever.co/acme/abc","company":"acme"},
  "junk", 7
]`);
  check(parsed.length === 2, 'keeps only titled https postings with a company, deduped', parsed);
  check(parsed[0].company === 'acme' && parsed[0].location === 'Remote', 'company falls back to the ATS board slug', parsed[0]);
  check(parsed[1].company === 'Example Co', 'stated company is kept', parsed[1]);
  check(m.parseSearchResult('no json here').length === 0 && m.parseSearchResult('[not json').length === 0 && m.parseSearchResult(undefined).length === 0, 'prose or malformed output yields no jobs');
  const many = JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ title: `t${i}`, url: `https://jobs.ashbyhq.com/co/${i}` })));
  check(m.parseSearchResult(many).length === m.MAX_RESULTS_PER_QUERY, 'results are capped per query');
  check(m.companyFromAtsUrl(new URL('https://boards.greenhouse.io/acme/jobs/1')) === 'acme'
    && m.companyFromAtsUrl(new URL('https://www.indeed.com/viewjob?jk=1')) === '', 'slug fallback only for board-slug ATS hosts');

  // provider fetch
  const logs = [];
  const okProvider = m.makeWebsearchProvider({
    run: async (argv) => {
      if (!argv.includes('WebSearch')) throw new Error('argv not fenced');
      return JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.0123, result: '[{"title":"Platform Manager","url":"https://jobs.ashbyhq.com/co/1"}]' });
    },
    log: (msg) => logs.push(msg),
  });
  const jobs = await okProvider.fetch(targets[0]);
  check(jobs.length === 1 && jobs[0].company === 'co', 'fetch returns parsed jobs', jobs);
  check(logs[0] === 'websearch "Lever Platform": 1 result(s) cost=$0.0123', 'fetch logs a per-query count line', logs);

  {
    const result = '[{"title":"A","url":"https://jobs.ashbyhq.com/acme/1"},{"title":"B","url":"https://jobs.ashbyhq.com/other/2"}]';
    const run = async () => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result });
    const scoped = await m.makeWebsearchProvider({ run, log: () => {}, companyMatches: (n) => n.toLowerCase().includes('acme') }).fetch(targets[0]);
    check(scoped.length === 1 && scoped[0].company === 'acme', 'a company filter keeps only results from that company', scoped);
    const late = JSON.stringify([...Array.from({ length: m.MAX_RESULTS_PER_QUERY }, (_, i) => ({ title: `t${i}`, url: `https://jobs.ashbyhq.com/other/${i}` })), { title: 'Late', url: 'https://jobs.ashbyhq.com/acme/9' }]);
    const beyondCap = await m.makeWebsearchProvider({ run: async () => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: late }), log: () => {}, companyMatches: (n) => n.toLowerCase().includes('acme') }).fetch(targets[0]);
    check(beyondCap.length === 1 && beyondCap[0].title === 'Late', 'the result cap counts only the company the filter keeps', beyondCap);
    const { normalizeCompany, companiesMatchIgnoringCorporateForm, LEGAL_SUFFIXES } = await import('../tracker-utils.mjs');
    const raw = 'Acme, Inc.';
    const suffixes = new Set(LEGAL_SUFFIXES);
    const trackedMatch = (n) => n.toLowerCase().includes(raw.toLowerCase()) || normalizeCompany(n) === normalizeCompany(raw) || companiesMatchIgnoringCorporateForm(n, raw, suffixes);
    const suffixed = await m.makeWebsearchProvider({ run, log: () => {}, companyMatches: trackedMatch }).fetch(targets[0]);
    check(suffixed.length === 1 && suffixed[0].company === 'acme', 'a legal-suffix company filter still keeps the bare company name', suffixed);
    const open = await m.makeWebsearchProvider({ run, log: () => {} }).fetch(targets[0]);
    check(open.length === 2, 'no company filter keeps every result', open);
  }

  for (const [label, out] of [
    ['an error envelope', JSON.stringify({ subtype: 'error_max_turns', is_error: true })],
    ['non-JSON output', 'oops'],
  ]) {
    const p = m.makeWebsearchProvider({ run: async () => out, log: () => {} });
    let threw = false;
    try { await p.fetch(targets[0]); } catch { threw = true; }
    check(threw, `fetch throws on ${label}, so the query is recorded as an error, not empty`);
  }

  for (const result of ['[truncated', 'no postings found', undefined]) {
    const p = m.makeWebsearchProvider({ run: async () => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result }), log: () => {} });
    let threw = false;
    try { await p.fetch(targets[0]); } catch { threw = true; }
    check(threw, `fetch throws on a success envelope whose result is ${JSON.stringify(result)}, not a JSON array`);
  }
  {
    const p = m.makeWebsearchProvider({ run: async () => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '[]' }), log: () => {} });
    const empty = await p.fetch(targets[0]);
    check(Array.isArray(empty) && empty.length === 0, 'a parsed empty array stays a successful empty result');
  }

  {
    const { SYSTEM_PATHS } = await import('../lib/update-manifest.mjs');
    for (const dep of ['lib/claude-invocation.mjs', 'lib/worker-capabilities.mjs']) {
      check(SYSTEM_PATHS.includes(dep), `updater ships ${dep}, which lib/websearch-queries.mjs imports`);
    }
    const webPaths = SYSTEM_PATHS.filter((p) => p.startsWith('web/'));
    check(webPaths.length === 0, 'the updater writes nothing under web/, which an install may not have', webPaths);
  }

  // scan.mjs wiring: flag is known and opt-in
  const scanSrc = readFileSync(join(ROOT, 'scan.mjs'), 'utf-8');
  check(/'--search-queries'/.test(scanSrc.slice(scanSrc.indexOf('const KNOWN_FLAGS'), scanSrc.indexOf('const VALUE_FLAGS'))), 'scan.mjs accepts --search-queries');
  check(/if \(args\.includes\('--search-queries'\)\)/.test(scanSrc), 'search targets are added only behind --search-queries');

  check(/_isWebsearch: true/.test(scanSrc)
    && /!company\._isBoard && !company\._isWebsearch\) employerLocationRejected\.add/.test(scanSrc)
    && /!company\._isBoard && !company\._isWebsearch\) employerLocationAccepted\.add/.test(scanSrc),
  'a WebSearch hit never feeds the employer-location veto sets that deferred boards read');

  // End to end: a sandboxed scan.mjs with a fake claude. Every inherited
  // CAREER_OPS_* variable is dropped so the run sees only the sandbox.
  {
    const { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } = await import('fs');
    const { tmpdir } = await import('os');
    const { execFileSync } = await import('child_process');
    const { NODE } = await import('./helpers.mjs');
    const HIT = 'https://jobs.lever.co/acmeco/platform-director-fixture';
    const TRACKER = '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n';
    const PORTALS = `title_filter:
  positive:
    - "Platform"
search_queries:
  - name: Lever Platform
    query: 'site:jobs.lever.co "Platform"'
    enabled: true
tracked_companies: []
`;
    const runScan = (extra, history = '', extraEnv = {}, portalsText = PORTALS) => {
      const dir = mkdtempSync(join(tmpdir(), 'co-websearch-'));
      try {
        mkdirSync(join(dir, 'data'), { recursive: true });
        writeFileSync(join(dir, 'data', 'applications.md'), TRACKER);
        const portals = join(dir, 'portals.yml');
        writeFileSync(portals, portalsText);
        if (history) writeFileSync(join(dir, 'data', 'scan-history.tsv'), history);
        const marker = join(dir, 'claude-runs.txt');
        const childEnv = { ...process.env };
        for (const name of Object.keys(childEnv)) if (name.toUpperCase().startsWith('CAREER_OPS_')) delete childEnv[name];
        let out = '';
        let status = 0;
        try {
          out = execFileSync(NODE, [join(ROOT, 'scan.mjs'), ...extra], {
            cwd: dir,
            env: {
              ...childEnv, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals, CO_TEST_CLAUDE_MARKER: marker,
              CAREER_OPS_CLAUDE_BIN: join(ROOT, 'tests', 'fixtures', 'fake-claude-websearch.mjs'),
              ...extraEnv,
            },
            encoding: 'utf-8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        } catch (err) {
          out = `${err.stdout || ''}${err.stderr || ''}`;
          status = err.status ?? 1;
        }
        const read = (p) => (existsSync(p) ? readFileSync(p, 'utf-8') : '');
        return {
          out,
          status,
          runs: read(marker).split('\n').filter(Boolean).length,
          pipeline: read(join(dir, 'data', 'pipeline.md')),
          health: read(join(dir, 'data', 'portal-health.tsv')),
          history: read(join(dir, 'data', 'scan-history.tsv')),
        };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    // Whole-token match: the URL is one cell of a pipeline line.
    const urlsIn = (text) => new Set(text.split(/\s+/));
    const off = runScan([]);
    check(off.status === 0 && off.runs === 0 && !urlsIn(off.pipeline).has(HIT), 'without --search-queries, no claude run and no search hit', off);

    const wrongCli = runScan(['--search-queries'], '', { CAREER_OPS_CLI: 'codex' });
    check(wrongCli.runs === 0 && /no runner for CAREER_OPS_CLI=codex/.test(wrongCli.out), 'a non-claude CAREER_OPS_CLI stops the run with a message and spawns nothing', wrongCli);
    const otherCli = runScan([], '', { CAREER_OPS_CLI: 'codex' });
    check(otherCli.status === 0 && otherCli.runs === 0, 'a default scan is unaffected by CAREER_OPS_CLI', otherCli);

    // The fake claude is a shebang script, which execFile cannot start on Windows.
    if (process.platform !== 'win32') {
      const boardOnly = PORTALS.replace('tracked_companies: []', `  - name: LinkedIn Platform
    query: 'site:linkedin.com/jobs "Platform"'
    enabled: true
  - name: Reposts Platform
    query: '(site:jooble.org OR site:www.indeed.com) "Platform"'
    enabled: true
  - name: Mixed Platform
    query: 'site:linkedin.com/jobs OR site:jobs.ashbyhq.com "Platform" -site:jooble.org'
    enabled: true
tracked_companies: []`);
      const boards = runScan(['--search-queries'], '', {}, boardOnly);
      check(boards.runs === 2, 'a query that searches only dropped boards starts no claude run; one that also searches an ATS does', boards);
      check(['LinkedIn Platform', 'Reposts Platform'].every((name) => boards.out.includes(`websearch "${name}": not run`)) && !boards.out.includes('websearch "Mixed Platform": not run'),
        'the scan names each query it did not run', boards.out);
      const on = runScan(['--search-queries']);
      check(on.runs === 1, 'with --search-queries, one claude run per enabled query', on);
      check(urlsIn(on.pipeline).has(HIT), 'the search hit reaches pipeline.md through the normal path', on);
      check(/\tsearch: Lever Platform\treachable/.test(on.health), 'portal-health.tsv records the query run', on.health);
      {
        const two = runScan(['--search-queries'], '', {}, PORTALS.replace('tracked_companies: []', `  - name: Lever Retitled
    query: 'site:jobs.lever.co "Platform" retitled'
    enabled: true
tracked_companies: []`));
        const rows = two.history.split('\n').filter((l) => l.split('\t')[0] === HIT).map((l) => l.split('\t')[5]);
        check(urlsIn(two.pipeline).has(HIT) && rows.includes('added') && !rows.includes('skipped_title'),
          'a posting one search words past the filter and another words into it is added with no skipped_title row', two.history || two.out);
      }
      {
        const preload = pathToFileURL(join(ROOT, 'tests', 'fixtures', 'stub-senior-jd-fetch.mjs')).href;
        const dropped = runScan(['--search-queries'], '', { NODE_OPTIONS: `--import=${preload}` }, PORTALS.replace('tracked_companies: []', `  - name: Lever Retitled
    query: 'site:jobs.lever.co "Platform" retitled'
    enabled: true
tracked_companies: []
experience_filter:
  years: 3
  action: drop`));
        const rows = dropped.history.split('\n').filter((l) => l.split('\t')[0] === HIT).map((l) => l.split('\t')[5]);
        check(!urlsIn(dropped.pipeline).has(HIT) && rows.includes('skipped_experience') && !rows.includes('skipped_title'),
          'a posting the experience filter drops gets no title pin from its other wording', dropped.history || dropped.out);
        const relaxed = runScan(['--search-queries'], dropped.history);
        check(urlsIn(relaxed.pipeline).has(HIT), 'turning the experience filter off hands the posting back', relaxed.history || relaxed.out);
      }
      {
        const preload = pathToFileURL(join(ROOT, 'tests', 'fixtures', 'stub-lever-rejected-title.mjs')).href;
        const native = runScan(['--search-queries'], '', { NODE_OPTIONS: `--import=${preload}` }, PORTALS.replace('tracked_companies: []', `tracked_companies:
  - name: Acme Co
    careers_url: https://jobs.lever.co/acmeco`));
        const rows = native.history.split('\n').filter((l) => l.split('\t')[0] === HIT).map((l) => l.split('\t')[5]);
        check(urlsIn(native.pipeline).has(HIT) && rows.includes('added') && rows.includes('skipped_title'),
          'a native title rejection is still recorded when a search wording of the same URL passes', native.history || native.out);
      }
      {
        const seeded = runScan(['--search-queries'],
          `url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n${HIT}\t2026-11-04\twebsearch-api\tOld title\tAcme Co\tskipped_title\n`);
        const cells = seeded.out.split('\n').find((l) => /^\s+\(tracked companies\)/.test(l))?.trim().split(/\s{2,}/).slice(1).map(Number) || [];
        const [fetched, source, title, location, age, other, seen, added] = cells;
        check(title === 1 && fetched === source + title + location + age + other + seen + added,
          'a historical title skip lands in the title column, so the source row balances', seeded.out);
      }
      {
        const row = (day, title, status) => `${HIT}\t2026-11-0${day}\twebsearch-api\t${title}\tAcme Co\t${status}\n`;
        const again = runScan(['--search-queries'],
          `url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n${row(1, 'Director, Engineering', 'skipped_title')}${row(2, 'Other', 'skipped_location')}${row(3, 'Director, Platform Engineering', 'skipped_title')}`,
          {}, PORTALS.replace("\"Platform\"'", "\"Platform\" retitled'"));
        const retitled = again.history.split('\n').filter((l) => l.startsWith(`${HIT}\t`) && l.includes('\tDirector, Engineering\t'));
        check(retitled.length === 2, 'a location row between two title rows does not hide a returning title rejection', again.history || again.out);
      }
      const failed = runScan(['--search-queries'], '', { CO_TEST_CLAUDE_FAIL: 'ECONNREFUSED' });
      const failedRow = failed.health.split('\n').map((l) => l.split('\t')).find((c) => c[1] === 'search: Lever Platform');
      check(failed.runs === 1 && failedRow?.[2] === 'unknown', 'a failed claude run is recorded as unknown and never relaunched by the transient retry pass', failed);
      const scoped = runScan(['--search-queries', '--company', 'Acme Co']);
      check(scoped.runs === 1 && urlsIn(scoped.pipeline).has(HIT) && !urlsIn(scoped.pipeline).has('https://careers.other.example/jobs/platform-fixture'),
        '--company runs a query whose label names no employer and keeps only that company', scoped);
      const suffixed = runScan(['--search-queries', '--company', 'Lever Platform, Inc.']);
      check(suffixed.runs === 1, '--company with a legal suffix still selects the query named without it', suffixed);
      check(urlsIn(on.pipeline).has('https://careers.other.example/jobs/platform-fixture'), 'a search hit on an employer site is still queued beside the dropped aggregator hits', on.pipeline);
      for (const host of ['www.linkedin.com', 'www.indeed.com', 'www.glassdoor.com']) {
        check(![...urlsIn(on.pipeline)].some((t) => URL.canParse(t) && new URL(t).hostname === host), `a ${host} search hit is dropped: a job is scored only from an employer or ATS URL`, on.pipeline);
      }
    }
  }
}
