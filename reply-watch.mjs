#!/usr/bin/env node

/**
 * reply-watch.mjs — Classify employer replies and generate a review digest (RFC #1585).
 *
 * Reads candidate replies from a JSON file, matches them against the application tracker,
 * classifies the reply types (e.g. Interview, Rejected, Noise), and prints a concise
 * review digest. Prompts the user to approve recommended tracker status updates.
 *
 * Usage:
 *   node reply-watch.mjs [path/to/candidates.json]
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { matchCandidates, classifyReply } from './reply-matcher.mjs';
import { resolveColumns, parseTrackerRow, trackerRowIdentity } from './tracker-parse.mjs';
import { resolveTrackerPath, loadCanonicalStates } from './tracker-utils.mjs';
import { readReplyProposals, hasProposalReceipt } from './lib/reply-proposals.mjs';
import { getCareerOpsRoot, canonicalizeTrackerPath } from './path-resolver.mjs';
import { validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { parseFollowups } from './followup-cadence.mjs';
import { compareLifecycle, normalizeStatus } from './tracker-sync-check.mjs';
import { performance } from 'node:perf_hooks';

// Every file here is user layer, so it resolves against the data root
// (CAREER_OPS_ROOT / CAREER_OPS_DATA_DIR / .career-ops-data marker), never the
// script's own directory — which is only the default when none is configured.
const DATA_ROOT = getCareerOpsRoot();
export const DEFAULT_CANDIDATES_PATH = process.env.CAREER_OPS_REPLY_CANDIDATES
  || path.join(DATA_ROOT, 'data', 'reply-candidates.json');
export const APPS_FILE = resolveTrackerPath(DATA_ROOT);
export const FOLLOWUPS_FILE = path.join(DATA_ROOT, 'data', 'follow-ups.md');
// One line per reply already reviewed: `{message key}\t{date}`. A rerun over the
// same mailbox skips these, so an old email is not proposed again. It sits next
// to the tracker, like status-log.tsv, because a review is against that tracker.
export const SEEN_FILE = path.join(path.dirname(APPS_FILE), 'reply-watch-seen.tsv');
const CODE_ROOT = path.dirname(fileURLToPath(import.meta.url));
// CAREER_OPS_DEBUG=1 turns on the timing output (it always reports the sync
// time and forwards tracker.mjs's parse/ledger/write timing), and a sync slower
// than 5s is reported on stderr even without it.
const DEBUG = process.env.CAREER_OPS_DEBUG === '1';

// Helper to ask a question in the CLI
function askQuestion(query) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });
  return new Promise((resolve) => {
    rl.once('close', () => resolve(''));
    rl.question(query, (ans) => {
      resolve(ans);
      rl.close();
    });
  });
}

// Generate custom signal description based on keywords
function getSignalDesc(text, signal) {
  const parts = [];
  if (text.includes('简历通过')) {
    parts.push('resume passed');
  }
  if (text.includes('微信小程序') || text.includes('WeChat mini-program') || text.includes('AI微信小程序')) {
    parts.push('AI WeChat mini-program interview');
  }
  if (parts.length > 0) {
    return parts.join(' + ');
  }
  return signal || 'none';
}

const MAX_CANDIDATES_BYTES = 16 * 1024 * 1024;

function readBoundedJsonFile(filePath, maxBytes = MAX_CANDIDATES_BYTES) {
  // A linked candidates file is followed on read: `main` keeps the user layer
  // linkable outside the repo and reads through links on purpose. The write
  // side (ensureCandidatesFile) is the one that refuses a link.
  const st = fs.statSync(filePath, { throwIfNoEntry: false });
  if (!st) return { exists: false, data: [] };
  if (!st.isFile()) throw new Error(`candidates path is not a regular file: ${filePath}`);
  if (st.size > maxBytes) throw new Error(`candidates file exceeds ${maxBytes} byte limit`);

  let fd;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY);
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, data: [] };
    throw err;
  }
  try {
    const fst = fs.fstatSync(fd);
    if (!fst.isFile()) throw new Error(`candidates path is not a regular file: ${filePath}`);
    if (fst.size > maxBytes) throw new Error(`candidates file exceeds ${maxBytes} byte limit`);
    const chunk = Buffer.allocUnsafe(64 * 1024);
    const chunks = [];
    let total = 0;
    while (total <= maxBytes) {
      const toRead = Math.min(chunk.length, (maxBytes + 1) - total);
      const n = fs.readSync(fd, chunk, 0, toRead, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) throw new Error(`candidates file exceeds ${maxBytes} byte limit`);
      chunks.push(Buffer.from(chunk.subarray(0, n)));
    }
    return { exists: true, data: JSON.parse(Buffer.concat(chunks, total).toString('utf-8')) };
  } finally {
    fs.closeSync(fd);
  }
}

// True when realPath stays inside the workspace (the data root).
function insideDataRoot(realPath) {
  let root;
  try {
    root = fs.realpathSync(DATA_ROOT);
  } catch {
    root = path.resolve(DATA_ROOT);
  }
  const rel = path.relative(root, realPath);
  // Only a real parent segment escapes the workspace. A sibling directory whose
  // name merely starts with two dots (`..archive/linked.json`) is inside it, and
  // refusing that name would reject a file the user can see in their own data root.
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

// Create a default set of mock candidates if the file doesn't exist
function ensureCandidatesFile(filePath) {
  const st = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (st) {
    if (st.isSymbolicLink()) {
      // A link that resolves to a regular file IS the candidates file: `main`
      // keeps the user layer linkable and reply-watch reads through links, so
      // there is nothing to create and the `wx` write below is never reached.
      // Only the two shapes that would put the demo file somewhere the user did
      // not name are refused: a broken link, and one that leaves the workspace.
      let real;
      try {
        real = fs.realpathSync(filePath);
      } catch {
        throw new Error(`refusing symlink candidates file: ${filePath} (the link target does not exist)`);
      }
      if (!insideDataRoot(real)) {
        throw new Error(`refusing symlink candidates file: ${filePath} (the link resolves outside the workspace)`);
      }
      const target = fs.statSync(filePath, { throwIfNoEntry: false });
      if (!target || !target.isFile()) throw new Error(`candidates path is not a regular file: ${filePath}`);
      return;
    }
    if (!st.isFile()) throw new Error(`candidates path is not a regular file: ${filePath}`);
    return;
  }

  const mockCandidates = [
    {
      message_id: 'msg1',
      from: 'recruiter@wingyun.com',
      subject: '恭喜简历通过，杭州赢云贸易有限公司邀您面试',
      body_snippet: '您的首轮面试是AI微信小程序面试。面试形式：AI微信小程序面试，面试时长：约15~30分钟',
      signal: 'interview_invite'
    },
    {
      message_id: 'msg2',
      from: 'hr@examplelabs.com',
      subject: 'Update on your application for Full-stack Engineer',
      body_snippet: '很遗憾地通知您，您的简历与我们当前岗位的需求暂不匹配，不合适我司的要求，未能进入下一轮。',
      signal: 'rejection'
    },
    {
      message_id: 'msg3',
      from: 'alerts@zhaopin.com',
      subject: 'Zhaopin job alert',
      body_snippet: '我们为您推荐了以下职位：邀请投递测试工程师岗位，现在沟通，抢面试先机！近期热招职位，立即投递！',
      signal: null
    },
    {
      message_id: 'msg4',
      from: 'hr@somecompany.com',
      subject: '补充信息',
      body_snippet: '邀请您在面试/入职之前更新或补充最新的应聘信息。',
      signal: null
    }
  ];

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  try {
    fs.writeFileSync(filePath, JSON.stringify(mockCandidates, null, 2), { encoding: 'utf-8', flag: 'wx' });
    console.log(`Created default mock candidates file at ${filePath}`);
  } catch (err) {
    if (err?.code === 'EEXIST') {
      const after = fs.lstatSync(filePath, { throwIfNoEntry: false });
      if (after?.isSymbolicLink()) throw new Error(`refusing symlink candidates file: ${filePath}`);
      if (after && !after.isFile()) throw new Error(`candidates path is not a regular file: ${filePath}`);
      return;
    }
    throw err;
  }
}

// Load applications tracker rows
function loadTrackerApps() {
  if (!fs.existsSync(APPS_FILE)) {
    return [];
  }
  const content = fs.readFileSync(APPS_FILE, 'utf-8');
  const lines = content.split('\n');
  const colmap = resolveColumns(lines);
  const apps = [];
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap);
    if (row) {
      apps.push(row);
    }
  }
  return apps;
}

// Load followups history
function loadFollowups() {
  // A linked follow-ups.md is followed on read, like the other user-layer files.
  const st = fs.statSync(FOLLOWUPS_FILE, { throwIfNoEntry: false });
  if (!st) {
    return [];
  }
  if (!st.isFile()) {
    throw new Error(`refusing non-regular follow-ups file: ${FOLLOWUPS_FILE}`);
  }
  return parseFollowups(fs.readFileSync(FOLLOWUPS_FILE, 'utf-8'));
}

// A digest of the tracker and the fields that identify the email, so the seen
// file holds no sender or subject text, a hand-written candidate without a
// message_id still gets a stable key, and a reply reviewed against one tracker
// is still new to another tracker in the same folder. The received date is part
// of it because matching depends on it: a company-wide rejection without one
// proposes nothing, and adding the date has to make the reply new again.
function messageKey(cand) {
  const identity = [canonicalizeTrackerPath(APPS_FILE), cand.message_id ?? null,
    cand.from ?? '', cand.subject ?? '', cand.body_snippet ?? '',
    cand.received_at ?? cand.receivedAt ?? cand.email_date ?? cand.date ?? null];
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function loadSeenKeys() {
  if (!fs.existsSync(SEEN_FILE)) return new Set();
  return new Set(fs.readFileSync(SEEN_FILE, 'utf-8').split('\n').map(line => line.split('\t')[0]).filter(Boolean));
}

function recordSeenKeys(keys) {
  if (keys.size === 0) return;
  const today = new Date().toISOString().slice(0, 10);
  fs.mkdirSync(path.dirname(SEEN_FILE), { recursive: true });
  fs.appendFileSync(SEEN_FILE, [...keys].map(key => `${key}\t${today}\n`).join(''), 'utf-8');
}

// Only a match the matcher is sure of may propose a status. The company-wide
// rejection is the one medium result that qualifies: the matcher returns it
// only for a role-less rejection from a single company with a reliable
// received date, and lists every eligible row (#4825).
function isConfidentMatch(match) {
  return match.confidence === 'high' || (match.signals ?? []).includes('company-wide-rejection');
}

// A reply moves an application forward or not at all. An unknown status, or two
// different terminal outcomes (Rejected and Hired), is not comparable, so it is
// not proposed either.
export function isForwardMove(fromStatus, toStatus) {
  const { comparable, cmp } = compareLifecycle(normalizeStatus(fromStatus), normalizeStatus(toStatus));
  return comparable && cmp === -1;
}

// Sender and subject are untrusted email text: JSON quoting escapes any
// terminal control sequence in them.
function printReplies(replies, indent) {
  for (const reply of replies) {
    console.log(`${indent}From: ${JSON.stringify(reply.from)}  Subject: ${JSON.stringify(reply.subject)}`);
  }
}

// Apply an approved batch in one locked read/modify/write transaction. Reading
// after lock acquisition matters because the review prompt can remain open
// while another process merges or updates tracker rows.
//
// A backward transition is never an update, but it still counts as evidence
// that disagrees with a forward one for the same row, which makes a conflict.
function groupStatusRecommendations(recommendations) {
  const byApplication = new Map();
  for (const recommendation of recommendations) {
    if (!byApplication.has(recommendation.num)) byApplication.set(recommendation.num, new Map());
    const transitions = byApplication.get(recommendation.num);
    const key = `${recommendation.oldStatus}\0${recommendation.newStatus}`;
    const existing = transitions.get(key);
    if (existing) {
      existing.count++;
      existing.proposals.push(...(recommendation.proposals ?? []));
      existing.replies.push(...(recommendation.replies ?? []));
    } else {
      transitions.set(key, {
        ...recommendation,
        proposals: [...(recommendation.proposals ?? [])],
        replies: [...(recommendation.replies ?? [])],
        count: 1,
      });
    }
  }

  const updates = [];
  const conflicts = [];
  for (const [num, transitions] of byApplication) {
    const choices = [...transitions.values()];
    if (!choices.some(choice => isForwardMove(choice.oldStatus, choice.newStatus))) continue;
    if (choices.length === 1) updates.push(choices[0]);
    else conflicts.push({ num, choices });
  }
  return { updates, conflicts };
}

// Every accepted update is written by set-status.mjs, the canonical writer, so
// it runs the same status hooks as any other status change: the status-log
// row, the JD archive on a move into Interview, follow-up seeding on Applied
// (#5536). A cell edit here skipped all but the first, and the next hook added
// to set-status would have been skipped too.
//
// Returns the parsed JSON result, or the writer's structured error (`code`,
// plus `exitCode`, and `currentStatus` for a status-changed refusal).
function runSetStatus(args) {
  try {
    const output = execFileSync(process.execPath, [path.join(CODE_ROOT, 'set-status.mjs'), ...args, '--json'], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: DATA_ROOT, CAREER_OPS_TRACKER: APPS_FILE },
      // stdout is the JSON result. stderr is passed through: it carries what
      // the hooks have to tell the user directly, such as another session
      // already working this row, or a failed JD archive.
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    return { result: JSON.parse(output) };
  } catch (err) {
    let failure = {};
    try { failure = JSON.parse(err.stdout); } catch { /* no structured result */ }
    return { error: { ...failure, exitCode: err.status ?? null } };
  }
}

