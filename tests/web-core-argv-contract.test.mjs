// tests/web-core-argv-contract.test.mjs — the web app spawns core scripts with
// a fixed argv, and the core validates its own flags. Nothing linked the two.
//
// followup-cadence.mjs gained validateFlags() without `--json` on its
// KNOWN_FLAGS list, while both web follow-up routes had been spawning
// `[script, '--json']` all along. The script started exiting 1 with
// "unrecognized flag(s): --json"; both routes discard the error and resolve to
// "", so the UI rendered an empty follow-up list and told the user they were
// caught up. No test could see it: the suite exercised the cadence analysis
// in-process and never spawned the CLI with the web's argv.
//
// This file is that missing link. Every web call site that spawns a root
// script is listed below with the argv it passes, and the argv is put to the
// real script.
import { pass, fail, ROOT, NODE, rmSync, walkFiles } from './helpers.mjs';
import { spawnSync } from 'child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, relative, sep } from 'path';
import { parseTrackerRow, resolveColumns, trackerRowIdentity } from '../tracker-parse.mjs';

console.log('\nweb → core argv contract');

// Probe kinds:
//   'run'        — spawn the exact argv the web passes and require exit 0.
//   'flags-only' — the real run would sweep live job boards, so append --help
//                  instead. validateFlags() checks unrecognized flags BEFORE
//                  --help, so an argv the script rejects still exits 1 naming
//                  the flag, and exit 0 with usage means every flag was
//                  accepted. Same verdict on the flags, no network.
//   'json-any-exit' — spawn the exact argv and require stdout to parse as JSON,
//                  WHATEVER the exit status. For scripts whose contract is "you
//                  always get a payload": analyze-patterns.mjs exits 1 when it
//                  is under its minimum sample while still printing the object
//                  that explains why, and /api/patterns renders that object. A
//                  'run' probe would read the by-design exit 1 as a break; not
//                  probing at all would miss the core dropping the payload,
//                  which is the one change that silently empties the panel.
//   'none'       — the call site spawns node with an inline module rather than
//                  a root script with flags; listed so the enumeration at the
//                  bottom stays complete.
const CALL_SITES = [
  {
    source: 'web/src/app/api/followups/route.ts',
    script: 'followup-cadence.mjs',
    args: ['--json'],
    probe: 'run',
  },
  {
    source: 'web/src/app/api/followups/cadence/route.ts',
    script: 'followup-cadence.mjs',
    args: ['--json'],
    probe: 'run',
  },
  {
    source: 'web/src/app/api/doctor/route.ts',
    script: 'doctor.mjs',
    args: ['--json'],
    probe: 'run',
  },
  {
    // Before the set-status probe, which moves row 1 off Applied.
    source: 'web/src/lib/core-cli.ts',
    argvSource: 'web/src/app/api/followups/seed/route.ts',
    script: 'followup-seed.mjs',
    args: ['1', '--json'],
    probe: 'run',
  },
  {
    source: 'web/src/lib/core-cli.ts',
    argvSource: 'web/src/app/api/status/route.ts',
    script: 'set-status.mjs',
    // Both expectations match the fixture row. Stale identity and status
    // behavior is covered in web/tests/lib/status-expect-route.test.mjs.
    args: ['--row', '1', 'Responded', '--source', 'web', '--detach-jd-archive', '--json', '--expect-status', 'Applied', '--expect-row', '{{tracker-identity}}'],
    probe: 'run',
  },
  {
    source: 'web/src/lib/core-cli.ts',
    argvSource: 'web/src/app/api/status/route.ts',
    script: 'set-status.mjs',
    // The route builds ['--row', row, canon, '--source', 'web', '--detach-jd-archive', '--json'];
    // row 1 and Responded are the fixture tracker's row and a canonical state.
    // Idempotent after the probe above, which already moved the row there.
    args: ['--row', '1', 'Responded', '--source', 'web', '--detach-jd-archive', '--json'],
    probe: 'run',
  },
  {
    // The same route's {n, undo: true} shape. It takes back the Responded
    // write above, so row 1 is Applied again for the probes below.
    source: 'web/src/lib/core-cli.ts',
    argvSource: 'web/src/app/api/status/route.ts',
    script: 'set-status.mjs',
    args: ['--row', '1', '--undo', '--source', 'web', '--detach-jd-archive', '--json'],
    probe: 'run',
  },
  {
    source: 'web/src/app/api/portals/verify/route.ts',
    script: 'verify-portals.mjs',
    args: [],
    probe: 'run',
  },
  {
    source: 'web/src/app/api/tracker/delete/route.ts',
    script: 'tracker.mjs',
    // --dry-run is conditional in the route (added when the caller asks for a
    // preview); passing it keeps the probe off the fixture tracker.
    args: ['delete', '--num', '1', '--dry-run'],
    probe: 'run',
  },
  {
    source: 'web/src/lib/core/scan.ts',
    script: 'scan-ats-full.mjs',
    // The values are the route's own defaults; only the flag names matter here.
    args: ['--dry-run', '--since', '7', '--ats', 'greenhouse', '--limit', '150', '--json'],
    probe: 'flags-only',
  },
  {
    source: 'web/src/app/api/quiet-companies/route.ts',
    script: 'rejection-latency.mjs',
    // The route parses stdout, so the payload is the contract, not just exit 0.
    expectJson: true,
    // No flags: it prints JSON by default, like stats.mjs and upskill.mjs. With
    // no data/active-interviews.md in the fixture it reports zero rows checked
    // and still exits 0, which is the shape the route reads.
    args: [],
    probe: 'run',
  },
  {
    source: 'web/src/app/api/stats/route.ts',
    script: 'stats.mjs',
    // NO FLAGS. stats.mjs prints JSON by default and rejects `--json` outright
    // ("unrecognized flag(s): --json"), unlike every other route here — which is
    // exactly the drift this file exists to catch, so the empty argv is the
    // assertion.
    args: [],
    probe: 'json-any-exit',
  },
  {
    source: 'web/src/app/api/patterns/route.ts',
    script: 'analyze-patterns.mjs',
    // Exits 1 on this one-row fixture, by design: it is under its minimum
    // sample and says so in a JSON payload the route renders. The contract is
    // the payload, not the status.
    args: [],
    probe: 'json-any-exit',
  },
  {
    source: 'web/src/app/api/keyword-match/route.ts',
    script: 'keyword-match.mjs',
    // {{report}} and {{cv}} are replaced with the fixture files below. This
    // script takes a FILE as its first argument, so unlike every other site
    // here the argv is only meaningful against a real report — and `--help`
    // exits 1, so 'flags-only' cannot stand in for it either. The route adds
    // --cv when a tailored HTML sibling is on disk.
    args: ['{{report}}', '--json', '--cv', '{{cv}}'],
    probe: 'run',
  },
  {
    source: 'web/src/app/api/upskill/route.ts',
    script: 'upskill.mjs',
    // No flags: upskill.mjs prints JSON by default and rejects a --json flag,
    // the same convention stats.mjs and company-history.mjs follow while the
    // follow-up routes pass one. The empty argv is the assertion.
    args: [],
    probe: 'run',
  },
  {
    source: 'web/src/app/api/company-history/route.ts',
    script: 'company-history.mjs',
    // The fixture tracker's own company, so the probe exercises a real lookup
    // rather than the not-found fallback.
    args: ['--company', 'Northwind Robotics'],
    probe: 'run',
  },
  {
    source: 'web/src/app/api/linkedin-import/route.ts',
    script: 'linkedin-import.mjs',
    // The route pipes the pasted alert on stdin. The probe sends none; the
    // route only needs the JSON payload the paste box shows.
    args: ['--json'],
    probe: 'json-any-exit',
  },
  {
    source: 'web/src/lib/core-cli.ts',
    argvSource: 'web/src/app/api/answers/route.ts',
    script: 'application-answers.mjs',
    // The route sends the payload on stdin. A 'run' probe would need one, and
    // would write a section onto the fixture report for no assertion gain:
    // --help stands in for the write. parseArgs() rejects an unrecognized flag
    // before --help is honoured, so the probe still fails the day the script
    // drops one of these flags.
    args: ['--report', '{{report}}', '--input', '-', '--state', 'filled', '--expect-section', 'a'.repeat(64)],
    probe: 'flags-only',
  },
  {
    source: 'web/src/app/api/inbox/route.ts',
    script: 'agent-inbox.mjs',
    args: ['resolve', '1', '--expect=item', '--result=done'],
    probe: 'flags-only',
  },
  {
    source: 'web/src/app/api/inbox/route.ts',
    script: 'agent-inbox.mjs',
    args: ['delete', '1', '--expect-exact=item', '--expect-stamp=none'],
    probe: 'flags-only',
  },
  {
    source: 'web/src/lib/core/pipeline.ts',
    script: null,
    args: [],
    probe: 'none',
  },
  {
    source: 'web/src/lib/core/pipeline-add-url.ts',
    script: null,
    args: [],
    probe: 'none',
  },
  {
    // Like pipeline.ts: `node --input-type=module -e` with an inline module
    // that imports captureJd() from capture-jd.mjs. No flags reach the script.
    source: 'web/src/lib/core/capture.ts',
    script: null,
    args: [],
    probe: 'none',
  },
  {
    // Spawns archive-posting --pipeline or verify-ats, so one argv cannot be
    // probed as a whole; listed for the flag enumeration.
    source: 'web/src/app/api/pipeline-op/route.ts',
    script: null,
    args: ['--pipeline'],
    probe: 'none',
  },
  {
    // The archive op. --help stands in for the run, which would fetch postings;
    // flag validation rejects an unknown flag before it reaches --help.
    source: 'web/src/app/api/pipeline-op/route.ts',
    script: 'archive-posting.mjs',
    args: ['--pipeline'],
    probe: 'flags-only',
  },
  {
    // The cv-ats op passes a generated CV's path; a local scan, no network.
    source: 'web/src/app/api/pipeline-op/route.ts',
    script: 'verify-ats.mjs',
    args: ['{{cv-html}}'],
    probe: 'run',
  },
  {
    source: 'web/src/lib/comp-server.ts',
    script: 'tracker.mjs',
    args: ['query', '--json'],
    probe: 'run',
  },
];

