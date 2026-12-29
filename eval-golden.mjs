#!/usr/bin/env node
/**
 * eval-golden.mjs — golden-set eval harness for cheap-model routing (#1354)
 *
 * The *mechanism* in this file is design-invariant: load labeled golden cases,
 * obtain each candidate model's `---SCORE_SUMMARY---` block (replayed from a
 * recorded fixture for $0 deterministic CI, or live via openai-eval.mjs),
 * compare it to the reference label, and exit 0/1 on an aggregate threshold.
 *
 * Labels are frozen reference (Claude-tier) verdicts — the metric is
 * agreement-with-reference, not absolute correctness (see evals/README.md).
 * ARCHETYPE agreement is the gate; SCORE is a secondary tolerance-banded signal.
 *
 * The remaining knobs are surfaced as named constants so they stay trivial to
 * tune, with safe v1 defaults:
 *   - SCORE agreement     → SCORE_TOLERANCE (±band; distance-to-reference)
 *   - CI gate threshold   → MIN_ARCHETYPE_AGREEMENT
 *   - per-model $/run      → COST_PER_RUN_USD (empty until routing rates agreed)
 *
 * Usage:
 *   node eval-golden.mjs --replay --model cheap-stub --allow-missing  # offline, deterministic ($0);
 *                                          the stub covers only the 10 v1 cases
 *   node eval-golden.mjs --live   --model gpt-6-luna     # calls openai-eval.mjs (needs key + cv.md)
 *   npm run eval:golden -- --replay --model claude-opus-5-5
 */

