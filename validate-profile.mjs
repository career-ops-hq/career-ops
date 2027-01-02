#!/usr/bin/env node
/**
 * validate-profile.mjs — structural check for config/profile.yml.
 *
 * profile.yml steers scoring targets, output language, spend tier, CV format
 * and location policy, and nothing checked its shape. `doctor.mjs` checks that
 * the file EXISTS; every reader then does `profile?.language?.output` and takes
 * the fallback when the key is missing — which is indistinguishable from the
 * key being misspelled. A profile reading
 *
 *     langauge:
 *       output: ja
 *     spend_teir: premium
 *
 * parses cleanly, validates nowhere, and silently produces English output at
 * the default tier. The user's only signal is noticing the wrong language in
 * finished work.
 *
 * Unknown keys WARN, never FAIL. career-ops is meant to work out of the box
 * and an unknown key is not a broken install. It is almost always a typo,
 * and the right response is to name it, not to refuse to run. A known key
 * set to a value its reader ignores is an error: spend_tier, language.output,
 * and cv.output_format otherwise fall back with no signal, and a wrong
 * re_apply_windows entry holds no posting back.
 * `portals.yml` gets validate-portals.mjs and the plugin registry gets
 * validate-plugin-registry.mjs; this is the same family for the one file
 * that had none.
 *
 * The known-key set is DERIVED from config/profile.example.yml rather than
 * hardcoded, so a key added to the example is understood here on the same
 * commit. Keys the code reads but the example does not document are listed
 * explicitly below, each naming its reader — a hardcoded list can only ever
 * chase reality, and that list is short and auditable.
 *
 * Usage:
 *   node validate-profile.mjs [--profile <path>] [--json] [--self-test]
 *
 * Exit codes:
 *   0  clean, or warnings only (unknown keys)
 *   1  usage error
 *   2  the profile does not parse, or a known key is set to a value readers ignore
 */

import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  statSync,
} from 'fs';
import { join, dirname, relative, sep } from 'path';
import { fileURLToPath } from 'url';
import { hasYamlContent, loadYaml } from './lib/yaml-document.mjs';
import { getCareerOpsRoot, getProfilePath } from './path-resolver.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { flagValue, validateFlags } from './lib/cli-flags.mjs';

const CODE_ROOT = dirname(fileURLToPath(import.meta.url));
const MAX_YAML_BYTES = 16 * 1024 * 1024;

