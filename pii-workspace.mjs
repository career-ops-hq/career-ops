#!/usr/bin/env node
// pii-workspace.mjs — redact and restore PII across local workspace files.

import fs from 'node:fs';
import path from 'node:path';
import {
  readPrivacyConfig,
  getPrivacyConfigPath,
  loadPrivacyGuard,
  CATEGORY,
  MIN_DIGITS_RUN,
  configuredTextPattern,
} from './lib/privacy-guard.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { acquireDirLock, releaseOrWarn } from './lib/dir-lock.mjs';
import { canonicalLockPath } from './lib/lock-path.mjs';
import { walkTree } from './lib/walk-tree.mjs';
import {
  readUserText,
  replaceUserFile,
  writeFileAtomic,
} from './tracker-utils.mjs';

// Every user file that holds profile facts an agent reads. article-digest.md and
// data/career-profile.yml carry the same employers, schools and project names as
// cv.md, so leaving them out left those values readable after a scrub (#8317).
// modes/_brief.md opens with the candidate's name and location, and triage reads
// it in place of cv.md. config/privacy.yml `workspace_files:` adds the user's own files.
const USER_FILES = ['cv.md', 'config/profile.yml', 'modes/_profile.md', 'modes/_brief.md', 'article-digest.md', 'data/career-profile.yml'];
const TOKEN_MAP_NAME = '.pii-token-map.json';
// Status reads only text files this size or smaller when it looks for configured values.
const STATUS_MAX_BYTES = 2 * 1024 * 1024;
const STATUS_TEXT_EXT = new Set(['.md', '.yml', '.yaml', '.json', '.jsonl', '.tsv', '.csv', '.txt', '.tex', '.html']);
const STATUS_SKIP_DIRS = new Set(['.git', 'node_modules']);

const USAGE = `Usage: node pii-workspace.mjs <scrub|restore|status>

Commands:
  scrub    Replace configured PII in user files with stable tokens,
           saving the reverse mapping to ${TOKEN_MAP_NAME}.
  restore  Restore real values from ${TOKEN_MAP_NAME} into user files
           and remove the map once restored.
  status   Report whether user files contain tokens, and list every text
           file under the data root that still holds a configured value
           (path and count only, never the value).

User files: ${USER_FILES.join(', ')}, plus the paths listed under
workspace_files: in config/privacy.yml (relative to the data root).

PII_TOKEN_MAP=/path/outside/the/data/root.json keeps the token map, which
holds every real value, out of the folder a CLI agent works in.
`;

const root = getCareerOpsRoot();
const tokenMapPath = process.env.PII_TOKEN_MAP?.trim()
  ? path.resolve(process.env.PII_TOKEN_MAP.trim())
  : path.join(root, TOKEN_MAP_NAME);

