// @ts-check
// plugins/_registry.mjs — the curated community-plugin registry (the trust root).
// Pure, side-effect-free import (node:fs only). The registry is a SYSTEM-layer
// area: an entry exists only because a maintainer reviewed + merged it at an
// exact pinned commit. Users only ever install the pinnedSha the SHIPPED
// registry names — an author cannot reach users without a merged PR.
//
// Storage: one file per plugin under plugins-registry/<id>.json. Each PR adds
// or bumps its own file, so two registry PRs never touch the same lines and
// can merge in any order (the single-array plugins-registry.json format made
// every concurrent registry PR a guaranteed conflict). The legacy single-file
// format is still read as a fallback for forks mid-migration.

import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';

import { fileURLToPath } from 'url';

const CODEBASE_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export function registryDirPath(root) {
  return path.join(root, 'plugins-registry');
}

/** Legacy single-file location (pre per-plugin-files migration). */
export function registryPath(root) {
  return path.join(root, 'plugins-registry.json');
}

/**
 * Read every entry file in plugins-registry/, with its filename (so callers
 * like the validator can enforce filename === "<id>.json"). Malformed files
 * fail-open to a null entry but keep their filename for reporting.
 * @returns {Array<{file: string, entry: any}>}
 */
export function loadRegistryFiles(root) {
  const dir = registryDirPath(root);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const file of readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
    let entry = null;
    const filePath = path.join(dir, file);
    try {
      const st = lstatSync(filePath);
      if (!st.isSymbolicLink() && st.isFile()) {
        entry = JSON.parse(readFileSync(filePath, 'utf8'));
      }
    } catch { /* fail-open */ }
    out.push({ file, entry });
  }
  return out;
}

/** Load the curated registry. Fail-open to an empty registry. */
export function loadRegistry(root) {
  const base = existsSync(registryDirPath(root)) || existsSync(registryPath(root)) ? root : CODEBASE_ROOT;
  // Per-plugin files are the primary format; sorted by filename for determinism.
  if (existsSync(registryDirPath(base))) {
    const plugins = loadRegistryFiles(base)
      .map(({ entry }) => entry)
      // Preserve raw arrays here so shape validators calling validateRegistryEntry()
      // still inspect and report array JSON files rather than silently dropping them.
      .filter(e => e && typeof e === 'object');
    return { registryVersion: 1, plugins };
  }
  // Legacy fallback: the old single-array file.
  const f = registryPath(base);
  if (!existsSync(f)) return { registryVersion: 1, plugins: [] };
  try {
    const st = lstatSync(f);
    if (st.isSymbolicLink() || !st.isFile()) return { registryVersion: 1, plugins: [] };
    const p = JSON.parse(readFileSync(f, 'utf8'));
    // Preserve raw legacy entries here (just like loadRegistryFiles above) so
    // shape validators calling validateRegistry() still observe malformed entries
    // such as null instead of silently filtering them out.
    return p && Array.isArray(p.plugins) ? p : { registryVersion: 1, plugins: [] };
  } catch {
    return { registryVersion: 1, plugins: [] };
  }
}

/** Find a registry entry by bare id, full name, or `career-ops-plugin-<id>`. */
export function findInRegistry(root, nameOrId) {
  const isEntry = p => p && typeof p === 'object' && !Array.isArray(p);
  const reg = loadRegistry(root);
  const found = reg.plugins.find(p =>
    isEntry(p) && (p.id === nameOrId || p.name === nameOrId || p.name === `career-ops-plugin-${nameOrId}`)) || null;
  if (found) return found;

  // Fallback to codebase root registry if not found
  const baseReg = loadRegistry(CODEBASE_ROOT);
  return baseReg.plugins.find(p =>
    isEntry(p) && (p.id === nameOrId || p.name === nameOrId || p.name === `career-ops-plugin-${nameOrId}`)) || null;
}

