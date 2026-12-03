#!/usr/bin/env node
// @ts-check

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMainModule } from '../lib/is-main-module.mjs';

const OUTPUT = 'data-static/employers-stats.json';
const ROSTER = 'data-static/employer-maintainers.txt';
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const DAY_MS = 86_400_000;
const REGENERATE = 'node seeds/employers-stats.mjs --write';

const ROSTER_READ = 'roster: input is unreadable; restore a readable maintainer roster.';
const ROSTER_LOGIN = 'roster: invalid login; use one ASCII GitHub login per line.';
const ROSTER_EMPTY = 'roster: no logins; list at least one project account.';
const MANIFEST_READ = 'manifest: input is unreadable; restore readable JSON manifests.';
const MANIFEST_JSON = 'manifest: invalid JSON; provide a JSON object in each manifest.';
const MANIFEST_OBJECT = 'manifest: expected an object; provide a JSON object in each manifest.';
const MANIFEST_ID = 'manifest: id differs from the filename stem; make them match.';
const MANIFEST_LOGIN = 'manifest: invalid contributor; provide an ASCII GitHub login.';
const MANIFEST_DATE = 'manifest: invalid date; use a real YYYY-MM-DD date.';
const MANIFEST_UNLINKED = 'manifest: no linked rows; restore its rows or remove the manifest.';
const MANIFEST_COUNT = 'manifest: incorrect rows count; count all linked rows, including retired rows.';
const ROW_READ = 'row: input is unreadable; restore readable board files.';
const ROW_JSON = 'row: invalid JSON; provide one JSON object per board line.';
const ROW_OBJECT = 'row: expected an object; provide one JSON object per board line.';
const ROW_LINK = 'row: unknown contribution; link every row to an existing manifest.';
const ROW_DATE = 'row: invalid added date; use a real YYYY-MM-DD date.';
const STALE_OUTPUT = `${OUTPUT}: missing, unreadable or stale; run ${REGENERATE}`;

class StatsError extends Error {}

/** @param {unknown} value */
function isLogin(value) {
  return typeof value === 'string' && LOGIN.test(value);
}

/** @param {unknown} value @param {string} diagnostic */
function utcDay(value, diagnostic) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new StatsError(diagnostic);
  const day = Date.parse(`${value}T00:00:00.000Z`);
  // The parser can normalize an impossible day into the next month.
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== value) {
    throw new StatsError(diagnostic);
  }
  return day;
}

/**
 * Replace raw filesystem and parser exceptions before they can expose input text.
 * @template T
 * @param {() => T} read
 * @param {string} diagnostic
 * @returns {T}
 */
function readInput(read, diagnostic) {
  try {
    return read();
  } catch {
    throw new StatsError(diagnostic);
  }
}

/** @param {string} text */
function lines(text) {
  return text.split(/\r?\n/).filter((line) => line.length > 0).sort();
}

/** @param {string} rootDir */
function readMaintainers(rootDir) {
  const text = readInput(() => readFileSync(join(rootDir, ROSTER), 'utf8'), ROSTER_READ);
  const roster = new Set();
  for (const line of lines(text)) {
    const login = line.split('#', 1)[0].trim();
    if (!login) continue;
    if (!isLogin(login)) throw new StatsError(ROSTER_LOGIN);
    roster.add(login.toLowerCase());
  }
  if (roster.size === 0) throw new StatsError(ROSTER_EMPTY);
  return roster;
}

/**
 * Compute the public figures from the roster, board rows and contribution manifests.
 * Reads the supplied registry without changing it or consulting the clock.
 * @param {string} rootDir - Directory containing employers/ and data-static/.
 * @throws {Error} A fixed diagnostic when an input violates a stats rule.
 */