// What the hooks did, from set-status's JSON. Under --json it prints only
// failures (to the stderr passed through above), so successes are reported
// here; the ledger warning is restated per row in reply-watch's own words.
function reportHooks(result, ledgerWarning) {
  if (result.statusLogged === false) console.warn(ledgerWarning);
  if (result.followupSeeded?.seeded) {
    console.log(`   Follow-up seeded for #${result.num}: next ${result.followupSeeded.nextDate}`);
  }
  const archive = result.jdArchiveTriggered;
  if (archive?.attempted && !archive.error) {
    console.log(`   Archived the JD for #${result.num} before the posting can close`);
  }
}

// A busy or unusable lock is not about one row: stop applying, as the
// in-process writer did when it could not open the tracker.
function isLockFailure(error) {
  return error.code === 'lock-timeout' || error.code === 'lock-error';
}

// Re-read after the prompt, then compare the entire tracker under the canonical
// writer's lock. This protects both the reviewed row and receipt absence across
// ALL rows, including two concurrent reviews of one message targeting different
// applications. Status + receipt share the writer's single atomic replacement.
function applyProposalUpdate(update) {
  const content = fs.readFileSync(APPS_FILE, 'utf8');
  const lines = content.split('\n');
  const columns = resolveColumns(lines);
  const apps = lines.map(line => parseTrackerRow(line, columns)).filter(Boolean);
  const matches = apps.filter(app => app.num === update.num);
  if (matches.length !== 1 || JSON.stringify(matches[0]) !== JSON.stringify(update.snapshot)) {
    console.warn(`Skipped #${update.num}: tracker row changed during review; review again`);
    return 'skipped';
  }
  if (update.proposals.some(p => hasProposalReceipt(apps, p.receipt))) {
    console.warn(`Skipped #${update.num}: proposal was already accepted during review`);
    return 'skipped';
  }
  const digest = createHash('sha256').update(content).digest('hex');
  const { result, error } = runSetStatus(['--row', String(update.num), update.newStatus, '--source', 'reply-watch',
    '--expect-tracker', digest, '--note', update.proposals.map(p => p.receipt).join('; ')]);
  if (result) {
    console.log(`Updated #${result.num} to ${result.newStatus}`);
    reportHooks(result, `Warning: status-log append failed for #${result.num}; status and receipt were saved`);
    return 'applied';
  }
  console.warn(`Skipped #${update.num}: ${error.code ?? 'canonical writer failed; review again before retrying'}`);
  return isLockFailure(error) ? 'lock-failed' : 'skipped';
}

