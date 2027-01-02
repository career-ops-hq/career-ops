#!/usr/bin/env node

/**
 * contact-extract.mjs — discover a recruiter/interviewer contact from a pasted
 * reply, and save it to data/contacts.tsv for a later re-engagement follow-up
 * (#4361).
 *
 * Problem this closes: once a role goes to Rejected, whatever recruiter or
 * interviewer identity passed through an interview invite or rejection email
 * is effectively gone. There is no path from "I had a good interview with
 * this person months ago" to "here is their email, drafted into a follow-up"
 * when a new, different opening appears at the same company later.
 *
 * This is the CORE (local-only, no Gmail dependency) layer of #4361's
 * two-layer design. It reuses the exact input shape paste-reply.mjs already
 * established (#1802) — paste an email's Subject/From/body, or read it from a
 * file — so anyone who doesn't want to grant any tool mailbox access can
 * still use it. The opt-in Gmail-plugin layer (#1583) is future work and can
 * feed this same pipeline once it exists, because both produce the identical
 * {subject, from, body} shape this script already consumes.
 *
 * What it does, in order:
 *   1. Parse the pasted email into {subject, from, body} (via
 *      paste-reply.mjs's parseFileInput/collectInteractive — no duplicated
 *      parsing logic).
 *   2. Parse the From header into {name, email} (parseFromHeader).
 *   3. Match the email to a tracker row using reply-matcher.mjs's own
 *      matchCandidates() — the same matcher reply-watch.mjs already trusts —
 *      so this never re-implements company/role matching.
 *   4. Classify the reply (classifyReply) and infer a contact `type`
 *      (recruiter / hiring-manager / interviewer) from the email text.
 *   5. Confirm with the user (or --yes for non-interactive use) before
 *      creating or updating one row in data/contacts.tsv.
 *
 * This script NEVER writes to data/applications.md, NEVER sends anything, and
 * NEVER classifies or updates tracker status — same boundary as
 * paste-reply.mjs and reply-watch.mjs. A tracker row is required to attach the
 * contact to (via auto-match or an explicit --company/--tracker override);
 * without one, nothing is written and the script exits 0 with an explanation.
 *
 * Usage:
 *   node contact-extract.mjs --file email.txt
 *   node contact-extract.mjs --file email.txt --yes
 *   node contact-extract.mjs --file email.txt --company "Acme Inc" --tracker 42
 *   node contact-extract.mjs --file email.txt --type interviewer
 *   node contact-extract.mjs                      # interactive, same prompts as paste-reply.mjs
 *   node contact-extract.mjs --help
 *
 * --file format is identical to paste-reply.mjs's:
 *   Subject: <subject line>
 *   From: <sender name and/or email>
 *
 *   <body text, any number of lines>
 *
 * The contacts path is always data/contacts.tsv under the resolved career-ops
 * data root, matching contacts.mjs.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { resolveTrackerPath, replaceUserFile, normalizeCompany, companiesMatchIgnoringCorporateForm } from './tracker-utils.mjs';
import { withPipelineLock } from './pipeline-lock.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { localToday } from './lib/local-today.mjs';
import { validateFlags, hasFlag, flagValue } from './lib/cli-flags.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { parseFileInput, collectInteractive } from './paste-reply.mjs';
import { matchCandidates, classifyReply, parseFromHeader } from './reply-matcher.mjs';
import { resolveColumns, parseTrackerRow } from './tracker-parse.mjs';
import { parseFollowups } from './followup-cadence.mjs';
import { escapeFormulaCell, unescapeFormulaCell } from './lib/tsv-formula-escape.mjs';

const DATA_ROOT = getCareerOpsRoot();
const CONTACTS_PATH = path.join(DATA_ROOT, 'data', 'contacts.tsv');
const APPS_FILE = resolveTrackerPath(DATA_ROOT);
const FOLLOWUPS_FILE = path.join(DATA_ROOT, 'data', 'follow-ups.md');

// Kept in sync by hand with contacts.mjs's own VALID_TYPES — both are small,
// stable enums describing the same TSV column, and contacts.mjs does not
// export its copy. internal-referral (#4691) added to both at the same time.
export const VALID_TYPES = new Set(['recruiter', 'hiring-manager', 'peer', 'interviewer', 'internal-referral', 'other']);

const KNOWN_FLAGS = ['--file', '--yes', '--company', '--tracker', '--type', '--help', '-h'];
const USAGE = `Usage:
  node contact-extract.mjs --file <path>                     read subject/from/body from a file
  node contact-extract.mjs                                   interactive: prompts for subject, from, body
  node contact-extract.mjs --file <path> --yes                skip the confirm-before-write prompt
  node contact-extract.mjs --file <path> --company "Acme Inc" --tracker 42
                                                               attach to a specific tracker row when
                                                               auto-matching finds none or is ambiguous
  node contact-extract.mjs --file <path> --type interviewer   override the inferred contact type
  node contact-extract.mjs --help`;

export { parseFromHeader };

// "The hiring manager's decision" and "the hiring manager assistant" name someone else.
const NOT_THE_MANAGER = String.raw`(?!['’]s|[ -](?:[Aa]ssistant|[Cc]oordinator|[Rr]ecruiter|[Ll]iaison|[Ii]nterviews?|[Cc]alls?|[Mm]eetings?|[Ss]creens?|[Ff]eedback)\b)`;
// The sender calls themselves the hiring manager: "I'm the hiring manager". A recruiter
// only mentions one: "I shared your profile with the hiring manager".
const SENDER_IS_HIRING_MANAGER = new RegExp(String.raw`\b(?:i am|i['’]m) (?:(?:the|your|a) (?:(?!(?:with|to|by|from|for|of|and|the|your|our|my|who|an?|former|ex|previous|assistant|recruit\w*|sourcer|talent|supporting|assisting|helping|advising|representing|organi[sz]ing|scheduling|coordinating|arranging|managing|regarding|about|between)\b)[\w&/-]+ ){0,3})?hiring manager\b${NOT_THE_MANAGER}`);
// Without an article only capitals tell a title: "I am Engineering Hiring Manager", not
// "I'm NOT Your Hiring Manager".
const TITLED_HIRING_MANAGER = new RegExp(String.raw`\bI(?: am|['’]m) (?:(?!(?:N(?:OT|ot|O|o|EVER|ever)|Former|Ex|Previous|Assistant|Recruit\w*|Sourcer|Talent)\b)\p{Lu}[\w&/-]* ){1,3}Hiring Manager\b${NOT_THE_MANAGER}`, 'u');
// The same without "I am": "This is Bob, the hiring manager for this role". Read before
// lowercasing: the name is what tells it from "this is the hiring manager's decision".
const INTRODUCED_AS_HIRING_MANAGER = new RegExp(String.raw`\b(?:[Tt]his is|[Mm]y name is) \p{Lu}[\p{L}\p{M}.'’-]*(?: (?:\p{Lu}[\p{L}\p{M}.'’-]*|van|von|der|den|de|del|della|di|da|dos|la|le|ter|bin|al|el)){0,4}(?: (?:from|at) \p{Lu}[\p{L}\p{N}&.'’-]*(?: \p{Lu}[\p{L}\p{N}&.'’-]*){0,3})?(?:, | [–—-] )(?:(?:the|your|a) )?[Hh]iring [Mm]anager\b${NOT_THE_MANAGER}`, 'u');
// "As your hiring manager", "a message from your hiring manager". A recruiter can write
// the second too, so a recruiter's signature comes first.
const SPEAKS_AS_HIRING_MANAGER = /\b(?:as (?:(?:the|your|a) )?|from your )hiring manager\b/;
// The same in a signature line: "Hiring Manager", "Jane Doe, Hiring Manager, Acme",
// "Engineering Hiring Manager", "Regards, the Hiring Manager for this role".
const HIRING_MANAGER_SIGNATURE = /^(?:[^\n]{0,60}[,|–—-] ?)?(?:the |(?:(?!(?:with|to|by|from|the|your|our|my)\b)[\w&/'’-]+ ){0,4})hiring manager(?: ?[,|–—-][^\n]{0,60}| (?:for|at) [^\n]{1,60})?[.!]?$/;
// "Please contact the recruiter" names someone else.
const RECRUITER_SIGNATURE = /^(?!.*\b(?:the|your|our|my|a) (?:[\w-]+ ){0,3}(?:recruit|talent|sourcer))[^\n.!?]{0,60}\b(?:recruiter|recruit(?:ing|ment) (?:coordinator|manager|partner|specialist|team|lead)|talent (?:acquisition|partner|team|sourcer)|sourcer)\b[^\n.!?]{0,60}$/;
// A sentence about someone is no signature: "the hiring manager for this role will ...".
// Read before lowercasing: "Will Smith | Hiring Manager" is a name.
const SENTENCE_VERB = /\b(?:am|is|are|was|were|has|have|had|will|would|can|could|may|might|should|wants?|likes?|meet|speak|talk)\b/;
// A signature closes the email, so only its last lines can hold one. An address and
// contact footer can follow the title.
const SIGNATURE_LINES = 20;

/**
 * Infer a contacts.tsv `type` value for the SENDER of the reply. Defaults to
 * 'recruiter', the common case for an interview-invite or rejection sender.
 * 'hiring-manager' needs the sender to call themselves that, in a sentence or
 * in the signature, since recruiters mention the hiring manager all the time.
 * It is checked first because it is a more specific signal than a mention of
 * "the interview panel". A recruiter's signature outranks that mention too.
 *
 * Exported for direct unit testing.
 */