/**
 * Classify a discovered plugin's trust state. Source is derived from the
 * FILESYSTEM (bundled = under plugins/) and the live registry — NEVER from the
 * USER-writable plugins.lock.
 *  - bundled    : shipped in plugins/, reviewed in-tree
 *  - approved   : in plugins.local/ AND its installed sha matches a registry entry
 *  - off-registry: installed from a community repo, but a DIFFERENT commit than the approved one
 *  - unverified : installed locally, not in the registry (user chose to trust the author)
 * @returns {'bundled'|'approved'|'off-registry'|'unverified'}
 */
export function classifySource(manifest, root, lockEntry) {
  if (!manifest?.dir) return 'unverified';
  const normDir = path.resolve(manifest.dir);
  const normBundled = path.resolve(root, 'plugins');
  const normCodebase = path.resolve(CODEBASE_ROOT, 'plugins');
  // Same rule as pluginSource(): a plugins.local/ segment counts only at or
  // below a plugin root, never as an ancestor of the checkout itself — a
  // checkout named plugins.local must not reclassify its bundled plugins
  // (#7177 review).
  const underBase = (base) => {
    const rel = path.relative(path.resolve(base), normDir);
    return rel === '' || rel.startsWith('..') ? null : rel.split(path.sep);
  };
  const underRoot = underBase(root) || underBase(CODEBASE_ROOT);
  const inLocal = underRoot ? underRoot.includes('plugins.local') : true;
  if (!inLocal && (normDir.startsWith(normBundled + path.sep) || normDir.startsWith(normCodebase + path.sep))) {
    return 'bundled';
  }
  const reg = findInRegistry(root, manifest.id);
  if (!reg) return 'unverified';
  if (lockEntry && lockEntry.sha && reg.sha && lockEntry.sha !== reg.sha) return 'off-registry';
  return 'approved';
}

/** Human-facing badge for a trust source. */
export function sourceBadge(source) {
  return {
    bundled: '📦 bundled',
    approved: '✓ approved',
    'off-registry': '⚠️ off-registry',
    unverified: '❓ community-unverified',
  }[source] || source;
}

const REPO_RE = /^https:\/\/github\.com\/(?!\.{1,2}\/)[A-Za-z0-9_.-]+\/(?!\.{1,2}(?:\.git)?$)(?!.*\.git$)[A-Za-z0-9_.-]+$/;

function normalizeHostEntry(raw) {
  const s = String(raw ?? '').trim().replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (isIP(s) === 6) {
    try {
      return new URL(`http://[${s}]/`).hostname.slice(1, -1);
    } catch {
      return s;
    }
  }
  return s;
}

function isLoopbackHost(raw) {
  const host = normalizeHostEntry(raw);
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (isIP(host) === 4) return host.split('.')[0] === '127';
  if (host === '::1') return true;
  if (/^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(host)) return true;
  return false;
}

/**
 * Validate one registry entry's shape (used by the registry CI + a test-all
 * assertion). Returns an array of problems (empty = valid). `idRe` + `hookKinds`
 * + `reservedEnv` are passed in from the engine to keep this module dep-free.
 */
