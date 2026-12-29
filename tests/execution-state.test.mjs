// tests/execution-state.test.mjs — the internal execution-state model (#1050 slice 1).
// Offline by construction: the clock is a string the test owns, and the manifest
// lives in a Map this file can fail on demand.
import { pass, fail } from './helpers.mjs';
import {
  MAX_RESULT_BYTES,
  PROTOCOL_VERSION,
  canCommit,
  claim,
  createOperation,
  loadOperation,
  operationId,
  parseOperation,
  recoveryAction,
  resultDigest,
  saveOperation,
  serializeOperation,
  transition,
  validateResult,
} from '../lib/execution-state.mjs';

console.log('\nexecution-state.mjs — operation identity, fencing, envelope and recovery');

const NOW = '2026-12-28T10:00:00.000Z';
const LATER = '2026-12-28T10:05:00.000Z';
const SPEC = {
  workspace: '/home/user/career-ops',
  kind: 'evaluation',
  targetKey: 'offer-1234',
  inputDigest: 'sha256:input',
  policyDigest: 'sha256:policy',
};

function check(condition, label) {
  if (condition) pass(label);
  else fail(label);
}

function equal(actual, expected, label) {
  if (actual === expected) pass(label);
  else fail(`${label} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
}

/** A Map-backed filesystem whose write and rename can be made to fail. */
function memoryFs({ failRename = false, failWrite = false } = {}) {
  const files = new Map();
  return {
    files,
    writeFile(path, text) {
      if (failWrite) {
        const error = new Error('disk full');
        error.code = 'ENOSPC';
        throw error;
      }
      files.set(path, text);
    },
    rename(from, to) {
      if (failRename) {
        const error = new Error('rename interrupted');
        error.code = 'EIO';
        throw error;
      }
      files.set(to, files.get(from));
      files.delete(from);
    },
    readFile(path) {
      if (!files.has(path)) {
        const error = new Error('no such file');
        error.code = 'ENOENT';
        throw error;
      }
      return files.get(path);
    },
  };
}

function resultFor(operation, overrides = {}) {
  return {
    v: PROTOCOL_VERSION,
    operationId: operation.id,
    attempt: operation.attempt,
    epoch: operation.epoch,
    inputDigest: operation.inputDigest,
    kind: operation.kind,
    markdown: '# Evaluation\n\nScore: 4/5\n',
    ...overrides,
  };
}

// 1. Identity is derived, stable and sensitive to generation.
const base = operationId(SPEC);
equal(base, operationId({ ...SPEC }), 'operationId is stable for the same identity');
check(base !== operationId({ ...SPEC, targetKey: 'offer-9999' }), 'operationId changes with the target');
check(base !== operationId({ ...SPEC, workspace: '/other/checkout' }), 'operationId changes with the workspace');
check(base !== operationId({ ...SPEC, generation: 2 }), 'operationId changes with the evaluation generation');
check(/^[0-9a-f]{64}$/.test(base), 'operationId is a sha256 hex digest');

let threw = false;
try {
  operationId({ ...SPEC, targetKey: '' });
} catch {
  threw = true;
}
check(threw, 'operationId refuses an empty target key');
let threwGeneration = false;
try {
  operationId({ ...SPEC, generation: Number.MAX_SAFE_INTEGER + 1 });
} catch {
  threwGeneration = true;
}
check(threwGeneration, 'operationId refuses a generation past the safe-integer ceiling');

// 2. A new operation starts queued with no owner and no attempt.
const fresh = createOperation({ ...SPEC, now: NOW });
equal(fresh.state, 'queued', 'a new operation starts queued');
equal(fresh.v, PROTOCOL_VERSION, 'a new operation carries the protocol version');
equal(fresh.attempt, 0, 'a new operation has no attempt');
equal(fresh.epoch, 0, 'a new operation has no epoch');
equal(fresh.owner, null, 'a new operation has no owner');

// 3. The normal path is queued → claimed → running → prepared → committing → committed.
// `claimed` is only reachable through claim(), which also takes an epoch.
const happyPath = ['running', 'prepared', 'committing', 'committed'];
let current = claim(fresh, { owner: 'pid:4242@2026-12-28T10:00:00Z', now: NOW }).operation;
let pathOk = true;
for (const next of happyPath) {
  const stepped = transition(current, next, { now: NOW });
  if (!stepped.ok) {
    pathOk = false;
    break;
  }
  current = stepped.operation;
}
check(pathOk, 'the normal path reaches committed');
equal(current.state, 'committed', 'committed is the state after the normal path');

// 4. Illegal and unknown transitions are refused, not coerced.
const back = transition(current, 'running');
equal(back.ok, false, 'committed cannot go back to running');
equal(back.error, 'illegal-transition:committed->running', 'the refusal names the illegal edge');
equal(transition(fresh, 'prepared').ok, false, 'queued cannot jump straight to prepared');
equal(transition(fresh, 'bogus').ok, false, 'an unknown state is refused');
equal(transition(fresh, 'claimed').ok, false, 'queued cannot be moved to claimed without a claim');
equal(transition(fresh, 'claimed').error, 'illegal-transition:queued->claimed', 'the claim edge is not a plain transition');
const retryRecord = { ...fresh, state: 'retry_wait' };
equal(transition(retryRecord, 'claimed').ok, false, 'retry_wait cannot be moved to claimed without a claim');
const exhausted = claim({ ...fresh, epoch: Number.MAX_SAFE_INTEGER }, { owner: 'pid:1', now: NOW });
equal(exhausted.ok, false, 'a claim refuses an epoch at the safe-integer ceiling');
equal(exhausted.error, 'counter-exhausted', 'the refusal names the exhausted counter');

// 5. A claim bumps epoch and attempt, and refuses a second live claim.
const claimed = claim(fresh, { owner: 'pid:4242@2026-12-28T10:00:00Z', now: NOW });
check(claimed.ok, 'a queued operation can be claimed');
equal(claimed.operation.epoch, 1, 'the first claim takes epoch 1');
equal(claimed.operation.attempt, 1, 'the first claim takes attempt 1');
equal(claimed.operation.state, 'claimed', 'a claim leaves the operation claimed');
equal(claim(claimed.operation, { owner: 'other', now: NOW }).ok, false, 'a claimed operation cannot be claimed again');
equal(claim(claimed.operation, { owner: 'other', now: NOW }).error, 'not-claimable:claimed', 'the second claim names the state');

const running = transition(claimed.operation, 'running', { now: NOW }).operation;
equal(claim(running, { owner: 'other', now: NOW }).ok, false, 'a running operation cannot be claimed');
equal(claim(running, { owner: '', now: NOW }).ok, false, 'a claim needs an owner token');

const retry = transition(running, 'retry_wait', { now: NOW }).operation;
const retaken = claim(retry, { owner: 'pid:5150@2026-12-28T10:05:00Z', now: LATER });
check(retaken.ok, 'a retry_wait operation can be claimed again');
equal(retaken.operation.epoch, 2, 'a re-claim bumps the epoch');
equal(retaken.operation.attempt, 2, 'a re-claim bumps the attempt');
equal(retaken.operation.intent, null, 'a re-claim clears the previous attempt intent');
const withIntent = { ...fresh, intent: { resultDigest: 'sha256:old', at: NOW } };
equal(claim(withIntent, { owner: 'pid:7', now: NOW }).operation.intent, null, 'a claim drops an intent left by an earlier attempt');

// 6. Fencing: a result from the previous attempt cannot commit.
const stale = resultFor(running);
const fresh2 = claim(retry, { owner: 'pid:5150@2026-12-28T10:05:00Z', now: LATER }).operation;
equal(validateResult(stale, fresh2).ok, false, 'a stale result fails envelope validation');
check(validateResult(stale, fresh2).errors.includes('epoch-mismatch'), 'the stale result is named an epoch mismatch');

const current2 = transition(fresh2, 'running', { now: LATER }).operation;
const liveResult = resultFor(current2);
const staleResult = resultFor(running);
equal(canCommit(current2, liveResult).ok, true, 'the owning attempt may commit');
const fenced = canCommit(current2, staleResult);
equal(fenced.ok, false, 'the previous attempt may not commit');
equal(fenced.error, 'stale-epoch', 'the fence reports a stale epoch');

// 7. The envelope validates shape, identity, digests, kind and size.
const cases = [
  [{ v: 2 }, 'unsupported-version:2'],
  [{ operationId: 'someone-else' }, 'operation-mismatch'],
  [{ attempt: 99 }, 'attempt-mismatch'],
  [{ epoch: 99 }, 'epoch-mismatch'],
  [{ inputDigest: 'sha256:other' }, 'input-digest-mismatch'],
  [{ kind: 'pdf' }, 'kind-mismatch:pdf'],
  [{ markdown: '   ' }, 'markdown-missing'],
  [{ markdown: 'x'.repeat(MAX_RESULT_BYTES + 1) }, 'markdown-too-large'],
];
let allRejected = true;
for (const [overrides, expected] of cases) {
  const outcome = validateResult(resultFor(current2, overrides), current2);
  if (outcome.ok || !outcome.errors.includes(expected)) {
    allRejected = false;
    fail(`validateResult should reject ${expected} (got ${outcome.ok ? 'ok' : outcome.errors.join(',')})`);
  }
}
if (allRejected) pass('validateResult rejects every malformed envelope case');
equal(validateResult('not an object', current2).ok, false, 'a non-object result is rejected');
equal(validateResult(resultFor(current2), current2).ok, true, 'a well-formed envelope is accepted');

// canCommit refuses a policy that changed under the attempt, and a stopped operation.
equal(canCommit(current2, liveResult, { policyDigest: 'sha256:new-policy' }).error, 'stale-policy', 'a changed policy fences the result');
const cancelled = transition(current2, 'cancelled', { now: LATER }).operation;
equal(canCommit(cancelled, liveResult).ok, false, 'a cancelled operation refuses a late result');
// A prepared intent binds the bytes, not just the ownership fields.
const staged = resultFor(current2);
const preparedWithIntent = { ...current2, state: 'prepared', intent: { resultDigest: resultDigest(staged), at: LATER } };
equal(canCommit(preparedWithIntent, staged).ok, true, 'the staged result may commit against its own intent');
const replaced = resultFor(current2, { markdown: '# Evaluation\n\nScore: 1/5\n' });
const mismatch = canCommit(preparedWithIntent, replaced);
equal(mismatch.ok, false, 'a different result cannot commit against a recorded intent');
equal(mismatch.error, 'intent-mismatch', 'the refusal names the intent mismatch');

// 8. The manifest round-trips through an injected filesystem.
const fs = memoryFs();
const path = '/data/execution/op.json';
const saved = saveOperation(current2, { ...fs, path });
check(saved.ok, 'saveOperation writes through the injected filesystem');
const loaded = loadOperation({ readFile: fs.readFile, path });
check(loaded.ok, 'loadOperation reads the record back');
equal(loaded.ok && loaded.operation.id, current2.id, 'the reloaded record keeps its id');
equal(loaded.ok && loaded.operation.state, 'running', 'the reloaded record keeps its state');
equal(loaded.ok && loaded.operation.epoch, 2, 'the reloaded record keeps its epoch');

// 9. A failed write leaves the previous manifest intact and reports the failure.
const failing = memoryFs({ failRename: true });
failing.writeFile(path, serializeOperation(fresh2));
const blocked = saveOperation(current2, { ...failing, path });
equal(blocked.ok, false, 'a failed rename is reported, not swallowed');
equal(blocked.error, 'write-failed:EIO', 'the failure names the filesystem error');
const stillThere = loadOperation({ readFile: failing.readFile, path });
check(stillThere.ok && stillThere.operation.state === 'claimed', 'the previous manifest survives a failed rename');

const noSpace = memoryFs({ failWrite: true });
equal(saveOperation(current2, { ...noSpace, path }).error, 'write-failed:ENOSPC', 'a failed write is reported with its error code');

// 10. Unreadable records are reported, never reset to queued.
equal(parseOperation('{not json').error, 'corrupt', 'truncated JSON is corrupt');
equal(parseOperation('[]').error, 'corrupt', 'a non-object record is corrupt');
equal(parseOperation(JSON.stringify({ ...current2, v: 99 })).error, 'unknown-version:99', 'a newer version is unknown, not corrupt');
const { policyDigest: _dropped, ...missingField } = current2;
check(parseOperation(JSON.stringify(missingField)).error.startsWith('missing-fields:'), 'a record missing a field is named as such');
equal(parseOperation(JSON.stringify({ ...current2, state: 'zombie' })).error, 'unknown-state:zombie', 'an unknown state is refused on read');
equal(parseOperation(JSON.stringify({ ...current2, attempt: '0' })).error, 'invalid-fields:attempt', 'a stringly-typed attempt is refused on read');
equal(parseOperation(JSON.stringify({ ...current2, epoch: 1.5 })).error, 'invalid-fields:epoch', 'a fractional epoch is refused on read');
equal(parseOperation(JSON.stringify({ ...current2, epoch: Number.MAX_SAFE_INTEGER + 1 })).error, 'invalid-fields:epoch', 'an epoch past the safe-integer ceiling is refused on read');
equal(parseOperation(JSON.stringify({ ...current2, id: 'f'.repeat(64) })).error, 'identity-mismatch', 'a record whose id does not match its fields is refused');
equal(parseOperation(JSON.stringify({ ...current2, intent: { resultDigest: '' } })).error, 'invalid-fields:intent', 'an empty result digest is not an intent');
equal(recoveryAction({ state: 'prepared', intent: { resultDigest: '' } }).action, 'verify', 'an empty digest is verified, never replayed');
equal(loadOperation({ readFile: memoryFs().readFile, path }).error, 'not-found', 'a missing manifest is not-found');

// 11. Recovery picks the action from the state, and never re-evaluates.
equal(recoveryAction(current).action, 'none', 'committed needs no recovery');
equal(recoveryAction({ state: 'prepared', intent: { resultDigest: 'sha256:x' } }).action, 'replay', 'prepared replays its intent');
equal(recoveryAction({ state: 'prepared', intent: null }).action, 'verify', 'prepared without a recorded intent is verified, not applied again');
equal(recoveryAction({ state: 'committing' }).action, 'verify', 'committing is verified before anything else is written');
equal(recoveryAction({ state: 'running' }).action, 'verify', 'an interrupted attempt is verified, not retried blindly');
equal(recoveryAction({ state: 'unknown' }).action, 'verify', 'an unknown external outcome is verified');
equal(recoveryAction({ state: 'conflict' }).action, 'none', 'a conflict waits for a human');

// 12. Duplicate dispatch addresses one record: same identity, one claim.
const again = createOperation({ ...SPEC, now: LATER });
equal(again.id, fresh.id, 'a second dispatch for the same work derives the same id');
const firstClaim = claim(fresh, { owner: 'a', now: NOW });
const dispatchFs = memoryFs();
dispatchFs.writeFile(path, serializeOperation(firstClaim.operation));
const reread = loadOperation({ readFile: dispatchFs.readFile, path });
equal(reread.ok && reread.operation.id, again.id, 'the manifest a second dispatch reads is the first attempt record');
equal(claim(reread.operation, { owner: 'b', now: NOW }).ok, false, 'a duplicate dispatch cannot claim a record another attempt holds');
equal(claim(reread.operation, { owner: 'b', now: NOW }).error, 'not-claimable:claimed', 'the refused duplicate names the held state');

// 13. The clock is the caller's, so timestamps are reproducible.
equal(createOperation({ ...SPEC, now: NOW }).updatedAt, NOW, 'createdAt/updatedAt come from the injected clock');
const untimed = transition(fresh, 'cancelled');
check(untimed.ok && untimed.operation.updatedAt === fresh.updatedAt, 'a transition without a clock keeps the previous timestamp');