/** True when `target` is `dir` itself or inside it ("..notes" is a child, not a parent). */
function isInside(dir, target) {
  const rel = path.relative(dir, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** True when `rel` is the token map under another name (a symbolic link to it). */
function isTokenMapAlias(rel) {
  try {
    return canonicalLockPath(path.resolve(root, rel)) === canonicalLockPath(tokenMapPath);
  } catch {
    return false;
  }
}

/**
 * True when `rel` resolves inside the data root once symbolic links are
 * followed, the way replaceUserFile() follows them. A path that does not exist
 * yet is judged by its nearest existing folder, so `notes/me.md` under a `notes`
 * link to another folder is outside.
 */
function resolvesInsideRoot(rel) {
  let p = path.resolve(root, rel);
  for (;;) {
    try {
      return isInside(canonicalLockPath(root), canonicalLockPath(p));
    } catch (err) {
      if (err.code !== 'ENOENT' || path.dirname(p) === p) return false;
      p = path.dirname(p);
    }
  }
}

/**
 * The files scrub, restore and status work on: the defaults, the config's
 * workspace_files, and (for restore) every file the map says it tokenized, so a
 * file dropped from the config is still restored. `refused` lists the map's
 * entries that are skipped, because their tokens still need the map.
 */
function workspaceFiles(config, map) {
  // A link to the token map is never a workspace file, whatever its name: scrub
  // would read the map and rewrite it as a file. Each one is reported once.
  const aliases = new Set();
  const isAlias = (rel, label) => {
    if (!isTokenMapAlias(rel)) return false;
    if (!aliases.has(rel)) console.warn(`[privacy] WARNING: ${label} "${rel}" is the token map; skipped.`);
    aliases.add(rel);
    return true;
  };
  const files = USER_FILES.filter((f) => !isAlias(f, 'default file'));
  // Paths the user listed: a missing one is reported, a missing default is not.
  const listed = new Set();
  const refused = new Set();
  // Every extra path, from the config or from a token map, stays inside the data
  // root and is never the token map itself: restore writes to these paths.
  const add = (f, source) => {
    if (typeof f !== 'string') return;
    const refuse = () => { if (source === 'token map __files__') refused.add(f); };
    const rel = path.posix.normalize(f.replace(/\\/g, '/'));
    if (path.isAbsolute(f) || rel === '.' || rel === '..' || rel.startsWith('../') || rel === TOKEN_MAP_NAME
        || path.resolve(root, rel) === tokenMapPath) {
      console.warn(`[privacy] WARNING: ${source} entry "${f}" is not a file inside the data root; skipped.`);
      refuse();
      return;
    }
    if (isAlias(rel, `${source} entry`)) {
      refuse();
      return;
    }
    if (source === 'workspace_files') listed.add(rel);
    if (files.includes(rel)) return;
    // The default files may be links on purpose (a cv.md kept elsewhere); an
    // extra path must not reach outside the data root through one.
    if (!resolvesInsideRoot(rel)) {
      console.warn(`[privacy] WARNING: ${source} entry "${f}" leads outside the data root through a symbolic link; skipped.`);
      listed.delete(rel);
      refuse();
      return;
    }
    files.push(rel);
  };
  for (const f of config?.workspaceFiles ?? []) add(f, 'workspace_files');
  for (const f of Array.isArray(map?.__files__) ? map.__files__ : []) add(f, 'token map __files__');
  return { files, listed, refused };
}

/**
 * Text files under the data root that still contain a configured value, as
 * [{file, count}]: each text value match counts once, and each line holding a
 * configured number (matched as the guard matches it) counts once. Never
 * returns the values themselves. walkTree() skips
 * symlinks and nested checkouts; this also skips .git, node_modules, the token
 * map, other file types, files over STATUS_MAX_BYTES and the absolute paths in
 * `skip` (the privacy config, which holds the values by design). A file saved as
 * UTF-16 cannot be searched: its path is added to the `unread` set.
 */
function findReadableValues(guard, dataRoot = root, { skip = [], unread = new Set() } = {}) {
  const skipped = new Set(skip.map((f) => path.resolve(f)));
  const values = [...(guard?.textValues ?? [])].filter((v) => v.length >= 5);
  const numbers = (guard?.digitStrings?.size ?? 0) + (guard?.digitRuns?.size ?? 0) > 0;
  if (values.length === 0 && !numbers) return [];
  const res = values.map((v) => new RegExp(configuredTextPattern(v), 'gi'));
  const found = [];
  const files = walkTree(dataRoot, {
    skip: (entry) => entry.isDirectory() && STATUS_SKIP_DIRS.has(entry.name),
  });
  for (const full of files) {
    const name = path.basename(full);
    if (full === tokenMapPath || name === TOKEN_MAP_NAME || skipped.has(path.resolve(full))) continue;
    if (!STATUS_TEXT_EXT.has(path.extname(name).toLowerCase())) continue;
    const file = path.relative(dataRoot, full).split(path.sep).join('/');
    let text;
    try {
      if (fs.statSync(full).size > STATUS_MAX_BYTES) continue;
      text = readUserText(file, fs.readFileSync(full));
    } catch (err) {
      if (err.code === 'NOT_UTF8') unread.add(file);
      continue;
    }
    let count = res.reduce((n, re) => n + (text.match(re)?.length ?? 0), 0);
    // Line by line, so digits from unrelated lines never join into a match.
    if (numbers) {
      for (const line of text.split('\n')) {
        if (line.replace(/\D/g, '').length < MIN_DIGITS_RUN) continue;
        if (guard.inspect(line).some((f) => f.category === CATEGORY.CONFIGURED_NUMBER)) count++;
      }
    }
    if (count > 0) found.push({ file, count });
  }
  return found.sort((a, b) => a.file.localeCompare(b.file));
}

/** Escape a literal so it can be used inside a RegExp. */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const METADATA_KEYS = new Set(['__files__', '__restored__']);
const isTokenKey = (k) => !METADATA_KEYS.has(k);
/** A token that ends in its number, so a digit right after it would read as part of it. */
const isNumericToken = (k) => /^PRIVACY_VALUE_\d+$/.test(k);

/** True when `token` itself stands in `text`, not a longer token that starts with it. */
function holdsToken(text, token) {
  if (isNumericToken(token)) return new RegExp(`${token}(?!\\d)`).test(text);
  if (/^PRIVACY_VALUE_\d+_$/.test(token)) return text.includes(token);
  return new RegExp(`\\b${escapeRe(token)}\\b`).test(text);
}

function loadTokenMap(explicitPath) {
  const mapPath = explicitPath ?? tokenMapPath;
  if (!fs.existsSync(mapPath)) return {};
  try {
    const raw = fs.readFileSync(mapPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`invalid token map structure in ${mapPath}`);
    }
    return parsed;
  } catch (err) {
    throw new Error(`Error reading token map at ${mapPath}: ${err.message}`);
  }
}

function saveTokenMap(map, explicitPath) {
  const mapPath = explicitPath ?? tokenMapPath;
  writeFileAtomic(mapPath, JSON.stringify(map, null, 2), { mode: 0o600 });
}

/**
 * Replace each configured text value in `text` with a stable token.
 * `map` is token -> real value and is merged across files.
 */
function scrub(text, guard, map) {
  let out = text;
  let maxIndex = 0;
  for (const token of Object.keys(map)) {
    const match = token.match(/PRIVACY_VALUE_(\d+)/);
    if (match) {
      const n = Number(match[1]);
      if (n > maxIndex) maxIndex = n;
    }
  }
  for (const match of text.matchAll(/PRIVACY_VALUE_(\d+)/g)) {
    const n = Number(match[1]);
    if (n > maxIndex) maxIndex = n;
  }
  let index = maxIndex;

  // Every match is found in the original text, never in text an earlier value
  // already replaced, so a configured value cannot match inside a token
  // ("value" inside PRIVACY_VALUE_1). Spans taken by existing tokens and by
  // longer values are skipped; replacements are spliced in at the end.
  const taken = [];
  const overlaps = (start, end) => taken.some((s) => start < s.end && s.start < end);

  const legacyTokens = Object.keys(map)
    .filter((k) => isTokenKey(k) && !/^PRIVACY_VALUE_\d+$/.test(k))
    .sort((a, b) => b.length - a.length);
  const tokenRe = new RegExp([...legacyTokens.map(escapeRe), 'PRIVACY_VALUE_\\d+'].join('|'), 'g');
  for (const m of text.matchAll(tokenRe)) {
    taken.push({ start: m.index, end: m.index + m[0].length, token: null });
  }

  const sortedValues = [...guard.textValues].sort((a, b) => b.length - a.length).filter((v) => v.length >= 5);
  const patterns = sortedValues.map((value) => new RegExp(configuredTextPattern(value), 'gi'));
  let order = 0;
  const rejected = [];
  patterns.forEach((re) => {
    let m;
    while ((m = re.exec(text)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      // Every search resumes one character after the match start, so an
      // occurrence that starts inside an earlier one is still found: with
      // "Alex Kim Alex", the text "Alex Kim Alex Kim Alex" holds two. One that
      // overlaps a span already taken is rejected and handled by the merge below.
      re.lastIndex = start + 1;
      if (overlaps(start, end)) {
        rejected.push({ start, end });
        continue;
      }
      taken.push({ start, end, value: true, order: order++ });
    }
  });

  // A shorter value can overlap a longer one taken first and reach past it:
  // with "Candidate is Jordan" and "Jordan Placeholder", skipping the name left
  // "Placeholder" readable. Only a match the pass above rejected can be left
  // partly readable: one whose non-whitespace text the value spans do not all
  // cover is merged with the spans it overlaps into one span. A match that
  // touches an existing token is left alone, since a token cannot be split.
  if (rejected.length > 0) {
    // Both lists hold non-overlapping spans, so sorted by start they are sorted
    // by end too, and the first span ending after a position is a binary search.
    const byStart = (a, b) => a.start - b.start;
    const valueSpans = taken.filter((sp) => sp.value).sort(byStart);
    const tokenSpans = taken.filter((sp) => !sp.value).sort(byStart);
    const overlapping = (spans, start, end) => {
      let lo = 0;
      let hi = spans.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (spans[mid].end > start) hi = mid;
        else lo = mid + 1;
      }
      const out = [];
      for (let i = lo; i < spans.length && spans[i].start < end; i++) out.push(spans[i]);
      return out;
    };
    const coversAll = (start, end, spans) => {
      let at = start;
      for (const sp of spans) {
        if (sp.start > at && /\S/.test(text.slice(at, sp.start))) return false;
        at = Math.max(at, sp.end);
      }
      return at >= end || !/\S/.test(text.slice(at, end));
    };
    const exposed = rejected.filter(({ start, end }) =>
      overlapping(tokenSpans, start, end).length === 0 && !coversAll(start, end, overlapping(valueSpans, start, end)));
    if (exposed.length > 0) {
      // One sweep in start order joins every value span and exposed match that
      // overlap into one span, which keeps the order of its earliest value span.
      const merged = [];
      for (const sp of [...valueSpans, ...exposed.map((r) => ({ ...r, value: true, order: Infinity }))].sort(byStart)) {
        const last = merged.at(-1);
        if (last && sp.start < last.end) {
          last.end = Math.max(last.end, sp.end);
          last.order = Math.min(last.order, sp.order);
        } else {
          merged.push({ ...sp });
        }
      }
      taken.length = 0;
      // Appended one at a time: spreading a long list into push() overflows the
      // call stack (a file with 150,000 tokens).
      for (const sp of tokenSpans) taken.push(sp);
      for (const sp of merged) taken.push(sp);
    }
  }

  // Tokens are allocated in the order the spans were first found, longest value
  // first, as they were before merging existed.
  for (const span of taken.filter((sp) => sp.value).sort((a, b) => a.order - b.order)) {
    const matched = text.slice(span.start, span.end);
    // Reuse an existing token only when the spelling and casing match exactly.
    // Right before a digit a token ending in a number cannot be told from a
    // longer one ("PRIVACY_VALUE_1" + "0"), so it gets a closing underscore there.
    // rehydrate() matches such a key literally, ahead of the numeric tokens.
    const beforeDigit = /\d/.test(text[span.end] ?? '');
    const existing = Object.entries(map).find(([k, v]) =>
      isTokenKey(k) && v === matched && !(beforeDigit && /\d$/.test(k)));
    if (existing) {
      span.token = existing[0];
    } else {
      if (!Number.isSafeInteger(index + 1)) {
        throw new RangeError(`Cannot allocate token ID: token index ${index + 1} exceeds Number.MAX_SAFE_INTEGER`);
      }
      // Use an identifier valid as an unquoted YAML scalar (no braces).
      span.token = `PRIVACY_VALUE_${++index}${beforeDigit ? '_' : ''}`;
      map[span.token] = matched;
    }
  }

  for (const span of taken.filter((s) => s.token).sort((a, b) => b.start - a.start)) {
    out = out.slice(0, span.start) + span.token + out.slice(span.end);
  }
  return out;
}

function rehydrate(text, map, restoredTokens = null) {
  if (!map || Object.keys(map).length === 0) return text;

  // Match complete numeric tokens (PRIVACY_VALUE_\d+) and legacy tokens in a
  // single replacement pass over the original text, looking up each exact match
  // in map. Descending length order for legacy tokens prevents shorter tokens
  // corrupting longer ones, and a single pass ensures inserted values are not
  // processed again.
  const extraTokens = Object.keys(map)
    .filter((k) => !/^PRIVACY_VALUE_\d+$/.test(k) && isTokenKey(k))
    .sort((a, b) => b.length - a.length);

  const pattern = new RegExp(
    [...extraTokens.map(escapeRe), 'PRIVACY_VALUE_\\d+'].join('|'),
    'g'
  );

  return text.replace(pattern, (matched) => {
    if (Object.prototype.hasOwnProperty.call(map, matched)) {
      if (restoredTokens) {
        if (Array.isArray(restoredTokens)) {
          restoredTokens.push(matched);
        } else if (typeof restoredTokens.add === 'function') {
          restoredTokens.add(matched);
        }
      }
      return map[matched];
    }
    return matched;
  });
}

async function main() {
  if (process.argv.slice(2).some((a) => a === '--help' || a === '-h')) {
    console.log(USAGE);
    process.exit(0);
  }

  const mode = process.argv[2]; // 'scrub' | 'restore' | 'status'

  if (!mode || !['scrub', 'restore', 'status'].includes(mode)) {
    console.log(`Usage: node pii-workspace.mjs <scrub|restore|status>`);
    process.exit(1);
  }

  let guard = null;
  let config = null;

  if (mode === 'scrub') {
    config = readPrivacyConfig();
    if (config.source === 'empty' || config.source === 'absent') {
      console.log(
        `[privacy] No configured values found (${config.source === 'absent' ? 'config/privacy.yml is absent' : 'config/privacy.yml is empty'}).\n` +
          `          Copy config/privacy.example.yml to config/privacy.yml and fill it in first.\n` +
          `          Path checked: ${getPrivacyConfigPath()}`
      );
      process.exit(1);
    }

    // Use an empty env so scrub mode is never disabled by an outbound LLM bypass.
    guard = loadPrivacyGuard({ config, env: {} });
    const numericCount = (guard.digitStrings?.size ?? 0) + (guard.digitRuns?.size ?? 0);
    const textCount = guard.textValues?.size ?? 0;
    if (textCount === 0 && numericCount === 0) {
      console.error(
        `[privacy] No guardable values loaded. Check config/privacy.yml (minimum text length: 5 characters, 5 digits).`
      );
      process.exit(1);
    }
    if (numericCount > 0) {
      console.warn(
        `[privacy] WARNING: ${numericCount} configured numeric value(s) cannot be tokenized and remain readable.`
      );
    }
  }

  if (mode !== 'scrub') {
    // restore and status work without a config; an unreadable one only loses
    // the extra workspace_files and the readable-value report.
    try {
      config = readPrivacyConfig();
      if (mode === 'status' && config.values.length > 0) guard = loadPrivacyGuard({ config, env: {} });
    } catch (err) {
      console.warn(`[privacy] WARNING: ${err.message}`);
      config = null;
    }
  }

  let lock = null;
  if (mode === 'scrub' || mode === 'restore') {
    lock = await acquireDirLock(`${tokenMapPath}.lock`, {
      timeoutMs: 10_000,
      retryMs: 50,
      staleMs: 30_000,
      createParent: true,
    });
  }

  try {
    const map = loadTokenMap();
    let hasUnresolved = false;
    const restoredTokens = new Set();
    // Files saved as UTF-16. No token or value can be found in one, so it never
    // counts as restored, scrubbed or clean.
    const unread = new Set();

    const { files, listed, refused } = workspaceFiles(config, mode === 'restore' ? map : null);
    for (const file of files) {
      const filePath = path.join(root, file);
      if (!fs.existsSync(filePath)) {
        if (listed.has(file)) console.warn(`[privacy] WARNING: workspace_files entry "${file}" does not exist; skipped.`);
        continue;
      }
      let content;
      try {
        content = readUserText(file, fs.readFileSync(filePath));
      } catch (err) {
        if (err.code !== 'NOT_UTF8') throw err;
        unread.add(file);
        if (mode === 'status') {
          console.log(`[privacy] ${file}: not checked (saved as UTF-16)`);
        } else {
          const skipped = mode === 'scrub' ? 'not scrubbed, any private value in it is still readable' : 'not restored';
          console.warn(`[privacy] WARNING: ${file}: ${skipped}. ${err.message}`);
        }
        continue;
      }

      if (mode === 'scrub') {
        const scrubbed = scrub(content, guard, map);
        if (scrubbed !== content) {
          if (!map.__files__) map.__files__ = [];
          if (!map.__files__.includes(file)) map.__files__.push(file);
          if (Array.isArray(map.__restored__)) {
            map.__restored__ = map.__restored__.filter((t) => !holdsToken(scrubbed, t));
          }
          // Persist the token map immediately before each rewritten file loses its real values.
          saveTokenMap(map);
          replaceUserFile(filePath, scrubbed);
          console.log(`[privacy] ${file}: tokenized`);
        } else {
          console.log(`[privacy] ${file}: no configured text values found (unchanged)`);
        }
      } else if (mode === 'restore') {
        const restored = rehydrate(content, map, restoredTokens);
        if (restored !== content) replaceUserFile(filePath, restored);
        const unresolved = restored.match(/PRIVACY_VALUE_\d+/g);
        if (unresolved && unresolved.length > 0) {
          hasUnresolved = true;
          const unique = [...new Set(unresolved)];
          console.warn(
            `[privacy] WARNING: ${file} still contains ${unique.length} unresolved token(s): ${unique.join(', ')}`
          );
        } else {
          console.log(`[privacy] ${file}: real values restored`);
          let mapDirty = false;
          if (Array.isArray(map.__files__) && map.__files__.includes(file)) {
            map.__files__ = map.__files__.filter((f) => f !== file);
            mapDirty = true;
          }
          if (restoredTokens.size > 0) {
            const prevRestored = new Set(Array.isArray(map.__restored__) ? map.__restored__ : []);
            const beforeSize = prevRestored.size;
            for (const t of restoredTokens) prevRestored.add(t);
            if (prevRestored.size !== beforeSize) {
              map.__restored__ = [...prevRestored];
              mapDirty = true;
            }
          }
          if (mapDirty) saveTokenMap(map);
        }
      } else {
        const mapTokens = Object.keys(map).filter(isTokenKey);
        const hasMapToken = mapTokens.some((t) => holdsToken(content, t));
        const hasTokens = hasMapToken || /PRIVACY_VALUE_|PRIVACY_REDACTED_|CANDIDATE_/.test(content);
        console.log(`[privacy] ${file}: ${hasTokens ? 'contains tokens' : 'no tokens detected'}`);
      }
    }

    if (mode === 'status') {
      if (fs.existsSync(tokenMapPath) && isInside(root, tokenMapPath)) {
        console.warn(
          `[privacy] WARNING: the token map (${TOKEN_MAP_NAME}) is inside the data root, where a CLI agent can read it. ` +
            `Set PII_TOKEN_MAP to a path outside ${root}.`
        );
      }
      if (guard) {
        // The config has to hold the values, and scrub never changes it, so it
        // is named once below instead of listed as a file to fix.
        const configPath = config?.present && config.path ? path.resolve(config.path) : null;
        const readable = findReadableValues(guard, root, { skip: configPath ? [configPath] : [], unread });
        if (readable.length === 0) {
          console.log(unread.size === 0
            ? '[privacy] No configured text value is readable in any text file under the data root.'
            : '[privacy] No configured text value was found in the text files that could be checked.');
        } else {
          console.log(`[privacy] Configured values still readable under the data root (${readable.length} file(s)):`);
          for (const { file, count } of readable) console.log(`  ${file}: ${count}`);
        }
        if (unread.size > 0) {
          console.log(`[privacy] Not checked, because they are saved as UTF-16 ("Unicode") and may hold configured values (${unread.size} file(s)):`);
          for (const file of [...unread].sort()) console.log(`  ${file}`);
          console.log('[privacy] Make a copy of each first, then save it with the encoding UTF-8 and run status again.');
        }
        if (configPath && isInside(root, configPath)) {
          console.log(`[privacy] Not listed: ${path.relative(root, configPath).split(path.sep).join('/')} holds the configured values by design; scrub never changes it.`);
        }
      }
    }

    if (mode === 'scrub' && Object.keys(map).filter(isTokenKey).length > 0) {
      saveTokenMap(map);
    } else if (mode === 'restore') {
      const tokenizedFiles = Array.isArray(map.__files__) ? map.__files__ : [];
      const absentTokenized = tokenizedFiles.filter((f) => !fs.existsSync(path.join(root, f)));
      const allRestored = new Set([
        ...(Array.isArray(map.__restored__) ? map.__restored__ : []),
        ...restoredTokens,
      ]);
      const mapTokens = Object.keys(map).filter(isTokenKey);
      const unrestored = mapTokens.filter((t) => !allRestored.has(t));
      if (refused.size > 0) {
        console.warn(
          `[privacy] WARNING: ${refused.size} tokenized file(s) skipped (${[...refused].join(', ')}); ` +
            `retaining the token map at ${tokenMapPath}, which still holds the real values. ` +
            `Correct the path and run restore again. Delete the token map only if you no longer need it: tokens left in a file cannot be restored without it.`
        );
      } else if (unread.size > 0 && fs.existsSync(tokenMapPath)) {
        console.warn(
          `[privacy] WARNING: ${unread.size} file(s) could not be read (${[...unread].join(', ')}); ` +
            `retaining the token map at ${tokenMapPath}, which still holds the real values. ` +
            `Save them with the encoding UTF-8 and run restore again. Delete the token map only if you no longer need it: tokens left in a file cannot be restored without it.`
        );
      } else if (unrestored.length > 0) {
        console.warn(
          `[privacy] WARNING: ${unrestored.length} token map entry(ies) not restored; retaining ${TOKEN_MAP_NAME}`
        );
      } else if (absentTokenized.length > 0) {
        console.warn(
          `[privacy] WARNING: ${absentTokenized.length} tokenized file(s) absent (${absentTokenized.join(', ')}); retaining ${TOKEN_MAP_NAME}`
        );
      } else if (!hasUnresolved) {
        try {
          if (fs.existsSync(tokenMapPath)) {
            fs.unlinkSync(tokenMapPath);
          }
        } catch (err) {
          if (err.code !== 'ENOENT') {
            console.error(`[privacy] Error removing token map at ${tokenMapPath}: ${err.message}`);
            process.exitCode = 1;
          }
        }
      }
    }
  } finally {
    if (lock) releaseOrWarn(lock);
  }
}

if (isMainModule(import.meta.url)) {
  try {
    await main();
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}

export {
  USER_FILES,
  workspaceFiles,
  findReadableValues,
  TOKEN_MAP_NAME,
  loadTokenMap,
  replaceUserFile,
  saveTokenMap,
  scrub,
  rehydrate,
  isTokenKey,
  main,
};