// The candidates path hands the writer the snapshot that was on screen, and the
// writer checks it under its lock: the row must still be the application shown
// (--expect-row, every cell but Status) and still hold the status shown
// (--expect-status). Consent belongs to the displayed application, not a
// reusable row number, so a replaced or duplicated row is refused (#5034). A
// write to some other row meanwhile is not a reason to refuse, which is why
// this does not use --expect-tracker the way the proposal path must.
//
// Returns 'applied' (including a row already at the new status), 'skipped', or
// 'lock-failed' when the tracker lock could not be taken.
function applyReviewedUpdate(update) {
  const count = update.count > 1 ? ` (${update.count} replies)` : '';
  const { result, error } = runSetStatus(['--row', String(update.num), update.newStatus, '--source', 'reply-watch',
    '--expect-row', trackerRowIdentity(update.snapshot), '--expect-status', update.oldStatus]);
  if (result) {
    if (!result.changed) {
      console.log(`No change for #${update.num}: already ${update.newStatus}${count}`);
    } else {
      console.log(`Updated #${update.num} to ${update.newStatus}${count}`);
      reportHooks(result, `Warning: failed to append to status-log.tsv for #${update.num}; the status was saved`);
    }
    return 'applied';
  }
  if (error.code === 'status-changed') {
    console.warn(`Skipped #${update.num}: status changed from ${update.oldStatus} to ${error.currentStatus} during review`);
  } else if (error.code === 'row-changed' || error.code === 'ambiguous') {
    console.warn(`Skipped #${update.num}: tracker row changed or became ambiguous during review; review again`);
  } else if (error.code === 'not-found') {
    console.warn(`Skipped #${update.num}: row no longer exists in the tracker`);
  } else {
    console.warn(`Skipped #${update.num}: ${error.error ?? error.code ?? 'canonical writer failed'}; review again before retrying`);
  }
  return isLockFailure(error) ? 'lock-failed' : 'skipped';
}

