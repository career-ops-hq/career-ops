// @ts-check
// ── Reference seed ── This bundled plugin is a stable, reviewed example. To
// extend it, publish career-ops-plugin-<id> with "supersedesBundled": true and
// your version takes precedence once installed (see docs/PLUGINS.md). Bundled
// seeds take only security/compat fixes — feature work happens in the successor repo.
//
// Gmail ingest plugin — pulls job leads from a Gmail label into your pipeline.
//
// Ported from the email-driven ingestion contributed by @SparshGarg999 in #1203
// (with thanks), reshaped to the plugin contract: OAuth credentials come from
// the scoped ctx.env (not credential files), the label/days_back come from
// ctx.settings (config/plugins.yml), and the hook RETURNS Job[] — the engine
// (plugins.mjs), not this plugin, writes them to pipeline.md canonically. No
// `search://` rows are emitted (they aren't real URLs the pipeline can open).
//
// Enable in config/plugins.yml:
//   gmail: { enabled: true, label: "Job Leads", days_back: 7 }
// Add to .env: GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN.
// Run:  node plugins.mjs run gmail

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { postingKey } from '../../url-key.mjs';
import { resolvePipelinePath } from '../../path-resolver.mjs';
import { entryUrl, isLabeledCell, pipelineEntries } from '../../lib/pipeline-md.mjs';
import {
  extractUrls, extractLinkTexts, isCleanUrl, isAuthenticEmail, parseRoleAtCompany,
  getMessageBody, companyFromUrl,
} from './_helpers.mjs';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const STATE_FILE = join('data', 'gmail-state.json'); // the plugin's own processed-id cursor

// The cursor is user-layer data, so it lives under the data root (ctx.dataRoot)
// like the pipeline the engine writes these leads to. A ctx that carries no
// dataRoot comes from an engine older than the capability, and keeps the
// working directory that engine's plugins used.
const statePath = (ctx) => join(ctx?.dataRoot || process.cwd(), STATE_FILE);
// Where the cursor was kept before: relative to the working directory, which is
// the data root only when the two happen to coincide.
const legacyStatePath = () => resolve(STATE_FILE);

// The hook returns before the engine writes its jobs. A message is acknowledged
// on the next ingest, once its admitted leads can be read back from the pipeline.
// An absent/unreadable pipeline must leave the message retryable.
function queuedPostingKeys(ctx) {
  let text;
  try { text = readFileSync(resolvePipelinePath(ctx?.dataRoot || process.cwd()), 'utf-8'); } catch { return new Set(); }
  const keys = new Set();
  for (const entry of pipelineEntries(text)) {
    const url = entryUrl(entry);
    if (url) keys.add(postingKey(url));
  }
  return keys;
}

