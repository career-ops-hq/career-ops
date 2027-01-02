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
// Read the verdict the way the evaluators read it.
// ---------------------------------------------------------------------------

const SUMMARY_BLOCK_RE = /---SCORE_SUMMARY---([\s\S]*?)---END_SUMMARY---/;
// A tag the text only shows: "I end with `</think>`", or a pair inside a line: "I write <think>x</think>".
const SHOWN_TAG_RE = /`[^`\n]*<\/?think(?:ing)?>[^`\n]*`|(?<=\S[ \t]*)<think(?:ing)?>(?:(?!<think)[^\n])*?<\/think(?:ing)?>/gi;
// Reasoning runs to a closing tag on a line of its own, which is how openai-eval writes it. Without
// one it runs to the first closing tag, and without any to the end.
const THINK_RE = /^[ \t]*<think(?:ing)?>(?:(?:(?!^[ \t]*<think)[\s\S])*?^[ \t]*<\/think(?:ing)?>[ \t]*$|[\s\S]*?<\/think(?:ing)?>|[\s\S]*)/gim;
// A closing tag left after that ends the reasoning a chat template opened, unless a sentence
// mentions it or quotes it: "Some models end with </think> here.", "the tags (<think>)".
const THINK_TAG_RE = /<(?<close>\/)?think(?:ing)?>/gi;
const isMentioned = (text, start, end) => {
  const before = text.slice(Math.max(0, start - 3), start);
  const after = text.slice(end, end + 20);
  return (/[\p{L}\p{N},:][ \t]$/u.test(before) && /^(?:[ \t]+[\p{Ll}\p{Lo}]|[.,;:!?)])/u.test(after))
    || (/["'(\[*_\u201c\u2018\u00ab]$/.test(before) && /^["')\]*_\u201d\u2019\u00bb]/.test(after));
};
// A closed code block that shows a tag. One with a summary in it is kept, whatever else it shows.
// A line that opens another block ends the search: the first one was never closed, and the tag
// behind it is the real one. A fence with the other mark behind it ("```~") opens and closes nothing.
const FENCE_RE = /^[ \t]*(([`~])\2{2,})(?![`~])[^`\n]*\n(?:(?![ \t]*\1\2*(?![`~]))[^\n]*\n)*[ \t]*\1\2*[ \t]*$/gm;
// Blanked, not cut: a position in the result is the same one in the text.
const blank = (part) => part.replace(/[^\n]/g, ' ');
const REASONING = '\u0000';
const markReasoning = (part) => part.replace(/[^\n]/g, REASONING);
const withoutShownTags = (text) => text
  .replace(FENCE_RE, (code) => (/<\/?think/i.test(code) && !code.includes('---SCORE_SUMMARY---') ? blank(code) : code))
  .replace(SHOWN_TAG_RE, blank);

/**
 * Find the summary block of the model's answer in a run's output.
 *
 * openai-eval prints a reasoning model's thinking above the answer, in <think>
 * tags. Reasoning often drafts a block, and graded on a draft a model could
 * pass with a wrong answer or fail with a right one.
 *
 * A chat template can open the reasoning in the prompt. Its closing tag then
 * comes alone, and the answer is what follows the last one.
 *
 * @param {string} text - Output of openai-eval.mjs, or a recorded fixture.
 * @returns {string} The block with its markers, or '' when the answer has none.
 */
