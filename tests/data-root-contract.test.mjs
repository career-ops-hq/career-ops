// tests/data-root-contract.test.mjs: every script keeps the user's files under
// the data root.
//
// The User Layer (DATA_CONTRACT.md) lives under the data root that
// path-resolver.mjs resolves: CAREER_OPS_ROOT or CAREER_OPS_DATA_DIR, a
// .career-ops-data marker, the plugin-install default, or the checkout. A script
// that resolves a user file against its own directory or the working directory
// works in a plain checkout and fails once the data lives elsewhere, usually
// without an error: it finds no tracker, no reports, no .env, and says so as if
// the user had none.
//
// Two checks hold every script to that:
//
//   SCRIPTS      one row per script. It runs with CAREER_OPS_ROOT naming a
//                sandbox data root and a different, empty working directory,
//                then checks the script read or wrote the data root's files. A
//                script that looks in its own directory or the cwd finds
//                nothing there, or a decoy. Nothing new may appear in the
//                working directory.
//   convention   scans every tracked script for a user-layer path built on its
//                own directory or the cwd, and a System Layer path built on the
//                data root.
//
// Each row sets only CAREER_OPS_ROOT. Which of the variables, the marker or the
// default wins is path-resolver.mjs's job, tested once in test-all.mjs and
// tests/claude-plugin-install.test.mjs; a script that goes through the resolver
// inherits it, and the convention test catches one that doesn't.
//
// A script needing a data-root fix adds a row here, not a new test file. A case
// whose answer is not "the data root's file", such as an override variable or an
// explicit ./ path, is a named test further down.
//
// Run: node --test tests/data-root-contract.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { trackedFiles } from '../lib/mjs-files.mjs';
import { walkTree } from '../lib/walk-tree.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const lines = (...l) => l.join('\n');

/**
 * A scratch directory holding `files`, removed when the test ends. Its real
 * path, so a script that canonicalizes (macOS /var is /private/var) names the
 * same string.
 */
function sandbox(t, prefix, files = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `co-dr-${prefix}-`)));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}

/** Every entry under `dir`, of any type, relative, sorted. `skip` sees them all; it vetoes none. */
function listing(dir) {
  const found = [];
  const record = (entry, parent) => {
    found.push(join(parent, entry.name).slice(dir.length + 1).split('\\').join('/'));
    return false;
  };
  walkTree(dir, { allowNestedCheckouts: true, skip: record });
  return found.sort();
}

// Any career-ops or model variable the developer has exported would pick a file
// or a key for the script, so a row sees none of them.
const OWNED = /^(CAREER_OPS_|GEMINI_|OPENAI_|OLLAMA_|OPENROUTER_|ANTHROPIC_)/i;

/**
 * Runs `script` with `data` as CAREER_OPS_ROOT and `cwd` as the working
 * directory. Returns the spawn result with `out` holding stdout and stderr.
 */
function runIn({ data, cwd }, script, args = [], env = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !OWNED.test(k)));
  const r = spawnSync(process.execPath, [join(ROOT, script), ...args], {
    cwd, encoding: 'utf-8', timeout: 60_000,
    env: { ...base, CAREER_OPS_ROOT: data, ...env },
  });
  assert.equal(r.error, undefined, `spawn failed: ${r.error?.message}`);
  return { ...r, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/**
 * A row's runner: `files` seed the data root, `cwdFiles` the working
 * directory (a decoy the script must not read). `args` and `env` may be
 * functions of the two roots. The run must exit with `status`; null accepts any exit.
 */
const cli = (script, { args = [], files = {}, cwdFiles = {}, env = {}, status = 0 } = {}) => (t) => {
  const data = sandbox(t, 'data', files);
  const cwd = sandbox(t, 'cwd', cwdFiles);
  const roots = { data, cwd, cwdSeeded: listing(cwd) };
  const r = runIn(roots, script, typeof args === 'function' ? args(roots) : args, typeof env === 'function' ? env(roots) : env);
  if (status !== null) assert.equal(r.status, status, describeSpawn(r, `${script} exited ${r.status}, expected ${status}\n\n`));
  return { ...r, ...roots, read: (rel) => readFileSync(join(data, rel), 'utf-8') };
};

/** The file URL of a repo module, quoted for a probe's source. */
const mod = (rel) => JSON.stringify(new URL(`../${rel}`, import.meta.url).href);

/**
 * A row's runner for a module that resolves its paths at import, or a function
 * with no CLI: runs `code` as a module in a child with the same roots. `code`
 * passes what it found to `report(value)`, which the row's check gets as
 * `r.value`.
 */
const probe = (code, { files = {}, cwdFiles = {} } = {}) => (t) => {
  const data = sandbox(t, 'data', files);
  const cwd = sandbox(t, 'cwd', cwdFiles);
  const roots = { data, cwd, cwdSeeded: listing(cwd) };
  const src = `const report = (v) => process.stdout.write('<<<' + JSON.stringify(v) + '>>>');\n${code}`;
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !OWNED.test(k)));
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd, encoding: 'utf-8', timeout: 60_000, env: { ...base, CAREER_OPS_ROOT: data } });
  assert.equal(r.status, 0, describeSpawn(r, 'the probe failed\n\n'));
  const m = r.stdout.match(/<<<([\s\S]*)>>>/);
  assert.ok(m, `the probe reported nothing: ${r.stdout.slice(0, 300)}`);
  return { ...roots, value: JSON.parse(m[1]), read: (rel) => readFileSync(join(data, rel), 'utf-8') };
};

