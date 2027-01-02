#!/usr/bin/env node
// @ts-check
// validate-plugin-registry.mjs — deterministic shape gate for the plugin
// registry (plugins-registry/<id>.json, one file per plugin; legacy single-file
// plugins-registry.json still validates via the loader's fallback).
// Run locally + by the registry-validate CI. Shape/uniqueness only (no network);
// the CI additionally clones each changed entry at its pinned SHA and runs the
// min-file + manifest + audit checks in a no-secret, read-only sandbox.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { loadRegistry, loadRegistryFiles, validateRegistryEntry } from './plugins/_registry.mjs';
import { HOOK_KINDS, RESERVED_ENV } from './plugins/_engine.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

/** @returns {string[]} problems (empty = valid) */
export function validateRegistry(root) {
  const reg = loadRegistry(root);
  const problems = [];
  if (reg.registryVersion !== 1) problems.push(`unsupported registryVersion ${JSON.stringify(reg.registryVersion)}`);
  // Per-plugin-file invariants: every file parses to an object, and the
  // filename equals the entry's id — the filename IS the conflict-free
  // uniqueness guarantee (two plugins can't claim one id without touching the
  // same file).
  const files = loadRegistryFiles(root);
  const badFiles = new Set();
  for (const { file, entry } of files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      problems.push(`${file}: not a JSON object`);
      badFiles.add(file);
      continue;
    }
    if (entry.id && `${entry.id}.json` !== file) problems.push(`${file}: filename must equal "<id>.json" (id is "${entry.id}")`);
  }
  const names = new Set(), ids = new Set();
  for (const e of reg.plugins) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      if (files.length === 0 && badFiles.size === 0) problems.push('registry entry: not a JSON object');
      continue;
    }
    const errs = validateRegistryEntry(e, { idRe: ID_RE, hookKinds: HOOK_KINDS, reservedEnv: RESERVED_ENV });
    for (const er of errs) {
      problems.push(`${e.name || e.id || '?'}: ${er}`);
    }
    if (e.repo && !errs.some(er => er.startsWith('repo must be'))) {
      try {
        repoSlug(e.repo);
      } catch {
        problems.push(`${e.name || e.id || '?'}: repo must be a valid https://github.com/<owner>/<repo> URL`);
      }
    }
    if (e.name && names.has(e.name)) problems.push(`duplicate name: ${e.name}`);
    if (e.id && ids.has(e.id)) problems.push(`duplicate id: ${e.id}`);
    // A supersedesBundled entry must name a REAL bundled plugin (anti-typo/phantom):
    // its id has to correspond to an in-tree plugins/<id>/ before it can be granted precedence.
    if (e.supersedesBundled === true && e.id && !existsSync(path.join(root, 'plugins', e.id, 'manifest.json'))) {
      problems.push(`${e.name || e.id}: supersedesBundled names "${e.id}" but no bundled plugin (plugins/${e.id}/) exists to supersede`);
    }
    names.add(e.name); ids.add(e.id);
  }
  return problems;
}

const GITHUB_API = 'https://api.github.com';
const GH_TIMEOUT_MS = 15_000;
const SHA_RE = /^[0-9a-f]{7,64}$/i;

/** `https://github.com/owner/name` → `owner/name` (the API path segment). */
function repoSlug(repoUrl) {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(String(repoUrl || ''));
  if (!m) throw new Error(`unparseable repo URL: ${JSON.stringify(repoUrl)}`);
  const [, owner, repo] = m;
  if (owner === '.' || owner === '..' || repo === '.' || repo === '..' || repo.toLowerCase() === '.git') {
    throw new Error(`unparseable repo URL: ${JSON.stringify(repoUrl)}`);
  }
  return `${owner}/${repo}`;
}

