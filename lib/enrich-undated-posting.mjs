// Dates a posting from its own detail page when the provider's list gave none.
// Called by scan.mjs for a job that already passed the title and location
// filters, so a board never pays a detail request for noise.

/**
 * @param {{enrichDate?: (job: any, ctx: any) => Promise<void>}} provider
 * @param {{postedAt?: number, minAgeDays?: number}} job
 * @param {{maxPages?: number}} ctx
 * @returns {Promise<boolean>} true when the job now has a postedAt
 */
export async function enrichUndatedPosting(provider, job, ctx) {
  if (typeof provider?.enrichDate !== 'function') return false;
  if (typeof job.postedAt === 'number' || typeof job.minAgeDays === 'number') return false;
  // A health probe asks only whether the board answers; it spends no detail request.
  if (Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0) return false;
  try { await provider.enrichDate(job, ctx); } catch { /* stays undated */ }
  return typeof job.postedAt === 'number';
}