const blacklist = (company) => `| Company | Since | Scope | Reason |\n|---|---|---|---|\n| ${company} | 2026-01-01 | company | fixture |\n`;
const checkpoint = (tag) => JSON.stringify({ version: 1, current: null, tag });

const STORY_BANK = lines('# Story Bank', '', '### [Delivery] Cut deploy time',
  '**Situation:** Releases took four hours of manual steps.', '**Task:** Make releases routine.',
  '**Action:** Built a pipeline with staged rollout.', '**Result:** Cut deploy time by 40 minutes per release.',
  '**Tags:** ci, automation', '');
const STORIES = { 'interview-prep/story-bank.md': STORY_BANK, 'cv.md': '# CV\n\n- Cut deploy time by 40 minutes per release.\n' };

const TRACKER_HEAD = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
];
const tracker = (...rows) => lines(...TRACKER_HEAD, ...rows, '');
const ACME = (status = 'Applied', role = 'Backend Engineer') => `| 1 | 2026-01-05 | Acme | ${role} | 4.2/5 | ${status} | ❌ | [1](../reports/001-acme.md) | n |`;
// The working directory carries its own tracker, so a script that reads the cwd
// reports the wrong role instead of nothing.
const DECOY_TRACKER = { 'data/applications.md': tracker(ACME('Hired', 'cwd role')) };
const CV_HTML = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>CV</title></head><body>'
  + '<h1>Jane Doe</h1><div>jane@example.com | +1 415 555 0100</div>'
  + '<h2>Experience</h2><p>Process engineering across deposition, etch and yield analysis '
  + 'in high volume semiconductor manufacturing over more than a decade of practice.</p>'
  + '<h2>Education</h2><p>BS Chemical Engineering, 2014.</p>'
  + '<h2>Skills</h2><p>Python, MATLAB, SPC.</p></body></html>';
// A tracker and an interview session for the analysis scripts.
const ANALYSIS = {
  'data/applications.md': tracker(
    '| 1 | 2026-01-05 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](r1.md) | n |',
    '| 2 | 2026-02-05 | Globex | ML Engineer | 4.4/5 | Interview | ✅ | [2](r2.md) | n |'),
  'interview-prep/sessions/acme-backend-r1.md': lines('---', 'company: Acme', 'role: Backend Engineer', 'round: 1',
    'date: 2026-08-26', 'competencies: [system-design]', '---', 'Round 1 notes.', ''),
};

const REPLY_TRACKER = tracker('| 1 | 2026-09-01 | Acme Corp | Senior Backend Engineer | 4.5/5 | Applied | ✅ | [1](reports/001-acme.md) | Applied online |');
const REPLY = [{ message_id: 'm1', subject: 'Your application to Acme Corp', from: 'recruiting@acmecorp.com', body_snippet: 'We would like to schedule an interview with you.', date: '2026-09-20' }];
const CONTACTS = '# name\tcompany\ttype\ttitle\tphone\temail\tlinkedin\ttracker\tnotes\nJane Doe\tAcme\trecruiter\tTalent Partner\t\tjane@acme.example\t\t-\tmet at screen\n';

const JD = 'Senior Platform Engineer at Acme. Build and run the payments APIs.';
const NO_PORTALS = 'job_boards: []\ntracked_companies: []\n';
// The context files an evaluator loads before it does anything else.
const EVAL_CONTEXT = { 'cv.md': '# CV\n', 'modes/_profile.md': '# Profile\n', 'config/profile.yml': 'candidate:\n  full_name: Test\n' };