/** GET a GitHub API URL. null on 404 (the caller decides what an absence means), throws otherwise. */
async function ghJson(url, fetchImpl = fetch) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'career-ops-registry-freshness' };
  // A token only raises the rate limit; the check works unauthenticated, which
  // is what a local run gets. The scheduled workflow passes github.token.
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error(`timeout after ${GH_TIMEOUT_MS}ms for ${url}`)), GH_TIMEOUT_MS);
  timer.unref?.();
  try {
    const res = await fetchImpl(url, { headers, signal: ac.signal });
    if (res.url && !String(res.url).startsWith(`${GITHUB_API}/`)) {
      throw new Error(`unexpected redirect off api.github.com for ${url}: ${res.url}`);
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
    const data = await res.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error(`malformed JSON response for ${url}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolve a repo's latest PUBLISHED release to the commit it points at, or
 * null when the repo has published none. Throws on any other failure.
 *
 * The release commit is the comparison target, not the default branch: a pin
 * tracks releases, and HEAD normally carries unreleased commits (dependency
 * bumps, CI edits) that no user of the plugin has ever run. Resolved via
 * /commits/<tag> so an ANNOTATED tag yields the commit it wraps rather than
 * the tag object's own SHA.
 *
 * A 404 from the releases endpoint is AMBIGUOUS and must not be taken at face
 * value: it is returned both by a repo that has published nothing and by a repo
 * that is deleted or private. (A repo that was merely RENAMED or transferred
 * still answers, with a 301 that fetch follows, so it is not part of this case
 * — one registry entry reaches its plugin that way today.) Only the second
 * request below tells the two apart, and only a SUCCESSFUL one proves the
 * absence is real: anything else means "could not tell", which is an error
 * rather than an absence. The cost is one extra request on the 404 path only,
 * so a repo that has a release never pays it.
 *
 * Note this reports no-release for a repo whose only releases are drafts or
 * prereleases, since /releases/latest excludes both. That is the wanted answer:
 * there is no published release for a pin to track.
 */
export async function fetchLatestRelease(repoUrl, { fetchImpl = fetch } = {}) {
  const slug = repoSlug(repoUrl);
  const rel = await ghJson(`${GITHUB_API}/repos/${slug}/releases/latest`, fetchImpl);
  // Only a genuine 404 (null) is ambiguous. A 200 that somehow carries no
  // tag_name is a malformed answer, not an absence, and gets its own error
  // rather than a reachability probe it would always pass.
  if (rel === null) {
    if (!(await ghJson(`${GITHUB_API}/repos/${slug}`, fetchImpl))) {
      throw new Error(`repo not reachable (404): ${slug} — deleted or private`);
    }
    return null;
  }
  if (typeof rel.tag_name !== 'string' || !rel.tag_name.trim()) {
    throw new Error(`malformed release response for ${slug}: no tag_name`);
  }
  let encodedTag;
  try {
    encodedTag = encodeURIComponent(rel.tag_name);
  } catch {
    throw new Error(`malformed release response for ${slug}: invalid tag_name`);
  }
  if (rel.tag_name === '.' || rel.tag_name === '..' || encodedTag === '.' || encodedTag === '..') {
    throw new Error(`malformed release response for ${slug}: unsafe tag_name`);
  }
  const commit = await ghJson(`${GITHUB_API}/repos/${slug}/commits/${encodedTag}`, fetchImpl);
  if (!commit || typeof commit.sha !== 'string' || !commit.sha.trim()) {
    throw new Error(`release ${rel.tag_name} resolves to no commit`);
  }
  if (!SHA_RE.test(commit.sha)) {
    throw new Error(`release ${rel.tag_name} resolves to invalid commit SHA: ${JSON.stringify(commit.sha)}`);
  }
  return { tag: rel.tag_name, sha: commit.sha };
}

/** The four compare statuses GitHub documents (schema `commit-comparison`). */
const PIN_POSITIONS = new Set(['ahead', 'behind', 'diverged', 'identical']);

/**
 * Where a pin sits relative to the release commit, from GitHub's compare of
 * release...pin: `status` is `ahead`, `behind`, `diverged` or `identical`,
 * `aheadBy` the number of pin commits the release lacks.
 *
 * A SHA that differs from the release does not say which way it moved. A pin
 * on a tag its author never published a release for sits AFTER the latest
 * release, and only the commit graph tells that apart from a pin that trails.
 * The release lookup has already reached the repo, so a 404 here means the
 * pinned commit is not in it, which is an error rather than a position.
 *
 * Any other answer than those four statuses, or an `ahead` without a count,
 * is malformed and throws. The caller reads every status it does not know as
 * `stale`, so an unexpected value would otherwise turn into "pin trails"
 * advice that nothing measured.
 */
export async function fetchPinPosition(repoUrl, releaseSha, pinSha, { fetchImpl = fetch } = {}) {
  const slug = repoSlug(repoUrl);
  if (typeof releaseSha !== 'string' || !SHA_RE.test(releaseSha)) {
    throw new Error(`invalid release SHA: ${JSON.stringify(releaseSha)}`);
  }
  if (typeof pinSha !== 'string' || !SHA_RE.test(pinSha)) {
    throw new Error(`invalid pin SHA: ${JSON.stringify(pinSha)}`);
  }
  const cmp = await ghJson(`${GITHUB_API}/repos/${slug}/compare/${releaseSha}...${pinSha}`, fetchImpl);
  if (!cmp) throw new Error(`pinned commit ${String(pinSha).slice(0, 10)} not found in ${slug}`);
  if (!cmp.status) throw new Error(`malformed compare response for ${slug}: no status`);
  if (!PIN_POSITIONS.has(cmp.status)) {
    throw new Error(`malformed compare response for ${slug}: unknown status ${JSON.stringify(cmp.status)}`);
  }
  if (cmp.status === 'ahead') {
    if (!Number.isInteger(cmp.ahead_by)) {
      throw new Error(`malformed compare response for ${slug}: ahead with no ahead_by count`);
    }
    if (cmp.ahead_by < 1) {
      throw new Error(`malformed compare response for ${slug}: ahead with non-positive ahead_by count (${cmp.ahead_by})`);
    }
  }
  return { status: cmp.status, aheadBy: cmp.ahead_by };
}

/**
 * Compare every registry pin against its plugin's latest published release.
 *
 * Statuses are deliberately five, not two: `no-release` (the author never cut
 * one) is a legitimate resting state and must not read as drift; `ahead` (the
 * pin is a commit after the latest release, usually a tag with no release
 * published for it) is not drift either, since bumping it would move the pin
 * backwards; and `error` must never collapse into `fresh` — a lookup that
 * failed is the one outcome that looks identical to a clean result while
 * proving nothing.
 *
 * The compare request is made only when the SHAs differ, so a fresh pin costs
 * nothing extra.
 *
 * `position` is where the pin sits against the release (`identical`, `ahead`,
 * `behind` or `diverged`), or null when there was no release to compare with
 * or the lookup failed.
 *
 * @returns {Promise<Array<{id, name, repo, pinnedSha, pinnedVersion, status, position, releaseTag, releaseSha, detail}>>}
 */
export async function checkRegistryFreshness(root, { fetchRelease = fetchLatestRelease, comparePin = fetchPinPosition } = {}) {
  const out = [];
  for (const e of loadRegistry(root).plugins) {
    const row = {
      id: e.id, name: e.name, repo: e.repo,
      pinnedSha: e.sha, pinnedVersion: e.version,
      status: 'error', position: null, releaseTag: null, releaseSha: null, detail: '',
    };
    try {
      const rel = await fetchRelease(e.repo);
      if (!rel) { row.status = 'no-release'; row.detail = 'no published release to compare against'; }
      else {
        row.releaseTag = rel.tag; row.releaseSha = rel.sha;
        const same = String(rel.sha).toLowerCase() === String(e.sha).toLowerCase();
        if (same) { row.status = 'fresh'; row.position = 'identical'; row.detail = `pinned at ${rel.tag}`; }
        else {
          const pos = await comparePin(e.repo, rel.sha, e.sha);
          row.position = pos.status;
          if (pos.status === 'ahead') {
            row.status = 'ahead';
            row.detail = `pin is ${pos.aheadBy} commit${pos.aheadBy === 1 ? '' : 's'} after ${rel.tag}, the latest published release`;
          } else if (pos.status === 'identical') {
            row.status = 'fresh'; row.detail = `pinned at ${rel.tag}`;
          } else {
            row.status = 'stale';
            row.detail = pos.status === 'diverged' ? `pin diverged from ${rel.tag}` : `pin trails ${rel.tag}`;
          }
        }
      }
    } catch (err) {
      row.status = 'error';
      row.detail = err && err.message ? err.message : String(err);
    }
    out.push(row);
  }
  return out;
}

const USAGE = `Usage: node validate-plugin-registry.mjs [--deep] [--only <ids>] [--check-stale]

Checks the plugin registry (plugins-registry/<id>.json) for shape and uniqueness,
without network access. Exits 1 when it finds a problem.
  --deep         also clone each entry at its pinned SHA (network) and audit it
  --only <ids>   with --deep, audit only these comma-separated entry ids and
                 report the others as skipped (PR runs, #10674)
  --check-stale  also compare each pin with the plugin's latest release (network)`;

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  // Reject unexpected positionals before validateFlags can exit 0 on --help,
  // and let validateFlags catch typos like `--depp` or `--check-stlae`.
  // The operand of --only is a value, not a positional.
  const positionals = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (typeof a !== 'string') continue;
    if (a === '--only') { i++; continue; }
    if (!a.startsWith('-')) positionals.push(a);
  }
  if (positionals.length > 0) {
    console.error(`Error: unexpected argument(s): ${positionals.join(', ')}. Run with --help for usage.`);
    process.exit(1);
  }
  validateFlags(args, ['--deep', '--only', '--check-stale', '--help', '-h'], USAGE, { valueFlags: ['--only'], requireOperand: true });
  const root = process.cwd();
  const deep = hasFlag(args, '--deep');
  const checkStale = hasFlag(args, '--check-stale');
  const onlyRaw = flagValue(args, '--only');
  const only = onlyRaw === undefined ? null : new Set(String(onlyRaw).split(',').map(s => s.trim()).filter(Boolean));
  if (only && only.size === 0) {
    console.error('Error: --only requires at least one registry id');
    process.exit(1);
  }
  const problems = validateRegistry(root);
  let audited = 0;
  // --deep: clone each entry at its pinned SHA + statically validate it (no
  // plugin code is executed). Used by the registry-validate CI in a sandbox.
  // With --only, entries the PR did not add or change are reported as skipped
  // instead of failing the run: a broken entry already on main belongs to the
  // scheduled full audit, not to an unrelated PR (#10674).
  if (deep && problems.length === 0) {
    const { auditRegistryEntry } = await import('./plugin-install.mjs');
    for (const e of loadRegistry(root).plugins) {
      if (only && !only.has(e.id)) {
        console.log(`– ${e.name}: deep audit skipped (not changed by this PR)`);
        continue;
      }
      audited++;
      const warn = (w) => console.log(`⚠ ${e.name}: ${w}`);
      for (const p of auditRegistryEntry(e.repo, e.sha, e.id, warn)) problems.push(`${e.name}: ${p}`);
    }
  }
  // --check-stale: compare each pin against the plugin's latest published
  // release. Runs on a SCHEDULE, not on pull_request — the event that makes a
  // pin stale (a plugin cutting a release) touches nothing in this repo, so a
  // PR-triggered check would never once fire.
  if (checkStale && problems.length === 0) {
    const rows = await checkRegistryFreshness(root);
    const mark = { fresh: '✓', ahead: '↑', stale: '✗', 'no-release': '–', error: '!' };
    for (const r of rows) {
      console.log(`${mark[r.status] || '?'} ${(r.id || '?').padEnd(20)} ${r.status.padEnd(11)} pin=${String(r.pinnedSha).slice(0, 10)} ${r.detail}`);
    }
    const stale = rows.filter(r => r.status === 'stale');
    const errored = rows.filter(r => r.status === 'error');
    for (const r of stale) problems.push(`${r.name || r.id}: pin ${String(r.pinnedSha).slice(0, 10)} ${r.position === 'diverged' ? 'diverged from' : 'trails'} release ${r.releaseTag} (${String(r.releaseSha).slice(0, 10)}) — bump plugins-registry/${r.id}.json`);
    // An unreachable repo fails the run rather than passing quietly. A check
    // that cannot see is not a check that found nothing.
    // releaseTag is set only once the release lookup succeeded, so an error with
    // one came from comparing the pin against that release.
    for (const r of errored) {
      const what = r.releaseTag ? `could not compare the pin with release ${r.releaseTag}` : 'could not resolve latest release';
      problems.push(`${r.name || r.id}: ${what} — ${r.detail}`);
    }
  }
  if (problems.length) { for (const p of problems) console.error(`✗ ${p}`); process.exit(1); }
  console.log(`✓ plugin registry is valid${deep ? (only ? ` (deep: ${audited} changed ${audited === 1 ? 'entry' : 'entries'} cloned + audited)` : ' (deep: all entries cloned + audited)') : ''}`); process.exit(0);
}
