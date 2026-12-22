#!/usr/bin/env node

/**
 * tests/paste-reply.test.mjs — regression tests for paste-reply.mjs (#1802).
 *
 * Locks in the manual/no-Gmail input path into reply-watch.mjs's classification
 * pipeline:
 *   1. --file mode normalizes subject/from/body into the exact candidate shape
 *      reply-watch.mjs expects, with signal left null (classification stays
 *      reply-watch.mjs's job).
 *   2. Appending is additive — existing candidates are never clobbered.
 *   3. A missing candidates file is created (with the array wrapper) on first append.
 *   4. --file input with no Subject:/From: headers falls back to whole-file-as-body.
 *   5. --file pointing at a nonexistent path fails loudly (exit 1).
 *   6. message_id values are unique across appends.
 *   7. parseFileInput / normalizeCandidate work correctly as direct unit imports.
 *   8. Interactive (stdin) mode appends one candidate.
 *   9. Concurrent runs lose no entry and crash no writer (#4920).
 *
 * Provisions a throwaway candidates file via CAREER_OPS_REPLY_CANDIDATES and a
 * temp dir; never touches the repo's real data/reply-candidates.json.
 */

import { execFileSync, spawn, spawnSync } from 'child_process';
import { readFileSync, writeFileSync, mkdtempSync, existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { pathToFileURL } from 'url';

import { pass, fail, ROOT } from './helpers.mjs';

console.log('\npaste-reply.mjs — manual reply input without Gmail');
const NODE = process.execPath;
const CLI = join(ROOT, 'paste-reply.mjs');

function check(name, cond, detail = '') {
  if (cond) pass(name);
  else fail(`${name}${detail ? ` — ${detail}` : ''}`);
}

function tmp(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function runFile(candidatesPath, filePath, extraEnv = {}) {
  return execFileSync(NODE, [CLI, '--file', filePath], {
    cwd: ROOT,
    env: { ...process.env, CAREER_OPS_REPLY_CANDIDATES: candidatesPath, ...extraEnv },
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

// ---------------------------------------------------------------------------
console.log('1. --file mode normalizes into the exact candidate shape');
{
  const dir = tmp('paste-reply-');
  const candidates = join(dir, 'reply-candidates.json');
  const emailFile = join(dir, 'email.txt');
  writeFileSync(emailFile, [
    'Subject: 恭喜简历通过，杭州赢云贸易有限公司邀您面试',
    'From: recruiter@wingyun.com',
    '',
    '您的首轮面试是AI微信小程序面试。',
    '面试形式：AI微信小程序面试，面试时长：约15~30分钟',
  ].join('\n'));

  runFile(candidates, emailFile);
  const arr = JSON.parse(readFileSync(candidates, 'utf8'));
  check('exactly one candidate written', arr.length === 1, `got ${arr.length}`);
  const cand = arr[0];
  check('has message_id', typeof cand.message_id === 'string' && cand.message_id.length > 0);
  check('from parsed', cand.from === 'recruiter@wingyun.com', cand.from);
  check('subject parsed', cand.subject === '恭喜简历通过，杭州赢云贸易有限公司邀您面试', cand.subject);
  check('body_snippet contains multi-line body', cand.body_snippet.includes('AI微信小程序面试') && cand.body_snippet.includes('15~30分钟'), cand.body_snippet);
  check('signal is null (classification stays reply-watch.mjs job)', cand.signal === null, JSON.stringify(cand.signal));
  check('exactly 5 shape keys', Object.keys(cand).sort().join(',') === 'body_snippet,from,message_id,signal,subject', Object.keys(cand).sort().join(','));
}

// ---------------------------------------------------------------------------
console.log('2. appending is additive — existing candidates are never clobbered');
{
  const dir = tmp('paste-reply-');
  const candidates = join(dir, 'reply-candidates.json');
  const existing = [
    { message_id: 'msg1', from: 'hr@existing.com', subject: 'Existing candidate', body_snippet: 'do not touch me', signal: 'rejection' },
  ];
  writeFileSync(candidates, JSON.stringify(existing, null, 2));

  const emailFile = join(dir, 'email.txt');
  writeFileSync(emailFile, 'Subject: New reply\nFrom: hr@newco.com\n\nThanks for applying.');
  runFile(candidates, emailFile);

  const arr = JSON.parse(readFileSync(candidates, 'utf8'));
  check('two candidates now present', arr.length === 2, `got ${arr.length}`);
  check('original candidate untouched', arr[0].message_id === 'msg1' && arr[0].body_snippet === 'do not touch me');
  check('new candidate appended second', arr[1].subject === 'New reply');
}

// ---------------------------------------------------------------------------
console.log('3. missing candidates file is created (array wrapper) on first append');
{
  const dir = tmp('paste-reply-');
  const candidates = join(dir, 'reply-candidates.json');
  check('candidates file does not exist yet', !existsSync(candidates));

  const emailFile = join(dir, 'email.txt');
  writeFileSync(emailFile, 'Subject: First ever\n\nHello world.');
  runFile(candidates, emailFile);

  check('candidates file created', existsSync(candidates));
  const arr = JSON.parse(readFileSync(candidates, 'utf8'));
  check('is a JSON array with one entry', Array.isArray(arr) && arr.length === 1, JSON.stringify(arr));
}

// ---------------------------------------------------------------------------
console.log('4. --file input with no headers falls back to whole-file-as-body');
{
  const dir = tmp('paste-reply-');
  const candidates = join(dir, 'reply-candidates.json');
  const emailFile = join(dir, 'email.txt');
  writeFileSync(emailFile, 'Just some pasted text with no headers at all.');
  runFile(candidates, emailFile);

  const arr = JSON.parse(readFileSync(candidates, 'utf8'));
  check('subject left blank', arr[0].subject === '', JSON.stringify(arr[0].subject));
  check('whole content becomes body_snippet', arr[0].body_snippet === 'Just some pasted text with no headers at all.', arr[0].body_snippet);
}

// ---------------------------------------------------------------------------
console.log('5. --file pointing at a nonexistent path fails loudly (exit 1)');
{
  const dir = tmp('paste-reply-');
  const candidates = join(dir, 'reply-candidates.json');
  let exit = 0;
  try {
    runFile(candidates, join(dir, 'does-not-exist.txt'));
  } catch (e) {
    exit = e.status;
  }
  check('non-zero exit on missing input file', exit === 1, `exit=${exit}`);
  check('no candidates file created on failure', !existsSync(candidates));
}

// ---------------------------------------------------------------------------
console.log('6. message_id values are unique across appends');
{
  const dir = tmp('paste-reply-');
  const candidates = join(dir, 'reply-candidates.json');
  const emailFile = join(dir, 'email.txt');
  writeFileSync(emailFile, 'Subject: Repeat\n\nSame content each time.');
  runFile(candidates, emailFile);
  runFile(candidates, emailFile);
  runFile(candidates, emailFile);

  const arr = JSON.parse(readFileSync(candidates, 'utf8'));
  const ids = new Set(arr.map((c) => c.message_id));
  check('3 candidates appended', arr.length === 3, `got ${arr.length}`);
  check('all message_ids unique', ids.size === 3, `got ${ids.size} unique of ${arr.length}`);
}

// ---------------------------------------------------------------------------
console.log('7. parseFileInput / normalizeCandidate as direct unit imports');
{
  const mod = await import(pathToFileURL(CLI).href);
  const parsed = mod.parseFileInput('Subject: Hi\nFrom: a@b.com\n\nline one\nline two');
  check('parseFileInput: subject', parsed.subject === 'Hi', parsed.subject);
  check('parseFileInput: from', parsed.from === 'a@b.com', parsed.from);
  check('parseFileInput: body preserves multiple lines', parsed.body === 'line one\nline two', JSON.stringify(parsed.body));

  const noHeaders = mod.parseFileInput('just body text');
  check('parseFileInput: no-header fallback subject blank', noHeaders.subject === '');
  check('parseFileInput: no-header fallback body is full text', noHeaders.body === 'just body text');

  const cand = mod.normalizeCandidate({ subject: 'S', from: 'F', body: 'B' });
  check('normalizeCandidate: signal is null', cand.signal === null);
  check('normalizeCandidate: fields map through', cand.subject === 'S' && cand.from === 'F' && cand.body_snippet === 'B');

  const candNoFrom = mod.normalizeCandidate({ subject: 'S', from: '', body: 'B' });
  check('normalizeCandidate: missing from defaults to empty string, not undefined', candNoFrom.from === '');
}

// ---------------------------------------------------------------------------
console.log('8. interactive (stdin) mode — no --file flag');
{
  const dir = tmp('paste-reply-');
  const candidates = join(dir, 'reply-candidates.json');
  // collectInteractive() prompts Subject → From → multiline body (EOF-terminated).
  // Piped stdin supplies all three in order; execFileSync closes stdin after
  // writing `input`, which readMultilineStdin() reads as EOF.
  const stdin = 'Interview invite from Acme\nrecruiter@acme.com\nWe would like to schedule a call.\nPlease pick a time.\n';
  const out = execFileSync(NODE, [CLI], {
    cwd: ROOT,
    env: { ...process.env, CAREER_OPS_REPLY_CANDIDATES: candidates },
    input: stdin,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const arr = JSON.parse(readFileSync(candidates, 'utf8'));
  check('interactive mode created exactly one candidate', arr.length === 1, `got ${arr.length}`);
  const cand = arr[0];
  check('interactive: subject parsed', cand.subject === 'Interview invite from Acme', cand.subject);
  check('interactive: from parsed', cand.from === 'recruiter@acme.com', cand.from);
  check('interactive: multiline body joined', cand.body_snippet === 'We would like to schedule a call.\nPlease pick a time.', JSON.stringify(cand.body_snippet));
  check('interactive: signal is null', cand.signal === null);
  check('interactive: CLI reports success', out.includes('Appended a new reply candidate'), out);
}


// ---------------------------------------------------------------------------
console.log('9. concurrent runs lose no entry and crash no writer (#4920)');
{
  // An agent pasting several reply emails as parallel tool calls is the
  // realistic trigger. The append used to be an unlocked read-modify-write
  // through a FIXED `<file>.tmp`: overlapping runs read the same array, so the
  // later rename discarded the earlier entry, and a run could rename its
  // sibling's temp file out from under it (ENOENT). 20 concurrent runs kept
  // 16-19 entries.
  const dir = tmp('paste-reply-concurrent-');
  const candidates = join(dir, 'reply-candidates.json');
  const N = 20;
  for (let i = 0; i < N; i++) {
    writeFileSync(join(dir, `email-${i}.txt`), `Subject: reply-${i}\n\nBody of reply ${i}.`);
  }
  // spawn(), not execFileSync() — a synchronous loop would serialize the runs
  // and pass even against the unlocked write, proving nothing.
  const results = await Promise.all(
    Array.from({ length: N }, (_, i) => new Promise((res) => {
      const p = spawn(NODE, [CLI, '--file', join(dir, `email-${i}.txt`)], {
        cwd: ROOT,
        env: { ...process.env, CAREER_OPS_REPLY_CANDIDATES: candidates },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let err = '';
      p.stderr.on('data', (chunk) => { err += chunk; });
      // A child that cannot START emits 'error', not 'exit'. Unhandled, that
      // throws out of the test process before any run is reported; routed
      // here it is one more failed run, with its cause.
      p.on('error', (e) => res({ i, code: -1, err: `spawn failed: ${e.message}` }));
      p.on('exit', (code) => res({ i, code, err }));
    })),
  );
  const losers = results.filter((r) => r.code !== 0);
  check('every concurrent run exited cleanly', losers.length === 0, `${losers.length} non-zero exits`);
  // Print the cause, not just the count: a lock timeout, a rename ENOENT and a
  // parse error of a torn file all read as the same `kept=19 of 20` otherwise.
  for (const l of losers) console.log(`      ↳ reply-${l.i} exited ${l.code}: ${l.err.trim().slice(0, 500)}`);

  const arr = JSON.parse(readFileSync(candidates, 'utf8'));
  check(`all ${N} concurrently pasted replies survive`, arr.length === N, `kept=${arr.length} of ${N}`);
  const actual = new Set(arr.map((c) => c.subject));
  const complete = actual.size === N && Array.from({ length: N }, (_, i) => `reply-${i}`).every((s) => actual.has(s));
  check('no reply is duplicated or missing', complete, `actual=${[...actual].sort().join(', ')}`);

  const leftovers = readdirSync(dir).filter((f) => f.endsWith('.tmp') || f.endsWith('.lock'));
  check('no temp file or lock directory is left behind', leftovers.length === 0, leftovers.join(', '));
}

// ---------------------------------------------------------------------------
console.log('10. flag handling — = form, typos and a missing value are not the interactive prompt');
{
  // indexOf('--file') cannot see `--file=path`, and an unknown flag like
  // `--flie` matched nothing at all: both fell through to collectInteractive(),
  // a hang on a terminal and "no subject or body text found" under a pipe.
  const run = (args, candidates) => spawnSync(NODE, [CLI, ...args], {
    cwd: ROOT,
    env: { ...process.env, CAREER_OPS_REPLY_CANDIDATES: candidates },
    input: '',
    encoding: 'utf8',
    timeout: 30000,
  });

  const dir = tmp('paste-reply-flags-');
  const emailFile = join(dir, 'email.txt');
  writeFileSync(emailFile, 'Subject: equals form\n\nBody via the equals form.');

  const eqCandidates = join(dir, 'eq.json');
  const eq = run([`--file=${emailFile}`], eqCandidates);
  check('--file=<path> appends like the space form', eq.status === 0 && JSON.parse(readFileSync(eqCandidates, 'utf8')).length === 1,
    `status=${eq.status} stderr=${eq.stderr.trim().slice(0, 300)}`);

  const typoCandidates = join(dir, 'typo.json');
  const typo = run(['--flie', emailFile], typoCandidates);
  check('a mistyped --flie exits non-zero naming the flag and prints USAGE', typo.status !== 0 && typo.stderr.includes('--flie') && typo.stderr.includes('Usage:'),
    `status=${typo.status} stderr=${typo.stderr.trim().slice(0, 300)}`);
  check('a mistyped flag writes no candidates file', !existsSync(typoCandidates));

  const bare = run(['--file'], join(dir, 'bare.json'));
  check('a bare --file exits non-zero with the missing-value message', bare.status !== 0 && bare.stderr.includes('--file requires a value'),
    `status=${bare.status} stderr=${bare.stderr.trim().slice(0, 300)}`);

  const emptyEq = run(['--file='], join(dir, 'empty.json'));
  check('an empty --file= exits non-zero with the missing-value message', emptyEq.status !== 0 && emptyEq.stderr.includes('--file requires a value'),
    `status=${emptyEq.status} stderr=${emptyEq.stderr.trim().slice(0, 300)}`);

  // The empty separated operand is as missing as the empty equals form, and is
  // reported ahead of --help instead of printing the help at exit 0.
  const emptySep = run(['--file', ''], join(dir, 'empty-sep.json'));
  check('an empty --file "" exits non-zero with the missing-value message', emptySep.status !== 0 && emptySep.stderr.includes('--file requires a value'),
    `status=${emptySep.status} stderr=${emptySep.stderr.trim().slice(0, 300)}`);
  const emptySepHelp = run(['--file', '', '--help'], join(dir, 'empty-sep-help.json'));
  check('an empty --file "" before --help is not a successful help', emptySepHelp.status !== 0 && emptySepHelp.stderr.includes('--file requires a value') && emptySepHelp.stdout === '',
    `status=${emptySepHelp.status} stdout=${emptySepHelp.stdout.slice(0, 80)} stderr=${emptySepHelp.stderr.trim().slice(0, 300)}`);
  const help = run(['--help'], join(dir, 'help.json'));
  check('a plain --help still prints usage and exits 0', help.status === 0 && help.stdout.includes('paste-reply.mjs'),
    `status=${help.status}`);
}