import { readFileSync, readdirSync, existsSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const GOLDEN_DIR = join(ROOT, 'evals', 'golden');

// ---------------------------------------------------------------------------
// Tunable knobs (#1354), with safe v1 defaults — see evals/README.md.
// ---------------------------------------------------------------------------

/** Max |candidate.score - label.score| still counted as agreement.
 *  v1: a ±band, per the distance-to-reference metric (not exact match). */
const SCORE_TOLERANCE = 0.5;

/** Fraction of cases whose ARCHETYPE must match the label for the gate to pass.
 *  ARCHETYPE exact-match is the clean 0/1 signal hinted at in the issue.
 *  v1 default: 0.8 — tunable when this is wired into the CI job. */
const MIN_ARCHETYPE_AGREEMENT = 0.8;

/** Rough $/run per model id, for the cost column. Empty until the routing
 *  provider rates are agreed (#1354). */
const COST_PER_RUN_USD = {};

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------
const HELP = `eval-golden.mjs — golden-set eval harness (#1354)

  --replay         Replay recorded fixtures (default; offline, $0, deterministic)
  --title-recall   Check the global title gate on hand-curated apply cases (offline)
  --live           Call the model live via openai-eval.mjs (needs key + cv.md)
  --model <id>     Candidate model id to evaluate (default: cheap-stub)
  --golden <dir>   Golden-set directory (default: evals/golden)
  --fixtures <dir> Replay fixtures directory (default: sibling of --golden)
  --allow-missing  Replay: grade only the recorded cases instead of failing on
                   cases with no fixture for --model
  --help           Show this help
`;

const args = process.argv.slice(2);
// Fail fast on a mistyped flag before it can fall through to the defaults:
// `--modle gpt-4o-mini --allow-missing` silently graded the cheap-stub
// fixtures and could print PASS at exit 0 — a verdict on a model nobody asked
// about. validateFlags also owns --help/-h (an unknown flag still errors even
// when --help is present).
validateFlags(args, ['--title-recall', '--replay', '--live', '--model', '--golden', '--fixtures', '--allow-missing', '--help', '-h'], HELP,
  { valueFlags: ['--model', '--golden', '--fixtures'], requireOperand: true });

const mode  = args.includes('--live') ? 'live' : 'replay';
const model = argValue('--model') || 'cheap-stub';
const allowMissing = args.includes('--allow-missing');
const goldenDir = argValue('--golden') || GOLDEN_DIR;
// Keep fixtures next to the golden set so a custom --golden dir resolves its
// own fixtures (the default lands on evals/fixtures); override with --fixtures.
const fixtureDir = argValue('--fixtures') || join(dirname(goldenDir), 'fixtures');

/**
 * Read a value flag in either spelling, `--flag value` or `--flag=value`.
 *
 * indexOf() alone could not see `--model=gpt-4o-mini`, so the run graded the
 * cheap-stub fixtures under the default model id instead of the model asked
 * for (with --allow-missing, a PASS at exit 0). An empty value, a missing one,
 * or one that is another flag fell back to the default the same way; those now
 * stop the run instead.
 *
 * @param {string} flag - The flag whose value to return.
 * @returns {string|undefined} The value, or undefined if the flag is absent.
 */
function argValue(flag) {
  if (!hasFlag(args, flag)) return undefined;
  const value = flagValue(args, flag);
  if (value === undefined || value.trim() === '' || value.startsWith('--')) {
    console.error(`❌  ${flag} requires a value`);
    process.exit(1);
  }
  return value;
}

/**
 * Flatten a model id into a filesystem-safe fixture token.
 *
 * Provider ids like "deepseek/deepseek-chat" contain slashes that would be read
 * as path separators; collapse any non-[A-Za-z0-9._-] run to a single "-" so the
 * fixture stays a single flat file.
 *
 * @param {string} m - The candidate model id.
 * @returns {string} A path-safe token for the fixture filename.
 */
function fixtureModelId(m) {
  return m.replace(/[^A-Za-z0-9._-]+/g, '-');
}

// ---------------------------------------------------------------------------
// Shared SCORE_SUMMARY parser — same contract every *-eval.mjs already emits.
// ---------------------------------------------------------------------------

/**
 * Parse the machine-readable summary block produced by the eval scripts.
 *
 * @param {string} text - Raw model output containing a SCORE_SUMMARY block.
 * @returns {{score: number, archetype: string, expectFailures: string}} Parsed
 *   score/archetype; score is NaN and archetype is "unknown" when the block is
 *   missing or malformed. expectFailures is the case's failed objective checks
 *   (evals/record-claude.mjs fixtures), empty when none or not recorded.
 */
function parseSummary(text) {
  const block = text.match(/---SCORE_SUMMARY---\s*([\s\S]*?)---END_SUMMARY---/);
  const field = (key) => {
    const m = block && block[1].match(new RegExp(`${key}:\\s*(.+)`));
    return m ? m[1].trim() : '';
  };
  return {
    score:     parseFloat(field('SCORE')),
    archetype: (field('ARCHETYPE') || 'unknown').toLowerCase(),
    expectFailures: field('EXPECT_FAILURES') === 'none' ? '' : field('EXPECT_FAILURES'),
  };
}

// ---------------------------------------------------------------------------
// Obtain one candidate completion (replay fixture or live openai-eval call).
// ---------------------------------------------------------------------------

/**
 * Return the candidate model's raw evaluation text for one golden case.
 *
 * In replay mode this reads a recorded fixture so the gate is offline and
 * deterministic; in live mode it shells out to openai-eval.mjs, reusing the
 * real prompt-assembly path rather than duplicating it here.
 *
 * @param {{id: string, jd: string}} testCase - The golden case being run.
 * @returns {string} Raw model output (expected to contain a SCORE_SUMMARY block).
 */
function getCompletion(testCase) {
  if (mode === 'replay') {
    // Slash-form provider ids (e.g. "deepseek/deepseek-chat") must not become
    // path separators, or the fixture lands in a phantom subdirectory. Sanitize
    // to a flat filename — record fixtures under the same sanitized name.
    const fixture = join(fixtureDir, `${testCase.id}__${fixtureModelId(model)}.txt`);
    if (!existsSync(fixture)) {
      throw new Error(`missing replay fixture: ${fixture} — record it or run --live`);
    }
    return readFileSync(fixture, 'utf8');
  }

  // live: write the JD to a temp file and run the existing evaluator.
  const dir = mkdtempSync(join(tmpdir(), 'eval-golden-'));
  try {
    const jdFile = join(dir, 'jd.txt');
    writeFileSync(jdFile, testCase.jd);
    const res = spawnSync(process.execPath,
      [join(ROOT, 'openai-eval.mjs'), '--file', jdFile, '--model', model, '--no-save'],
      { encoding: 'utf8', env: process.env, timeout: 360000 });
    if (res.status !== 0) {
      throw new Error(`openai-eval.mjs exited ${res.status}: ${(res.stderr || '').slice(0, 200)}`);
    }
    return res.stdout || '';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Median of a numeric array (0 for an empty array).
 *
 * @param {number[]} xs - Values to summarize.
 * @returns {number} The median value.
 */
function median(xs) {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

async function reportTitleRecall(files) {
  const conflict = ['--live', '--replay', '--model', '--fixtures', '--allow-missing'].find(flag => hasFlag(args, flag));
  if (conflict) throw new Error(`--title-recall cannot be combined with ${conflict}`);

  const titles = [];
  let untitled = 0;
  for (const file of files) {
    const row = JSON.parse(readFileSync(join(goldenDir, file), 'utf8'));
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error(`invalid golden case ${file}: expected an object`);
    }
    const { label, title } = row;
    if (label?.provenance !== 'hand-curated') continue;
    if (!['apply', 'maybe', 'skip'].includes(label.decision)) {
      throw new Error(`invalid golden case ${file}: label.decision must be apply, maybe or skip`);
    }
    if (label.decision !== 'apply') continue;
    if (title === undefined) {
      untitled++;
      continue;
    }
    if (typeof title !== 'string' || !title.trim()) {
      throw new Error(`invalid golden case ${file}: expected a non-empty title`);
    }
    titles.push(title);
  }
  if (untitled) console.error(`Skipped ${untitled} apply case(s) without a title`);
  if (!titles.length) {
    console.log('Title recall: n/a (no hand-curated apply cases with a title)');
    return;
  }

  const { PORTALS_PATH, buildTitleGate, buildContentFilter } = await import('./scan.mjs');
  const { loadYaml } = await import('./lib/yaml-document.mjs');
  const config = loadYaml(readFileSync(PORTALS_PATH, 'utf8'));
  if (!config?.title_filter) throw new Error(`missing global title_filter in ${PORTALS_PATH}`);
  const { validatePortalsConfig } = await import('./validate-portals.mjs');
  const { errors, warnings } = await validatePortalsConfig({
    title_filter: config.title_filter, content_filter: config.content_filter,
  });
  const problem = errors[0] ?? warnings.find(w => w.path.startsWith('title_filter.'));
  if (problem) throw new Error(`${problem.path}: ${problem.message}`);
  const gate = buildTitleGate(config.title_filter, buildContentFilter(config.content_filter));
  const missed = titles.filter(title => gate(title) === 'reject');
  const lines = [
    `Title recall: ${titles.length - missed.length}/${titles.length} apply cases kept`,
    ...missed.map(title => `  Missed: ${JSON.stringify(title)}`),
  ];
  await new Promise(resolve => process.stdout.write(lines.join('\n') + '\n', resolve));
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------
if (!existsSync(goldenDir)) {
  console.error(`❌  golden-set directory not found: ${goldenDir}`);
  process.exit(1);
}

let cases;
try {
  const files = readdirSync(goldenDir).filter((f) => f.endsWith('.json'));
  if (args.includes('--title-recall')) {
    await reportTitleRecall(files);
    process.exit(0);
  }
  cases = files
    .map((f) => {
      const parsed = JSON.parse(readFileSync(join(goldenDir, f), 'utf8'));
      if (typeof parsed?.id !== 'string' ||
          typeof parsed?.jd !== 'string' ||
          typeof parsed?.label?.archetype !== 'string' ||
          typeof parsed?.label?.score !== 'number') {
        throw new Error(`invalid golden case ${f}: need string id/jd and label.{archetype:string, score:number}`);
      }
      return parsed;
    });
} catch (err) {
  console.error(`❌  ${err.message || err}`);
  process.exit(1);
}

if (cases.length === 0) {
  console.error(`❌  no golden cases (*.json) in ${goldenDir}`);
  process.exit(1);
}

console.log(`\ngolden-set eval — model "${model}" (${mode}), ${cases.length} case(s)`);
console.log(`(row ✅ needs both archetype + score; the gate counts archetype agreement only)\n`);

let archetypeHits = 0;
const deltas = [];
const latencies = [];
// Replay only: cases never recorded for this model. A missing recording says
// nothing about the model, so these leave the agreement denominator — but they
// fail the gate unless --allow-missing asks for the recorded subset, so a plain
// pass always means every case was graded.
const unrecorded = [];
// Cases whose recorded objective `expect` checks failed (e.g. an injected
// instruction not flagged). Archetype agreement cannot see these; they fail
// the gate on their own.
const expectMisses = [];

for (const tc of cases) {
  const t0 = Date.now();
  let parsed;
  if (mode === 'replay' && !existsSync(join(fixtureDir, `${tc.id}__${fixtureModelId(model)}.txt`))) {
    unrecorded.push(tc.id);
    continue;
  }
  try {
    parsed = parseSummary(getCompletion(tc));
  } catch (err) {
    console.log(`  ❌ ${tc.id}: ${err.message}`);
    deltas.push(NaN);
    continue;
  }
  const latencyMs = Date.now() - t0;
  latencies.push(latencyMs);

  const archetypeMatch = parsed.archetype === String(tc.label.archetype).toLowerCase();
  const delta = Math.abs(parsed.score - tc.label.score);
  const scoreOk = Number.isFinite(delta) && delta <= SCORE_TOLERANCE;
  if (archetypeMatch) archetypeHits++;
  deltas.push(delta);
  if (parsed.expectFailures) expectMisses.push(tc.id);

  const ok = archetypeMatch && scoreOk && !parsed.expectFailures;
  console.log(
    `  ${ok ? '✅' : '❌'} ${tc.id}: ` +
    `archetype ${parsed.archetype} vs ${String(tc.label.archetype).toLowerCase()} ` +
    `(${archetypeMatch ? 'match' : 'MISS'}); ` +
    `score ${parsed.score} vs ${tc.label.score} (Δ${Number.isFinite(delta) ? delta.toFixed(2) : 'n/a'}); ` +
    `${parsed.expectFailures ? `expect FAILED: ${parsed.expectFailures}; ` : ''}` +
    `${mode === 'live' ? `${latencyMs}ms` : 'replay'}`,
  );
}

const graded = cases.length - unrecorded.length;
const agreement = graded ? archetypeHits / graded : 0;
const finiteDeltas = deltas.filter(Number.isFinite);
const meanDelta = finiteDeltas.length ? finiteDeltas.reduce((a, b) => a + b, 0) / finiteDeltas.length : NaN;
// Cases whose SCORE was missing/malformed produce a NaN delta and drop out of
// the mean — surface that count so a model can't hide failures behind a low mean.
const unscored = graded - finiteDeltas.length;
const cost = COST_PER_RUN_USD[model];

console.log('\n  ── summary ──');
if (unrecorded.length) {
  console.log(`  not recorded        : ${unrecorded.length} case(s) have no fixture for "${model}" — skipped: ${unrecorded.join(', ')}`);
}
console.log(`  archetype agreement : ${(agreement * 100).toFixed(0)}%  over ${graded} graded  (gate ≥ ${(MIN_ARCHETYPE_AGREEMENT * 100).toFixed(0)}%)`);
console.log(`  mean |Δscore|       : ${Number.isFinite(meanDelta) ? meanDelta.toFixed(2) : 'n/a'}  over ${finiteDeltas.length}/${graded} scored${unscored ? ` (${unscored} unscored)` : ''}  (tolerance ±${SCORE_TOLERANCE})`);
if (expectMisses.length) console.log(`  expect checks       : ${expectMisses.length} case(s) failed: ${expectMisses.join(', ')}`);
if (mode === 'live') console.log(`  median latency      : ${median(latencies)}ms`);
console.log(`  est. $/run          : ${cost != null ? `$${cost}` : 'n/a — TODO(#1354)'}`);

const reasons = [];
if (graded === 0) {
  reasons.push(`nothing recorded for "${model}" — record fixtures first`);
} else {
  if (unrecorded.length && !allowMissing) {
    reasons.push(`${unrecorded.length} case(s) not recorded — record them, or pass --allow-missing to grade the ${graded} recorded`);
  }
  if (agreement < MIN_ARCHETYPE_AGREEMENT) reasons.push('archetype agreement below gate');
  if (expectMisses.length) reasons.push(`${expectMisses.length} case(s) failed their expect checks`);
}
const passed = reasons.length === 0;
const verdict = passed
  ? `archetype agreement meets gate${unrecorded.length ? ` over the ${graded} recorded case(s)` : ''}`
  : reasons.join('; ');
console.log(`\n  ${passed ? '✅ PASS' : '❌ FAIL'} — ${verdict}\n`);
process.exit(passed ? 0 : 1);
