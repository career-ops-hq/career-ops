#!/usr/bin/env node
// @ts-check
/**
 * employers-pick.mjs: pick employers from the public registry (employers/boards)
 * and add their boards to portals.yml, where the scanner reads them as always.
 *
 *   node employers-pick.mjs [<name>...] [--name <text>] [--website <domain>]
 *                           [--ats <id>] [--max <n>] [--write] [--json]
 *
 * It reads the registry that ships with the code and your portals.yml, with no
 * network and no AI. By default it only shows what it would add; --write adds
 * it. The scanner (scan.mjs) does not change: the boards reach it as ordinary
 * tracked_companies entries.
 *
 * Retired boards are never picked, and neither are boards on the systems in
 * EXCLUDED_ATS. The writing reuses
 * discover-ats.mjs: the same entry renderer, the same dedupe against portals.yml,
 * the same splice that keeps every comment of the file, the same check of the
 * spliced YAML, and the same portals lock. A linked portals.yml is written
 * through: the link stays. Before replacing the file it leaves a copy next to
 * it (portals.yml.bak-<time>, or the linked file's own name).
 */
import { accessSync, constants as fsConstants, copyFileSync, existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainModule } from './lib/is-main-module.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { asciiFold } from './lib/ascii-fold.mjs';
import { buildBoardUrl, OWN_DOMAIN_ATS } from './lib/ats-board-url.mjs';
import { loadYaml } from './lib/yaml-document.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { replaceUserFile } from './tracker-utils.mjs';
import { withPipelineLock } from './pipeline-lock.mjs';
import { normalizeWebsite } from './seeds/employers-import.mjs';
import { readBoard } from './employers-gap.mjs';
import { blocklistLabel, dedupeAgainstPortals, insertIntoTrackedCompanies, partitionBlacklisted, renderPortalEntry, splicedCorrectly } from './discover-ats.mjs';
import { loadBlacklist } from './scan.mjs';
import { resolveBlocklistPath } from './lib/blocklist-path.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Systems this command never picks from: registry id to display name. Only
 * Rippling has boards in the registry today; the others stay out if they come.
 */
export const EXCLUDED_ATS = Object.freeze({
  rippling: 'Rippling', icims: 'iCIMS', ukg: 'UKG', ultipro: 'UKG', bamboohr: 'BambooHR',
});
// Rippling's terms of use (2-jul-2026) do not allow automated access to its job boards.
const EXCLUDED_WHY = Object.freeze({ rippling: 'its terms of use do not allow automated access' });
const EXCLUDED_NAMES = [...new Set(Object.values(EXCLUDED_ATS))];

export const DEFAULT_MAX = 25;
export const MAX_LIMIT = 100;

/**
 * Every row of a registry directory (boards/<ats>/<initial>.ndjson), retired rows included.
 * A line that does not parse is skipped: the registry validator reports it.
 * @param {string} boardsDir
 * @returns {any[]}
 */
export function loadRegistryRows(boardsDir) {
  const rows = [];
  for (const ats of readdirSync(boardsDir).sort()) {
    const dir = join(boardsDir, ats);
    let files;
    try { files = readdirSync(dir).sort(); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.ndjson')) continue;
      for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { rows.push(JSON.parse(line)); } catch { /* the validator reports broken rows */ }
      }
    }
  }
  return rows;
}

/**
 * A name folded for matching: lowercase, accents off, punctuation as spaces.
 * A name with no Latin letters (CJK, Cyrillic) folds to '' in asciiFold, so it
 * is compared lowercase as written instead.
 * @param {string} s
 */
const foldName = (s) => asciiFold(s) || String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Whether a name matches a query: the query appears in the name at the start
 * of a word, ignoring case and accents. `mistral` and `ai` match «Mistral AI»;
 * `telefonica` matches «Telefónica»; `ai` does not match «Retail».
 * @param {string} name
 * @param {string} query
 */
export function nameMatches(name, query) {
  const q = foldName(query);
  if (!q) return false;
  const n = foldName(name);
  if (!asciiFold(query)) return n.includes(q);
  return ` ${n}`.includes(` ${q}`);
}

/**
 * The filters as given on the command line, checked.
 * @typedef {{names: string[], website?: string, ats?: string}} Filters
 */

/**
 * Whether a row passes every filter (AND). Several names: any of them.
 * @param {any} row
 * @param {Filters} f
 */
