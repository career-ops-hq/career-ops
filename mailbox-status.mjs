#!/usr/bin/env node
/**
 * mailbox-status.mjs — optional Gmail labels that show where each application stands.
 *
 * The `mailbox` mode's own labels say what a mail needs from you. This adds the other
 * view, for people who browse their mail by application status: Ongoing, Offers, and
 * Past with Accepted, Rejected or Withdrawn under it. The tracker decides; email text
 * is never read here, and the tracker is never written.
 *
 * Opt-in: off unless config/profile.yml sets mailbox_status_labels.enabled: true, so
 * nobody gets six more labels they did not ask for.
 *
 * Like mailbox.mjs, it never connects to Gmail. `plan` prints label changes, the agent
 * applies them after the user's yes, and `done` records the ones that worked. A thread
 * changes only when its application's status asks for another label than the one
 * recorded, so a label the user moves by hand stays until that status changes.
 *
 * Reads data/applications.md (status) and data/mailbox/state.json (which thread belongs
 * to which tracker row). Writes only data/mailbox/status-labels.json: thread ids,
 * tracker numbers and label names.
 *
 * Config (config/profile.yml):
 *   mailbox_status_labels:
 *     enabled: true                 # off unless set to true
 *     prefix: "career-ops/Status"   # optional: the label they sit under
 *
 * Usage:
 *   node mailbox-status.mjs plan                       label changes, one JSON per line
 *   node mailbox-status.mjs clear                      changes that remove every label set here
 *   node mailbox-status.mjs done --plan <id> <thread> ...
 *                                                      record the changes that were applied
 *   node mailbox-status.mjs link <thread> <tracker #>  say which application a thread is about
 *
 * Exit status: 0 done (also when off), 2 HALT (the input was refused), 1 any other error.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCareerOpsRoot, getProfilePath } from './path-resolver.mjs';
import { writeFileAtomic } from './tracker-utils.mjs';
import { normalizeStatus } from './followup-cadence.mjs';
import { Halt, loadTracker, readState } from './mailbox.mjs';
import { loadYaml } from './lib/yaml-document.mjs';
import { validateFlags, flagValue } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { tryAcquireDirLockSync, releaseOrWarn } from './lib/dir-lock.mjs';

const USAGE = `Usage: node mailbox-status.mjs <command>
  plan                             label changes, one JSON per line (changes nothing in Gmail)
  clear                            changes that remove every label this set
  done --plan <id> <thread> ...    record the changes that were applied
  link <thread> <tracker #>        say which application a thread is about

Opt-in: set config/profile.yml -> mailbox_status_labels.enabled: true.`;

export const DEFAULT_PREFIX = 'career-ops/Status';

/** Where each tracker status (an id in templates/states.yml) goes; null is no label. */
export const PLACE_FOR = Object.freeze({
  evaluated: null,
  speculative: null,
  skip: null,
  applied: 'Ongoing',
  responded: 'Ongoing',
  assessment: 'Ongoing',
  interview: 'Ongoing',
  offer: 'Offers',
  hired: 'Past/Accepted',
  rejected: 'Past/Rejected',
  discarded: 'Past/Withdrawn',
});
const PLACES = [...new Set(Object.values(PLACE_FOR).filter(Boolean))];
const ID = /^[A-Za-z0-9_-]{1,256}$/;

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** The labels for a place. Gmail does not show a child's mail under its parent, so Past is set too. */
export function labelsFor(prefix, place) {
  if (!place) return [];
  return place.startsWith('Past/') ? [`${prefix}/Past`, `${prefix}/${place}`] : [`${prefix}/${place}`];
}