export function inferContactType(text) {
  const t = (text || '').toLowerCase();
  const signature = String(text || '').split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !line.startsWith('>')).slice(-SIGNATURE_LINES)
    .filter((line) => !SENTENCE_VERB.test(line)).map((line) => line.toLowerCase());
  const unquoted = String(text || '').replace(/^[ \t]*>.*$/gm, '');
  const ownWords = unquoted.toLowerCase();
  if (SENDER_IS_HIRING_MANAGER.test(ownWords) || TITLED_HIRING_MANAGER.test(unquoted) || INTRODUCED_AS_HIRING_MANAGER.test(unquoted) || signature.some((line) => HIRING_MANAGER_SIGNATURE.test(line))) return 'hiring-manager';
  if (signature.some((line) => RECRUITER_SIGNATURE.test(line))) return 'recruiter';
  if (SPEAKS_AS_HIRING_MANAGER.test(ownWords)) return 'hiring-manager';
  if (/\b(interview panel|interview team|panelist|panellist|interviewer)\b/.test(t)) return 'interviewer';
  return 'recruiter';
}

/** One TSV cell must never contain a tab or newline — either would shift or
 * split the row. Exported for direct unit testing. */
export function sanitizeCell(value) {
  const cell = String(value ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  return escapeFormulaCell(cell);
}

function contactRowIndex(lines, contact, legacySender) {
  const part = (value, stored) => unescapeFormulaCell(stored ? value : sanitizeCell(value))
    .normalize('NFC').replace(/\s+/g, ' ').toLowerCase();
  const key = (name, company, stored = false) => `${part(name, stored)}\0${part(company, stored)}`;
  const canonicalKey = key(contact.name, contact.company);
  const legacyKey = legacySender && key(legacySender.name, contact.company);
  // The most recent canonical row wins. A legacy spelling must be unique
  // within the company and its address must agree with the incoming header.
  let canonicalAddressConflict = false;
  let legacyAddressConflict = false;
  let legacyNeedsAddress = false;
  let legacyCount = 0;
  let legacyIndex = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim() || lines[i].trimStart().startsWith('#')) continue;
    const [name, company, type, , , email, , tracker] = lines[i].split('\t');
    const rowKey = key(name, company, true);
    if (rowKey !== canonicalKey && rowKey !== legacyKey) continue;
    const savedEmail = unescapeFormulaCell(email).trim().toLowerCase();
    if (rowKey === canonicalKey) {
      if (canonicalAddressConflict) continue;
      if (legacyKey && !contact.email) {
        if ((contact.type && sanitizeCell(contact.type) !== type)
          || (contact.tracker && sanitizeCell(contact.tracker) !== tracker)) {
          throw new Error('A contact with the same name and company already exists. A valid sender email is required to change its application or type. Nothing was saved.');
        }
        return { index: i, unchanged: true };
      }
      if (!legacyKey || !savedEmail || savedEmail === contact.email) return { index: i };
      canonicalAddressConflict = true;
    } else {
      legacyCount++;
      // The old parser could save a previous spelling without an address.
      // An empty saved address is eligible only when that parser found none.
      if (savedEmail === contact.email || (!savedEmail && !legacySender.email)) legacyIndex = i;
      if (savedEmail && contact.email && savedEmail !== contact.email) legacyAddressConflict = true;
      if (savedEmail && !contact.email) legacyNeedsAddress = true;
    }
  }
  if (canonicalAddressConflict) {
    if (legacyIndex >= 0) throw new Error('The decoded and previous sender names match contacts with conflicting email addresses. Review data/contacts.tsv before reimporting. Nothing was saved.');
    throw new Error('A contact with the same name and company has a different email address. Resolve the contact in data/contacts.tsv before reimporting. Nothing was saved.');
  }
  if (legacyAddressConflict) throw new Error('A contact saved under the previous sender name has a different email address. Resolve the contact in data/contacts.tsv before reimporting. Nothing was saved.');
  if (legacyNeedsAddress) throw new Error('The previous sender name matches a saved contact. A valid sender email is required to reimport it. Nothing was saved.');
  return { index: legacyCount === 1 ? legacyIndex : -1 };
}