function answerBlock(text) {
  const tagged = withoutShownTags(text).replace(THINK_RE, markReasoning);
  const pairs = [];
  let opened = null;
  for (const m of tagged.matchAll(THINK_TAG_RE)) {
    const end = m.index + m[0].length;
    const mentioned = isMentioned(tagged, m.index, end);
    if (m.groups.close) {
      pairs.push({ opened, at: opened ? opened.at : m.index, end, mentioned });
      opened = null;
    } else {
      // "I use <think> tags" only names the tag. "Plan: <think> thought" can name it or open reasoning,
      // so it counts before one that is only named.
      const unclear = mentioned && /:[ \t]$/.test(tagged.slice(Math.max(0, m.index - 2), m.index));
      if (!opened || (opened.mentioned && (!mentioned || (unclear && !opened.unclear)))) opened = { at: m.index, mentioned, unclear };
    }
  }
  // Reasoning that never ends holds no answer.
  let kept = opened && !opened.mentioned ? tagged.slice(0, opened.at) : tagged;
  const hasBlock = (start, end) => tagged.slice(start, end).includes('---SCORE_SUMMARY---');
  // From the last pair to the first: two tags that read as mentions hold reasoning only when an answer
  // is left behind them, and that depends on the pairs further on.
  let from = 0;
  let next = kept.length;
  let answered = false;
  let ended = false;
  // An answer's block has an end too, since a sentence can name the start marker. A mention inside
  // the block splits it, so the end can stand in a part that was read before.
  const readKept = (start, end) => {
    const part = tagged.slice(start, end);
    const at = part.indexOf('---SCORE_SUMMARY---');
    answered ||= at >= 0 && (ended || part.includes('---END_SUMMARY---', at));
    ended ||= part.includes('---END_SUMMARY---');
  };
  const reasoning = [];
  for (const pair of pairs.reverse()) {
    readKept(pair.end, next);
    next = pair.at;
    const drafted = hasBlock(pair.at, pair.end);
    let isReasoning = false;
    if (pair.opened && !pair.opened.mentioned) isReasoning = drafted || !pair.mentioned;
    else if (pair.opened && pair.mentioned) isReasoning = drafted && answered;
    // "Plan: <think> thought", and a closing tag that mentions nothing. With an answer behind it, all
    // that stands in front can be reasoning opened in the prompt. Without one, only this pair is.
    // Behind a tag that is only named, the closing tag always ends reasoning opened in the prompt.
    else if (pair.opened) isReasoning = pair.opened.unclear && !answered;
    if (isReasoning) {
      // A block in front of the reasoning is the answer's, so only the reasoning goes.
      reasoning.push(pair);
    } else if (!pair.mentioned) {
      from = pair.end;
      break;
    } else {
      readKept(pair.at, pair.end);
    }
  }
  let done = 0;
  kept = reasoning.reverse().map(({ at, end }) => {
    const part = kept.slice(done, at) + markReasoning(kept.slice(at, end));
    done = end;
    return part;
  }).join('') + kept.slice(done);
  const block = SUMMARY_BLOCK_RE.exec(kept.slice(from));
  if (!block) return '';
  // As it was written, but for the reasoning: the reason for a failed check can quote a tag.
  const at = from + block.index;
  return text.slice(at, at + block[0].length).replace(/[^\n]/g, (char, i) => (kept[at + i] === REASONING ? ' ' : char));
}

/**
 * Parse the machine-readable summary block of the model's answer.
 *
 * parseScoreSummary() is what the evaluators save a report with, so a block they
 * accept (bold or bulleted keys, a trailing "/5") is not counted against the model.
 *
 * @param {string} text - Raw model output containing a SCORE_SUMMARY block.
 * @param {boolean} strictScore - Require a complete numeric SCORE for decision labels.
 * @returns {{score: number, archetype: string, expectFailures: string}} Parsed
 *   score/archetype; score is NaN and archetype is "unknown" when the block is
 *   missing or malformed. expectFailures is the case's failed objective checks
 *   (evals/record-claude.mjs fixtures), empty when none or not recorded. It is
 *   read from the same block: the text around it is not part of the fixture.
 */
function parseSummary(text, strictScore) {
  const block = answerBlock(text);
  const summary = parseScoreSummary(block, { keepScale: strictScore });
  const score = summary?.score ?? '';
  const fields = SUMMARY_BLOCK_RE.exec(block)?.[1] ?? '';
  // The marks parseScoreSummary() allows around its keys are allowed here too, and either case. The
  // value may start on the next line, unless that is another key.
  const expect = /^[ \t]*(?:[-+*\u2022][ \t]+)?[*_]*EXPECT_FAILURES[*_]*[ \t]*:[*_ \t]*(?:\r?\n(?![^\w\n]*(?:COMPANY|ROLE|SCORE|ARCHETYPE|LEGITIMACY)[*_ \t]*:)[-+*_\u2022 \t]*)?(.+)$/im.exec(fields)?.[1].replace(/[*_ \t\r]+$/, '') ?? '';
  return {
    score: strictScore
      ? Number(score.match(/^(\d+(?:[.,]\d+)?)(?:\s*\/\s*5)?$/)?.[1]?.replace(',', '.'))
      : parseFloat(score),
    archetype: (summary?.archetype || 'unknown').toLowerCase(),
    expectFailures: expect === 'none' ? '' : expect,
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
