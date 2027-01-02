#!/usr/bin/env node
/**
 * eval-golden.mjs — golden-set eval harness for cheap-model routing (#1354)
 *
 * The *mechanism* in this file is design-invariant: load labeled golden cases,
 * obtain each candidate model's `---SCORE_SUMMARY---` block (replayed from a
 * recorded fixture for $0 deterministic CI, or live via openai-eval.mjs),
 * compare it to the reference label, and exit 0/1 on an aggregate threshold.
 *
 * Cases can carry frozen reference verdicts or hand-curated decisions
 * (see evals/README.md).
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
import { DECISIONS, decisionMetrics, bootstrapKappa } from './evals/decision-metrics.mjs';
import { bandForScore } from './lib/score-action.mjs';
import { parseScoreSummary } from './lib/tracker-addition.mjs';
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
  --min-kappa <n>  Require hand-curated decision kappa of at least n (-1 to 1)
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
validateFlags(args, ['--title-recall', '--replay', '--live', '--model', '--golden', '--fixtures', '--allow-missing', '--min-kappa', '--help', '-h'], HELP,
  { valueFlags: ['--model', '--golden', '--fixtures', '--min-kappa'], requireOperand: true });

const threshold = argValue('--min-kappa');
const minKappa = threshold === undefined ? null : Number(threshold);
if (threshold !== undefined && (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(threshold) ||
    Math.abs(minKappa) > 1 || args.filter(arg => arg.split('=')[0] === '--min-kappa').length > 1)) {
  console.error('❌  --min-kappa requires one number between -1 and 1');
  process.exit(1);
}

const live = args.includes('--live');
if (live && args.includes('--replay')) {
  console.error('Error: --replay and --live are mutually exclusive');
  process.exit(1);
}
const mode = live ? 'live' : 'replay';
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
 * @param {boolean} strictScore - Require a complete numeric SCORE for decision labels.
 * @returns {{score: number, archetype: string, expectFailures: string}} Parsed
 *   score/archetype; score is NaN and archetype is "unknown" when the block is
 *   missing or malformed. expectFailures is the case's failed objective checks
 *   (evals/record-claude.mjs fixtures), empty when none or not recorded.
 */
