// tests/update-lock-stale.test.mjs — a `.update-lock` left behind by an update
// that was killed is reclaimed by the next claim, and only then: the lock names
// the processes that hold it, and it is removed only when it names processes on
// this machine and none of them is running. A lock that names no process (an
// older updater's), one from another machine, or one any of whose processes
// still runs is never removed.
import { pass, fail } from './helpers.mjs';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync, writeSync } from 'fs';
import { hostname, tmpdir } from 'os';
import { join, dirname } from 'path';
import { spawn, spawnSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';
import {
  claimUpdateLock, releaseUpdateLock, updateLockState, updateLockBusyMessage, joinUpdateLock, legacyLockLooksLive, breakDeadGuard, guardRecordName, takeReclaimGuard, reclaimStaleUpdateLock,
} from '../update-system.mjs';

console.log('\nUpdate lock — a lock whose holder is gone is reclaimed, never one in use');

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'co-update-lock-stale-'));
const lockFile = join(root, '.update-lock');
const started = '2026-01-01T00:00:00.000Z';
const writeLock = (owner) => writeFileSync(lockFile, `${started}\n${owner === undefined ? '' : JSON.stringify(owner)}\n`);
const ownerOf = () => JSON.parse(readFileSync(lockFile, 'utf8').split('\n')[1]);
// The id of a process that has exited: spawned, waited for, gone.
const deadPid = () => spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' }).pid;
// Capture what the claim prints.
const quietly = (fn) => {
  const original = console.error;
  const lines = [];
  console.error = (...args) => lines.push(args.join(' '));
  try {
    return { value: fn(), stderr: lines.join('\n') };
  } finally {
    console.error = original;
  }
};