function lstatOrNull(filePath) {
  try {
    return lstatSync(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

function statOrNull(filePath) {
  try {
    return statSync(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

// `followLink` is for the profile: `main` keeps the user layer linkable to a
// private repo, and doctor.mjs accepts the same linked config/profile.yml, so
// this CLI must read it too. The example profile keeps the no-follow guard.
function readRegularFileUtf8Bounded(filePath, maxBytes, label = 'file', { followLink = false } = {}) {
  const lst = followLink ? statOrNull(filePath) : lstatOrNull(filePath);
  if (!lst) {
    throw new Error(`${label} not found: ${filePath}`);
  }
  if (!followLink && lst.isSymbolicLink()) {
    throw new Error(`Refusing symlink for ${label}: ${filePath}`);
  }
  if (!lst.isFile()) {
    throw new Error(`Refusing non-regular ${label}: ${filePath}`);
  }
  const flags = followLink ? fsConstants.O_RDONLY : fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let fd;
  try {
    fd = openSync(filePath, flags);
  } catch (err) {
    if (err?.code === 'ELOOP') {
      throw new Error(`Refusing symlink for ${label}: ${filePath}`);
    }
    throw err;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      throw new Error(`Refusing non-regular ${label}: ${filePath}`);
    }
    if (st.size > maxBytes) {
      throw new Error(`${label} exceeds maximum size of ${maxBytes} bytes: ${filePath}`);
    }
    const chunks = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const bytesRead = readSync(fd, buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        throw new Error(`${label} exceeds maximum size of ${maxBytes} bytes: ${filePath}`);
      }
      chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
    }
    return Buffer.concat(chunks, total).toString('utf-8');
  } finally {
    closeSync(fd);
  }
}

export const EXAMPLE_PATH = join(CODE_ROOT, 'config', 'profile.example.yml');
export const DEFAULT_PROFILE_PATH = getProfilePath();

/** The follow-up cadence that applies when the profile sets none, in followup-cadence.mjs's own names. */
export const DEFAULT_CADENCE = {
  applied_first: 7,
  applied_subsequent: 7,
  applied_max_followups: 2,
  responded_initial: 1,
  responded_subsequent: 3,
  interview_thankyou: 1,
  interview_followups: true,
};

/** The number settings under followup_cadence, and the default each one replaces. */
export const PROFILE_CADENCE_KEYS = {
  applied_first_days: 'applied_first',
  applied_subsequent_days: 'applied_subsequent',
  applied_max_followups: 'applied_max_followups',
  responded_initial_days: 'responded_initial',
  responded_subsequent_days: 'responded_subsequent',
  interview_thankyou_days: 'interview_thankyou',
};

/** A whole number from 0 up, also as text ("14"), or null for anything else. */
export function positiveInteger(value) {
  if (typeof value === 'string') {
    value = value.trim();
    if (!/^\+?\d+$/.test(value)) return null;
    value = Number(value);
  }
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** A setting's value for a message. A list or mapping is named, not printed: a YAML list can hold itself. */
export function describeSetting(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return 'a list';
  return value !== null && typeof value === 'object' ? 'a mapping' : String(value);
}

/**
 * The follow-up settings that are in the profile but not used, because the
 * value cannot be read. followup-cadence.mjs and followup-seed.mjs warn with
 * these messages, and so does this script. A blank setting is not set. With
 * follow-ups turned off nothing reads the cadence.
 *
 * @param {unknown} profile - The parsed profile.
 * @returns {{key: string, message: string}[]}
 */
export function followupSettingProblems(profile) {
  const problems = [];
  const add = (key, value, hint) => problems.push({ key, message: `${key} is ${describeSetting(value)}. ${hint}` });
  const isBlock = (value) => typeof value === 'object' && !Array.isArray(value);

  const followUps = profile?.follow_ups ?? {};
  if (!isBlock(followUps)) {
    add('follow_ups', followUps, 'To turn follow-ups off, set enabled: false under it. As written they stay on.');
  } else if (followUps.enabled === false) {
    return [];
  } else if (followUps.enabled != null && followUps.enabled !== true) {
    add('follow_ups.enabled', followUps.enabled, 'Write true or false. As written it counts as true, so follow-ups stay on.');
  }

  const cadence = profile?.followup_cadence ?? {};
  if (!isBlock(cadence)) {
    add('followup_cadence', cadence, 'Write each setting on its own line under it, for example applied_first_days: 7. As written it is not used, and every default applies.');
    return problems;
  }
  for (const [key, name] of Object.entries(PROFILE_CADENCE_KEYS)) {
    if (cadence[key] == null || positiveInteger(cadence[key]) !== null) continue;
    add(`followup_cadence.${key}`, cadence[key], `Use a whole number from 0 up, without a unit. As written it is not used. The default is ${DEFAULT_CADENCE[name]}.`);
  }
  if (cadence.interview_followups != null && typeof cadence.interview_followups !== 'boolean') {
    add('followup_cadence.interview_followups', cadence.interview_followups, 'Write true or false. As written it counts as true, so interviews stay in the follow-up list.');
  }
  return problems;
}

/**
 * Top-level keys the code reads that config/profile.example.yml does not show.
 *
 * Each is a real reader, so treating them as unknown would warn on a correct
 * profile. They are listed here rather than added to the example silently
 * because the example is the file a user learns the schema from — see the
 * `undocumented` finding below, which reports the gap instead of hiding it.
 */
export const UNDOCUMENTED_KEYS = {
  rejection_latency: 'rejection-latency.mjs (courtesy_days)',
  table_freshness: 'check-table-freshness.mjs (max_age_months)',
};

/**
 * Top-level keys from the shipped example — the documented schema.
 *
 * Optional sections ship commented out (`# style:`, `# page_format: letter`),
 * so parsing alone misses them, and a profile that set one was told the setting
 * had no effect while theme-style.mjs / lib/page-format.mjs were reading it.
 * Each one is written `# key:` at column 0 with a single space. A key nested in
 * such a block is indented past the `#`, and no prose line in the example opens
 * with a bare lowercase word and a colon, so neither is taken for a top-level
 * key: that would accept `margin:` at the top level, where nothing reads it.
 */
export function knownKeysFromExample(exampleText) {
  const text = String(exampleText ?? '');
  const doc = loadYaml(text) || {};
  if (typeof doc !== 'object' || Array.isArray(doc)) return [];
  const commented = [...text.matchAll(/^# ([a-z][a-z0-9_]*):(?=\s|$)/gm)].map((m) => m[1]);
  return [...new Set([...Object.keys(doc), ...commented])];
}

/**
 * Edit distance, capped — only used to turn "unknown key" into "did you mean".
 * A typo is the case this check exists for, so naming the intended key is most
 * of its value; without it the user is told `langauge` is unknown and still has
 * to spot the transposition themselves.
 */
export function nearestKey(key, candidates, maxDistance = 3) {
  let best = null;
  let bestD = Infinity;
  for (const c of candidates) {
    const d = editDistance(key.toLowerCase(), c.toLowerCase());
    if (d < bestD) { bestD = d; best = c; }
  }
  return bestD <= maxDistance ? best : null;
}

function editDistance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/**
 * @param {string} profileText - Raw profile.yml.
 * @param {string} exampleText - Raw config/profile.example.yml.
 * @returns {{findings: object[], parsed: object|null}}
 */
const SPEND_TIERS = new Set(['economy', 'standard', 'premium']);
// The auto-pipeline routes on an exact "latex" or "text" and sends anything
// else down the HTML/PDF path, so only html can differ in case or spacing.
const CV_ROUTED_FORMATS = new Set(['latex', 'text']);

function shownValue(value) {
  return typeof value === 'string' ? JSON.stringify(value) : typeof value;
}

/** Words of a cross_role_bucket that name no role: "all_EM_roles" means EM. */
export const GENERIC_BUCKET_WORDS = new Set(['all', 'roles', 'role', 'family', 'bucket', 'group', 'team']);

const isMapping = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// About a thousand years. Dates are compared as YYYY-MM-DD text, so a window
// that runs past the year 9999 ends at once, and a longer one is no date at all.
const MAX_WINDOW_DAYS = 365_000;

/**
 * The fields of re_apply_windows that are wrong or missing. scan.mjs warns with
 * these messages, and so does this script. `off` marks a window that cannot be
 * read: scan.mjs leaves it out. The others are incomplete and stay in use.
 * With `same_role_days: 0` the user ended the window, so it needs no role.
 *
 * @param {unknown} windows - The profile's re_apply_windows value.
 * @returns {{company: string|null, key: string, off: boolean, message: string}[]}
 */
export function reApplyWindowProblems(windows) {
  if (!windows || (Array.isArray(windows) && windows.length === 0)) return [];
  if (!isMapping(windows)) {
    return [{
      company: null,
      key: 're_apply_windows',
      off: true,
      message: 're_apply_windows must be a mapping with one block per company name. No re-apply window is applied.',
    }];
  }
  // Named by kind, not printed: a YAML list can hold itself.
  const got = (value) => {
    if (typeof value === 'string') return `is ${JSON.stringify(value)}`;
    if (Array.isArray(value)) return 'is a list';
    return `is ${isMapping(value) ? 'a mapping' : value}`;
  };
  const problems = [];
  for (const [company, win] of Object.entries(windows)) {
    const report = (field, off, what) => {
      const key = ['re_apply_windows', company, field].filter(Boolean).join('.');
      problems.push({ company, key, off, message: `${key} ${what}.` });
    };
    const add = (field, what) => report(field, true, `${what}. This window is off, so a scan can add roles you already applied for`);
    if (!isMapping(win)) {
      add('', 'must be a mapping with last_apply_date, same_role_days and applied_to');
      continue;
    }

    const { last_apply_date: date, same_role_days: days, applied_to: roles, cross_role_bucket: bucket } = win;
    const dateHint = 'Use the day you applied as YYYY-MM-DD, for example "2026-01-31"';
    if (date === undefined) add('last_apply_date', `is missing. ${dateHint}`);
    else if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
      add('last_apply_date', `${got(date)}. ${dateHint}`);
    }

    const daysHint = `Use a whole number of days up to ${MAX_WINDOW_DAYS}, without a unit or quotes, for example 180`;
    if (days === undefined) report('same_role_days', false, `is missing, which counts as 0 days. ${daysHint}`);
    else if (!Number.isInteger(days) || days < 0 || days > MAX_WINDOW_DAYS) add('same_role_days', `${got(days)}. ${daysHint}`);

    const rolesOk = roles === undefined || (Array.isArray(roles) && roles.every((role) => typeof role === 'string'));
    if (!rolesOk) add('applied_to', `${Array.isArray(roles) ? 'has an item that is not text' : got(roles)}. Use a list of role titles, for example ["Data Engineer"]`);
    const bucketOk = bucket === undefined || typeof bucket === 'string';
    if (!bucketOk) add('cross_role_bucket', `${got(bucket)}. Use one text value, for example "all_EM_roles"`);
    if (rolesOk && bucketOk && days !== 0) {
      const namesRole = (roles ?? []).some((role) => role.trim())
        || (bucket ?? '').split('_').some((word) => word.trim() && !GENERIC_BUCKET_WORDS.has(word.trim().toLowerCase()));
      if (!namesRole) report('', false, 'names no role, so it holds nothing back. List the titles you applied for in applied_to, for example ["Data Engineer"]');
    }
  }
  return problems;
}

/**
 * Known keys whose readers silently substitute a default. Missing keys stay
 * valid, except the fields of a re-apply window, which needs them to work. A
 * present value that those readers will not use is an error.
 *
 * @param {object} parsed
 * @param {object[]} findings
 * @param {string} file
 */
function checkKnownValues(parsed, findings, file) {
  if ('spend_tier' in parsed) {
    const raw = parsed.spend_tier;
    const ok = typeof raw === 'string' && SPEND_TIERS.has(raw.trim().toLowerCase());
    if (!ok) {
      findings.push({
        level: 'error',
        code: 'bad-value',
        key: 'spend_tier',
        message: `${file}: spend_tier is ${shownValue(raw)}. Use economy, standard, or premium. Example: spend_tier: standard`,
      });
    }
  }

  for (const { key, message } of followupSettingProblems(parsed)) {
    findings.push({ level: 'error', code: 'bad-value', key, message: `${file}: ${message}` });
  }

  if ('language' in parsed) {
    const language = parsed.language;
    const mapping = language != null && typeof language === 'object' && !Array.isArray(language);
    if (!mapping) {
      findings.push({
        level: 'error',
        code: 'bad-value',
        key: 'language',
        message: `${file}: language must be a mapping. Example: output: en`,
      });
    } else if ('output' in language) {
      const output = language.output;
      const ok = typeof output === 'string'
        && output.trim().length > 0
        && output.trim().length <= 64
        && !/[\r\n\0]/.test(output);
      if (!ok) {
        findings.push({
          level: 'error',
          code: 'bad-value',
          key: 'language.output',
          message: `${file}: language.output must be one line of at most 64 characters. Example: output: en`,
        });
      }
    }
  }

  if ('cv' in parsed) {
    const cv = parsed.cv;
    const mapping = cv != null && typeof cv === 'object' && !Array.isArray(cv);
    if (!mapping) {
      findings.push({
        level: 'error',
        code: 'bad-value',
        key: 'cv',
        message: `${file}: cv must be a mapping. Example: output_format: html`,
      });
    } else if ('output_format' in cv) {
      const format = cv.output_format;
      const ok = typeof format === 'string'
        && (CV_ROUTED_FORMATS.has(format) || format.trim().toLowerCase() === 'html');
      if (!ok) {
        findings.push({
          level: 'error',
          code: 'bad-value',
          key: 'cv.output_format',
          message: `${file}: cv.output_format is ${shownValue(format)}. Use html, latex, or text, in lowercase with no spaces. Example: output_format: html`,
        });
      }
    }
  }

  for (const { key, message } of reApplyWindowProblems(parsed.re_apply_windows)) {
    findings.push({ level: 'error', code: 'bad-value', key, message: `${file}: ${message}` });
  }
}

// The CLI passes the real path. Library callers (doctor) get the resolved
// profile relative to the data root, so an overridden profile path is named
// as it is, not as the default. Forward slashes on every platform.
const DEFAULT_PROFILE_LABEL = relative(getCareerOpsRoot(), DEFAULT_PROFILE_PATH).split(sep).join('/') || DEFAULT_PROFILE_PATH;

export function validateProfile(profileText, exampleText, profileLabel = DEFAULT_PROFILE_LABEL) {
  const findings = [];
  if (!hasYamlContent(profileText)) return { parsed: null, findings };

  let parsed;
  try {
    parsed = loadYaml(String(profileText ?? ''));
  } catch (err) {
    return {
      parsed: null,
      findings: [{
        level: 'error',
        code: 'unparseable',
        message: `config/profile.yml is not valid YAML: ${String(err.message).split('\n')[0]}`,
      }],
    };
  }
  // An empty or comment-only profile is a legitimate starting state, not an
  // error — doctor's existence check is what covers "you have not set this up".
  if (parsed == null) return { parsed: null, findings };
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      parsed: null,
      findings: [{ level: 'error', code: 'not-a-mapping', message: 'config/profile.yml does not contain a YAML mapping.' }],
    };
  }

  const documented = knownKeysFromExample(exampleText);
  const known = new Set([...documented, ...Object.keys(UNDOCUMENTED_KEYS)]);

  for (const key of Object.keys(parsed)) {
    if (known.has(key)) continue;
    const suggestion = nearestKey(key, [...known]);
    findings.push({
      level: 'warn',
      code: 'unknown-key',
      key,
      suggestion,
      message: suggestion
        ? `Unknown top-level key "${key}" — did you mean "${suggestion}"? It is being ignored, so whatever you set under it has no effect.`
        : `Unknown top-level key "${key}". It is being ignored, so whatever you set under it has no effect.`,
    });
  }

  // Reported, not silently tolerated: a key the code reads and the example does
  // not show is a schema a user cannot learn from the file they are pointed at.
  for (const [key, reader] of Object.entries(UNDOCUMENTED_KEYS)) {
    if (key in parsed && !documented.includes(key)) {
      findings.push({
        level: 'info',
        code: 'undocumented-key',
        key,
        message: `"${key}" is read by ${reader} but is not in config/profile.example.yml, so it is undiscoverable.`,
      });
    }
  }

  checkKnownValues(parsed, findings, profileLabel);

  return { parsed, findings };
}

// --- self-test ---------------------------------------------------------
function runSelfTest() {
  let pass = 0; let fail = 0;
  const check = (cond, label) => { if (cond) { pass++; } else { fail++; console.error(`  ✗ ${label}`); } };
  const EXAMPLE = 'candidate:\n  full_name: x\nlanguage:\n  output: en\nspend_tier: standard\ncv:\n  output_format: html\n';

  const typo = validateProfile('langauge:\n  output: ja\nspend_teir: premium\n', EXAMPLE);
  check(typo.findings.filter(f => f.code === 'unknown-key').length === 2, 'two typo keys are reported');
  check(typo.findings.some(f => f.key === 'langauge' && f.suggestion === 'language'), 'langauge suggests language');
  check(typo.findings.some(f => f.key === 'spend_teir' && f.suggestion === 'spend_tier'), 'spend_teir suggests spend_tier');

  const clean = validateProfile('candidate:\n  full_name: x\nlanguage:\n  output: ja\n', EXAMPLE);
  check(clean.findings.length === 0, 'a correct profile produces no findings');

  const extra = validateProfile('rejection_latency:\n  courtesy_days: 45\n', EXAMPLE);
  check(extra.findings.every(f => f.code !== 'unknown-key'), 'a code-read key is not reported as unknown');
  check(extra.findings.some(f => f.code === 'undocumented-key'), 'and its absence from the example is reported');

  check(validateProfile('', EXAMPLE).findings.length === 0, 'an empty profile is not an error');
  check(validateProfile('# just a comment\n', EXAMPLE).findings.length === 0, 'a comment-only profile is not an error');
  check(validateProfile('\tbroken: tab\n', EXAMPLE).findings[0]?.code === 'unparseable', 'malformed YAML is reported as unparseable');
  check(validateProfile('just a string\n', EXAMPLE).findings[0]?.code === 'not-a-mapping', 'a scalar profile is reported');

  // Derivation, not a hardcoded list: a key added to the example is accepted
  // here with no edit to this file.
  const widened = validateProfile('brand_new_section:\n  x: 1\n', `${EXAMPLE}brand_new_section:\n  x: 0\n`);
  check(widened.findings.length === 0, 'a key added to the example is understood without editing this file');

  // Optional sections ship commented out, and are still documented. A key
  // nested in one, or a prose comment, is not a top-level key.
  const COMMENTED = `${EXAMPLE}# Paper size: "letter" or "a4".\n# page_format: letter\n# style:\n#   accent_color: "#2563eb"\n`;
  check(validateProfile('page_format: a4\nstyle:\n  accent_color: "#000"\n', COMMENTED).findings.length === 0, 'a key the example ships commented out is known');
  check(knownKeysFromExample(COMMENTED).join() === 'candidate,language,spend_tier,cv,page_format,style', 'prose and nested commented keys are not top-level keys');
  check(validateProfile('styel:\n  x: 1\n', COMMENTED).findings[0]?.suggestion === 'style', 'a typo of a commented key gets its suggestion');

  console.log(`\n  validate-profile self-test: ${pass} passed, ${fail} failed\n`);
  process.exit(fail > 0 ? 1 : 0);
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  // requireOperand refuses `--profile=` and a swallowed flag, but not an empty
  // string after the flag (a shell variable that expanded to nothing). Read as
  // absent, `--profile ""` validated the default profile instead of the one
  // asked for. Checked before validateFlags, which exits 0 on --help, so
  // `--profile "" --help` fails as `--profile= --help` does.
  if (flagValue(args, '--profile')?.trim() === '') {
    console.error('Error: --profile requires a value');
    process.exit(1);
  }
  const KNOWN_FLAGS = ['--profile', '--json', '--self-test', '--help', '-h'];
  const USAGE = 'Usage: node validate-profile.mjs [--profile <path>] [--json] [--self-test]';
  const isFlagToken = (a) => a.startsWith('--') || KNOWN_FLAGS.includes(a.split('=')[0]);
  const unexpectedPositionals = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--profile') {
      if (args[i + 1] !== undefined && !isFlagToken(args[i + 1])) i += 1;
      continue;
    }
    if (!args[i].startsWith('-')) unexpectedPositionals.push(args[i]);
  }
  if (unexpectedPositionals.length > 0) {
    console.error(`Error: unexpected argument(s): ${unexpectedPositionals.join(', ')}. ${USAGE}`);
    process.exit(1);
  }
  // Before anything else, --self-test included: an unknown flag (`--jsno`) used
  // to be ignored, and `--profile=path` fell through to the default profile
  // because indexOf() cannot see the `=` spelling. requireOperand: `--profile`
  // with nothing after it is a usage error, not a quiet fallback.
  validateFlags(
    args,
    KNOWN_FLAGS,
    USAGE,
    { valueFlags: ['--profile'], requireOperand: true },
  );
  if (args.includes('--self-test')) runSelfTest();
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`Usage: node validate-profile.mjs [--profile <path>] [--json] [--self-test]

Unknown keys are warnings and the command exits 0.
A known key set to a value readers ignore exits 2.

Examples:
  node validate-profile.mjs --json
  node validate-profile.mjs --profile config/profile.yml
  node validate-profile.mjs --self-test`);
    process.exit(0);
  }
  const explicitProfile = flagValue(args, '--profile');
  if (explicitProfile?.includes('\0')) {
    console.error('Error: --profile path contains a NUL byte.');
    process.exit(1);
  }
  const profilePath = explicitProfile || DEFAULT_PROFILE_PATH;
  const profileStat = statOrNull(profilePath);
  if (!profileStat) {
    // A path the user typed that is not there is a usage error (exit 1, as the
    // header says); "nothing to validate" at exit 0 would read as a clean bill
    // of health for a typo. Only the default path may be absent: that is a
    // fresh install.
    if (explicitProfile) {
      console.error(`validate-profile: no profile at ${profilePath}`);
      process.exit(1);
    }
    console.log(`No profile at ${profilePath} — nothing to validate.`);
    process.exit(0);
  }
  if (!profileStat.isFile()) {
    console.error(`validate-profile: refusing unsafe profile target (non-regular file): ${profilePath}`);
    process.exit(1);
  }
  let example = '';
  let profileText;
  try {
    example = lstatOrNull(EXAMPLE_PATH)
      ? readRegularFileUtf8Bounded(EXAMPLE_PATH, MAX_YAML_BYTES, 'example profile file')
      : '';
    profileText = readRegularFileUtf8Bounded(profilePath, MAX_YAML_BYTES, 'profile file', { followLink: true });
  } catch (err) {
    console.error(`validate-profile: ${err.message}`);
    process.exit(1);
  }
  const { findings } = validateProfile(profileText, example, profilePath);
  if (args.includes('--json')) {
    console.log(JSON.stringify({ profile: profilePath, findings }, null, 2));
  } else if (findings.length === 0) {
    console.log(`✓ ${profilePath}: no structural problems.`);
  } else {
    for (const f of findings) console.log(`  ${f.level === 'error' ? '✗' : '⚠'} ${f.message}`);
  }
  process.exit(findings.some((f) => f.level === 'error') ? 2 : 0);
}
