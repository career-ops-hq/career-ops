// Dates a posting from its own detail page when the provider's list gave none.
// Called by scan.mjs for a job that already passed the title and location
// filters, so a board never pays a detail request for noise.

// A host that stops answering costs a full timeout for each posting, so after this
// many failed reads in a row the rest of the board stays undated.
export const MAX_FAILED_READS_IN_A_ROW = 3;

/**
 * @param {{enrichDate?: (job: any, ctx: any) => Promise<void>}} provider
 * @param {{postedAt?: number, minAgeDays?: number}} job
 * @param {{maxPages?: number}} ctx
 * @param {{failedInARow: number, answered?: boolean}} [reads] one object per board, shared by
 *   its postings; `answered` tells whether this posting's page was read
 * @returns {Promise<boolean>} true when the job now has a postedAt
 */
export async function enrichUndatedPosting(provider, job, ctx, reads = { failedInARow: 0 }) {
  reads.answered = false;
  if (typeof provider?.enrichDate !== 'function') return false;
  if (typeof job.postedAt === 'number' || typeof job.minAgeDays === 'number') return false;
  // A health probe asks only whether the board answers; it spends no detail request.
  if (Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0) return false;
  if (reads.failedInARow >= MAX_FAILED_READS_IN_A_ROW) return false;
  try {
    await provider.enrichDate(job, ctx);
    reads.failedInARow = 0;
    reads.answered = true;
  } catch (err) {
    // Stays undated. A posting that is gone (404, 410) is an answer, not a failing host.
    reads.failedInARow = err?.status === 404 || err?.status === 410 ? 0 : reads.failedInARow + 1;
  }
  return typeof job.postedAt === 'number';
}