// [name, run, check]. `run(t)` runs the script against a sandbox data root and
// returns the result; `check(r)` asserts what it read or wrote came from there.
const SCRIPTS = [
  ['agent-inbox: add queues into data/agent-inbox.md',
    cli('agent-inbox.mjs', { args: ['add', 'queue a scan'] }),
    (r) => assert.match(r.read('data/agent-inbox.md'), /^- \[ \] .* — queue a scan$/m)],
  ['application-artifacts: --init lays out output/ under the data root',
    cli('application-artifacts.mjs', { args: ['--report', '42', '--company', 'Fictional', '--role', 'Engineer', '--init'] }),
    (r) => assert.equal(JSON.parse(r.stdout).root, join(r.data, 'output', '042-fictional-engineer'))],
  ['calibrate: the tracker',
    cli('calibrate.mjs', { files: ANALYSIS }),
    (r) => assert.match(r.stdout, /in flight \(not counted\): [1-9]|Resolved outcomes: [1-9]/, r.out.slice(0, 400))],
  ['batch-evaluate-gemini: its PATHS table',
    probe(`report((await import(${mod('batch-evaluate-gemini.mjs')})).PATHS);`),
    (r) => {
      assert.ok(r.value.profile.startsWith(r.data), `_profile.md resolved to ${r.value.profile}`);
      assert.equal(r.value.trackerAdditions, join(r.data, 'batch', 'tracker-additions'), 'merge-tracker reads additions from the data root');
      assert.deepEqual(Object.entries(r.value).filter(([, v]) => typeof v === 'string' && v.startsWith(r.cwd)), []);
    }],
  ['batch-evaluate-gemini: the data root .env holds the API key',
    cli('batch-evaluate-gemini.mjs', { files: { ...EVAL_CONTEXT, '.env': 'GEMINI_API_KEY=key-from-the-data-root\n' } }),
    (r) => assert.match(r.out, /No pipeline\.md found\./)],
  ['contacts: --vcf reads contacts.tsv and writes output/contacts.vcf',
    cli('contacts.mjs', { args: ['--vcf'], files: { 'data/contacts.tsv': CONTACTS } }),
    (r) => { assert.match(r.stdout, /Wrote 1 contact/); assert.match(r.read('output/contacts.vcf'), /FN:Jane Doe/); }],
  ['followup-seed: creates follow-ups.md with the pin',
    cli('followup-seed.mjs', { args: ['1', '--json'], files: { 'data/applications.md': REPLY_TRACKER } }),
    (r) => { assert.equal(JSON.parse(r.stdout).seeded, true); assert.match(r.read('data/follow-ups.md'), /- next #1 /); }],
  ['fix-slugs: the default portals.yml',
    cli('fix-slugs.mjs', { files: { 'portals.yml': NO_PORTALS } }),
    (r) => { assert.doesNotMatch(r.out, /no portals file/); assert.match(r.out, /No resolvable slug fixes found/); }],
  ['generate-pdf: an output path inside the data root is inside its workspace',
    cli('generate-pdf.mjs', { args: ({ data }) => [join(data, 'output', 'cv.html'), join(data, 'output', 'cv.pdf')], files: { 'output/cv.html': CV_HTML }, status: null }),
    (r) => {
      assert.doesNotMatch(r.out, /outside the tracker workspace|escapes the tracker workspace/i, r.out.slice(0, 500));
      // Validation got as far as reporting its input, so the check above saw the boundary.
      assert.match(r.out, /\u{1F4C4} Input:/u, r.out.slice(0, 500));
      if (r.status !== 0) assert.match(r.out, /browser|chromium|playwright|executable|Failed to launch/i, r.out.slice(0, 500));
    }],
  ['funnel-velocity: the tracker, with templates/ from the code root',
    cli('funnel-velocity.mjs', { args: ['--summary'], files: ANALYSIS }),
    (r) => {
      assert.doesNotMatch(r.out, /No tracker found/i);
      assert.match(r.out, /Funnel Calibration/i);
      assert.doesNotMatch(r.out, /states\.yml|benchmarks\.yml/i, 'a System Layer template was looked for in the data root');
    }],
  ['gemini-eval: the data root .env holds the API key',
    cli('gemini-eval.mjs', { args: ['--context-only', JD], files: { ...EVAL_CONTEXT, '.env': 'GEMINI_API_KEY=key-from-the-data-root\n' } }),
    (r) => assert.doesNotMatch(r.out, /GEMINI_API_KEY not found/)],
  ['hired-share: --status reads the tracker and --mark writes its state beside it',
    (t) => {
      const r = cli('hired-share.mjs', { args: ['--status'], files: { 'data/applications.md': tracker(ACME('Hired', 'data role')) }, cwdFiles: DECOY_TRACKER })(t);
      const mark = runIn(r, 'hired-share.mjs', ['--report', '1', '--mark', 'later']);
      assert.equal(mark.status, 0, describeSpawn(mark));
      return r;
    },
    (r) => {
      assert.deepEqual(JSON.parse(r.stdout).hires.map((h) => h.role), ['data role']);
      assert.equal(JSON.parse(r.read('data/.hired-share-state.json')).byReport['1'].status, 'later');
    }],
  ['keyword-match: a reports/ path and a --cv file',
    cli('keyword-match.mjs', {
      args: ['reports/001-example-2026-01-01.md', '--cv', 'cv-alt.md'],
      files: {
        'cv-alt.md': '# Candidate\n\nRan Kubernetes clusters.\n',
        'reports/001-example-2026-01-01.md': lines('# Evaluation: Example — Data Engineer', '', '## Keywords extracted', 'Python, Docker, Kubernetes', ''),
      },
      cwdFiles: { 'reports/001-example-2026-01-01.md': lines('# Evaluation: stale copy', '', '## Keywords extracted', 'Rust, Haskell', '') },
    }),
    (r) => { assert.match(r.stdout, /\*\*Present \(1\):\*\* Kubernetes/); assert.doesNotMatch(r.stdout, /Rust|Haskell/); }],
  ['keyword-match: --jd-text under jds/ against cv.md',
    cli('keyword-match.mjs', {
      args: ['--jd-text', 'jds/example.md'],
      files: {
        'cv.md': '# Candidate\n\nBuilt Python services and Docker images.\n',
        'jds/example.md': lines('Data Engineer', '',
          'We are hiring a data engineer to build and run our data platform. You will design batch and streaming pipelines,',
          'own their reliability, and work closely with analysts and product teams. Requirements: strong Python, hands-on',
          'Docker and Kubernetes, solid SQL, and experience operating services in production. Nice to have: Terraform and AWS.', ''),
      },
    }),
    (r) => assert.match(r.stdout, /Present \(\d+\):\*\* [^\n]*Python/)],
  ['match-star: the story bank',
    cli('match-star.mjs', { args: ['--list'], files: STORIES }),
    (r) => { assert.doesNotMatch(r.out, /not found/i); assert.match(r.out, /Cut deploy time/); }],
  ['mark-pdf-ready: the tracker',
    cli('mark-pdf-ready.mjs', { args: ['1'], files: { 'data/applications.md': tracker(ACME()) } }),
    (r) => { assert.match(r.stdout, /#1 Acme/); assert.match(r.read('data/applications.md'), /✅/); }],
  ['negotiation-roi: the story bank and cv.md its safety gate compares',
    cli('negotiation-roi.mjs', { args: ['--summary', '--wage', '120000', '--frequency', 'annually'], files: STORIES }),
    (r) => { assert.match(r.out, /Stories scanned:\s*1/); assert.doesNotMatch(r.out, /story-bank\.md not found/i); }],
  ['ollama-eval: the data root .env',
    cli('ollama-eval.mjs', { args: [JD], files: { '.env': 'OLLAMA_NUM_CTX=not-a-number\n' }, status: 1 }),
    (r) => assert.match(r.out, /Invalid OLLAMA_NUM_CTX: "not-a-number"/)],
  ['openai-eval: the data root .env',
    cli('openai-eval.mjs', { args: [JD], files: { '.env': 'OPENAI_BASE_URL=not-a-url\n' }, status: 1 }),
    (r) => assert.match(r.out, /Invalid OPENAI_BASE_URL: "not-a-url"/)],
  ['openai-tailor: the data root .env',
    cli('openai-tailor.mjs', {
      args: ({ data }) => ['--jd', join(data, 'jd.txt'), '--report', join(data, 'report.md')],
      files: { '.env': 'OPENAI_BASE_URL=not-a-url\n', 'jd.txt': JD, 'report.md': '# Report\n' },
      status: 1,
    }),
    (r) => assert.match(r.out, /Invalid OPENAI_BASE_URL: "not-a-url"/)],
  ['outcome: the tracker',
    cli('outcome.mjs', { args: ['1', 'rejected'], files: { 'data/applications.md': tracker(ACME()) }, status: null }),
    (r) => { assert.doesNotMatch(r.out, /Tracker not found|No tracker found/i); assert.match(r.read('data/applications.md'), /Rejected/); }],
  ['paste-reply and reply-watch: the candidates file they hand over',
    (t) => {
      const email = 'Subject: Thanks for applying\nFrom: jobs@acme.example\n\nWe received your application.\n';
      const r = cli('paste-reply.mjs', { args: ({ data }) => ['--file', join(data, 'email.txt')], files: { 'email.txt': email, 'data/applications.md': tracker(ACME('Applied', 'data role')) }, cwdFiles: DECOY_TRACKER })(t);
      const watch = runIn(r, 'reply-watch.mjs', [], {}, 'n\n');
      assert.equal(watch.status, 0, describeSpawn(watch));
      return { ...r, watch };
    },
    (r) => {
      assert.equal(JSON.parse(r.read('data/reply-candidates.json')).length, 1);
      assert.match(r.watch.stdout, /Today: 1 application updates need review/);
    }],
  ['plugins: the tracker and pipeline paths, and the snapshot read from them',
    probe(`const { _testPaths, _testBuildSnapshot } = await import(${mod('plugins.mjs')});
      report({ ..._testPaths, urls: _testBuildSnapshot().pipeline.map((e) => e.url) });`,
    { files: { 'data/pipeline.md': '# Pipeline\n- [ ] https://example.com/job/1\n- [x] https://example.com/job/2\n', 'data/applications.md': '# Applications Tracker\n' } }),
    (r) => {
      assert.ok(r.value.APPLICATIONS_PATH.startsWith(r.data), r.value.APPLICATIONS_PATH);
      assert.equal(r.value.PIPELINE_PATH, join(r.data, 'data', 'pipeline.md'));
      assert.deepEqual(r.value.urls, ['https://example.com/job/1', 'https://example.com/job/2']);
    }],
  ['reply-watch: the tracker and the candidates file',
    cli('reply-watch.mjs', { files: { 'data/applications.md': REPLY_TRACKER, 'data/reply-candidates.json': JSON.stringify(REPLY) }, cwdFiles: DECOY_TRACKER }),
    (r) => { assert.ok(r.stdout.includes('Acme Corp — Senior Backend Engineer'), r.stdout.slice(0, 300)); assert.match(r.stdout, /Type: Interview/); }],
  ['scan: the blacklist',
    probe(`report([...(await import(${mod('scan.mjs')})).loadBlacklist().keys()]);`,
      { files: { 'data/blacklist.md': blacklist('RealCo') }, cwdFiles: { 'data/blacklist.md': blacklist('DecoyCo') } }),
    (r) => assert.deepEqual(r.value, ['realco'])],
  ['scan: the run summary lands in data/scan-runs.tsv',
    probe(`(await import(${mod('scan.mjs')})).appendScanRunSummary({ companies: 1, boards: 1, found: 0 }); report(true);`),
    (r) => assert.ok(r.read('data/scan-runs.tsv').length > 0)],
  ['scan: the exported pipeline and portals paths',
    probe(`const m = await import(${mod('scan.mjs')}); report({ pipeline: m.PIPELINE_PATH, portals: m.PORTALS_PATH });`),
    (r) => { assert.ok(r.value.pipeline.startsWith(r.data), r.value.pipeline); assert.ok(r.value.portals.startsWith(r.data), r.value.portals); }],
  ['scan-ats-full: the resume checkpoint',
    probe(`report((await import(${mod('scan-ats-full.mjs')})).loadCheckpoint()?.tag ?? 'none');`,
      { files: { 'data/cache/ats-full-checkpoint.json': checkpoint('data-root') }, cwdFiles: { 'data/cache/ats-full-checkpoint.json': checkpoint('cwd') } }),
    (r) => assert.equal(r.value, 'data-root')],
  ['set-status: the tracker, with the status log beside it',
    cli('set-status.mjs', { args: ['1', 'Interview', '--note', 'data-root check'], files: { 'data/applications.md': tracker(ACME()) } }),
    (r) => {
      const text = r.read('data/applications.md');
      assert.match(text, /\|\s*Interview\s*\|/);
      assert.doesNotMatch(text, /\|\s*Applied\s*\|/);
      assert.match(r.read('data/status-log.tsv'), /Interview/);
    }],
  ['verify-cv-facts: cv.md and config/cv-facts.json',
    cli('verify-cv-facts.mjs', {
      args: ({ data }) => [join(data, 'generated.md')],
      files: {
        'cv.md': '# CV\n\n- Led a team of 12 engineers.\n',
        'config/cv-facts.json': JSON.stringify({ forbidden_phrases: ['ninja rockstar'], warn_phrases: [] }),
        'generated.md': '# Generated CV\n\n- Led a team of 12 engineers.\n- A ninja rockstar developer.\n',
      },
      status: null,
    }),
    (r) => {
      assert.doesNotMatch(r.out, /absent from sources/i, 'the claim from the data root cv.md was reported as fabricated');
      assert.doesNotMatch(r.out, /fact-gate config not found/i);
      assert.match(r.out, /ninja rockstar/i, 'the forbidden phrase from the data root config was not caught');
    }],
  ['story-provenance-check: the story bank and cv.md',
    cli('story-provenance-check.mjs', { args: ['--summary'], files: STORIES }),
    (r) => {
      assert.ok(r.out.includes(`Story bank: ${join(r.data, 'interview-prep', 'story-bank.md')}\n`), r.out.slice(0, 400));
      assert.ok(r.out.includes(`CV:         ${join(r.data, 'cv.md')}\n`), r.out.slice(0, 400));
    }],
  ['weekly-digest: interview sessions',
    cli('weekly-digest.mjs', { args: ['--summary', '--from', '2026-08-24', '--to', '2026-08-30'], files: ANALYSIS }),
    (r) => assert.match(r.out, /Sessions:\s+1 in range/)],
  ['validate-portals: the default portals.yml',
    cli('validate-portals.mjs', {
      files: { 'portals.yml': lines('job_boards: []', 'tracked_companies:', '  - name: Acme', '    provider: not-a-real-provider', '    careers_url: https://jobs.lever.co/acme', '    enabled: true', '') },
      status: 1,
    }),
    (r) => { assert.ok(r.out.includes(`validate-portals: ${join(r.data, 'portals.yml')}`), r.out); assert.match(r.out, /unknown provider "not-a-real-provider"/); }],
];

for (const [name, run, check] of SCRIPTS) {
  test(`${name}: read from the data root, nothing in the cwd`, (t) => {
    const r = run(t);
    check(r);
    assert.deepEqual(listing(r.cwd), r.cwdSeeded, `${name} wrote into the working directory`);
  });
}

// ── Named cases: overrides and explicit paths ────────────────────────────

test('application-artifacts: --root names the output directory, whatever the data root', (t) => {
  const r = cli('application-artifacts.mjs', { args: ({ cwd }) => ['--report', '42', '--company', 'Fictional', '--role', 'Engineer', '--init', '--root', join(cwd, 'explicit')] })(t);
  assert.equal(JSON.parse(r.stdout).root, join(r.cwd, 'explicit', '042-fictional-engineer'));
});

test('contacts: --vcf writes inside the data root and refuses the cwd and the checkout', (t) => {
  const inside = cli('contacts.mjs', { args: ({ data }) => ['--vcf', join(data, 'output', 'custom.vcf')], files: { 'data/contacts.tsv': CONTACTS } })(t);
  assert.match(inside.read('output/custom.vcf'), /FN:Jane Doe/);
  const inCheckout = join(ROOT, 'output', `contacts-vcf-guard-${process.pid}.vcf`);
  t.after(() => rmSync(inCheckout, { force: true }));
  for (const target of [({ cwd }) => join(cwd, 'escape.vcf'), () => inCheckout]) {
    const r = cli('contacts.mjs', { args: (roots) => ['--vcf', target(roots)], files: { 'data/contacts.tsv': CONTACTS }, status: 1 })(t);
    assert.match(r.stderr, /Refusing to write the vCard outside the project directory/);
    assert.deepEqual(listing(r.cwd), []);
  }
});

test('generate-pdf: the workspace boundary follows a data root that changes mid-process', (t) => {
  const first = sandbox(t, 'first');
  const moved = sandbox(t, 'moved');
  const probe = `
    const { isWorkspaceOutputPath } = await import(${JSON.stringify(new URL('../generate-pdf.mjs', import.meta.url).href)});
    const [first, moved] = process.argv.slice(1);
    process.env.CAREER_OPS_ROOT = first;
    const before = isWorkspaceOutputPath(first + '/output/cv.pdf');
    process.env.CAREER_OPS_ROOT = moved;
    const after = isWorkspaceOutputPath(moved + '/output/cv.pdf');
    const stale = isWorkspaceOutputPath(first + '/output/cv.pdf');
    console.log('RESULT ' + JSON.stringify({ before, after, stale }));
  `;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !OWNED.test(k)));
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe, first, moved], { encoding: 'utf-8', timeout: 60_000, env });
  const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, describeSpawn(r, 'the probe printed no result\n\n'));
  assert.deepEqual(JSON.parse(line.slice('RESULT '.length)), { before: true, after: true, stale: false });
});

test('hired-share: --root overrides the data root, and a legacy root gains data/', (t) => {
  const r = cli('hired-share.mjs', {
    args: ({ cwd }) => ['--status', '--root', join(cwd, 'other')],
    files: { 'data/applications.md': tracker(ACME('Hired', 'data role')) },
    cwdFiles: { 'other/data/applications.md': tracker(ACME('Hired', 'other role')) },
  })(t);
  assert.deepEqual(JSON.parse(r.stdout).hires.map((h) => h.role), ['other role']);
  const legacy = sandbox(t, 'legacy', { 'applications.md': tracker(ACME('Hired', 'legacy role')) });
  const mark = runIn({ data: legacy, cwd: r.cwd }, 'hired-share.mjs', ['--report', '1', '--mark', 'never']);
  assert.equal(mark.status, 0, describeSpawn(mark));
  assert.equal(JSON.parse(readFileSync(join(legacy, 'data', '.hired-share-state.json'), 'utf-8')).byReport['1'].status, 'never');
});

test('keyword-match: a report only in the cwd is not read, and the error says to pass ./', (t) => {
  const stale = lines('# Evaluation: Example (only in the working directory)', '', '## Keywords extracted', 'Rust, Haskell', '');
  const r = cli('keyword-match.mjs', { args: ['reports/002-only-in-cwd.md'], files: { 'cv.md': '# Candidate\n\nRust.\n' }, cwdFiles: { 'reports/002-only-in-cwd.md': stale }, status: 1 })(t);
  assert.match(r.stderr, /Report not found: reports\/002-only-in-cwd\.md/);
  assert.match(r.stderr, /pass \.\/reports\/002-only-in-cwd\.md/);
  const explicit = runIn(r, 'keyword-match.mjs', ['./reports/002-only-in-cwd.md']);
  assert.equal(explicit.status, 0, describeSpawn(explicit));
  assert.match(explicit.stdout, /Rust/);
});

test('ollama-eval: a cwd .env is still read, and the data root one wins over it', (t) => {
  const cwdOnly = cli('ollama-eval.mjs', { args: [JD], cwdFiles: { '.env': 'OLLAMA_NUM_CTX=from-the-cwd\n' }, status: 1 })(t);
  assert.match(cwdOnly.out, /Invalid OLLAMA_NUM_CTX: "from-the-cwd"/);
  const both = cli('ollama-eval.mjs', { args: [JD], files: { '.env': 'OLLAMA_NUM_CTX=from-the-root\n' }, cwdFiles: { '.env': 'OLLAMA_NUM_CTX=from-the-cwd\n' }, status: 1 })(t);
  assert.match(both.out, /Invalid OLLAMA_NUM_CTX: "from-the-root"/);
});

test('match-star: an absent story bank is reported at the path it looked at', (t) => {
  const r = cli('match-star.mjs', { args: ['--list'], status: null })(t);
  assert.match(r.out, /not found/i);
  assert.ok(r.out.includes(r.data), r.out.slice(0, 300));
});

test('paste-reply: CAREER_OPS_REPLY_CANDIDATES outranks the data root', (t) => {
  const r = cli('paste-reply.mjs', {
    args: ({ data }) => ['--file', join(data, 'mail.txt')],
    files: { 'mail.txt': 'Subject: Interview at Acme Corp\nFrom: recruiting@acmecorp.com\n\nWe would like to schedule an interview.\n', 'data/applications.md': REPLY_TRACKER },
    env: ({ data }) => ({ CAREER_OPS_REPLY_CANDIDATES: join(data, 'elsewhere.json') }),
  })(t);
  assert.equal(JSON.parse(r.read('elsewhere.json')).length, 1);
});

test('set-status: canonical states come from templates/states.yml in the code root', (t) => {
  const r = cli('set-status.mjs', { args: ['1', 'NotACanonicalState', '--json'], files: { 'data/applications.md': tracker(ACME()) }, status: null })(t);
  assert.doesNotMatch(r.out, /states\.yml/i, `states.yml was looked for in the data root:\n${r.out.slice(0, 400)}`);
  assert.match(r.out, /invalid|unknown|canonical/i, r.out.slice(0, 400));
});

test('verify-cv-facts: --source overrides cv.md; a relative one is cwd-relative on the CLI and data-root-relative in the library', (t) => {
  const r = cli('verify-cv-facts.mjs', {
    args: ({ data }) => [join(data, 'generated.md'), '--source', 'cv.md', '--config', join(data, 'none.json')],
    files: { 'generated.md': '# Generated CV\n\n- Led a team of 12 engineers.\n' },
    cwdFiles: { 'cv.md': '# CV\n\n- Led a team of 12 engineers.\n' },
    status: null,
  })(t);
  assert.match(r.out, /passed/i, r.out.slice(0, 400));
  const probe = `
    const { verifyFacts } = await import(${JSON.stringify(new URL('../verify-cv-facts.mjs', import.meta.url).href)});
    const result = verifyFacts('- Led a team of 12 engineers.\\n', { sourcePaths: ['cv.md'], configPath: ${JSON.stringify(join(r.data, 'none.json'))} });
    console.log('RESULT ' + result.verdict);
  `;
  writeFileSync(join(r.data, 'cv.md'), '# CV\n\n- Led a team of 12 engineers.\n');
  rmSync(join(r.cwd, 'cv.md'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !OWNED.test(k)));
  const lib = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: r.cwd, encoding: 'utf-8', timeout: 60_000, env: { ...env, CAREER_OPS_ROOT: r.data } });
  assert.match(lib.stdout, /RESULT pass/, describeSpawn(lib, 'the library looked up a relative source outside the data root\n\n'));
});

