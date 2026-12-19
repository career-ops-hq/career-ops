// Flags postings at a company the user applied to recently. Advisory: it labels a
// row and never skips or re-scores it.
import { existsSync, readFileSync } from 'node:fs';
import { resolveColumns, parseTrackerRow } from '../tracker-parse.mjs';
import { resolveTrackerPath, normalizeCompany, companiesMatchIgnoringCorporateForm } from '../tracker-utils.mjs';
import { parseAppliedDate, parseDate, daysBetween, normalizeStatus } from '../followup-cadence.mjs';

export const RECENTLY_APPLIED_DAYS = 90;

// A row counts once the application went out, whatever came back.
const APPLIED_STATES = new Set(['applied', 'responded', 'assessment', 'interview', 'offer', 'rejected']);

export function loadAppliedRows(dataRoot) {
  const path = resolveTrackerPath(dataRoot);
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, 'utf-8').split('\n');
  const colmap = resolveColumns(lines);
  const out = [];
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap);
    if (!row || !APPLIED_STATES.has(normalizeStatus(String(row.status || '')))) continue;
    const dateStr = parseAppliedDate(row.notes) || row.date;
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
  if (!company) return null;
  let best = null;
  for (const r of appliedRows) {
    const ago = daysBetween(r.date, now);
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