function parseSummary(text, strictScore) {
  const block = text.match(/---SCORE_SUMMARY---\s*([\s\S]*?)---END_SUMMARY---/);
  const field = (key) => {
    const m = block && block[1].match(new RegExp(`${key}:\\s*(.+)`));
    return m ? m[1].trim() : '';
  };
  const summary = strictScore ? parseScoreSummary(text, { keepScale: true }) : null;
  const score = summary?.score ?? field('SCORE');
  return {
    score: strictScore
      ? Number(score.match(/^(\d+(?:[.,]\d+)?)(?:\s*\/\s*5)?$/)?.[1]?.replace(',', '.'))
      : parseFloat(score),
    archetype: ((summary?.archetype ?? field('ARCHETYPE')) || 'unknown').toLowerCase(),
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

function readCase(file) {
  const row = JSON.parse(readFileSync(join(goldenDir, file), 'utf8'));
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    throw new Error(`invalid golden case ${file}: expected an object`);
  }
  const { label } = row;
  const handCurated = label?.provenance === 'hand-curated';
  if (handCurated && !DECISIONS.includes(label.decision)) {
    throw new Error(`invalid golden case ${file}: label.decision must be apply, maybe or skip`);
  }
  return { ...row, decision: handCurated ? label.decision : undefined };
}

function reportDecisions(pairs) {
  const { matrix, rows, columns, matches, kappa } = decisionMetrics(pairs);
  const ratio = (hits, total) => total ? `${hits}/${total} (${(100 * hits / total).toFixed(1)}%)` : 'n/a';
  const line = (name, counts) => console.log(`  ${name.padEnd(14)}${counts.map(n => String(n).padStart(8)).join('')}`);
  console.log('\n  ── hand-curated decisions ──');
  line('human vs model', [...DECISIONS, 'total']);
  matrix.forEach((row, i) => line(DECISIONS[i], [...row, rows[i]]));
  line('total', [...columns, pairs.length]);
  console.log(`  raw agreement       : ${ratio(matches, pairs.length)}`);
  console.log(`  apply precision     : ${ratio(matrix[0][0], columns[0])}`);
  console.log(`  apply recall        : ${ratio(matrix[0][0], rows[0])}`);
  console.log(`  linear-weighted kappa: ${kappa?.toFixed(3) ?? 'n/a'}`);
  const ci = kappa === null ? null : bootstrapKappa(pairs);
  console.log('  95% bootstrap CI    : ' + (ci
    ? `[${ci.low.toFixed(3)}, ${ci.high.toFixed(3)}] (${ci.defined}/${ci.draws} defined)`
    : 'n/a'));
  return kappa;
}

async function reportTitleRecall(files) {
  const conflict = ['--live', '--replay', '--model', '--fixtures', '--allow-missing', '--min-kappa'].find(flag => hasFlag(args, flag));
  if (conflict) throw new Error(`--title-recall cannot be combined with ${conflict}`);

  const titles = [];
  let untitled = 0;
  for (const file of files) {
    const { decision, title } = readCase(file);
    if (decision !== 'apply') continue;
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
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error(`invalid portals config: ${PORTALS_PATH}`);
  }
  const { portalTopLevelTypos, validatePortalsConfig } = await import('./validate-portals.mjs');
  const typo = portalTopLevelTypos(config)[0];
  if (typo) throw new Error(`unknown ${typo.key} in ${PORTALS_PATH}, did you mean ${typo.suggestion}?`);
  const { errors, warnings } = await validatePortalsConfig({
    title_filter: config.title_filter, content_filter: config.content_filter,
  });
  const problem = errors[0] ?? warnings.find(w => w.path.startsWith('title_filter.'));
  if (problem) throw new Error(`${problem.path}: ${problem.message}`);
  if (config.title_filter === undefined) console.error('No global title_filter configured. All titles pass.');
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
  const files = readdirSync(goldenDir).filter((f) => f.endsWith('.json')).sort();
  if (args.includes('--title-recall')) {
    await reportTitleRecall(files);
    process.exit(0);
  }
  cases = files.map(file => {
    const row = readCase(file);
    const { id, jd, label, decision } = row;
    if (typeof id !== 'string' || typeof jd !== 'string' || (decision && (!id.trim() || !jd.trim()))) {
      throw new Error(`invalid golden case ${file}: need string id/jd`);
    }
    const { archetype, score } = label ?? {};
    if (decision) {
      if (archetype !== undefined && (typeof archetype !== 'string' || !archetype.trim())) {
        throw new Error(`invalid golden case ${file}: need a non-empty label.archetype`);
      }
      if (score !== undefined && !bandForScore(score)) {
        throw new Error(`invalid golden case ${file}: invalid label.score`);
      }
    } else if (typeof archetype !== 'string' || typeof score !== 'number') {
      throw new Error(`invalid golden case ${file}: need string id/jd and label.{archetype:string, score:number}`);
    }
    return row;
  });
} catch (err) {
  console.error(`❌  ${err.message || err}`);
  process.exit(1);
}

if (cases.length === 0) {
  console.error(`❌  no golden cases (*.json) in ${goldenDir}`);
  process.exit(1);
}

const hasDecisions = cases.some(tc => tc.decision);
if (minKappa !== null && !hasDecisions) {
  console.error('❌  --min-kappa unavailable without hand-curated decisions');
  process.exit(1);
}

console.log(`\ngolden-set eval — model "${model}" (${mode}), ${cases.length} case(s)`);
if (hasDecisions) console.log('(row ✅ needs all supplied labels to match)\n');
else console.log(`(row ✅ needs both archetype + score; the gate counts archetype agreement only)\n`);

const pairs = [];
const invalidPredictions = [];
let archetypeCases = 0;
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
  const { archetype, score } = tc.label;
  if (archetype !== undefined) archetypeCases++;
  try {
    parsed = parseSummary(getCompletion(tc), Boolean(tc.decision));
  } catch (err) {
    console.log(`  ❌ ${tc.id}: ${err.message}`);
    if (score !== undefined) deltas.push(NaN);
    if (tc.decision) invalidPredictions.push(tc.id);
    continue;
  }
  const latencyMs = Date.now() - t0;
  latencies.push(latencyMs);

  const details = [];
  let ok = !parsed.expectFailures;
  if (parsed.expectFailures) expectMisses.push(tc.id);
  if (archetype !== undefined) {
    const match = parsed.archetype === archetype.toLowerCase();
    if (match) archetypeHits++;
    else ok = false;
    details.push(`archetype ${parsed.archetype} vs ${archetype.toLowerCase()} (${match ? 'match' : 'MISS'})`);
  }
  if (score !== undefined) {
    const delta = Math.abs(parsed.score - score);
    deltas.push(delta);
    if (!Number.isFinite(delta) || delta > SCORE_TOLERANCE) ok = false;
    details.push(`score ${parsed.score} vs ${score} (Δ${Number.isFinite(delta) ? delta.toFixed(2) : 'n/a'})`);
  }
  if (tc.decision) {
    const band = bandForScore(parsed.score);
    const predicted = band?.id === 'strong_apply' ? 'apply' : band?.id;
    if (predicted) {
      pairs.push([tc.decision, predicted]);
      details.push(`decision ${predicted} (score ${parsed.score}) vs ${tc.decision}`);
    } else {
      invalidPredictions.push(tc.id);
      details.push('missing or invalid SCORE');
    }
    if (predicted !== tc.decision) ok = false;
  }
  console.log(
    `  ${ok ? '✅' : '❌'} ${tc.id}: ${details.join('; ')}; ` +
    `${parsed.expectFailures ? `expect FAILED: ${parsed.expectFailures}; ` : ''}` +
    `${mode === 'live' ? `${latencyMs}ms` : 'replay'}`,
  );
}