/** `mailbox_status_labels` from the parsed profile. On only when `enabled` is exactly true. */
export function readConfig(profile) {
  const raw = profile?.mailbox_status_labels;
  if (raw == null) return { enabled: false, prefix: DEFAULT_PREFIX };
  if (!isObject(raw)) throw new Error('mailbox_status_labels in config/profile.yml is not a map');
  if (raw.enabled != null && typeof raw.enabled !== 'boolean') throw new Error('mailbox_status_labels.enabled must be true or false');
  const prefix = raw.prefix ?? DEFAULT_PREFIX;
  // Gmail label names stop at 225 characters; the longest place needs 15 of them.
  if (typeof prefix !== 'string' || prefix.length > 200 || !/^[^\s/"\p{C}](?:[^"\p{C}]*[^\s/"\p{C}])?$/u.test(prefix)) {
    throw new Error('mailbox_status_labels.prefix must be a label name without quotes, and without a space or slash at either end');
  }
  return { enabled: raw.enabled === true, prefix };
}

/**
 * The label changes that bring every thread in line with the tracker. Pure.
 *
 * `record.threads[id]` is `{app, labels, unsure, linked}`: the labels known to be on the
 * thread, and those that may or may not be, from a plan whose result was never recorded.
 * With any unsure label the whole target is added again and the rest removed, which is
 * harmless to repeat, so a run that stops half way is repaired by the next one.
 */
export function planChanges({ apps, state, record, prefix }) {
  const rows = new Map();
  for (const [id, t] of Object.entries(state.threads)) if (Number.isInteger(t.app)) rows.set(id, t.app);
  for (const [id, t] of Object.entries(record.threads)) if (t.linked || !rows.has(id)) rows.set(id, t.app);
  const changes = [];
  const unknown = new Set();
  for (const [thread, num] of rows) {
    const matches = apps.filter(a => a.num === num);
    // The row is gone, or two rows carry the number: leave the thread as it is.
    if (matches.length !== 1) continue;
    const status = normalizeStatus(matches[0].status);
    if (!Object.hasOwn(PLACE_FOR, status)) { unknown.add(matches[0].status); continue; }
    const change = changeTo(thread, num, labelsFor(prefix, PLACE_FOR[status]), record.threads[thread], prefix, record.plan?.targets?.[thread]);
    if (change) changes.push(change);
  }
  return { changes, unknown: [...unknown] };
}

/** Every label this can set under `prefix`. */
function allLabels(prefix) {
  return [...new Set(PLACES.flatMap(p => labelsFor(prefix, p)))];
}

/**
 * The change from what is known to be on a thread to `target`, or null. While the
 * target is what was recorded, a label the user moved by hand stays. When it moves,
 * the whole target is added, and every other label under the prefix comes off a
 * thread this has recorded, wherever the user had moved them. Asked again
 * after `notePlan` for the same `open` target, it prints the same change, so a
 * recheck keeps the plan id.
 */
function changeTo(thread, app, target, known, prefix, open) {
  const on = known?.labels ?? [];
  const unsure = known?.unsure ?? [];
  if (!unsure.length && on.length === target.length && on.every(l => target.includes(l))) return null;
  const add = [...target].sort();
  // Labels set here before may have been moved anywhere. A recorded thread may carry
  // them even with none recorded: a plan applied but never recorded, the open one
  // included, can have left one the user then moved. Only the recheck of the open
  // plan, same target, keeps that plan's cleanup: `notePlan` made its removals unsure.
  const recheck = open !== undefined && open.length === target.length && open.every(l => target.includes(l));
  const anywhere = on.length > 0 || (known !== undefined && !recheck);
  const remove = [...new Set([...on, ...unsure, ...(anywhere ? allLabels(prefix) : [])])].filter(l => !target.includes(l)).sort();
  return { thread, app, target, add, remove };
}

/** Changes that take every label set here off again. */
export function clearChanges(record, prefix = DEFAULT_PREFIX) {
  return Object.entries(record.threads).map(([id, t]) => changeTo(id, t.app, [], t, prefix)).filter(Boolean);
}

/**
 * A plan is named by its lines and targets. Asked again before anything changed,
 * `plan` prints the same lines, so the same id: the agent applies a plan only when
 * the recheck shows the id the user approved.
 */
function planId(changes) {
  return createHash('sha256').update(JSON.stringify(changes.map(c => [c.thread, c.target, c.add, c.remove]))).digest('hex').slice(0, 12);
}

/** How many replaced plans `done` still recognises (see noteDone). */
const EARLIER = 10;

/** Keep a printed plan until `done`, and mark its labels unsure: the agent may apply them from now on. */
export function notePlan(record, changes) {
  const threads = { ...record.threads };
  for (const c of changes) {
    const known = threads[c.thread] ?? { labels: [] };
    threads[c.thread] = { ...known, app: c.app, unsure: [...new Set([...(known.unsure ?? []), ...c.add, ...c.remove])] };
  }
  const id = planId(changes);
  // A replaced plan may still be applied by a session that approved it: remember
  // which threads it named, so its `done` marks them for the next plan.
  let earlier = { ...record.earlier };
  const old = record.plan;
  if (old && old.id !== id && Object.keys(old.targets).length) {
    delete earlier[old.id];
    earlier[old.id] = Object.keys(old.targets);
    earlier = Object.fromEntries(Object.entries(earlier).slice(-EARLIER));
  }
  return {
    version: 1, threads, plan: { id, targets: Object.fromEntries(changes.map(c => [c.thread, c.target])) },
    ...(Object.keys(earlier).length && { earlier }),
  };
}

/**
 * Record the threads whose changes were all applied. The others stay unsure, so `plan`
 * prints them again. For a plan that a newer one replaced, its changes landed after
 * the record moved on: every label of those threads becomes unsure, and the next plan
 * sets exactly the right ones. Returns the record and whether the plan was replaced.
 */
export function noteDone(record, id, done, prefix = DEFAULT_PREFIX) {
  const replaced = record.plan?.id !== id;
  const named = replaced ? record.earlier?.[id] : Object.keys(record.plan.targets);
  if (!named) throw new Halt('that is not a plan printed here, or it is too old; run `plan` again and apply what it prints');
  const stray = done.filter(t => !named.includes(t));
  if (stray.length) throw new Halt(`${stray.length} of these threads are not in plan ${id}; nothing was recorded`);
  const threads = { ...record.threads };
  if (replaced) {
    for (const t of new Set(done)) {
      if (!threads[t]) continue;
      const known = threads[t];
      threads[t] = { ...known, unsure: [...new Set([...(known.unsure ?? []), ...known.labels, ...allLabels(prefix)])] };
    }
    const rest = named.filter(t => !done.includes(t));
    const { [id]: _, ...earlier } = record.earlier;
    if (rest.length) earlier[id] = rest;
    return { record: { ...record, threads, ...(Object.keys(earlier).length ? { earlier } : { earlier: undefined }) }, replaced };
  }
  const targets = { ...record.plan.targets };
  for (const t of new Set(done)) {
    const { unsure, ...known } = threads[t];
    threads[t] = { ...known, labels: targets[t] };
    delete targets[t];
  }
  return { record: { ...record, threads, plan: { id, targets } }, replaced };
}

/**
 * Tie a thread to an application by hand: mail from before the mode, or that it matched
 * to no row or the wrong one. Which status labels it carries is not known here, so all
 * of them are unsure and the next plan sets exactly the right one.
 */
export function noteLink(record, thread, app, prefix) {
  const known = record.threads[thread];
  const unsure = [...new Set([...(known?.labels ?? []), ...(known?.unsure ?? []), ...PLACES.flatMap(p => labelsFor(prefix, p))])];
  const { [thread]: _, ...targets } = record.plan?.targets ?? {};
  return {
    ...record,
    threads: { ...record.threads, [thread]: { labels: known?.labels ?? [], app, unsure, linked: true } },
    ...(record.plan && { plan: { ...record.plan, targets } }),
  };
}

export function readRecord(file) {
  if (!existsSync(file)) return { version: 1, threads: {} };
  let r;
  try {
    r = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Halt(`cannot read data/mailbox/status-labels.json: ${err instanceof SyntaxError ? 'not valid JSON' : err.code ?? err.message}`);
  }
  const names = v => Array.isArray(v) && v.every(l => typeof l === 'string');
  const threadOk = t => isObject(t) && Number.isInteger(t.app) && names(t.labels) && (t.unsure === undefined || names(t.unsure));
  const planOk = p => p === undefined || (isObject(p) && typeof p.id === 'string' && isObject(p.targets) && Object.values(p.targets).every(names));
  const earlierOk = e => e === undefined || (isObject(e) && Object.values(e).every(names));
  if (!isObject(r) || r.version !== 1 || !isObject(r.threads) || !Object.values(r.threads).every(threadOk) || !planOk(r.plan) || !earlierOk(r.earlier)
      || !Object.keys(r.plan?.targets ?? {}).every(id => Object.hasOwn(r.threads, id))) {
    throw new Halt('data/mailbox/status-labels.json is not a status label record');
  }
  return r;
}

function loadConfig() {
  // No argument: CAREER_OPS_PROFILE wins, then the data root's profile.
  const file = getProfilePath();
  return readConfig(existsSync(file) ? loadYaml(readFileSync(file, 'utf8')) : null);
}

function main([cmd, ...args]) {
  if (cmd === undefined || cmd.startsWith('-')) {
    validateFlags(cmd === undefined ? [] : [cmd, ...args], ['--help', '-h'], USAGE);
    console.error(USAGE);
    return 1;
  }
  validateFlags(args, ['--help', '-h', '--plan'], USAGE, { valueFlags: ['--plan'], requireOperand: true });
  const planned = flagValue(args, '--plan');
  const operands = args.filter((a, i) => !a.startsWith('--plan') && args[i - 1] !== '--plan');
  const wrong = (cmd === 'done') !== (planned !== undefined)
    || !(cmd === 'done' ? operands.length > 0 : cmd === 'link' ? operands.length === 2 : ['plan', 'clear'].includes(cmd) && !operands.length);
  if (wrong) {
    console.error(USAGE);
    return 1;
  }

  const root = getCareerOpsRoot();
  const config = loadConfig();
  if (!config.enabled && (cmd === 'plan' || cmd === 'link')) {
    console.error('status labels are off: set mailbox_status_labels.enabled: true in config/profile.yml to use them');
    return 0;
  }
  const dir = join(root, 'data', 'mailbox');
  const file = join(dir, 'status-labels.json');
  const save = record => writeFileAtomic(file, `${JSON.stringify(record, null, 2)}\n`);
  const print = (record, changes) => {
    const noted = notePlan(record, changes);
    if (changes.length) {
      save(noted);
      console.error(`plan: ${noted.plan.id}`);
    }
    for (const { thread, add, remove } of changes) console.log(JSON.stringify({ thread, add, remove }));
    console.error(`${changes.length} label change${changes.length === 1 ? '' : 's'}`);
    const used = new Set(changes.flatMap(c => c.add));
    if (used.size) console.error(`labels used: ${[...used].sort().join(', ')}`);
  };

  mkdirSync(dir, { recursive: true });
  const lock = tryAcquireDirLockSync(join(dir, 'status-labels.lock'), { staleMs: 60 * 1000, createParent: true, owner: { 'mailbox-status': cmd } });
  if (!lock) throw new Halt('another mailbox-status command is running; run this one again when it has finished');
  try {
    const record = readRecord(file);
    const { apps } = loadTracker(root);
    if (cmd === 'plan') {
      const { changes, unknown } = planChanges({ apps, state: readState(join(dir, 'state.json')), record, prefix: config.prefix });
      print(record, changes);
      if (unknown.length) console.error(`left alone, not a status in templates/states.yml: ${unknown.map(s => JSON.stringify(s)).join(', ')}`);
    } else if (cmd === 'clear') {
      print(record, clearChanges(record, config.prefix));
    } else if (cmd === 'done') {
      const { record: next, replaced } = noteDone(record, planned, operands, config.prefix);
      save(next);
      if (replaced) console.error(`plan ${planned} was replaced by a newer one: the next plan sets the labels of these ${new Set(operands).size} threads again`);
      else console.error(`recorded ${new Set(operands).size}, ${Object.keys(next.plan.targets).length} left for the next plan`);
    } else {
      const [thread, num] = operands;
      if (!ID.test(thread)) throw new Halt('link: the first value must be a Gmail thread id');
      const rows = /^\d+$/.test(num) ? apps.filter(a => a.num === Number(num)) : [];
      if (rows.length !== 1) throw new Halt(`link: the tracker has ${rows.length || 'no'} rows numbered ${JSON.stringify(num)}`);
      save(noteLink(record, thread, rows[0].num, config.prefix));
      console.error(`thread ${thread} is now about tracker #${rows[0].num}`);
    }
    return 0;
  } finally {
    releaseOrWarn(lock);
  }
}

if (isMainModule(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    if (err instanceof Halt) {
      console.log(`HALT: ${err.message}`);
      process.exitCode = 2;
    } else {
      console.error(`mailbox-status: ${err.message}`);
      process.exitCode = 1;
    }
  }
}
