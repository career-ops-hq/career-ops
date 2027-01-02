// Provider registry — loading and routing shared by the scanner and the portal
// health check. Files prefixed with _ are never loaded as providers by scan.mjs,
// so this helper module lives safely alongside the provider plugins.
//
// Extracted from scan.mjs (#1451-era inline definitions) so verify-portals.mjs
// can route non-ATS boards through the SAME provider layer the scanner uses,
// without importing scan.mjs itself (which has top-level side effects and would
// form an import cycle via classifyFetchError).

import { existsSync, readdirSync } from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

/**
 * Load every provider plugin in a directory into an id→provider Map.
 *
 * Alphabetical order so detect() priority is deterministic across machines.
 * Malformed modules (wrong shape, duplicate id, import error) are logged and
 * skipped, never fatal.
 *
 * @param {string} dir - Absolute path to the providers directory.
 * @returns {Promise<Map<string, object>>}
 */
export async function loadProviders(dir) {
  const providers = new Map();
  if (!existsSync(dir)) return providers;
  const entries = readdirSync(dir)
    .filter(f => f.endsWith('.mjs') && !f.startsWith('_'))
    .sort();
  for (const file of entries) {
    const full = path.join(dir, file);
    let mod;
    try {
      mod = await import(pathToFileURL(full).href);
    } catch (err) {
      console.error(`⚠️  ${file}: failed to load — ${err.message}`);
      continue;
    }
    const p = mod.default;
    if (!p || typeof p.fetch !== 'function' || !p.id) {
      console.error(`⚠️  ${file}: skipping — default export must be { id, fetch }`);
      continue;
    }
    if (providers.has(p.id)) {
      console.error(`⚠️  ${file}: duplicate provider id "${p.id}" — keeping first`);
      continue;
    }
    providers.set(p.id, p);
  }
  return providers;
}

/**
 * Resolve which provider handles a portals.yml entry (tracked_companies or job_boards).
 *   1. Explicit `provider:` field wins (skips detect()).
 *   2. local-parser when parser.command + script are configured (before API detect).
 *   3. An explicit nonblank `api` is offered alone first, so the provider that
 *      owns it wins over another provider matching an older `careers_url`. A
 *      provider that claims that api-only view must also accept the entry as
 *      written (`detect(entry)` with its `careers_url` in place); if it returns
 *      null there — two tenants, two conflicting urls — the entry moves on as
 *      if the api had not matched.
 *   4. Otherwise each provider's detect() runs in load order; first hit wins.
 *
 * @param {object} entry - portals.yml entry (tracked_companies or job_boards).
 * @param {Map<string, object>} providers - id→provider Map from loadProviders().
 * @param {{skipIds?: string[]}} [opts] - Provider ids to skip (e.g. 'local-parser'
 *   so a network-only health check never execs a configured local command). A
 *   skipped id is skipped however the entry reached it: an explicit `provider:`
 *   naming one resolves as if the field were absent, the same way the same
 *   entry resolves when it relies on detect().
 * @returns {{provider: object}|{error: string}|null}
 */
export function resolveProvider(entry, providers, { skipIds = [] } = {}) {
  if (entry.provider && !skipIds.includes(entry.provider)) {
    const p = providers.get(entry.provider);
    if (!p) return { error: `unknown provider: ${entry.provider}` };
    return { provider: p };
  }

  const localParser = providers.get('local-parser');
  if (localParser && !skipIds.includes('local-parser')) {
    try {
      const hit = localParser.detect?.(entry);
      if (hit) return { provider: localParser };
    } catch (err) {
      console.error(`⚠️  local-parser: detect() threw for "${entry.name}" — ${err.message}`);
    }
  }

  const candidates = [entry];
  const apiOnlyCandidate = typeof entry?.api === 'string' && entry.api.trim()
    ? { ...entry, careers_url: undefined }
    : null;
  if (apiOnlyCandidate) {
    // Offer the explicit API alone first so another provider's careers_url
    // match cannot steal the entry from the API's owner.
    candidates.unshift(apiOnlyCandidate);
  }
  for (const candidate of candidates) {
    const isApiOnly = candidate === apiOnlyCandidate;
    for (const p of providers.values()) {
      if (skipIds.includes(p.id)) continue;
      let hit;
      try {
        hit = p.detect?.(candidate);
      } catch (err) {
        console.error(`⚠️  ${p.id}: detect() threw for "${entry.name}" — ${err.message}`);
        continue;
      }
      if (!hit) continue;
      if (isApiOnly) {
        // The provider owns the api, but it still has to accept the entry as
        // written: a provider that rejects a conflicting careers_url (two
        // tenants) returns null here and the entry stays unclaimed by it.
        let confirmed;
        try {
          confirmed = p.detect?.(entry);
        } catch (err) {
          console.error(`⚠️  ${p.id}: detect() threw for "${entry.name}" — ${err.message}`);
          continue;
        }
        if (!confirmed) continue;
      }
      return { provider: p };
    }
  }
  return null;
}