export function computeEmployerStats(rootDir) {
  const maintainers = readMaintainers(rootDir);
  const manifestDir = join(rootDir, 'employers', 'contributions');
  const boardDir = join(rootDir, 'employers', 'boards');
  const manifests = new Map();

  for (const file of readInput(() => readdirSync(manifestDir), MANIFEST_READ).sort()) {
    if (!file.endsWith('.json')) continue;
    const text = readInput(() => readFileSync(join(manifestDir, file), 'utf8'), MANIFEST_READ);
    const manifest = readInput(() => JSON.parse(text), MANIFEST_JSON);
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new StatsError(MANIFEST_OBJECT);
    if (manifest.id !== file.slice(0, -5)) throw new StatsError(MANIFEST_ID);
    if (!isLogin(manifest.contributor)) throw new StatsError(MANIFEST_LOGIN);
    utcDay(manifest.date, MANIFEST_DATE);
    manifests.set(manifest.id, {
      contributor: manifest.contributor.toLowerCase(),
      date: manifest.date,
      declaredRows: manifest.rows,
      linkedRows: 0,
      activeRows: 0,
    });
  }

  /** @type {Map<number, number>} */
  const activeByDay = new Map();
  let latestDay = -Infinity;
  const boardTypes = readInput(() => readdirSync(boardDir, { withFileTypes: true }), ROW_READ)
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  for (const type of boardTypes) {
    const dir = join(boardDir, type);
    for (const file of readInput(() => readdirSync(dir), ROW_READ).sort()) {
      if (!file.endsWith('.ndjson')) continue;
      const text = readInput(() => readFileSync(join(dir, file), 'utf8'), ROW_READ);
      for (const line of lines(text)) {
        const row = readInput(() => JSON.parse(line), ROW_JSON);
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw new StatsError(ROW_OBJECT);
        const manifest = manifests.get(row.contribution);
        if (!manifest) throw new StatsError(ROW_LINK);
        const day = utcDay(row.added, ROW_DATE);
        // Retirement affects the figures, but the row still belongs to the manifest.
        manifest.linkedRows++;
        if (row.retired === true) continue;
        manifest.activeRows++;
        activeByDay.set(day, (activeByDay.get(day) ?? 0) + 1);
        latestDay = Math.max(latestDay, day);
      }
    }
  }

  const outsideContributors = new Set();
  let rows = 0;
  let batches = 0;
  /** @type {string|null} */
  let since = null;
  for (const manifest of manifests.values()) {
    if (manifest.linkedRows === 0) throw new StatsError(MANIFEST_UNLINKED);
    if (manifest.linkedRows !== manifest.declaredRows) throw new StatsError(MANIFEST_COUNT);
    if (manifest.activeRows === 0 || maintainers.has(manifest.contributor)) continue;
    rows += manifest.activeRows;
    batches++;
    outsideContributors.add(manifest.contributor);
    if (since === null || manifest.date < since) since = manifest.date;
  }

  const asOf = activeByDay.size ? new Date(latestDay).toISOString().slice(0, 10) : null;
  let boardsAdded7d = 0;
  for (let offset = 0; offset < 7; offset++) {
    boardsAdded7d += activeByDay.get(latestDay - offset * DAY_MS) ?? 0;
  }

  return {
    rows,
    batches,
    contributors: outsideContributors.size,
    since,
    as_of: asOf,
    boards_added_7d: boardsAdded7d,
    last_board_added_on: asOf,
  };
}

function main() {
  const args = process.argv.slice(2);
  const [flag] = args;
  if (args.length > 1 || (flag !== undefined && flag !== '--write' && flag !== '--check')) {
    console.error(`${OUTPUT}: invalid arguments; use no flag, --write or --check.`);
    return 1;
  }

  try {
    const root = process.cwd();
    const bytes = Buffer.from(`${JSON.stringify(computeEmployerStats(root), null, 2)}\n`);
    const path = join(root, OUTPUT);
    if (flag === '--write') {
      readInput(() => writeFileSync(path, bytes), `${OUTPUT}: unable to write; restore write access and run ${REGENERATE}.`);
    } else if (flag === '--check') {
      const current = readInput(() => readFileSync(path), STALE_OUTPUT);
      if (!current.equals(bytes)) throw new StatsError(STALE_OUTPUT);
    } else {
      process.stdout.write(bytes);
    }
    return 0;
  } catch (error) {
    console.error(error instanceof StatsError ? error.message : `${OUTPUT}: unable to compute figures; check the registry inputs.`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main();
