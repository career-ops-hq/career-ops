#!/usr/bin/env node
// @ts-check
/**
 * plan-ics.mjs — write an interview prep plan's time blocks as a calendar file.
 *
 * `interview/plan` builds a time-blocked plan from now until the interview, but
 * the blocks only exist as text in interview-prep/{company}-{role}.md, so the
 * candidate copies each one into a calendar by hand. This script turns the
 * blocks into one .ics (RFC 5545) that any calendar imports in one step.
 *
 *   node plan-ics.mjs <plan.json> [--out <file.ics>] [--tz <IANA>]
 *   node plan-ics.mjs - < plan.json        # read the plan from stdin
 *
 * plan.json:
 *   {
 *     "company": "Acme", "role": "Data Analyst",
 *     "interview": { "start": "2026-12-03T14:00", "minutes": 60 },   // optional
 *     "blocks": [
 *       { "start": "2026-12-02T09:00", "minutes": 90, "title": "Lock your narrative", "notes": "..." }
 *     ]
 *   }
 *
 * Every time, the interview's included, is a wall-clock time in the plan's zone:
 * --tz, else config/profile.yml location.timezone, else the machine zone (the
 * same order as ics-interview.mjs). A --tz that is not a time zone stops the
 * run. A time the zone skips when the clocks go forward is reported as a
 * problem; one it repeats when they go back is read as
 * its first occurrence, with a warning. Times are written as UTC, so no VTIMEZONE
 * block is needed. Each event's UID is
 * built from the company, role and block number, so importing a rebuilt plan
 * updates the same events instead of adding copies.
 *
 * Without --out the calendar goes to stdout; a relative --out is resolved
 * against the data root, and a missing folder is created. Zero LLM, zero
 * network; it reads only the plan and the profile's time zone.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';
import { dirname, isAbsolute, resolve } from 'path';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { flagValue, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { formatInZone, isValidZone, resolveDisplayZone, wallToInstant } from './ics-interview.mjs';
import { foldLine } from './contacts.mjs';

const KNOWN_FLAGS = ['--out', '--tz', '--help', '-h', '-'];
const VALUE_FLAGS = ['--out', '--tz'];
const USAGE = `Usage:
  node plan-ics.mjs <plan.json> [--out <file.ics>] [--tz <IANA>]
  node plan-ics.mjs - < plan.json
  node plan-ics.mjs --help

Writes the plan's time blocks (and the interview, when given) as one .ics.
Without --out the calendar is printed to stdout.`;

const WALL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const MAX_MINUTES = 24 * 60;

/** Parse `YYYY-MM-DDTHH:MM[:SS]` into wall-clock parts, or null when not a real time. */
export function parseWall(value) {
  const m = WALL.exec(String(value ?? '').trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map((v) => (v === undefined ? 0 : Number(v)));
  const probe = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d
    || probe.getUTCHours() !== h || probe.getUTCMinutes() !== mi || probe.getUTCSeconds() !== s) return null;
  return { y, mo, d, h, mi, s };
}