// ── Convention: no script resolves the user layer off the data root ──────

const isComment = (line) => /^\s*(\/\/|\*|\/\*)/.test(line);
const escape = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

// A user-layer path segment: a User Layer directory, or a user file at the top
// of the data root. config/ holds both, so a line naming an example file
// (profile.example.yml) is the code's and not flagged.
const USER = String.raw`(?:data|interview-prep|reports|output|jds|documents|writing-samples|config|batch\/tracker-additions)(?=['"\x60/])|batch['"\x60]\s*,\s*['"\x60]tracker-additions|modes(?:\/|['"\x60]\s*,\s*['"\x60])_(?:profile|custom|brief)\.md|(?:cv|article-digest|voice-dna)\.md['"\x60]|portals\.yml['"\x60]`;

/** The names a source binds to a root that is not the data root: its own directory and the cwd. */
function offRootNames(src) {
  const names = new Set(['__dirname', 'import.meta.dirname', 'process.cwd()']);
  const BINDING = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:(?:path\.)?dirname\(\s*fileURLToPath\(\s*import\.meta\.url\s*\)\s*\)|__dirname\b|import\.meta\.dirname\b|process\.cwd\(\))/g;
  for (const m of src.matchAll(BINDING)) names.add(m[1]);
  return [...names];
}