export function validateRegistryEntry(e, { idRe, hookKinds, reservedEnv }) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return ['registry entry must be a JSON object'];
  const errs = [];
  if (typeof e.name !== 'string' || !e.name.startsWith('career-ops-plugin-')) errs.push('name must start with "career-ops-plugin-"');
  if (typeof e.id !== 'string' || !idRe.test(e.id)) errs.push('invalid id');
  if (typeof e.name === 'string' && typeof e.id === 'string' && e.name !== `career-ops-plugin-${e.id}`) errs.push('name must equal career-ops-plugin-<id>');
  if (typeof e.repo !== 'string' || !REPO_RE.test(e.repo)) errs.push('repo must be a https://github.com/<owner>/<repo> URL');
  if (typeof e.sha !== 'string' || !/^[0-9a-f]{40}$/.test(e.sha)) errs.push('sha must be a 40-hex commit');
  if (!Array.isArray(e.hooks) || e.hooks.length === 0 || e.hooks.some(h => typeof h !== 'string' || !hookKinds.includes(h))) errs.push('hooks must be a non-empty subset of the hook kinds');
  else if (new Set(e.hooks).size !== e.hooks.length) errs.push('hooks must not contain duplicates');
  if (!Array.isArray(e.requiredEnv)) errs.push('requiredEnv must be an array');
  else if (e.requiredEnv.some(n => typeof n !== 'string' || !n.trim() || reservedEnv.has(n) || /^AWS_/.test(n))) errs.push('requiredEnv declares a reserved/core-owned or invalid var');
  if (e.optionalEnv !== undefined) {
    if (!Array.isArray(e.optionalEnv)) errs.push('optionalEnv, if present, must be an array');
    else if (e.optionalEnv.some(n => typeof n !== 'string' || !n.trim() || reservedEnv.has(n) || /^AWS_/.test(n))) errs.push('optionalEnv declares a reserved/core-owned or invalid var');
  }
  const hasAllowsLocalhostBool = typeof e.allowsLocalhost === 'boolean';
  if (e.allowsLocalhost !== undefined && !hasAllowsLocalhostBool) errs.push('allowsLocalhost, if present, must be a boolean');
  if (!Array.isArray(e.allowedHosts)) errs.push('allowedHosts must be an array');
  else {
    if (Array.isArray(e.requiredEnv) && e.requiredEnv.length > 0 && e.allowedHosts.length === 0) errs.push('a keyed plugin must declare allowedHosts');
    if (e.allowsLocalhost === true && e.allowedHosts.length === 0) errs.push('allowsLocalhost requires a non-empty allowedHosts');
    // Match plugins/_engine.mjs SSRF host-allowlist validation at registry
    // review time so unsafe host entries cannot pass CI only to fail install.
    for (const h of e.allowedHosts) {
      if (typeof h !== 'string') { errs.push('allowedHosts entries must be strings'); continue; }
      const trimmed = h.trim();
      const hasBracket = trimmed.includes('[') || trimmed.includes(']');
      if (hasBracket) {
        const mBracket = trimmed.match(/^\[([^\]]+)\]$/);
        if (!mBracket || isIP(mBracket[1]) !== 6) { errs.push(`allowedHosts contains invalid hostname entry: ${h}`); continue; }
      }
      const bare = normalizeHostEntry(trimmed);
      if (!bare || /[\s/@?#\\%*]/.test(trimmed) || (!hasBracket && trimmed.includes(':') && isIP(bare) === 0)) {
        errs.push(`allowedHosts contains invalid hostname entry: ${h}`);
        continue;
      }
      if (/^(?:169\.254\.|metadata\.google\.internal$)/i.test(bare) || bare.endsWith('.internal') || bare.endsWith('.local')) {
        errs.push(`allowedHosts may not target metadata/internal hosts: ${h}`);
        continue;
      }
      const loopback = isLoopbackHost(bare);
      if (loopback) {
        if (e.allowsLocalhost === undefined || e.allowsLocalhost === false) {
          errs.push('allowedHosts contains a loopback host, so allowsLocalhost must be true');
        }
      } else if (isIP(bare) !== 0) {
        errs.push(`allowedHosts must be hostnames, not IP literals: ${h}`);
      }
    }
  }
  if (typeof e.license !== 'string' || !e.license.trim()) errs.push('license is required');
  if (typeof e.version !== 'string' || !e.version.trim()) errs.push('version is required');
  // Optional successor marker: a community plugin can declare itself the
  // maintained successor of the bundled plugin with the SAME id. When present
  // it must be the literal boolean true; the engine only grants it precedence
  // once the user installs it at this exact pinned sha (resolveSuccessorIds).
  if (e.supersedesBundled !== undefined && e.supersedesBundled !== true) errs.push('supersedesBundled, if present, must be the boolean true');
  return errs;
}

/**
 * The registry entry that is the maintained successor of a bundled plugin id
 * (declares `supersedesBundled: true` and shares the id), or null. Used only to
 * SURFACE the relationship in `plugins.mjs list`/`available` — precedence itself
 * is decided by the engine's resolveSuccessorIds() (which also checks install + sha).
 */
export function successorFor(root, bundledId) {
  return loadRegistry(root).plugins.find(p => p && typeof p === 'object' && !Array.isArray(p) && p.supersedesBundled === true && p.id === bundledId) || null;
}