/** RFC 5545 TEXT escaping: backslash, semicolon, comma, newline. */
export function escapeText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** Epoch ms as an RFC 5545 UTC date-time, e.g. 20261202T090000Z. */
export function utcStamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function slug(value) {
  return String(value ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
}

/**
 * Check a plan and turn it into events. Throws with every problem listed.
 *
 * @param {any} plan
 * @param {string} zone - IANA zone the wall-clock times are in.
 * @returns {{ events: Array<{uid:string, startMs:number, endMs:number, summary:string, description:string}>, warnings: string[] }}
 */
export function planEvents(plan, zone) {
  const problems = [];
  const warnings = [];
  if (!plan || typeof plan !== 'object') throw new Error('the plan must be a JSON object');
  const company = typeof plan.company === 'string' ? plan.company.trim() : '';
  const role = typeof plan.role === 'string' ? plan.role.trim() : '';
  if (!company) problems.push('"company" is missing');
  if (!role) problems.push('"role" is missing');
  if (!Array.isArray(plan.blocks) || plan.blocks.length === 0) problems.push('"blocks" must be a non-empty list');

  const timed = (item, where) => {
    const wall = parseWall(item?.start);
    const minutes = item?.minutes;
    if (!wall) problems.push(`${where}: "start" must be a real YYYY-MM-DDTHH:MM time, not ${JSON.stringify(item?.start)}`);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) {
      problems.push(`${where}: "minutes" must be a whole number from 1 to ${MAX_MINUTES}, not ${JSON.stringify(minutes)}`);
    }
    if (!wall || !Number.isInteger(minutes)) return null;
    const startMs = wallToInstant(wall, zone);
    // A time in the hour the clocks skip has no instant: wallToInstant gives the
    // one after the gap, so the event would start an hour late with no warning.
    const back = formatInZone(startMs, zone);
    const [bh, bmi] = back.time.split(':').map(Number);
    const pad = (n) => String(n).padStart(2, '0');
    // `% 24`, as offsetMs() in ics-interview.mjs does: some engines print midnight as 24.
    if (back.date !== `${wall.y}-${pad(wall.mo)}-${pad(wall.d)}` || bh % 24 !== wall.h || bmi !== wall.mi) {
      problems.push(`${where}: ${JSON.stringify(item.start)} does not exist in ${zone}: the clocks go forward over it. Pick a time outside that gap`);
      return null;
    }
    // A time the zone repeats when the clocks go back is read as its first
    // occurrence. Said, because an invite may mean the second one.
    const sameWall = (ms) => {
      const later = formatInZone(ms, zone);
      return later.date === back.date && later.time === back.time;
    };
    if (sameWall(startMs + 30 * 60000) || sameWall(startMs + 60 * 60000)) {
      warnings.push(`${where}: ${JSON.stringify(item.start)} happens twice in ${zone} (the clocks go back); it is read as the first one`);
    }
    return { startMs, endMs: startMs + minutes * 60000 };
  };

  // The slugs keep the UID readable; the digest of the exact pair keeps it unique,
  // since "A-B"/"C" and "A"/"B-C" slug the same and non-Latin names slug to "x".
  const digest = createHash('sha256').update(JSON.stringify([company, role])).digest('hex').slice(0, 10);
  const base = `${slug(company)}-${slug(role)}-${digest}`;
  const events = [];
  (Array.isArray(plan.blocks) ? plan.blocks : []).forEach((block, i) => {
    const where = `block ${i + 1}`;
    const title = typeof block?.title === 'string' ? block.title.trim() : '';
    if (!title) problems.push(`${where}: "title" is missing`);
    const span = timed(block, where);
    if (!span || !title) return;
    events.push({
      uid: `plan-${base}-${i + 1}@career-ops`,
      ...span,
      summary: `Prep: ${title} (${company})`,
      description: typeof block.notes === 'string' ? block.notes.trim() : '',
    });
  });

  let interview = null;
  if (plan.interview !== undefined && plan.interview !== null) {
    const span = timed(plan.interview, 'interview');
    if (span) {
      interview = {
        uid: `interview-${base}@career-ops`,
        ...span,
        summary: `Interview: ${company} — ${role}`,
        description: typeof plan.interview.notes === 'string' ? plan.interview.notes.trim() : '',
      };
    }
  }
  if (problems.length) throw new Error(problems.join('\n'));

  // Compared with the block that ends last so far, not only the one before:
  // 09:00-12:00 overlaps 10:30-11:00 even with 09:30-10:00 between them.
  const sorted = [...events].sort((a, b) => a.startMs - b.startMs);
  let latest = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].startMs < latest.endMs) warnings.push(`"${latest.summary}" and "${sorted[i].summary}" overlap`);
    if (sorted[i].endMs > latest.endMs) latest = sorted[i];
  }
  if (interview) {
    for (const e of events) {
      if (e.endMs > interview.startMs) warnings.push(`"${e.summary}" ends after the interview starts`);
    }
    events.push(interview);
  }
  return { events, warnings };
}