/**
 * Create or update one contact row in data/contacts.tsv. Existing contacts are
 * matched by case-insensitive name + company, the same identity used by the
 * contacto workflow. Empty incoming optional fields preserve saved details.
 *
 * Exported for direct unit testing. Returns the file's total data-row count
 * after the write.
 */
export async function appendContact(contact, contactsPath = CONTACTS_PATH, legacySender = null) {
  if (!sanitizeCell(contact.name)) throw new Error('Contact name is required');
  return withPipelineLock(contactsPath, () => {
    const header = '# name\tcompany\ttype\ttitle\tphone\temail\tlinkedin\ttracker\tnotes';
    let lines = [header];
    if (fs.existsSync(contactsPath)) {
      lines = fs.readFileSync(contactsPath, 'utf-8').split(/\r?\n/);
      if (lines.at(-1) === '') lines.pop();
      if (!lines.length) lines = [header];
    } else {
      fs.mkdirSync(path.dirname(contactsPath), { recursive: true });
    }

    const { index: existingIndex, unchanged } = contactRowIndex(lines, contact, legacySender);
    if (unchanged) return lines.filter((line) => line.trim() && !line.trim().startsWith('#')).length;
    const previous = existingIndex >= 0
      ? lines[existingIndex].split('\t').map(unescapeFormulaCell)
      : [];
    const savedNotes = previous.slice(8).join(' ');
    // Keep hand-written notes across the rename and subsequent imports. The
    // date and classification on our own generated import note can refresh.
    const keepNotes = legacySender && savedNotes && !/^extracted from pasted reply, \d{4}-\d{2}-\d{2}; reply type: (?:Need Action|[\w-]+)$/.test(savedNotes);
    const values = [
      contact.name, contact.company, contact.type || previous[2] || '',
      contact.title || previous[3] || '', contact.phone || previous[4] || '',
      contact.email || previous[5] || '', contact.linkedin || previous[6] || '',
      contact.tracker || previous[7] || '-', keepNotes ? savedNotes : contact.notes || savedNotes,
    ].map(sanitizeCell);
    const row = values.join('\t');
    if (existingIndex >= 0) lines[existingIndex] = row;
    else lines.push(row);

    replaceUserFile(contactsPath, `${lines.join('\n')}\n`);
    return lines.filter((line) => line.trim() && !line.trim().startsWith('#')).length;
  });
}

