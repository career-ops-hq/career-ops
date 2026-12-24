// Pure cumulative-stage contract shared by CLI statistics and web views.
// No filesystem access: the caller chooses the tracker and its sibling ledger.
const RANKS = new Map([
  // TIMEOUT and OFFLINE prove an application was sent (rank 1) and nothing
  // more: they count in everApplied, never in everResponded or everInterview (#9470).
  ['APPLIED', 1], ['TIMEOUT', 1], ['OFFLINE', 1],
  ['RESPONDED', 2], ['REJECTED', 2],
  ['ASSESSMENT', 3], ['INTERVIEW', 4], ['OFFER', 5], ['HIRED', 6],
]);

export function funnelStageRank(status) {
  return RANKS.get(String(status ?? '').trim().toUpperCase()) || 0;
}

/** Parse {num}\t{date}\t{from}\t{to} observations, ignoring torn rows.
 * A `correction` row replaces the latest observation of the same stage, and a
 * `to` of `-` retracts the row's latest observation, as foldObservations() in
 * funnel-velocity.mjs reads them. The next line's `from` restates the retracted
 * stage, so it proves nothing either.
 */
// V8 rolls an impossible day over (`new Date('2026-02-30T00:00:00Z')` is 2 March),
// so a status-log date has to round-trip in UTC, the same check
// funnel-velocity's parseISODate applies to the rows it reads itself.
function isCalendarDate(s) {
  const str = String(s ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const d = new Date(`${str}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === str;
}

export function parseStatusLogStages(content) {
  const byNum = new Map();
  const retracted = new Map();
  for (const line of String(content ?? '').replace(/\r/g, '').split('\n')) {
    const [rawNum, date, from, to, source] = line.split('\t').map(s => s.trim());
    if (!/^\d+$/.test(rawNum || '') || !isCalendarDate(date) || !from || !to) continue;
    const num = Number(rawNum);
    if (!byNum.has(num)) byNum.set(num, []);
    const observations = byNum.get(num);
    if (to === '-') {
      const dropped = observations.pop();
      // A same-stage rewrite proves the stage either way, so undoing it
      // retracts nothing.
      if (dropped && dropped.from.toUpperCase() !== dropped.to.toUpperCase()) {
        if (!retracted.has(num)) retracted.set(num, new Set());
        retracted.get(num).add(dropped.to.toUpperCase());
      }
      continue;
    }
    const stale = retracted.get(num);
    retracted.delete(num);
    const observation = { num, from: stale?.has(from.toUpperCase()) ? '-' : from, to };
    const corrected = source === 'correction' ? observations.map(o => o.to).lastIndexOf(to) : -1;
    if (corrected === -1) observations.push(observation);
    else {
      // A correction restates the date, not the history: it carries `-` as
      // its from, so keep the replaced observation's (as funnel-velocity does).
      observation.from = observations[corrected].from;
      observations[corrected] = observation;
    }
  }
  return [...byNum.values()].flat();
}

/** Highest observed stage per distinct current tracker identity.
 * Non-numeric identities can retain snapshot counts but never join the ledger.
 * Current SKIP rows remain outside the funnel regardless of their history.
 */
export function recoverFunnelStages(statusByNum, ledger) {
  const reached = new Map();
  const bump = (num, status) => reached.set(num, Math.max(reached.get(num) || 0, funnelStageRank(status)));
  for (const [num, status] of statusByNum) {
    if (String(status ?? '').trim().toUpperCase() !== 'SKIP') bump(num, status);
  }
  for (const { num, from, to } of ledger) {
    if (!reached.has(num)) continue;
    bump(num, from);
    bump(num, to);
  }
  return reached;
}