/**
 * The calendar text, CRLF line endings, lines folded.
 *
 * @param {ReturnType<typeof planEvents>['events']} events
 * @param {{ now?: number }} [opts]
 */
export function buildCalendar(events, { now = Date.now() } = {}) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//career-ops//plan-ics//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  for (const e of events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `DTSTAMP:${utcStamp(now)}`,
      `DTSTART:${utcStamp(e.startMs)}`,
      `DTEND:${utcStamp(e.endMs)}`,
      `SUMMARY:${escapeText(e.summary)}`,
    );
    if (e.description) lines.push(`DESCRIPTION:${escapeText(e.description)}`);
    lines.push('TRANSP:OPAQUE', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}

function positionalOperand(args) {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (VALUE_FLAGS.includes(a)) { i += 1; continue; }
    if (a === '-' || !a.startsWith('-')) return a;
  }
  return null;
}

export function main(args = process.argv.slice(2)) {
  // `--out ""` or `--tz ""` (a shell variable that expanded to nothing) passes
  // requireOperand, which refuses only `--flag=` and a swallowed flag. Read as no
  // --out, it printed the calendar to stdout and wrote no file, at exit 0; read
  // as no --tz, the times were read in another zone. Checked before
  // validateFlags, which exits 0 on --help.
  for (const flag of ['--out', '--tz']) {
    if (flagValue(args, flag)?.trim() === '') {
      console.error(`plan-ics: ${flag} requires a value`);
      return 2;
    }
  }
  // `-` (read stdin) is listed as a known flag so it is not taken for a mistyped one.
  validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true, usageExitCode: 2 });
  const operand = positionalOperand(args);
  if (!operand) {
    console.error(USAGE);
    return 2;
  }
  // The zone decides which instant each wall-clock time is, not only how it is
  // shown, so a --tz that is not a time zone is refused. resolveDisplayZone()
  // falls back to the profile or machine zone with a warning, which suits the
  // display zone of ics-interview.mjs; here it moved every event, the
  // interview's included, by the difference between the two zones, at exit 0.
  const tzFlag = flagValue(args, '--tz');
  if (tzFlag !== undefined && !isValidZone(tzFlag)) {
    console.error(`plan-ics: --tz "${tzFlag}" is not an IANA time zone name, such as Europe/Madrid`);
    return 2;
  }

  let plan;
  try {
    plan = JSON.parse(readFileSync(operand === '-' ? 0 : operand, 'utf-8'));
  } catch (e) {
    console.error(`plan-ics: cannot read the plan (${e.code === 'ENOENT' ? 'file not found' : e.message})`);
    return 1;
  }

  const zoneWarnings = [];
  const { zone, source } = resolveDisplayZone(tzFlag, zoneWarnings);
  if (source === 'machine') {
    zoneWarnings.push({ message: `times read in this machine's zone (${zone}): no --tz and no location.timezone in config/profile.yml. Pass --tz if the candidate is elsewhere.` });
  }
  let result;
  try {
    result = planEvents(plan, zone);
  } catch (e) {
    console.error(`plan-ics: the plan has problems:\n${e.message}`);
    return 1;
  }
  for (const w of zoneWarnings) console.error(`! ${w.message}`);
  for (const w of result.warnings) console.error(`! ${w}`);

  const text = buildCalendar(result.events);
  const out = flagValue(args, '--out');
  if (out) {
    // A relative path is a data-root path (interview-prep/...), not one under the
    // working directory, so the file lands with the candidate's other prep files.
    const target = isAbsolute(out) ? out : resolve(getCareerOpsRoot(), out);
    try {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    } catch (e) {
      console.error(`plan-ics: cannot write ${target} (${e.code ?? e.message})`);
      return 1;
    }
    console.error(`Wrote ${result.events.length} event(s) to ${target} (times in ${zone}).`);
  } else {
    process.stdout.write(text);
  }
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main();
}