function loadTrackerApps(appsFile = APPS_FILE) {
  if (!fs.existsSync(appsFile)) return [];
  const content = fs.readFileSync(appsFile, 'utf-8');
  const lines = content.split('\n');
  const colmap = resolveColumns(lines);
  const apps = [];
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap);
    if (row) apps.push(row);
  }
  return apps;
}

function loadFollowups(followupsFile = FOLLOWUPS_FILE) {
  if (!fs.existsSync(followupsFile)) return [];
  return parseFollowups(fs.readFileSync(followupsFile, 'utf-8'));
}

function askYesNo(query) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    let answered = false;
    // EOF on stdin (piped input that ends without a line) fires 'close'
    // without ever invoking the question callback below — decline rather
    // than hang forever waiting for an answer that will never arrive.
    rl.on('close', () => { if (!answered) resolve(false); });
    rl.question(query, (ans) => {
      answered = true;
      rl.close();
      resolve(/^y(es)?$/i.test(ans.trim()));
    });
  });
}

function printHelp() {
  console.log(`contact-extract.mjs — discover a recruiter/interviewer contact from a pasted reply and save it to data/contacts.tsv (#4361)

${USAGE}

Never touches data/applications.md, never sends anything, never classifies or
updates tracker status. Requires a tracker row to attach the contact to (via
auto-match against data/applications.md, or an explicit --company/--tracker
override); without one, nothing is written.`);
}