/** The names a source binds to the data root. */
const dataRootNames = (src) => [...src.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:getCareerOpsRoot|getDataRoot)\(\)/g)].map((m) => m[1]);

// modes/_profile.md, _custom.md and _brief.md are user files under a System
// Layer directory; everything else in modes/ and templates/ ships with the code.
const USER_MODE_FILES = /^modes\/_(?:profile|custom|brief)\.md$/;

/** Code lines in `src` that put a user file off the data root, or a system file on it. */
function misrootedPaths(src) {
  const off = offRootNames(src).map(escape).join('|');
  const ONTO_OFF_ROOT = new RegExp(String.raw`(?:^|[^\w$.])(?:path\.)?(?:join|resolve)\(\s*(?:${off})\s*,\s*['"\x60](?:${USER})`);
  const CWD_RESOLVE = new RegExp(String.raw`(?:^|[^\w$.])(?:path\.)?resolve\(\s*['"\x60](?:\.\/)?(?:${USER})`);
  const TRACKER_OFF_ROOT = new RegExp(String.raw`resolveTrackerPath\(\s*(?:${off})\s*\)`);
  const data = dataRootNames(src).map(escape);
  const SYSTEM_ON_DATA = data.length
    ? new RegExp(String.raw`join\(\s*(?:${data.join('|')})\s*,\s*['"\x60](templates|modes)\b([^)]*)\)`)
    : null;
  return src.split('\n').filter((line) => {
    if (isComment(line) || /\.example\./.test(line)) return false;
    if (ONTO_OFF_ROOT.test(line) || CWD_RESOLVE.test(line) || TRACKER_OFF_ROOT.test(line)) return true;
    const sys = SYSTEM_ON_DATA && line.match(SYSTEM_ON_DATA);
    return Boolean(sys) && !USER_MODE_FILES.test(`${sys[1]}/${sys[2].replace(/['"`,\s]+/g, '').replace(/^\/+/, '')}`);
  });
}

test('the working-directory snapshot shows an empty directory and a broken link inside a seeded one', (t) => {
  const dir = sandbox(t, 'cwd', { 'data/seeded.md': '' });
  mkdirSync(join(dir, 'data', 'empty'));
  // A junction needs no privilege on Windows; other platforms ignore the type.
  symlinkSync(join(dir, 'missing'), join(dir, 'data', 'link'), 'junction');
  assert.deepEqual(listing(dir), ['data', 'data/empty', 'data/link', 'data/seeded.md']);
});

test('the convention check flags each spelling and passes the data root', () => {
  const flagged = (src) => misrootedPaths(src).length;
  for (const src of [
    "const ROOT = dirname(fileURLToPath(import.meta.url));\nconst T = join(ROOT, 'data', 'applications.md');",
    "const here = path.dirname(fileURLToPath(import.meta.url));\nconst R = path.resolve(here, 'reports');",
    "const p = join(__dirname, 'interview-prep/story-bank.md');",
    "const p = join(import.meta.dirname, 'output');",
    "const P = join(process.cwd(), 'cv.md');",
    "const CWD = process.cwd();\nconst P = join(CWD, 'portals.yml');",
    "const P = path.resolve('jds/x.md');",
    "const ROOT = dirname(fileURLToPath(import.meta.url));\nconst P = join(ROOT, 'config', 'profile.yml');",
    'const T = resolveTrackerPath(process.cwd());',
    "const CAREER_OPS = dirname(fileURLToPath(import.meta.url));\nconst T = resolveTrackerPath(CAREER_OPS);",
    "const D = getCareerOpsRoot();\nconst S = join(D, 'templates', 'states.yml');",
    "const ROOT = dirname(fileURLToPath(import.meta.url));\nconst P = join(ROOT, 'modes', '_profile.md');",
    "const ROOT = dirname(fileURLToPath(import.meta.url));\nconst A = join(ROOT, 'batch', 'tracker-additions');",
    "const D = getDataRoot();\nconst S = join(D, 'modes/_shared.md');",
  ]) assert.equal(flagged(src), 1, src);
  for (const src of [
    "const DATA_ROOT = getCareerOpsRoot();\nconst T = join(DATA_ROOT, 'data', 'applications.md');",
    "const ROOT = dirname(fileURLToPath(import.meta.url));\nconst S = join(ROOT, 'templates/states.yml');",
    "const CODE_ROOT = dirname(fileURLToPath(import.meta.url));\nconst E = join(CODE_ROOT, 'config', 'profile.example.yml');",
    "const D = getDataRoot();\nconst P = join(D, 'modes', '_profile.md');",
    "const ROOT = dirname(fileURLToPath(import.meta.url));\nconst S = join(ROOT, 'batch', 'batch-state.tsv');",
    "const ROOT = dirname(fileURLToPath(import.meta.url));\nconst M = join(ROOT, 'modes', '_shared.md');",
    'const T = resolveTrackerPath(DATA_ROOT);',
    "// join(__dirname, 'data', 'applications.md') was the bug",
  ]) assert.equal(flagged(src), 0, src);
});

test('no script resolves a user file off the data root, or a system file on it', () => {
  // upgrade-tests.mjs writes a fake user cv.md into a scratch checkout on
  // purpose: that checkout is the data root under test.
  const scripts = trackedFiles(ROOT, (rel) => rel.endsWith('.mjs')
    && !/^(tests|web)\//.test(rel) && rel !== 'test-all.mjs' && rel !== 'upgrade-tests.mjs');
  assert.ok(scripts.length > 100, `script discovery found only ${scripts.length} files`);
  const offenders = [];
  for (const abs of scripts) {
    const rel = abs.slice(ROOT.length + 1).split('\\').join('/');
    for (const line of misrootedPaths(readFileSync(abs, 'utf-8'))) offenders.push(`${rel}: ${line.trim().slice(0, 100)}`);
  }
  assert.deepEqual(offenders, [], `user file off the data root, or system file on it:\n${offenders.join('\n')}`);
});

/** Constants bound to a bare relative user path, which a script then opens against the cwd. */
const bareRelativePaths = (src) => [...src.matchAll(/^(?:export )?const\s+\w+\s*=\s*'(?:(?:data|output)\/[^']*|portals\.yml)'/gm)].map((m) => m[0]);

test('no scanner binds a path constant to a bare relative user path', () => {
  assert.equal(bareRelativePaths("const CHECKPOINT_FILE = 'data/cache/ats-full-checkpoint.json';").length, 1);
  assert.equal(bareRelativePaths("export const PORTALS_PATH = 'portals.yml';").length, 1);
  const scanners = trackedFiles(ROOT, (rel) => /^scan[\w-]*\.mjs$/.test(rel));
  assert.ok(scanners.length > 1, `scanner discovery found only ${scanners.length} files`);
  assert.deepEqual(scanners.flatMap((abs) => bareRelativePaths(readFileSync(abs, 'utf-8'))), []);
});