const KNOWN_FLAGS = ['--help', '-h'];
const USAGE = 'Usage: node reply-watch.mjs [path/to/candidates.json]';

async function main() {
  const args = process.argv.slice(2);

  const positional = args.filter(a => !a.startsWith('-'));
  validateFlags(args, KNOWN_FLAGS, USAGE);
  if (positional.length > 1) {
    console.error(`Error: unexpected extra argument(s): ${positional.slice(1).join(' ')}\n${USAGE}`);
    process.exit(1);
  }
  if (positional[0] !== undefined && (!positional[0].trim() || positional[0].includes('\0'))) {
    console.error(`Error: invalid candidates file path.\n${USAGE}`);
    process.exit(1);
  }

  const candidatesPath = positional[0] || DEFAULT_CANDIDATES_PATH;
  // An integration-only review must not manufacture candidate emails. Preserve
  // the legacy demo behavior only when no proposal directory is present.
  const hasProposalDirectory = Boolean(fs.lstatSync(path.join(DATA_ROOT, 'data', 'reply-proposals'), { throwIfNoEntry: false }));
  if (!hasProposalDirectory) {
    try {
      ensureCandidatesFile(candidatesPath);
    } catch (e) {
      console.error(`Error: ${e.message}`);
      process.exit(1);
    }
  }

  let candidates;
  try {
    const read = readBoundedJsonFile(candidatesPath, MAX_CANDIDATES_BYTES);
    if (positional[0] && !read.exists) {
      console.error(`Error: candidates file not found at ${candidatesPath}`);
      process.exit(1);
    }
    if (!Array.isArray(read.data)) {
      console.error('Error: candidates file must contain a JSON array');
      process.exit(1);
    }
    candidates = read.data;
  } catch (e) {
    console.error(`Error reading/parsing candidates JSON: ${e.message}`);
    process.exit(1);
  }

  const apps = loadTrackerApps();
  const followups = loadFollowups();

  const seenKeys = loadSeenKeys();
  const fresh = candidates.filter(cand => !seenKeys.has(messageKey(cand)));

  console.log(`\nToday: ${fresh.length} application updates need review\n`);
  if (fresh.length < candidates.length) {
    console.log(`Skipped ${candidates.length - fresh.length} replies already reviewed in an earlier run\n`);
  }

  const recommendations = [];

  // One candidate per call, so each match stays tied to its own email even
  // when several candidates share or lack a message_id.
  fresh.forEach((cand, index) => {
    const [match] = matchCandidates([cand], apps, followups);
    const classification = classifyReply(cand);
    const reply = { key: messageKey(cand), from: cand.from ?? '', subject: cand.subject ?? '' };

    let headerStr = '';
    const matchedApplicationNums = Array.isArray(match.application_nums)
      ? match.application_nums
      : (match.application_num !== null ? [match.application_num] : []);

    if (matchedApplicationNums.length > 1) {
      headerStr = `${match.company_hint} — company-wide rejection (${matchedApplicationNums.length} applications)`;
    } else if (matchedApplicationNums.length === 1) {
      const applicationNum = matchedApplicationNums[0];
      const app = apps.find(a => a.num === applicationNum);
      headerStr = app ? `${app.company} — ${app.role}` : (cand.subject || match.company_hint || cand.from || 'Unknown');
    } else {
      headerStr = cand.subject || match.company_hint || cand.from || 'Unknown';
    }

    console.log(`${index + 1}. ${headerStr}`);
    printReplies([reply], '   ');
    console.log(`   Type: ${classification.type}`);

    // Print Signal for Interview classification when meaningful
    const signalDesc = getSignalDesc(cand.subject + ' ' + cand.body_snippet, cand.signal);
    if (classification.type === 'Interview' && signalDesc && signalDesc !== 'none') {
      console.log(`   Signal: ${signalDesc}`);
    }

    if (classification.evidence && classification.evidence.length > 0) {
      console.log(`   Evidence: ${classification.evidence.join('; ')}`);
    }

    console.log(`   Suggested tracker update: ${classification.suggestedTrackerUpdate}`);

    const newStatus = classification.suggestedTrackerUpdate;
    if (matchedApplicationNums.length > 0 && newStatus !== 'none' && newStatus !== 'Needs Review') {
      if (!isConfidentMatch(match)) {
        console.log(`   Not proposed: ${match.confidence}-confidence match`);
      } else {
        for (const applicationNum of matchedApplicationNums) {
          const app = apps.find(a => a.num === applicationNum);
          if (!app || app.status === newStatus) continue;
          if (!isForwardMove(app.status, newStatus)) {
            console.log(`   Not proposed: #${app.num} is ${app.status}, and ${newStatus} would move it back`);
          }
          recommendations.push({
            num: app.num,
            company: app.company,
            role: app.role,
            oldStatus: app.status,
            newStatus,
            snapshot: app,
            replies: [reply],
          });
        }
      }
    }
    console.log('');
  });

  const proposals = readReplyProposals(DATA_ROOT, APPS_FILE, apps,
    loadCanonicalStates(path.join(CODE_ROOT, 'templates', 'states.yml')));
  for (const warning of proposals.warnings) console.warn(warning);
  for (const recommendation of proposals.recommendations) {
    if (!isForwardMove(recommendation.oldStatus, recommendation.newStatus)) {
      console.warn(`Skipped proposal for #${recommendation.num}: ${recommendation.oldStatus} → ${recommendation.newStatus} moves it back`);
      recommendations.push(recommendation);
      continue;
    }
    const proposal = recommendation.proposals[0];
    console.log(`Proposal for #${recommendation.num}: ${JSON.stringify(recommendation.company)} — ${JSON.stringify(recommendation.role)}`);
    console.log(`   Source (unverified): ${proposal.source.kind}/${proposal.source.account_id}/${proposal.source.message_id}`);
    console.log(`   Evidence (quoted, untrusted): ${JSON.stringify(proposal.evidence)}`);
    console.log(`   Suggested tracker update: ${recommendation.oldStatus} → ${recommendation.newStatus}\n`);
    recommendations.push(recommendation);
  }

  const groupedRecommendations = groupStatusRecommendations(recommendations);
  if (groupedRecommendations.conflicts.length > 0) {
    console.warn('Conflicting status recommendations require manual review:');
    for (const conflict of groupedRecommendations.conflicts) {
      const summary = conflict.choices
        .map(choice => `${choice.newStatus} (${choice.count} ${choice.count === 1 ? 'reply' : 'replies'})`)
        .join(' vs ');
      console.warn(`  #${conflict.num}: ${summary} — no automatic update`);
    }
    console.log('');
  }

  // A reply is consumed once nothing about it waits on the user: it fed no
  // update, or every update it fed was applied or left out of an explicit row
  // selection. Declining the batch (N, EOF, an invalid answer) or a failed write
  // leaves it for the next run, as it does for proposals, and so does a conflict,
  // which waits on a manual fix.
  const updates = groupedRecommendations.updates;
  const pendingKeys = new Set(updates.flatMap(u => u.replies.map(r => r.key)));
  const conflictKeys = new Set(groupedRecommendations.conflicts
    .flatMap(conflict => conflict.choices.flatMap(choice => choice.replies.map(r => r.key))));
  const consumed = new Set(fresh.map(messageKey).filter(key => !pendingKeys.has(key) && !conflictKeys.has(key)));
  try {
    if (updates.length === 0) return;

    console.log('Suggested status updates to apply:');
    updates.forEach(r => {
      const count = r.count > 1 ? ` (${r.count} replies)` : '';
      console.log(`  #${r.num} ${r.company} (${r.role}): ${r.oldStatus} → ${r.newStatus}${count}`);
      printReplies(r.replies, '      ');
    });
    console.log('');

    const answer = (await askQuestion(`Apply recommended status updates to ${APPS_FILE}? (y/N, or comma-separated row IDs): `)).trim().toLowerCase();
    const rowIds = /^\d+(?:\s*,\s*\d+)*$/.test(answer) ? answer.split(',').map(Number) : [];
    const acceptAll = answer === 'y' || answer === 'yes';
    const selected = acceptAll ? updates : rowIds.length > 0 && rowIds.every(num => updates.some(u => u.num === num))
      ? updates.filter(u => rowIds.includes(u.num)) : [];
    if (selected.length === 0) {
      console.log('Updates skipped.');
      return;
    }

    // One row at a time, so each is checked against the tracker as it is
    // when its own write takes the lock.
    const unresolvedKeys = new Set();
    let lockAvailable = true;
    for (const update of selected) {
      const outcome = lockAvailable
        ? (update.proposals.length === 0 ? applyReviewedUpdate(update) : applyProposalUpdate(update))
        : 'lock-failed';
      if (outcome === 'lock-failed') lockAvailable = false;
      if (outcome !== 'applied') for (const reply of update.replies) unresolvedKeys.add(reply.key);
    }
    for (const key of pendingKeys) if (!unresolvedKeys.has(key) && !conflictKeys.has(key)) consumed.add(key);
    if (!lockAvailable) {
      console.error('\nCould not take the tracker lock; the remaining updates were not applied. Run reply-watch again.');
      process.exitCode = 1;
      return;
    }
    console.log('\n✅ Tracker review complete');

    // Sync tracker DB if tracker.mjs exists. Time the call so a stall shows
    // where the time goes; written to stderr so it cannot alter stdout output.
    const syncStartedAt = performance.now();
    try {
      const stdio = DEBUG ? ['ignore', 'ignore', 'inherit'] : 'ignore';
      execFileSync(process.execPath, [path.join(CODE_ROOT, 'tracker.mjs'), 'sync'], {
        stdio,
        env: { ...process.env, CAREER_OPS_ROOT: DATA_ROOT, CAREER_OPS_TRACKER: APPS_FILE },
      });
      console.log('Synced database index (applications.db).');
    } catch (e) {
      // ignore
    } finally {
      const syncDurationMs = Math.round(performance.now() - syncStartedAt);
      // Surface a slow sync even when debug is off, but keep stdout untouched
      // and the normal fast path silent. Debug builds forward tracker.mjs's
      // own stderr timing line through as well. Runs in finally so it also
      // fires when execFileSync throws.
      if (DEBUG || syncDurationMs > 5000) {
        console.error(`tracker.mjs sync took ${syncDurationMs}ms`);
      }
    }
  } finally {
    recordSeenKeys(consumed);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch(err => {
    console.error('Fatal:', err);
    process.exit(1);
  });
}
