// Pure funnel calculations for the internships analytics view.
// Kept in a browser-safe .mjs module (no Node builtins) so analytics-view.tsx
// can import it directly and `node --test` can unit-test it without DOM/FS.

/**
 * Derive cumulative funnel counts from each internship's current status and
 * recorded statusLog transitions so that an application that reached an
 * interview (or offer) and was later rejected/closed still counts toward every
 * stage it reached.
 *
 * @param {Array<{status?: string, statusLog?: Array<{from?: string, to?: string}>}>} internships
 * @returns {{applied: number, interviewing: number, offered: number, accepted: number}}
 */
export function computeInternshipFunnel(internships = []) {
  const list = Array.isArray(internships) ? internships : [];
  const counts = {
    applied: 0,
    interviewing: 0,
    offered: 0,
    accepted: 0,
  };

  for (const item of list) {
    const seen = [
      item?.status,
      ...(Array.isArray(item?.statusLog)
        ? item.statusLog.flatMap((entry) => [entry?.from, entry?.to])
        : []),
    ];

    const reached = new Set();
    for (const raw of seen) {
      if (raw === "accepted") {
        reached.add("applied");
        reached.add("interviewing");
        reached.add("offered");
        reached.add("accepted");
      } else if (raw === "offered") {
        reached.add("applied");
        reached.add("interviewing");
        reached.add("offered");
      } else if (raw === "interviewing") {
        reached.add("applied");
        reached.add("interviewing");
      } else if (raw === "applied" || raw === "rejected") {
        reached.add("applied");
      }
    }

    if (reached.has("applied")) counts.applied += 1;
    if (reached.has("interviewing")) counts.interviewing += 1;
    if (reached.has("offered")) counts.offered += 1;
    if (reached.has("accepted")) counts.accepted += 1;
  }

  return counts;
}