export function rowMatches(row, f) {
  if (f.names.length && !f.names.some((q) => nameMatches(row.name, q))) return false;
  if (f.website && normalizeWebsite(String(row.website ?? '')) !== f.website) return false;
  if (f.ats && row.ats !== f.ats) return false;
  return true;
}

/** Stable order: name (case-insensitive, then as written), then careers_url. */
const byNameThenUrl = (/** @type {any} */ a, /** @type {any} */ b) => {
  const cmp = (/** @type {string} */ x, /** @type {string} */ y) => (x < y ? -1 : x > y ? 1 : 0);
  return cmp(a.name.toLowerCase(), b.name.toLowerCase()) || cmp(a.name, b.name) || cmp(a.careers_url, b.careers_url);
};

/**
 * portals.yml entries for the dedupe: tracked_companies and job_boards (one name
 * namespace for the validator), plus each careers_url and api read back to its
 * canonical board, so an entry written on a legacy host or as an API URL still
 * matches the registry's careers_url.
 * @param {any} doc
 */
export function portalEntriesForDedupe(doc) {
  const out = [];
  for (const key of ['tracked_companies', 'job_boards']) {
    for (const e of Array.isArray(doc?.[key]) ? doc[key] : []) {
      if (!e || typeof e !== 'object') continue;
      out.push(e);
      for (const u of [e.careers_url, e.api]) {
        if (typeof u !== 'string') continue;
        const p = readBoard(u.trim());
        if (!('error' in p) && p.careers_url !== u) out.push({ careers_url: p.careers_url });
      }
    }
  }
  return out;
}

/**
 * Sort the registry against the filters and portals.yml. Pure: no file is read.
 * @param {any[]} rows
 * @param {Filters} filters
 * @param {{doc: any, blacklist?: Map<string, any>, providers?: Map<string, any>, resolveProvider?: Function}} ctx
 */
export function plan(rows, filters, { doc, blacklist = new Map(), providers, resolveProvider }) {
  let retired = 0;
  /** @type {Record<string, number>} */
  const termsByAts = {};
  const matched = [];
  for (const r of rows) {
    if (!r || typeof r.name !== 'string' || typeof r.careers_url !== 'string') continue;
    if (!rowMatches(r, filters)) continue;
    if (r.retired === true) { retired++; continue; }
    if (Object.hasOwn(EXCLUDED_ATS, r.ats)) { termsByAts[r.ats] = (termsByAts[r.ats] ?? 0) + 1; continue; }
    matched.push(r);
  }
  matched.sort(byNameThenUrl);

  // The user's do-not-apply list: scan.mjs drops every posting from these anyway.
  const bl = partitionBlacklisted(matched, blacklist, (/** @type {any} */ r) => [r.careers_url, r.website]);

  // Each board must reach the scanner through its own system's provider. Only a
  // row whose careers_url is exactly the canonical URL built from its own
  // coordinates is picked, so a bad registry row cannot point the scanner at
  // another host. Where that URL alone does not resolve to its provider, only an
  // own-domain system (Phenom, SuccessFactors, PeopleSoft) may name it, as
  // portals.yml documents; any other system that does not resolve is left out.
  const noReader = [];
  const candidates = [];
  for (const r of bl.allowed) {
    /** @type {{name: string, careers_url: string, ats: string, provider?: string}} */
    const entry = { name: r.name, careers_url: r.careers_url, ats: r.ats };
    if (buildBoardUrl(r) !== r.careers_url) { noReader.push(entry); continue; }
    if (providers && resolveProvider) {
      const hit = resolveProvider({ name: r.name, careers_url: r.careers_url }, providers, { skipIds: ['local-parser'] });
      const id = hit && !('error' in hit) ? hit.provider.id : null;
      if (id !== r.ats) {
        if (!OWN_DOMAIN_ATS.includes(r.ats) || !providers.has(r.ats)) { noReader.push(entry); continue; }
        entry.provider = r.ats;
      }
    }
    candidates.push(entry);
  }

  // One board at a time against portals.yml, so a board that only shares a
  // name with another match is not reported as already in the file.
  const existing = portalEntriesForDedupe(doc);
  const already = [];
  const notInFile = [];
  for (const c of candidates) (dedupeAgainstPortals([c], existing).fresh.length ? notInFile : already).push(c);
  // Then among themselves: portals.yml keeps one board per company name (two
  // enabled entries with one name collide in the scanner's reporting).
  const { fresh, duplicates: sameName } = dedupeAgainstPortals(notInFile, []);

  return {
    matched: matched.length + Object.values(termsByAts).reduce((a, b) => a + b, 0),
    retired,
    termsByAts,
    blacklisted: bl.blacklisted,
    noReader,
    already,
    sameName,
    fresh,
  };
}