/**
 * Verify the static half of the contract against a checkout root.
 *
 * `tests/` is deliberately shipped by the updater while `web/` is not. The
 * dynamic argv probes above still apply to that core-only install, but there
 * are no web call sites to inspect there. Treat that absence as a scoped skip;
 * if web/ is present, keep every source-consistency assertion strict.
 *
 * @param {{root?: string, reportPass?: (message: string) => void, reportFail?: (message: string) => void}} options
 * @returns {{skipped: boolean}}
 */
export function verifyWebStaticSources({ root = ROOT, reportPass = pass, reportFail = fail } = {}) {
  // web/ ships as its own release-please component and is excluded from
  // SYSTEM_PATHS wholesale (validate-system-paths-coverage.mjs,
  // EXCLUDE_PREFIXES = ['web/']), so `update-system.mjs apply` never installs
  // it. An install created that way has no web/ at all, and the two checks
  // below read the web sources unconditionally: readFileSync threw ENOENT and
  // took the whole suite with it, so the argv probes above — which need only
  // the core scripts and are the point of this file — reported nothing either.
  const webRoot = join(root, 'web');
  if (!existsSync(webRoot)) {
    reportPass('web/ is not present in this checkout — skipping static argv-source contract');
    return { skipped: true };
  }

  const webSrcRoot = join(webRoot, 'src');
  if (!existsSync(webSrcRoot)) {
    reportFail('web/ exists but web/src is missing — cannot verify the static argv-source contract');
    return { skipped: false };
  }

  // Every `"--flag"` literal in a listed source must appear in its argv here.
  // This covers the argv literals the routes write inline; it does NOT cover a
  // flag assembled at runtime from a variable or a template string. A route
  // that spawns through a shared runner names its own file as `argvSource`.
  // A source with more than one argv shape lists one probe per shape, so a
  // flag counts as covered when any probe for that source passes it.
  const probedFlags = new Map();
  for (const site of CALL_SITES) {
    const argvSource = site.argvSource ?? site.source;
    probedFlags.set(argvSource, [...(probedFlags.get(argvSource) ?? []), ...site.args]);
  }
  const flagDrift = [];
  for (const [argvSource, args] of probedFlags) {
    const src = readFileSync(join(root, argvSource), 'utf-8');
    const literals = [...new Set([...src.matchAll(/"(--[a-z][a-z0-9-]*)"/g)].map((m) => m[1]))];
    for (const flag of literals) {
      if (!args.includes(flag))
        flagDrift.push(`${argvSource} passes ${flag}, which no probe above covers`);
    }
  }
  if (flagDrift.length === 0)
    reportPass('every --flag literal in the listed web sources is covered by a probe');
  else for (const d of flagDrift) reportFail(d);

  // Every web source that spawns a core script must be listed. A new route is
  // a new argv nobody has put to the script.
  const spawners = walkFiles(webSrcRoot, /\.(ts|tsx|mjs)$/)
    .map((f) => relative(root, f).split(sep).join('/'))
    .filter((rel) => {
      const src = readFileSync(join(root, rel), 'utf-8');
      return /\brootScript\(/.test(src) && /\b(execFile|spawn)\(/.test(src);
    });
  const listed = new Set(CALL_SITES.map((s) => s.source));
  const unlisted = spawners.filter((f) => !listed.has(f));
  if (unlisted.length === 0)
    reportPass(`all ${spawners.length} web sources that spawn a core script are listed here`);
  else reportFail(`web sources spawning a core script with no argv probe: ${unlisted.join(', ')}`);

  const stale = [...listed].filter((f) => !spawners.includes(f));
  if (stale.length === 0) reportPass('no stale entries — every listed source still spawns a core script');
  else reportFail(`listed sources that no longer spawn a core script: ${stale.join(', ')}`);

  return { skipped: false };
}

export function runWebCoreArgvContract() {
  const sandbox = mkdtempSync(join(tmpdir(), 'co-web-argv-'));
  try {
    // A minimal data root: one Applied row, enough for every script here to have
    // something to report on. Fictional company and role.
    const tracker = join(sandbox, 'data', 'applications.md');
    mkdirSync(join(sandbox, 'data'), { recursive: true });
    writeFileSync(
      tracker,
      '# Applications Tracker\n\n' +
        '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n' +
        '|---|------|---------|------|-------|--------|-----|--------|-------|\n' +
        '| 1 | 2026-01-05 | Northwind Robotics | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/001-northwind-robotics-2026-01-05.md) | fixture |\n',
      'utf-8',
    );

    // The report the fixture tracker already links to, which until now was not
    // written. keyword-match.mjs reads a report's `## Keywords extracted` block,
    // so a probe of its argv needs one to exist.
    const reportFile = join(sandbox, 'reports', '001-northwind-robotics-2026-01-05.md');
    mkdirSync(join(sandbox, 'reports'), { recursive: true });
    writeFileSync(
      reportFile,
      '**URL:** https://example.invalid/northwind\n**Legitimacy:** verified\n\n' +
        '## Keywords extracted\n\n- Go\n- PostgreSQL\n- Kubernetes\n\n' +
        '## Job Description (archived verbatim)\n\nFixture posting text.\n',
      'utf-8',
    );

    // keyword-match.mjs compares the report against the CV at the data root and
    // exits 1 when there is none, so the fixture needs both halves of the
    // comparison. Two of the three keywords above appear here on purpose: the
    // probe asserts the argv and the JSON shape, and a run with no overlap at
    // all would exercise a narrower path than the web's.
    writeFileSync(
      join(sandbox, 'cv.md'),
      '# Fixture CV\n\nBackend engineer. Go and PostgreSQL in production.\n',
      'utf-8',
    );

    const cvHtml = join(sandbox, 'cv-fixture.html');
    writeFileSync(
      cvHtml,
      '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><h1>Alex Example</h1><p>alex@example.com</p>' +
        '<h2>Professional Summary</h2><p>Backend engineer who builds and runs data services, with a focus on reliable APIs, ' +
        'clear operational dashboards, careful schema changes and documentation that the next person can follow.</p>' +
        '<h2>Work Experience</h2><h3>Engineer, Acme Example</h3><p>2020 - 2024</p><ul><li>Built services in Go.</li></ul>' +
        '<h2>Education</h2><p>BSc Computer Science, 2019</p><h2>Skills</h2><p>Go, PostgreSQL</p></body></html>\n',
      'utf-8',
    );

    const env = {
      ...process.env,
      CAREER_OPS_ROOT: sandbox,
      CAREER_OPS_DATA_DIR: '',
      // set-status.mjs resolves its root from the codebase, not from
      // CAREER_OPS_ROOT, so without this the probe would read and write the
      // developer's own tracker.
      CAREER_OPS_TRACKER: tracker,
      // The tracker index has its own override, which the query probe would open.
      CAREER_OPS_TRACKER_DB: join(sandbox, 'tracker.db'),
      // verify-portals.mjs reads portals.yml relative to the codebase root, and
      // a real one would put this probe on the network. Point it at a path that
      // does not exist: the script's documented no-op for a fresh setup.
      CAREER_OPS_PORTALS: join(sandbox, 'no-portals.yml'),
    };

    const lines = readFileSync(tracker, 'utf8').split('\n');
    const columns = resolveColumns(lines);
    const row = lines.map((line) => parseTrackerRow(line, columns)).find((candidate) => candidate?.num === 1);
    const fixtures = new Map([
      ['{{report}}', reportFile],
      ['{{cv}}', join(sandbox, 'cv.md')],
      ['{{cv-html}}', cvHtml],
      ['{{tracker-identity}}', trackerRowIdentity(row)],
    ]);

    for (const site of CALL_SITES) {
      if (site.probe === 'none') continue;
      const resolved = site.args.map((arg) => fixtures.get(arg) ?? arg);
      const argv = site.probe === 'flags-only' ? [...resolved, '--help'] : resolved;
      // Label with the TOKEN, not the resolved temp path: a failure message
      // naming /var/folders/…/T/co-web-argv-xyz/reports/… is unreadable and
      // changes every run.
      const label = `${site.script} ${(site.probe === 'flags-only' ? [...site.args, '--help'] : site.args).join(' ')}`.trim();
      const result = spawnSync(NODE, [join(ROOT, site.script), ...argv], {
        cwd: ROOT,
        encoding: 'utf-8',
        timeout: 60_000,
        env,
      });

      if (result.error || result.signal) {
        fail(`${label} — did not run (${result.error?.message || `killed by ${result.signal}`})`);
        continue;
      }
      if (site.probe === 'json-any-exit') {
        // The status is deliberately not asserted; the payload is the contract.
        // A rejected flag still fails here, because the script then prints usage
        // to stderr and nothing parseable to stdout.
        const start = (result.stdout || '').indexOf('{');
        try {
          if (start < 0) throw new Error('no JSON object on stdout');
          JSON.parse(result.stdout.slice(start));
          pass(`${label} — stdout parses as JSON at exit ${result.status} (${site.source})`);
        } catch (e) {
          const why = /unrecognized flag/.test(result.stderr || '')
            ? `${site.script} rejects a flag ${site.source} passes — ${result.stderr.trim()}`
            : `${e.message}; stderr: ${(result.stderr || '').trim().split('\n').slice(0, 2).join(' | ')}`;
          fail(`${label} — exit ${result.status} and ${why}`);
        }
        continue;
      }
      if (result.status !== 0) {
        // The flag rejection is the failure this file exists to catch, so name it.
        const why = /unrecognized flag/.test(result.stderr || '')
          ? `${site.script} rejects a flag ${site.source} passes — ${result.stderr.trim()}`
          : `exit ${result.status}: ${(result.stderr || result.stdout || '').trim().split('\n').slice(0, 3).join(' | ')}`;
        fail(`${label} — ${why}`);
        continue;
      }
      // JSON is asserted for a no-flag probe too. Three of these scripts
      // (stats, upskill, rejection-latency) print JSON BY DEFAULT and reject a
      // --json flag, so keying the check on the flag skipped exactly the sites
      // whose routes parse stdout — a script that started printing a banner
      // would have passed this probe and returned `available: false` in the app.
      if (site.probe === 'run' && (argv.includes('--json') || site.expectJson)) {
        try {
          JSON.parse(result.stdout);
          pass(`${label} — exit 0, stdout parses as JSON (${site.source})`);
        } catch (e) {
          fail(`${label} — exit 0 but stdout is not JSON: ${e.message}`);
        }
      } else {
        pass(`${label} — exit 0 (${site.source})`);
      }
    }

    verifyWebStaticSources();
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

if (process.env.CAREER_OPS_WEB_ARGV_CONTRACT_STATIC_ONLY !== '1') {
  runWebCoreArgvContract();
}