try {
  // A fresh claim records this process and this machine under the timestamp.
  if (claimUpdateLock(root) && ownerOf().pids[0] === process.pid && ownerOf().host === hostname()
    && legacyLockLooksLive(readFileSync(lockFile, 'utf8'))) {
    pass('a claim records its process and machine on line 2; line 1 still dates it for older updaters');
  } else fail(`fresh claim: ${readFileSync(lockFile, 'utf8')}`);
  if (updateLockState(root).state === 'live' && claimUpdateLock(root) === false) pass('a lock this process holds is live, and a second claim loses');
  else fail(`own lock: ${JSON.stringify(updateLockState(root))}`);
  releaseUpdateLock(root);

  // Holder killed: its id is not running any more.
  const gone = deadPid();
  writeLock({ pids: [gone], host: hostname() });
  const reclaimed = quietly(() => claimUpdateLock(root));
  if (reclaimed.value === true && ownerOf().pids[0] === process.pid && new RegExp(`stale \\.update-lock.*process ${gone}`).test(reclaimed.stderr)
    && !existsSync(`${lockFile}.reclaim`)) {
    pass('a lock whose only process is gone is reclaimed, and the claim says so');
  } else fail(`dead holder: ${JSON.stringify(reclaimed)}`);
  releaseUpdateLock(root);

  // Holder running: a sleeping child stands in for an update in progress.
  const live = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  try {
    writeLock({ pids: [live.pid], host: hostname() });
    const before = readFileSync(lockFile, 'utf8');
    if (claimUpdateLock(root) === false && readFileSync(lockFile, 'utf8') === before
      && new RegExp(`process ${live.pid} on this machine holds`).test(updateLockBusyMessage(root))) {
      pass('a lock whose process is running is refused, left byte for byte, and the message names the process');
    } else fail('live holder: the lock was taken or changed');

    // The parent was killed, the re-executed child still runs: still live.
    writeLock({ pids: [deadPid(), live.pid], host: hostname() });
    if (claimUpdateLock(root) === false && updateLockState(root).state === 'live') pass('parent gone but its child still running: the lock is live and refused');
    else fail(`parent gone, child running: ${JSON.stringify(updateLockState(root))}`);
  } finally {
    live.kill();
  }

  // Another machine (a checkout on a shared drive): its ids mean nothing here.
  writeLock({ pids: [deadPid()], host: `${hostname()}-elsewhere` });
  if (claimUpdateLock(root) === false && updateLockState(root).state === 'unknown' && /written on .*-elsewhere/.test(updateLockBusyMessage(root))) {
    pass('a lock written on another machine is never reclaimed, and the message names the machine');
  } else fail(`other host: ${JSON.stringify(updateLockState(root))}`);

  // An older updater's lock names no process; neither does an unreadable one.
  for (const [label, text] of [['an older updater\'s timestamp-only lock', `${started}`], ['an unreadable lock', 'stale'], ['a lock with no ids', `${started}\n{"pids":[],"host":"${hostname()}"}\n`]]) {
    writeFileSync(lockFile, text);
    if (claimUpdateLock(root) === false && readFileSync(lockFile, 'utf8') === text && /does not name a process/.test(updateLockBusyMessage(root))) {
      pass(`${label}: refused and left as it is, with the manual step named`);
    } else fail(`${label}: ${JSON.stringify(updateLockState(root))}`);
  }

  // The child joins its parent's claim only: named in the lock, and running.
  // The parent is a separate live process, so the join has to add this one.
  const parent = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  try {
    writeLock({ pids: [parent.pid], host: hostname() });
    const joinedOwn = joinUpdateLock(root, { parentPid: parent.pid });
    const joined = ownerOf().pids;
    if (joinedOwn && JSON.stringify(joined) === JSON.stringify([parent.pid, process.pid]) && readFileSync(lockFile, 'utf8').startsWith(`${started}\n`)) {
      pass('the re-executed child joins a lock that names its running parent: both recorded, the timestamp kept');
    } else fail(`join: ${JSON.stringify(joined)}`);
  } finally {
    parent.kill();
  }
  writeLock({ pids: [12345678], host: hostname() });
  const foreign = readFileSync(lockFile, 'utf8');
  if (joinUpdateLock(root, { parentPid: process.pid }) === false && readFileSync(lockFile, 'utf8') === foreign) {
    pass('a lock that does not name the parent (another update reclaimed it): the child refuses to join and leaves it');
  } else fail('the child joined a lock that is not its parent\'s');
  const goneParent = deadPid();
  writeLock({ pids: [goneParent], host: hostname() });
  if (joinUpdateLock(root, { parentPid: goneParent }) === false && updateLockState(root).state === 'stale') {
    pass('a parent that is no longer running: the child does not join, so its lock stays reclaimable');
  } else fail(`dead parent join: ${JSON.stringify(updateLockState(root))}`);
  if (joinUpdateLock(root, { parentPid: 1 }) === false) pass('an orphaned child (parent pid 1) never pins the lock');
  else fail('joined with parent pid 1');
  writeFileSync(lockFile, `${started}`);
  if (joinUpdateLock(root, { parentPid: process.pid }) && ownerOf().pids.includes(process.pid)) {
    pass('an older parent\'s timestamp-only lock: the child records its parent and itself');
  } else fail('legacy lock join');
  // A reclaimer is at work (it holds the guard): the child does not add itself
  // beside it, so a reclaim judged on the parent-only record cannot remove a
  // claim the child has just joined. It joins once the guard is free.
  {
    const reclaimer = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    try {
      writeLock({ pids: [process.pid], host: hostname() });
      mkdirSync(`${lockFile}.reclaim`);
      writeFileSync(join(`${lockFile}.reclaim`, guardRecordName('busy', reclaimer.pid)), '');
      const during = joinUpdateLock(root, { parentPid: process.pid });
      const unchanged = JSON.stringify(ownerOf().pids) === JSON.stringify([process.pid]);
      rmSync(`${lockFile}.reclaim`, { recursive: true, force: true });
      const after = joinUpdateLock(root, { parentPid: process.pid });
      if (during === false && unchanged && after === true && !existsSync(`${lockFile}.reclaim`)) {
        pass('a child joins only while no reclaimer holds the guard, and leaves no guard behind');
      } else fail(`join beside a reclaimer: ${JSON.stringify({ during, unchanged, after })}`);
    } finally {
      reclaimer.kill();
    }
  }

  // Another reclaimer's guard. It names its owner: held by a live process it is
  // never taken, however old; once its owner is gone it is. A guard that names
  // no one (its reclaimer killed before writing the owner) ages out.
  const guard = `${lockFile}.reclaim`;
  const old = new Date(Date.now() - 5 * 60_000);
  writeLock({ pids: [deadPid()], host: hostname() });
  mkdirSync(guard);
  if (quietly(() => claimUpdateLock(root)).value === false && updateLockState(root).state === 'stale') pass('a reclaim already under way (guard with no owner yet): this claim steps back and deletes nothing');
  else fail('fresh guard: the lock was reclaimed under another reclaimer');
  utimesSync(guard, old, old);
  if (quietly(() => claimUpdateLock(root)).value === true && !existsSync(guard)) pass('a guard with no owner, left long ago by a killed reclaimer, ages out and the stale lock is reclaimed');
  else fail('old guard: the stale lock was not reclaimed');
  releaseUpdateLock(root);

  const slow = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  try {
    writeLock({ pids: [deadPid()], host: hostname() });
    mkdirSync(guard);
    // The record is all in its name: created whole, with nothing written
    // after. Old and empty, it is still held while its owner runs, so no
    // record is judged on a half-written body that becomes live later.
    const slowRecord = guardRecordName('slow', slow.pid);
    writeFileSync(join(guard, slowRecord), '');
    utimesSync(join(guard, slowRecord), old, old);
    utimesSync(guard, old, old);
    if (quietly(() => claimUpdateLock(root)).value === false && existsSync(join(guard, slowRecord)) && updateLockState(root).state === 'stale') {
      pass('a guard held for minutes by a reclaimer that still runs (stalled on slow storage), its record old and empty: never taken from it');
    } else fail('live owner: its guard was taken');
    // A reclaimer that saw an earlier owner, now gone, holding the guard, and
    // was paused while another broke that guard and took it: its step names
    // the gone owner's record, so it cannot move the live one.
    if (breakDeadGuard(guard, [guardRecordName('gone', deadPid())], 'late') === 'lost' && existsSync(join(guard, slowRecord)) && !existsSync(join(guard, guardRecordName('late')))) {
      pass('a reclaimer acting on an old view of the guard (its owner since replaced by a live one) leaves the live guard alone');
    } else fail('late breaker: the live guard was moved');
  } finally {
    slow.kill();
  }
  rmSync(guard, { recursive: true, force: true });
  // Two reclaimers find the same dead owner: one breaks it, the other gets nothing.
  mkdirSync(guard);
  const goneRecord = guardRecordName('gone', deadPid());
  writeFileSync(join(guard, goneRecord), '');
  const first = breakDeadGuard(guard, [goneRecord], 'one');
  const second = breakDeadGuard(guard, [goneRecord], 'two');
  if (first === 'held' && second === 'lost' && existsSync(join(guard, guardRecordName('one'))) && !existsSync(join(guard, guardRecordName('two'))) && !existsSync(join(guard, goneRecord))) {
    pass('two reclaimers break the same dead guard: only the first holds it');
  } else fail(`double break: first=${first} second=${second}`);
  rmSync(guard, { recursive: true, force: true });
  // A record whose name says nothing (no updater writes one): held while
  // young, cleared once old, never stuck.
  mkdirSync(guard);
  writeFileSync(join(guard, 'owner-cut'), '');
  writeLock({ pids: [deadPid()], host: hostname() });
  const young = quietly(() => claimUpdateLock(root)).value === false && existsSync(join(guard, 'owner-cut'));
  utimesSync(join(guard, 'owner-cut'), old, old);
  if (young && quietly(() => claimUpdateLock(root)).value === true && !existsSync(guard)) {
    pass('an owner record that names no process: held while young, cleared once old, and the stale lock reclaimed');
  } else fail(`unnamed owner record: young=${young}`);
  releaseUpdateLock(root);
  // A guard left with a file of another shape (an earlier format's \`owner\`)
  // and no current record ages out like a nameless one.
  mkdirSync(guard);
  writeFileSync(join(guard, 'owner'), JSON.stringify({ pid: deadPid(), host: hostname(), token: 'old-format' }));
  utimesSync(guard, old, old);
  writeLock({ pids: [deadPid()], host: hostname() });
  if (quietly(() => claimUpdateLock(root)).value === true && !existsSync(guard)) {
    pass('a guard holding only a file of an earlier format ages out, and the stale lock is reclaimed');
  } else fail('old-format guard: stuck');
  releaseUpdateLock(root);
  // Two records, both owners gone (one stalled for a minute between making the
  // guard and naming itself): cleared, and the stale lock is reclaimed.
  mkdirSync(guard);
  writeFileSync(join(guard, guardRecordName('a', deadPid())), '');
  writeFileSync(join(guard, guardRecordName('b', deadPid())), '');
  writeLock({ pids: [deadPid()], host: hostname() });
  if (quietly(() => claimUpdateLock(root)).value === true && !existsSync(guard) && ownerOf().pids[0] === process.pid) {
    pass('a guard with two records whose owners are both gone: cleared, and the stale lock is reclaimed');
  } else fail('two dead records: the guard was not cleared');
  releaseUpdateLock(root);
  writeLock({ pids: [deadPid()], host: hostname() });
  mkdirSync(guard);
  writeFileSync(join(guard, guardRecordName('gone', deadPid())), '');
  if (quietly(() => claimUpdateLock(root)).value === true && !existsSync(guard) && ownerOf().pids[0] === process.pid) {
    pass('a guard whose owner is gone, however young: removed, and the stale lock is reclaimed');
  } else fail('dead owner: the guard was not removed');
  releaseUpdateLock(root);

  // A record from another host (a shared checkout) cannot be checked here: held.
  writeLock({ pids: [deadPid()], host: hostname() });
  mkdirSync(guard);
  writeFileSync(join(guard, guardRecordName('far', deadPid(), '0123456789abcdef')), '');
  utimesSync(guard, old, old);
  if (quietly(() => claimUpdateLock(root)).value === false && existsSync(guard)) pass('a guard held from another host is never taken, however old');
  else fail('foreign guard: taken');
  rmSync(guard, { recursive: true, force: true });
  releaseUpdateLock(root);

  // A short write while the child adds itself: not joined, and the parent's
  // record is put back whole, so the lock stays the parent's (and is
  // reclaimed once the parent is gone, not left unknown).
  {
    writeLock({ pids: [process.pid], host: hostname() });
    const before = readFileSync(lockFile, 'utf8');
    let calls = 0;
    const short = (fd, buf, off, len, pos) => (calls++ === 0 ? writeSync(fd, buf, off, Math.floor(len / 2), pos) : writeSync(fd, buf, off, len, pos));
    const joined = joinUpdateLock(root, { parentPid: process.pid, write: short });
    if (joined === false && readFileSync(lockFile, 'utf8') === before && updateLockState(root).state === 'live' && !existsSync(guard)) {
      pass('a short write while joining: not joined, and the parent\'s record is left whole');
    } else fail(`short join write: ${JSON.stringify({ joined, now: readFileSync(lockFile, 'utf8'), before })}`);
    releaseUpdateLock(root);
  }

  // A reclaimer stalls for over a minute between making the guard and naming
  // itself. Another takes the nameless guard for abandoned, breaks it and
  // takes its own. The stalled one's record lands in that new guard: it sees
  // its take ran too long, takes the record back out and does not hold it,
  // so the other stays the only holder (and its release leaves nothing that
  // would let the stalled one go on).
  {
    rmSync(guard, { recursive: true, force: true });
    let now = 0;
    let other = '';
    const stalled = takeReclaimGuard(root, {
      clock: () => now,
      afterMake: () => {
        utimesSync(guard, old, old);
        other = takeReclaimGuard(root);
        now += 61_000;
      },
    });
    const records = existsSync(guard) ? readdirSync(guard) : [];
    if (stalled === '' && other && records.length === 1 && records[0].startsWith(`owner-${other}.`)) {
      pass('a reclaimer that stalled between making and naming the guard backs out: the one that broke it stays its only holder');
    } else fail(`stalled guard take: ${JSON.stringify({ stalled, other, records })}`);
    rmSync(guard, { recursive: true, force: true });
    // Quick enough, the take holds.
    const quick = takeReclaimGuard(root, { clock: () => now });
    if (quick && readdirSync(guard).length === 1) pass('a guard made and named without a stall is held');
    else fail(`quick guard take: ${JSON.stringify({ quick })}`);
    rmSync(guard, { recursive: true, force: true });
  }

  // The wall clock jumps ahead while no monotonic time passes: A's guard,
  // made but not yet named, looks a minute old, so B takes it for abandoned,
  // breaks it, takes its own and judges the stale lock. A's record then lands
  // in B's guard without a stall A could see. B writes its claim and takes its
  // record out right after A reads the lock (still stale then). A must not
  // delete B's live claim.
  {
    rmSync(guard, { recursive: true, force: true });
    writeLock({ pids: [deadPid()], host: hostname() });
    const bClaim = `${started}\n${JSON.stringify({ pids: [process.pid], host: hostname() })}\n`;
    const aClaim = `${started}\n${JSON.stringify({ pids: [process.pid], host: hostname(), who: 'A' })}\n`;
    let bToken = '';
    let reads = 0;
    const won = quietly(() => reclaimStaleUpdateLock(root, aClaim, {
      takeGuard: (r) => takeReclaimGuard(r, {
        clock: () => 0,
        afterMake: () => {
          utimesSync(guard, old, old);
          bToken = takeReclaimGuard(root);
        },
      }),
      lockState: (r) => {
        const state = updateLockState(r);
        if (++reads === 2 && bToken) {
          // B finishes: its claim replaces the stale lock, then its record goes.
          rmSync(lockFile);
          writeFileSync(lockFile, bClaim, { flag: 'wx' });
          rmSync(join(guard, guardRecordName(bToken)));
        }
        return state;
      },
    })).value;
    const lockNow = existsSync(lockFile) ? readFileSync(lockFile, 'utf8') : '';
    if (bToken && won === false && lockNow && lockNow !== aClaim) {
      pass('a guard aged by a wall-clock jump and shared with another reclaimer: this one checks it holds the guard before reading the lock, and never deletes the other\'s claim');
    } else fail(`wall-clock jump: ${JSON.stringify({ bToken, won, lockNow, reads })}`);
    rmSync(guard, { recursive: true, force: true });
    releaseUpdateLock(root);
  }

  // Several updaters find the same stale lock at once: exactly one wins.
  writeLock({ pids: [deadPid()], host: hostname() });
  // Each racer stays alive until every one has answered, so a slow starter
  // never finds the winner already gone and its lock stale again.
  const racer = `
    const { claimUpdateLock } = await import(${JSON.stringify(pathToFileURL(join(ROOT, 'update-system.mjs')).href)});
    console.error = () => {};
    process.stdout.write(String(claimUpdateLock(${JSON.stringify(root)})) + '\\n');
    // Held open by stdin; once the test closes it, nothing is left to run and
    // the racer ends on its own.
    process.stdin.resume();
  `;
  // Each racer's exit is awaited through one promise made when it is spawned,
  // so an exit that comes before the cleanup wait is never missed.
  const racers = Array.from({ length: 6 }, () => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', racer], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const answered = new Promise((resolve) => {
      child.stdout.on('data', (chunk) => {
        out += chunk;
        if (out.includes('\n')) resolve(out.trim());
      });
      child.on('close', () => resolve(out.trim()));
    });
    const closed = new Promise((resolve) => child.on('close', resolve));
    return { child, answered, closed };
  });
  const outcomes = await Promise.all(racers.map((r) => r.answered));
  for (const r of racers) r.child.stdin.end();
  await Promise.all(racers.map((r) => r.closed));
  const winners = outcomes.filter((o) => o === 'true').length;
  if (winners === 1 && outcomes.every((o) => o === 'true' || o === 'false')) pass('six updaters reclaim the same stale lock at once: exactly one wins');
  else fail(`racing reclaimers: ${JSON.stringify(outcomes)}`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