const KNOWN_FLAGS = ['--name', '--website', '--ats', '--max', '--write', '--json', '--help', '-h'];
const VALUE_FLAGS = ['--name', '--website', '--ats', '--max'];
export const USAGE = `Usage: node employers-pick.mjs [<name>...] [--name <text>] [--website <domain>]
                               [--ats <id>] [--max <n>] [--write] [--json]

Pick employers from the registry (employers/boards) and add their boards to
portals.yml. Without --write it only shows what it would add.

Give at least one filter. Several filters must all match.
  <name>...           employer names; a board matches any of them
  --name <text>       employer name, matched at the start of a word,
                      ignoring case and accents ("telefonica" finds "Telefónica")
  --website <domain>  the employer's website, exactly (example.com, without www)
  --ats <id>          one system only (greenhouse, lever, ashby, workday...)

  --max <n>           most boards to add in one run: ${DEFAULT_MAX} by default, ${MAX_LIMIT} at most.
                      With more new boards than that, --write adds nothing.
  --write             add the new boards to portals.yml (a copy of the file is
                      kept next to it as portals.yml.bak-<time>)
  --json              print the result as JSON
  --help, -h          print this and exit

Retired boards are never picked. Neither are boards on ${EXCLUDED_NAMES.slice(0, -1).join(', ')}
or ${EXCLUDED_NAMES.at(-1)}. Boards already in portals.yml, by name or by board, are skipped.
portals.yml is $CAREER_OPS_PORTALS if set, else the one in your data folder.`;

/**
 * Read the command line into filters and options, or a usage error.
 * @param {string[]} args
 * @returns {{error: string, usage?: boolean} | {filters: Filters, max: number, write: boolean, json: boolean}}
 */
