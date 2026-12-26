// Flags postings at a company the user applied to recently. Advisory: it labels a
// row and never skips or re-scores it.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { localToday } from './local-today.mjs';
import { resolveColumns, parseTrackerRow } from '../tracker-parse.mjs';
import { resolveTrackerPath, normalizeCompany, companiesMatchIgnoringCorporateForm } from '../tracker-utils.mjs';
import { parseDate, daysBetween, normalizeStatus, statusLogAppliedDates, resolveAppliedDate } from '../followup-cadence.mjs';

export const RECENTLY_APPLIED_DAYS = 90;

// A row counts once the application went out, whatever came back.
const APPLIED_STATES = new Set(['applied', 'responded', 'assessment', 'interview', 'offer', 'rejected']);

export function loadAppliedRows(dataRoot) {
  const path = resolveTrackerPath(dataRoot);
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, 'utf-8').split('\n');
  // The layouts followup-cadence.mjs reads.
  const layout = { allowTabs: true, allowIndentation: true };
  const colmap = resolveColumns(lines, layout);
  const ledger = join(dirname(path), 'status-log.tsv');
  const logged = statusLogAppliedDates(existsSync(ledger) ? readFileSync(ledger, 'utf-8') : '');
  const out = [];
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap, layout);
    if (!row || !APPLIED_STATES.has(normalizeStatus(String(row.status || '')))) continue;
    const dateStr = resolveAppliedDate(row, logged.get(row.num)).appliedDate;
    const date = parseDate(dateStr);
    if (date) out.push({ num: row.num, company: row.company, status: row.status, date, dateStr });
  }
  return out;
}

/**
 * Most recent application to `company` within `days` of `now`, or null.
 * @returns {{num: string, applied_date: string, status: string, days_ago: number} | null}
 */
export function recentlyApplied(company, appliedRows, { now = new Date(), days = RECENTLY_APPLIED_DAYS } = {}) {
  // "?" (a confidential employer) normalizes to nothing and names no company.
  if (!company || !normalizeCompany(company)) return null;
  // Tracker dates sit at UTC midnight, so "today" is the local calendar day on the same anchor.
  const day = parseDate(localToday(now));
  let best = null;
  for (const r of appliedRows) {
    const ago = daysBetween(r.date, day);
    if (ago < 0 || ago > days) continue;
    // The corporate-form matcher only pairs names of different length.
    if (normalizeCompany(company) !== normalizeCompany(r.company) && !companiesMatchIgnoringCorporateForm(company, r.company)) continue;
    if (!best || r.date > best.date) best = { ...r, ago };
  }
  return best && { num: best.num, applied_date: best.dateStr, status: best.status, days_ago: best.ago };
}

export function recentlyAppliedLabel(hit) {
  return hit ? `applied ${hit.days_ago}d ago (#${hit.num}, ${hit.status})` : '';
}