/** Exchange the long-lived refresh token for a short-lived access token. */
async function getAccessToken({ clientId, clientSecret, refreshToken }, fetchFn = globalThis.fetch) {
  const res = await fetchFn(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) {
    throw new Error(`Gmail token refresh failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
  const data = await res.json();
  if (!data.access_token) throw new Error('Gmail token refresh returned no access_token');
  return data.access_token;
}

function loadProcessedIds(ctx) {
  let path = statePath(ctx);
  if (!existsSync(path)) {
    // No cursor under the data root yet. Read the one an earlier version left
    // in the working directory, so the first run after the move does not
    // re-ingest every message it had already processed. The next save writes
    // the data-root file, and from then on this branch is never taken. The old
    // file is left where it is.
    const legacy = legacyStatePath();
    if (!existsSync(legacy)) return new Set();
    ctx.log(`gmail: using the processed-id cursor at ${legacy}; the next save writes it to ${path}`);
    path = legacy;
  }
  try {
    const state = JSON.parse(readFileSync(path, 'utf-8'));
    return new Set(state.processed_message_ids || []);
  } catch {
    return new Set();
  }
}

function saveProcessedIds(ids, ctx) {
  try {
    const path = statePath(ctx);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ processed_message_ids: [...ids] }, null, 2), 'utf-8');
  } catch (err) {
    console.warn(`gmail: could not persist processed-id state — ${err.message}`);
  }
}

/** @type {{ ingest: (ctx: any) => Promise<object[]> }} */
export default {
  async ingest(ctx) {
    const clientId = ctx?.env?.GMAIL_CLIENT_ID;
    const clientSecret = ctx?.env?.GMAIL_CLIENT_SECRET;
    const refreshToken = ctx?.env?.GMAIL_REFRESH_TOKEN;
    if (!clientId || !clientSecret || !refreshToken) {
      throw new Error('gmail: missing GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET / GMAIL_REFRESH_TOKEN in .env');
    }

    const label = ctx?.settings?.label || 'Job Leads';
    const daysBack = Number(ctx?.settings?.days_back ?? 7);
    if (!Number.isInteger(daysBack) || daysBack <= 0) {
      throw new Error(`gmail: invalid days_back "${ctx?.settings?.days_back}" (must be a positive integer)`);
    }

    const token = await getAccessToken({ clientId, clientSecret, refreshToken }, ctx.fetch);
    const auth = { Authorization: `Bearer ${token}` };
    const query = `label:"${label}" newer_than:${daysBack}d`;
    ctx.log(`gmail: querying ${query}`);

    // List message ids (paginated). ctx.fetch throws on a non-2xx (with the body
    // in the message), so a failed page surfaces a clear error.
    const messages = [];
    let pageToken = null;
    do {
      let url = `${GMAIL_API}/messages?q=${encodeURIComponent(query)}`;
      if (pageToken) url += `&pageToken=${pageToken}`;
      const data = await (await ctx.fetch(url, { headers: auth })).json();
      if (data.messages) messages.push(...data.messages);
      pageToken = data.nextPageToken;
    } while (pageToken);

    const processedIds = loadProcessedIds(ctx);
    const queuedKeys = queuedPostingKeys(ctx);
    const seenUrls = new Set();
    const jobs = [];
    let cleanUrlCount = 0;
    let admittedCount = 0;
    let rejectedByAdmission = 0;
    let fallbackTitleRejected = 0;

    for (const m of messages) {
      if (processedIds.has(m.id)) continue;
      // Per-message resilience: a single bad detail fetch is skipped, not fatal.
      let msg;
      try {
        msg = await (await ctx.fetch(`${GMAIL_API}/messages/${m.id}?format=full`, { headers: auth })).json();
      } catch (err) {
        console.warn(`gmail: failed to fetch message ${m.id} — ${err.message}`);
        continue;
      }
      const headers = msg.payload?.headers || [];
      const subject = headers.find(h => h.name?.toLowerCase() === 'subject')?.value || '';

      // Fail-closed on spoofed mail (DMARC).
      if (!isAuthenticEmail(headers)) {
        console.warn(`gmail: skipping spoofed/unauthenticated email "${subject}"`);
        processedIds.add(m.id);
        continue;
      }

      const seed = parseRoleAtCompany(subject);
      const htmlParts = [];
      const body = getMessageBody(msg.payload, seed?.role ? undefined : htmlParts);
      // Keyed by posting, not exact URL: the plain-text part links the same job
      // without the HTML part's tracking params and carries no link text.
      const digestTitles = new Map();
      for (const html of htmlParts) {
        for (const [url, text] of extractLinkTexts(html)) {
          if (!isCleanUrl(url)) continue;
          const key = postingKey(url);
          if (digestTitles.has(key)) continue;
          // A digest can use "role|location|company", but a lone unspaced pipe can be part of a role.
          const fields = text.split('|');
          const hasSuffix = fields.length >= 3 || text.includes(' |') || text.includes('| ');
          const role = hasSuffix ? fields[0].trim() : text;
          if (!role) continue;
          const title = isLabeledCell(role) ? role.replace(/:\s*/, ' - ').slice(0, 200) : role;
          digestTitles.set(key, title);
        }
      }
      const cleanUrls = extractUrls(body).filter(isCleanUrl);
      const candidates = cleanUrls.map(url => ({
        title: seed?.role || digestTitles.get(postingKey(url)) || 'Job lead (email)',
        url,
        company: companyFromUrl(url) || seed?.company || '',
        location: '',
      }));
      // The CLI deliberately drops known/filtered leads. Only admitted leads
      // need a durable pipeline entry; older hosts retry every clean URL.
      const admitted = ctx.admitJobs ? ctx.admitJobs(candidates) : candidates;
      cleanUrlCount += cleanUrls.length;
      admittedCount += admitted.length;
      const dropped = candidates.length - admitted.length;
      if (dropped > 0) {
        rejectedByAdmission += dropped;
        if (!seed) fallbackTitleRejected += dropped;
      }
      const pending = admitted.filter(job => !queuedKeys.has(postingKey(job.url)));
      for (const job of pending) {
        if (seenUrls.has(job.url)) continue;
        seenUrls.add(job.url);
        jobs.push(job);
      }
      if (pending.length === 0) processedIds.add(m.id);
    }

    if (rejectedByAdmission > 0) {
      const fallbackNote = fallbackTitleRejected > 0
        ? ` (${fallbackTitleRejected} used fallback title "Job lead (email)" because the subject had no parsed role)`
        : '';
      ctx.log(`gmail: found ${cleanUrlCount} clean URL(s), admitted ${admittedCount}, filtered out ${rejectedByAdmission}${fallbackNote}`);
    }

    if (!ctx?.dryRun) saveProcessedIds(processedIds, ctx);
    return jobs;
  },
};