const graded = cases.length - unrecorded.length;
const agreement = archetypeCases ? archetypeHits / archetypeCases : 0;
const finiteDeltas = deltas.filter(Number.isFinite);
const meanDelta = finiteDeltas.length ? finiteDeltas.reduce((a, b) => a + b, 0) / finiteDeltas.length : NaN;
// Cases whose SCORE was missing/malformed produce a NaN delta and drop out of
// the mean — surface that count so a model can't hide failures behind a low mean.
const unscored = deltas.length - finiteDeltas.length;
const cost = COST_PER_RUN_USD[model];

console.log('\n  ── summary ──');
if (unrecorded.length) {
  console.log(`  not recorded        : ${unrecorded.length} case(s) have no fixture for "${model}" — skipped: ${unrecorded.join(', ')}`);
}
if (archetypeCases || !hasDecisions) console.log(`  archetype agreement : ${(agreement * 100).toFixed(0)}%  over ${archetypeCases} graded  (gate ≥ ${(MIN_ARCHETYPE_AGREEMENT * 100).toFixed(0)}%)`);
if (deltas.length || !hasDecisions) console.log(`  mean |Δscore|       : ${Number.isFinite(meanDelta) ? meanDelta.toFixed(2) : 'n/a'}  over ${finiteDeltas.length}/${deltas.length} scored${unscored ? ` (${unscored} unscored)` : ''}  (tolerance ±${SCORE_TOLERANCE})`);
if (expectMisses.length) console.log(`  expect checks       : ${expectMisses.length} case(s) failed: ${expectMisses.join(', ')}`);
if (mode === 'live') console.log(`  median latency      : ${median(latencies)}ms`);
console.log(`  est. $/run          : ${cost != null ? `$${cost}` : 'n/a — TODO(#1354)'}`);

const kappa = hasDecisions ? reportDecisions(pairs) : null;

const reasons = [];
if (minKappa !== null) {
  if (kappa === null) reasons.push('kappa unavailable for --min-kappa');
  else if (kappa < minKappa) reasons.push(`kappa ${kappa} below --min-kappa ${minKappa}`);
}
if (graded === 0) {
  reasons.push(`nothing recorded for "${model}" — record fixtures first`);
} else {
  if (unrecorded.length && !allowMissing) {
    reasons.push(`${unrecorded.length} case(s) not recorded — record them, or pass --allow-missing to grade the ${graded} recorded`);
  }
  if (invalidPredictions.length) reasons.push(`invalid predictions: ${invalidPredictions.join(', ')}`);
  if (archetypeCases && agreement < MIN_ARCHETYPE_AGREEMENT) reasons.push('archetype agreement below gate');
  if (expectMisses.length) reasons.push(`${expectMisses.length} case(s) failed their expect checks`);
}
const passed = reasons.length === 0;
const success = archetypeCases ? 'archetype agreement meets gate' : 'decision evaluation complete';
const verdict = passed
  ? `${success}${unrecorded.length ? ` over the ${graded} recorded case(s)` : ''}`
  : reasons.join('; ');
console.log(`\n  ${passed ? '✅ PASS' : '❌ FAIL'} — ${verdict}\n`);
process.exitCode = passed ? 0 : 1;
