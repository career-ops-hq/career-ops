// Filesystem cache for H-1B sponsor lookups.
// One JSON file per company under {cacheDir}/{cacheKey(name)}.json.
// Positive entries default TTL 90d, negative (unresolved names) default 30d.

import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getCareerOpsRoot } from '../../../path-resolver.mjs';

// Under the data root every other writer uses (CAREER_OPS_ROOT, the
// .career-ops-data marker, the plugin-install default), so a split install
// keeps its cache with the rest of the user layer instead of in the code tree —
// which a plugin update replaces.
//
// Never process.cwd(): running the CLI from another directory must reuse the
// one cache tree rather than create a stray one and re-burn the 30/hr anonymous
// budget. A broken marker must not break a lookup either, so the anchored
// checkout path (three levels up from plugins/h1b-sponsor/lib/) stays the
// fallback — which is what a default layout resolves to anyway.
export function defaultCacheDir() {
  try {
    return path.join(getCareerOpsRoot(), 'data', 'cache', 'h1b');
  } catch (err) {
    // A refused override names a folder on purpose: the checkout fallback is
    // exactly where the resolver said not to write. Only a root that could not
    // be resolved at all falls back.
    if (err?.code === 'CAREER_OPS_UNSAFE_DATA_ROOT') throw err;
    return fileURLToPath(new URL('../../../data/cache/h1b', import.meta.url));
  }
}
const DEFAULT_TTL_DAYS = 90;
const DEFAULT_NEG_TTL_DAYS = 30;
const DAY_MS = 86_400_000;

// The slug is bounded (long employer names would otherwise blow past
// ENAMETOOLONG) and suffixed with a digest of the full name so that distinct
// names which slugify identically ("AB C" vs "A BC") get distinct entries.
export function cacheKey(name) {
  const raw = typeof name === 'string' ? name : '';
  const slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const digest = createHash('sha256').update(raw.toLowerCase().trim()).digest('hex').slice(0, 8);
  return `${(slug || 'noname').slice(0, 80)}-${digest}`;
}

function entryPath(cacheDir, name) {
  return path.join(cacheDir, `${cacheKey(name)}.json`);
}

export async function readCache(name, opts = {}) {
  const cacheDir = opts.cacheDir ?? defaultCacheDir();
  const ttlDays = Number.isFinite(opts.ttlDays) ? opts.ttlDays : DEFAULT_TTL_DAYS;
  const negTtlDays = Number.isFinite(opts.negativeTtlDays) ? opts.negativeTtlDays : DEFAULT_NEG_TTL_DAYS;

  let raw;
  try {
    raw = await readFile(entryPath(cacheDir, name), 'utf8');
  } catch {
    return null;
  }

  let entry;
  try {
    entry = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!entry || typeof entry !== 'object' || typeof entry.fetchedAt !== 'string') return null;
  // A well-formed entry always carries a data payload (writeCache guarantees
  // it): an entry without one is malformed, so fail closed.
  if (!('data' in entry)) return null;

  const fetchedAt = Date.parse(entry.fetchedAt);
  if (!Number.isFinite(fetchedAt)) return null;

  const age = Date.now() - fetchedAt;
  // A future fetchedAt is clock skew or tampering; either way not usable.
  if (age < 0) return null;

  const ttl = entry.negative === true ? negTtlDays : ttlDays;
  if (age > ttl * DAY_MS) return null;

  return entry;
}

export async function writeCache(name, data, opts = {}) {
  const cacheDir = opts.cacheDir ?? defaultCacheDir();
  const negative = opts.negative === true;

  await mkdir(cacheDir, { recursive: true });

  // The caller may pin the timestamp it already printed, so a later warm
  // read serves back exactly the bytes the original run reported.
  const fetchedAt = typeof opts.fetchedAt === 'string' ? opts.fetchedAt : new Date().toISOString();
  const entry = { data, fetchedAt };
  if (negative) entry.negative = true;

  const finalPath = entryPath(cacheDir, name);
  const tmpPath = `${finalPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, JSON.stringify(entry, null, 2), 'utf8');
    await rename(tmpPath, finalPath);
  } catch (err) {
    // Never leave a half-written .tmp behind; surface the original failure.
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
  return entry;
}