async function main() {
  const args = process.argv.slice(2);
  validateFlags(args, KNOWN_FLAGS, USAGE, {
    valueFlags: ['--file', '--company', '--tracker', '--type'],
    requireOperand: true,
  });

  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }

  const filePath = flagValue(args, '--file');
  let input;
  if (filePath !== undefined) {
    if (!fs.existsSync(filePath)) {
      console.error(`Error: file not found: ${filePath}`);
      process.exitCode = 1;
      return;
    }
    input = parseFileInput(fs.readFileSync(filePath, 'utf-8'));
  } else {
    input = await collectInteractive();
  }

  if (!input.subject && !input.body) {
    console.error('Error: no subject or body text found — nothing to extract.');
    process.exitCode = 1;
    return;
  }

  const { name, email } = parseFromHeader(input.from);
  const candidate = {
    message_id: `extract-${Date.now()}`,
    from: input.from || '',
    subject: input.subject || '',
    body_snippet: input.body || '',
    signal: null,
  };

  const companyOverride = flagValue(args, '--company');
  const trackerOverride = flagValue(args, '--tracker');
  const skipConfirm = hasFlag(args, '--yes');
  const apps = loadTrackerApps();

  let company;
  let trackerNum;
  let candidateApps = apps;

  // Company and tracker# must always describe the SAME row. When --tracker
  // is given, its row is the sole source of truth for company — resolved
  // here, atomically, rather than letting `company` drift in from a separate
  // matchCandidates() hit further down (which searches ALL rows off the
  // email body and has no idea a --tracker override already pinned one).
  if (trackerOverride !== undefined) {
    const trackerNumber = Number(trackerOverride.trim());
    const trackerRow = /^\d+$/.test(trackerOverride.trim()) && Number.isSafeInteger(trackerNumber)
      ? apps.find((app) => app.num === trackerNumber)
      : undefined;
    if (!trackerRow) {
      console.error(`Error: --tracker must name an existing tracker row; got "${trackerOverride}"`);
      process.exitCode = 1;
      return;
    }
    if (companyOverride && normalizeCompany(companyOverride) !== normalizeCompany(trackerRow.company)
      && !companiesMatchIgnoringCorporateForm(companyOverride, trackerRow.company)) {
      console.error(`Error: --company "${companyOverride}" does not match tracker #${trackerNumber}'s company "${trackerRow.company}"`);
      process.exitCode = 1;
      return;
    }
    trackerNum = String(trackerNumber);
    company = trackerRow.company;
  } else if (companyOverride) {
    // Exact key first, then the corporate-form variant, the order set-status
    // and outcome resolve a company in: "Acme" finds the row stored as "Acme Inc.".
    const key = normalizeCompany(companyOverride);
    let companyApps = key ? apps.filter((app) => normalizeCompany(app.company) === key) : [];
    if (!companyApps.length) companyApps = apps.filter((app) => companiesMatchIgnoringCorporateForm(companyOverride, app.company));
    if (!companyApps.length) {
      console.error(`Error: --company must name a company in the tracker; got "${companyOverride}"`);
      process.exitCode = 1;
      return;
    }
    candidateApps = companyApps;
    const [match] = matchCandidates([candidate], companyApps, loadFollowups());
    const matchedRow = match?.application_num != null
      ? companyApps.find((app) => app.num === match.application_num)
      : companyApps.length === 1 ? companyApps[0] : undefined;
    if (matchedRow) {
      company = matchedRow.company;
      trackerNum = String(matchedRow.num);
    }
  }

  if (!company || !trackerNum) {
    const followups = loadFollowups();
    const [match] = matchCandidates([candidate], candidateApps, followups, { includeContactConfirmation: skipConfirm });
    if (match && match.application_num != null) {
      if (!companyOverride && match.contact_needs_confirmation) {
        console.log('The company match depended on inferred spacing or an attached suffix. Nothing was written.');
        console.log('Re-run without --yes to confirm the match, or specify an existing --tracker row.');
        return;
      }
      company = company || match.company_hint;
      trackerNum = trackerNum || String(match.application_num);
    }
  }

  if (!company || !trackerNum) {
    console.log('Could not match this reply to a single tracker row, and no --company/--tracker override was given.');
    console.log('Nothing was written to data/contacts.tsv. Re-run with --company "<name>" --tracker <num> to attach it manually.');
    return;
  }

  const typeOverride = flagValue(args, '--type');
  if (typeOverride && !VALID_TYPES.has(typeOverride)) {
    console.error(`Error: --type must be one of ${[...VALID_TYPES].join(', ')}; got "${typeOverride}"`);
    process.exitCode = 1;
    return;
  }
  const contactType = typeOverride || inferContactType(`${candidate.subject} ${candidate.body_snippet}`);

  const replyType = classifyReply(candidate).type;
  // The local day: this lands in the user's contacts.tsv, and the UTC day is
  // tomorrow all evening west of Greenwich (#3070).
  const today = localToday();
  const contact = {
    name,
    company,
    type: contactType,
    email,
    tracker: trackerNum,
    notes: `extracted from pasted reply, ${today}; reply type: ${replyType}`,
  };

  console.log('\nDiscovered contact:');
  console.log(`  name:     ${contact.name || '(none)'}`);
  console.log(`  email:    ${contact.email || '(none)'}`);
  console.log(`  company:  ${contact.company}`);
  console.log(`  type:     ${contact.type}`);
  console.log(`  tracker#: ${contact.tracker}`);

  if (!contact.name) {
    console.log('\nNo contact name could be parsed from the From header — add a display name before saving. Nothing was written.');
    return;
  }

  if (!skipConfirm) {
    const proceed = await askYesNo('\nSave this contact to data/contacts.tsv? [y/N] ');
    if (!proceed) {
      console.log('Not saved.');
      return;
    }
  }

  // The tracker can change while the prompt is open: a dedup run may remove the
  // row this contact was matched to. Re-read it here so the contact never lands
  // under a tracker number that no longer exists, or that now names another
  // company.
  const currentRow = loadTrackerApps().find((app) => String(app.num) === String(trackerNum));
  const sameCompany = currentRow && (normalizeCompany(currentRow.company) === normalizeCompany(company)
    || companiesMatchIgnoringCorporateForm(currentRow.company, company));
  if (!sameCompany) {
    console.error(currentRow
      ? `Error: tracker #${trackerNum} is now "${currentRow.company}", not "${company}"; nothing was written. Re-run contact-extract to match the reply again.`
      : `Error: tracker #${trackerNum} no longer exists in data/applications.md; nothing was written. Re-run contact-extract to match the reply again.`);
    process.exitCode = 1;
    return;
  }

  const oldSender = parseFromHeader(input.from, { decodeQuotedPairs: false });
  const legacySender = oldSender.name && oldSender.name !== name ? oldSender : null;
  const total = await appendContact(contact, CONTACTS_PATH, legacySender);
  console.log(`\ndata/contacts.tsv has ${total} contact row(s) after import.`);
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error('Fatal:', err);
    process.exit(1);
  });
}