export function parseArgs(args) {
  const names = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (VALUE_FLAGS.includes(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    names.push(a);
  }
  /** @type {Filters} */
  const filters = { names: names.map((n) => n.trim()).filter(Boolean) };
  const name = flagValue(args, '--name');
  if (name !== undefined) {
    if (!foldName(name)) return { error: '--name needs some text.' };
    filters.names.push(name.trim());
  }
  const website = flagValue(args, '--website');
  if (website !== undefined) {
    const w = normalizeWebsite(website);
    if (!/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(w)) return { error: `--website needs a domain such as example.com, not "${website}".` };
    filters.website = w;
  }
  const ats = flagValue(args, '--ats');
  if (ats !== undefined) {
    if (!/^[a-z0-9-]+$/i.test(ats.trim())) return { error: `--ats needs a system id such as greenhouse, not "${ats}".` };
    filters.ats = ats.trim().toLowerCase();
  }
  let max = DEFAULT_MAX;
  const maxArg = flagValue(args, '--max');
  if (maxArg !== undefined) {
    if (!/^\d+$/.test(maxArg.trim()) || Number(maxArg) < 1 || Number(maxArg) > MAX_LIMIT) {
      return { error: `--max must be a whole number from 1 to ${MAX_LIMIT}, not "${maxArg}".` };
    }
    max = Number(maxArg);
  }
  if (!filters.names.length && !filters.website && !filters.ats) {
    return { error: 'Give at least one filter: a name, --name, --website or --ats.', usage: true };
  }
  return { filters, max, write: hasFlag(args, '--write'), json: hasFlag(args, '--json') };
}

const plural = (/** @type {number} */ n, /** @type {string} */ one, /** @type {string} */ many) => `${n} ${n === 1 ? one : many}`;
const line = (/** @type {string} */ mark, /** @type {any} */ e) => `  ${mark} ${e.name}  ${e.ats}  ${e.careers_url}${e.provider ? `  (provider: ${e.provider})` : ''}`;
/** Timestamp for the backup's name: ISO 8601 without ':' or '.'. */
export const backupStamp = (/** @type {Date} */ d) => d.toISOString().replace(/[:.]/g, '');

/**
 * The whole command, without process.exit: what to print and the exit code.
 * @param {string[]} args
 * @param {{boardsDir?: string, portalsPath?: string, blacklistPath?: string, providersDir?: string, now?: () => Date}} [deps]
 * @returns {Promise<{code: number, stdout: string, stderr: string}>}
 */
export async function run(args, deps = {}) {
  const out = [];
  const err = [];
  const parsed = parseArgs(args);
  if ('error' in parsed) return { code: 1, stdout: '', stderr: `Error: ${parsed.error}\n${parsed.usage ? USAGE : 'Run with --help for the usage.'}\n` };
  const { filters, max, write, json } = parsed;

  const root = getCareerOpsRoot();
  const boardsDir = deps.boardsDir ?? join(HERE, 'employers', 'boards');
  const portalsPath = deps.portalsPath ?? (process.env.CAREER_OPS_PORTALS || join(root, 'portals.yml'));
  // The list the scanners read, under either name: employers-pick shipped after
  // the rename and still read only data/blacklist.md, so a user who moved to
  // data/blocklist.md had their do-not-apply employers offered back (santifer on
  // #8929).
  const blacklistPath = deps.blacklistPath ?? resolveBlocklistPath(root);
  const now = deps.now ?? (() => new Date());

  if (!existsSync(boardsDir)) return { code: 1, stdout: '', stderr: `Error: the employer registry is not at ${boardsDir}. Update career-ops, then run again.\n` };
  const rows = loadRegistryRows(boardsDir);
  if (filters.ats && !rows.some((r) => r?.ats === filters.ats)) {
    const systems = [...new Set(rows.map((r) => r?.ats).filter(Boolean))].sort();
    return { code: 1, stdout: '', stderr: `Error: no board in the registry is on "${filters.ats}". Systems in the registry: ${systems.join(', ')}.\n` };
  }
  if (!existsSync(portalsPath)) {
    return { code: 1, stdout: '', stderr: `Error: portals.yml not found at ${portalsPath}. Run onboarding first: it creates portals.yml, then pick boards into it.\n` };
  }

  const { loadProviders, resolveProvider } = await import('./providers/_registry.mjs');
  const providers = await loadProviders(deps.providersDir ?? join(HERE, 'providers'));
  const blacklist = loadBlacklist(blacklistPath);
  // With --write, the file a linked portals.yml leads to, looked up once: the
  // read, the copy and the write are all for that file, also when the link
  // changes while this waits for the lock. The lock gets portalsPath, as in
  // discover-ats.mjs, so both make the same lock name from it. It follows the
  // link when it is called, so nothing may wait between this line and that call.
  // `.native` follows a linked folder before a "..", as opening the file does.
  const target = write ? realpathSync.native(portalsPath) : portalsPath;

  /** @returns {{result?: ReturnType<typeof plan>, error?: string, written: boolean, refused: boolean, backup: string|null, pending: string}} */
  const step = () => {
    const text = readFileSync(target, 'utf8');
    let doc;
    try { doc = text.trim() ? loadYaml(text) : {}; } catch (e) {
      return { error: `portals.yml at ${portalsPath} is not valid YAML (${String(/** @type {any} */ (e)?.message ?? e).split('\n')[0]}). Fix it, then run again.`, written: false, refused: false, backup: null, pending: '' };
    }
    const result = plan(rows, filters, { doc, blacklist, providers, resolveProvider });
    const snippets = result.fresh.map((e) => renderPortalEntry({ name: e.name, careers_url: e.careers_url, ...(e.provider ? { provider: e.provider } : {}) }));
    if (!write || !result.fresh.length) return { result, written: false, refused: false, backup: null, pending: '' };
    if (result.fresh.length > max) return { result, written: false, refused: true, backup: null, pending: '' };
    const before = Array.isArray(doc?.tracked_companies) ? doc.tracked_companies.length : 0;
    const next = insertIntoTrackedCompanies(text, snippets);
    if (!splicedCorrectly(next, before + result.fresh.length)) return { result, written: false, refused: false, backup: null, pending: snippets.join('') };
    try { accessSync(target, fsConstants.W_OK); } catch {
      return { error: `${target} is not writable, so nothing was added. Make it writable, then run again.`, written: false, refused: false, backup: null, pending: '' };
    }
    let backup = null;
    if (text.length) {
      backup = `${target}.bak-${backupStamp(now())}`;
      copyFileSync(target, backup, fsConstants.COPYFILE_EXCL);
    }
    replaceUserFile(target, next);
    return { result, written: true, refused: false, backup, pending: '' };
  };
  const res = write ? await withPipelineLock(portalsPath, step) : step();
  if (res.error || !res.result) return { code: 1, stdout: '', stderr: `Error: ${res.error}\n` };
  const r = res.result;
  const termsAts = Object.keys(r.termsByAts).sort();
  const termsCount = Object.values(r.termsByAts).reduce((a, b) => a + b, 0);
  const strip = (/** @type {any} */ e) => ({ name: e.name, ats: e.ats, careers_url: e.careers_url, ...(e.provider ? { provider: e.provider } : {}) });

  if (json) {
    out.push(JSON.stringify({
      filters, max, portals_path: portalsPath,
      matched: r.matched,
      already_in_portals: r.already.map(strip),
      new: r.fresh.map(strip),
      written: res.written,
      refused: res.refused,
      backup: res.backup,
      left_out: {
        terms: termsCount, terms_ats: termsAts,
        retired: r.retired,
        blacklisted: r.blacklisted.map((b) => b.name),
        same_name: r.sameName.map(strip),
        no_reader: r.noReader.map(strip),
      },
      ...(res.pending ? { pending_entries: res.pending } : {}),
    }, null, 2));
  } else {
    const n = r.fresh.length;
    const head = [r.matched ? `${plural(r.matched, 'board matches', 'boards match')}.` : 'No board in the registry matches.'];
    if (r.already.length) head.push(`${r.already.length} ${r.already.length === 1 ? 'is' : 'are'} already in portals.yml.`);
    if (res.written) head.push(`${n} added to portals.yml.`);
    else if (n === 0) head.push(r.matched ? `Nothing to add.${write ? ' portals.yml is unchanged.' : ''}` : '');
    else if (n > max) head.push(`${n} would be added: more than --max ${max}.`);
    else if (write) head.push(`${n} would be added.`);
    else head.push(`${n} would be added (run again with --write).`);
    out.push(head.filter(Boolean).join(' '));
    for (const ats of termsAts) out.push(`Left out ${plural(r.termsByAts[ats], 'board', 'boards')} on ${EXCLUDED_ATS[ats]}${EXCLUDED_WHY[ats] ? `: ${EXCLUDED_WHY[ats]}` : ''}.`);
    if (r.blacklisted.length) out.push(`Left out ${plural(r.blacklisted.length, 'board', 'boards')} on your blocklist (${blocklistLabel(blacklistPath, root)}).`);
    if (r.sameName.length) out.push(`Left out ${plural(r.sameName.length, 'board', 'boards')} that share a name with another match: portals.yml keeps one board per name.`);
    if (r.noReader.length) out.push(`Left out ${plural(r.noReader.length, 'board', 'boards')} on a system the scanner cannot read.`);
    if (r.already.length) { out.push('', 'Already in portals.yml:'); for (const e of r.already.slice(0, max)) out.push(line('=', e)); if (r.already.length > max) out.push(`  ...and ${r.already.length - max} more`); }
    if (n) { out.push('', res.written ? 'Added:' : 'Would be added:'); for (const e of r.fresh.slice(0, max)) out.push(line('+', e)); if (n > max) out.push(`  ...and ${n - max} more`); }
    if (r.sameName.length) { out.push('', 'Left out, same name as a board above:'); for (const e of r.sameName.slice(0, max)) out.push(line('-', e)); if (r.sameName.length > max) out.push(`  ...and ${r.sameName.length - max} more`); }
    if (res.written) out.push('', `portals.yml: ${portalsPath}`, ...(res.backup ? [`Copy of the previous file: ${res.backup}`] : []), 'The next scan reads the new boards.');
    else if (n > max && !write) out.push('', `Narrow the filter, or raise --max (${MAX_LIMIT} at most), before --write.`);
  }
  if (res.refused) {
    err.push(`Not written: ${r.fresh.length} boards would be added, more than --max ${max}. Narrow the filter, or raise --max (${MAX_LIMIT} at most). portals.yml is unchanged.`);
    return { code: 1, stdout: out.join('\n') + '\n', stderr: err.join('\n') + '\n' };
  }
  if (write && r.fresh.length && !res.written) {
    err.push('Not written: adding these entries would not leave portals.yml as valid YAML. The file is unchanged. Add them by hand:', res.pending);
    return { code: 1, stdout: out.join('\n') + '\n', stderr: err.join('\n') + '\n' };
  }
  return { code: 0, stdout: out.join('\n') + '\n', stderr: '' };
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  // Before any work: unknown flags, a missing operand, and --help/-h.
  validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });
  const r = await run(args).catch((e) => ({ code: 1, stdout: '', stderr: `Error: ${e.message}\n` }));
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exitCode = r.code;
}
