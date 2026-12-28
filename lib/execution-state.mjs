/**
 * execution-state.mjs — the internal state model for one durable evaluation run.
 *
 * Discussion #1050 settled that the coordinator owns state and workers only
 * produce content. This module is the smallest piece of that: the operation
 * record, the transitions it may take, the fencing rule that decides whether a
 * worker result is still allowed to commit, and the versioned result envelope
 * that carries it. Nothing here writes a report, a tracker row or a pipeline
 * entry, and nothing here is imported by a production path yet — slice 1 of
 * #1050 is the model plus its offline tests.
 *
 * Three properties matter and each one is enforced here rather than in a caller:
 *
 *   - identity is derived, not invented. `operationId` hashes the workspace,
 *     the kind, the canonical target key and the evaluation generation, so a
 *     resumed run addresses the same record and a deliberate re-evaluation
 *     addresses a new one.
 *   - ownership is fenced by an epoch. A claim increments the epoch under the
 *     caller's lock; a result carries the epoch it was produced under, and a
 *     result from a killed attempt is refused even if its content is valid.
 *   - an unreadable record is an error, never a fresh start. `parseOperation`
 *     distinguishes "unknown version" from "corrupt" so recovery can stop with
 *     diagnostics instead of resetting the operation to queued.
 *
 * The module is pure: the clock arrives as an argument, and the only I/O
 * helpers take injected read/write functions so a test can fail them at any
 * point. That is what makes the crash cases in
 * `tests/execution-state.test.mjs` run offline.
 */

import { createHash } from 'node:crypto';

/** Schema version of the operation record and the result envelope. */
export const PROTOCOL_VERSION = 1;

/**
 * The states an operation may occupy. The normal path is
 * queued → claimed → running → prepared → committing → committed.
 * `prepared` and `committing` are not success: a report that has not been
 * re-read after the tracker merge is not done.
 */
export const STATES = Object.freeze([
  'queued',
  'claimed',
  'running',
  'prepared',
  'committing',
  'committed',
  'retry_wait',
  'paused',
  'unknown',
  'conflict',
  'failed',
  'cancelled',
]);

/** States from which no further attempt may be scheduled. */
export const TERMINAL_STATES = Object.freeze(['committed', 'failed', 'cancelled']);

/**
 * States a caller may reach from a given state. `unknown` is reachable from
 * every in-flight state on purpose: a dispatch that may have reached a
 * provider is unknown after an interruption until something reconciles it.
 */
export const TRANSITIONS = Object.freeze({
  // `claimed` is absent on purpose: only claim() may produce it, because a
  // claim is the one edge that also takes an epoch and an owner. A transition
  // into `claimed` would move the state without fencing the attempt that lost.
  queued: Object.freeze(['cancelled', 'conflict']),
  claimed: Object.freeze(['running', 'retry_wait', 'paused', 'unknown', 'failed', 'cancelled', 'conflict']),
  running: Object.freeze(['prepared', 'retry_wait', 'paused', 'unknown', 'failed', 'cancelled', 'conflict']),
  prepared: Object.freeze(['committing', 'unknown', 'failed', 'cancelled', 'conflict']),
  committing: Object.freeze(['committed', 'unknown', 'conflict']),
  committed: Object.freeze([]),
  retry_wait: Object.freeze(['paused', 'failed', 'cancelled', 'conflict']),
  paused: Object.freeze(['retry_wait', 'cancelled', 'failed', 'conflict']),
  unknown: Object.freeze(['prepared', 'retry_wait', 'paused', 'failed', 'cancelled', 'conflict']),
  conflict: Object.freeze([]),
  failed: Object.freeze([]),
  cancelled: Object.freeze([]),
});

/** Worker kinds allowed to produce a committable result in this version. */
export const RESULT_KINDS = Object.freeze(['evaluation']);

/** Largest result body accepted from a worker, in bytes of UTF-8. */
export const MAX_RESULT_BYTES = 1024 * 1024;

/**
 * The fields of the operation record, in the order they are written. Kept as a
 * list so a reader can tell a truncated record from a record that never had a
 * field.
 */
export const OPERATION_FIELDS = Object.freeze([
  'v',
  'id',
  'workspace',
  'kind',
  'targetKey',
  'generation',
  'inputDigest',
  'policyDigest',
  'state',
  'attempt',
  'epoch',
  'owner',
  'createdAt',
  'updatedAt',
  'reason',
  'intent',
]);

/**
 * Stable JSON: object keys sorted, so the same value always hashes the same.
 *
 * @param {unknown} value - JSON-representable value.
 * @returns {string} Canonical JSON text.
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

/**
 * Derive the operation id for one target and evaluation generation.
 *
 * Derived rather than random so a second dispatch for the same work finds the
 * first record instead of starting a parallel one (#10324 is the batch runner
 * doing exactly that with a repeated input id).
 *
 * @param {object} key - Identity inputs.
 * @param {string} key.workspace - Resolved workspace (data root) identity.
 * @param {string} key.kind - Worker kind, e.g. `evaluation`.
 * @param {string} key.targetKey - Canonical target identity, e.g. the offer id.
 * @param {number} [key.generation] - Evaluation generation; a deliberate
 *   re-evaluation bumps it, a retry does not.
 * @returns {string} 64-character hex digest.
 */
export function operationId({ workspace, kind, targetKey, generation = 1 }) {
  if (typeof workspace !== 'string' || workspace === '') throw new TypeError('workspace is required');
  if (typeof kind !== 'string' || kind === '') throw new TypeError('kind is required');
  if (typeof targetKey !== 'string' || targetKey === '') throw new TypeError('targetKey is required');
  // Safe, not merely integral: a generation past 2^53 cannot be written back
  // out and read in, so creation would succeed with a record the parser then
  // refuses. The bound is enforced here, at the one place the id is derived.
  if (!Number.isSafeInteger(generation) || generation < 1) throw new TypeError('generation must be a positive safe integer');
  return createHash('sha256')
    .update(canonicalJson({ v: PROTOCOL_VERSION, workspace, kind, targetKey, generation }))
    .digest('hex');
}

/**
 * Create a record in `queued`.
 *
 * @param {object} spec - Operation identity and digests.
 * @param {string} spec.workspace - Workspace identity.
 * @param {string} spec.kind - Worker kind.
 * @param {string} spec.targetKey - Canonical target identity.
 * @param {string} spec.inputDigest - Digest of the input snapshot.
 * @param {string} spec.policyDigest - Digest of the effective policy.
 * @param {number} [spec.generation] - Evaluation generation.
 * @param {string} spec.now - ISO timestamp; the caller owns the clock.
 * @returns {object} The operation record.
 */
export function createOperation({ workspace, kind, targetKey, inputDigest, policyDigest, generation = 1, now }) {
  if (typeof inputDigest !== 'string' || inputDigest === '') throw new TypeError('inputDigest is required');
  if (typeof policyDigest !== 'string' || policyDigest === '') throw new TypeError('policyDigest is required');
  if (typeof now !== 'string' || now === '') throw new TypeError('now is required');
  return {
    v: PROTOCOL_VERSION,
    id: operationId({ workspace, kind, targetKey, generation }),
    workspace,
    kind,
    targetKey,
    generation,
    inputDigest,
    policyDigest,
    state: 'queued',
    attempt: 0,
    epoch: 0,
    owner: null,
    createdAt: now,
    updatedAt: now,
    reason: null,
    // The prepared intent: what a replay would apply, recorded before the first
    // canonical write so recovery can tell a staged result from an empty one.
    intent: null,
  };
}

/**
 * Move an operation to another state.
 *
 * Returns a new record; the input is not modified, so a caller can decide
 * whether a transition is persisted before it becomes true.
 *
 * @param {object} operation - Current record.
 * @param {string} next - Target state.
 * @param {object} [options] - Transition details.
 * @param {string} [options.now] - ISO timestamp for `updatedAt`.
 * @param {string|null} [options.reason] - Why, for recovery diagnostics.
 * @returns {{ok: true, operation: object}|{ok: false, error: string}}
 */
export function transition(operation, next, { now, reason = null } = {}) {
  if (!STATES.includes(next)) return { ok: false, error: `unknown-state:${next}` };
  const allowed = TRANSITIONS[operation.state];
  if (!allowed) return { ok: false, error: `unknown-state:${operation.state}` };
  if (!allowed.includes(next)) return { ok: false, error: `illegal-transition:${operation.state}->${next}` };
  return {
    ok: true,
    operation: {
      ...operation,
      state: next,
      updatedAt: typeof now === 'string' && now !== '' ? now : operation.updatedAt,
      reason: reason === null ? operation.reason : reason,
    },
  };
}

/**
 * Claim an operation for one attempt.
 *
 * Every claim bumps the epoch, including a takeover of an abandoned claim, so
 * the previous owner's result is fenced out by construction. A claim on a
 * terminal or in-flight-owned record is refused: only `queued` and `retry_wait`
 * are claimable, and the caller must reconcile an `unknown` record first.
 *
 * @param {object} operation - Current record.
 * @param {object} options - Claim details.
 * @param {string} options.owner - Opaque owner token (pid + start time, or a uuid).
 * @param {string} options.now - ISO timestamp.
 * @returns {{ok: true, operation: object, epoch: number}|{ok: false, error: string}}
 */
export function claim(operation, { owner, now } = {}) {
  if (typeof owner !== 'string' || owner === '') return { ok: false, error: 'owner-required' };
  if (!['queued', 'retry_wait'].includes(operation.state)) {
    return { ok: false, error: `not-claimable:${operation.state}` };
  }
  // A counter at the safe-integer ceiling cannot be advanced: the increment
  // would be lost to float precision and two attempts would share an epoch,
  // which is exactly what the fence exists to prevent.
  if (!Number.isSafeInteger(operation.epoch) || !Number.isSafeInteger(operation.attempt)
    || operation.epoch >= Number.MAX_SAFE_INTEGER || operation.attempt >= Number.MAX_SAFE_INTEGER) {
    return { ok: false, error: 'counter-exhausted' };
  }
  return {
    ok: true,
    epoch: operation.epoch + 1,
    operation: {
      ...operation,
      state: 'claimed',
      attempt: operation.attempt + 1,
      epoch: operation.epoch + 1,
      owner,
      // A new attempt stages its own result. Keeping the old digest would let
      // recovery replay bytes this attempt never produced.
      intent: null,
      updatedAt: typeof now === 'string' && now !== '' ? now : operation.updatedAt,
    },
  };
}

/**
 * Validate a worker result against the operation it claims to belong to.
 *
 * The fields a worker echoes are correlation data only. This checks them, and
 * the caller still decides whether the *content* may become durable state.
 *
 * @param {unknown} result - Parsed result envelope.
 * @param {object} operation - The record the result names.
 * @returns {{ok: true, result: object}|{ok: false, errors: string[]}}
 */
export function validateResult(result, operation) {
  const errors = [];
  if (result === null || typeof result !== 'object' || Array.isArray(result)) {
    return { ok: false, errors: ['not-an-object'] };
  }
  if (result.v !== PROTOCOL_VERSION) errors.push(`unsupported-version:${String(result.v)}`);
  if (result.operationId !== operation.id) errors.push('operation-mismatch');
  if (!Number.isInteger(result.attempt) || result.attempt !== operation.attempt) errors.push('attempt-mismatch');
  if (!Number.isInteger(result.epoch) || result.epoch !== operation.epoch) errors.push('epoch-mismatch');
  if (result.inputDigest !== operation.inputDigest) errors.push('input-digest-mismatch');
  if (!RESULT_KINDS.includes(result.kind) || result.kind !== operation.kind) errors.push(`kind-mismatch:${String(result.kind)}`);
  if (typeof result.markdown !== 'string' || result.markdown.trim() === '') {
    errors.push('markdown-missing');
  } else if (Buffer.byteLength(result.markdown, 'utf8') > MAX_RESULT_BYTES) {
    errors.push('markdown-too-large');
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    result: {
      v: result.v,
      operationId: result.operationId,
      attempt: result.attempt,
      epoch: result.epoch,
      inputDigest: result.inputDigest,
      kind: result.kind,
      markdown: result.markdown,
    },
  };
}

/**
 * Decide whether a validated result may enter the commit path.
 *
 * This is the fencing check, and it is deliberately separate from
 * `validateResult`: a result can be well-formed and still belong to a killed
 * attempt. Ownership is re-read here rather than trusted from before the lock.
 *
 * @param {object} operation - Current record, read under the commit lock.
 * @param {object} result - Envelope that already passed `validateResult`.
 * @param {object} [options] - Additional checks.
 * @param {string} [options.policyDigest] - Policy in force now, when the caller has one.
 * @returns {{ok: true}|{ok: false, error: string}}
 */
export function canCommit(operation, result, { policyDigest } = {}) {
  // Ownership first, state second: an attempt that lost its claim is reported
  // as a stale attempt whatever the record now says, because "someone else owns
  // this" is the fact the caller has to act on. A live owner in a stopped state
  // still gets the state refusal below.
  if (result.operationId !== operation.id) return { ok: false, error: 'operation-mismatch' };
  if (result.epoch !== operation.epoch) return { ok: false, error: 'stale-epoch' };
  if (result.attempt !== operation.attempt) return { ok: false, error: 'stale-attempt' };
  if (result.inputDigest !== operation.inputDigest) return { ok: false, error: 'stale-input' };
  if (typeof policyDigest === 'string' && policyDigest !== '' && policyDigest !== operation.policyDigest) {
    return { ok: false, error: 'stale-policy' };
  }
  // Once an intent is recorded, the bytes are part of the fence: a result with
  // the same id, epoch and attempt but different content would otherwise be
  // admitted after preparation, replacing what the intent promised to write.
  if (operation.intent && typeof operation.intent.resultDigest === 'string' && operation.intent.resultDigest !== ''
    && resultDigest(result) !== operation.intent.resultDigest) {
    return { ok: false, error: 'intent-mismatch' };
  }
  if (!['running', 'prepared', 'committing'].includes(operation.state)) {
    return { ok: false, error: `not-committable:${operation.state}` };
  }
  return { ok: true };
}

/**
 * Serialize a record for the manifest.
 *
 * @param {object} operation - Record to write.
 * @returns {string} JSON text ending in a newline.
 */
export function serializeOperation(operation) {
  return `${JSON.stringify(operation)}\n`;
}

/**
 * Digest of a validated result, for the prepared intent.
 *
 * Recorded before the first canonical write so a replay can check that the
 * bytes it would apply are the bytes that were staged, and a record whose
 * intent names a different digest is a conflict rather than a second write.
 *
 * @param {object} result - Envelope that passed `validateResult`.
 * @returns {string} sha256 digest with a scheme prefix.
 */
export function resultDigest(result) {
  return `sha256:${createHash('sha256').update(String(result.markdown ?? ''), 'utf8').digest('hex')}`;
}

/**
 * Parse a manifest read back from disk.
 *
 * A record this code cannot interpret is reported, never repaired: resetting it
 * to `queued` would re-run an evaluation that may already have committed.
 *
 * @param {string} text - Manifest text.
 * @returns {{ok: true, operation: object}|{ok: false, error: string}}
 */
export function parseOperation(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'corrupt' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: 'corrupt' };
  if (parsed.v !== PROTOCOL_VERSION) return { ok: false, error: `unknown-version:${String(parsed.v)}` };
  const missing = OPERATION_FIELDS.filter((field) => !(field in parsed));
  if (missing.length > 0) return { ok: false, error: `missing-fields:${missing.join(',')}` };
  if (!STATES.includes(parsed.state)) return { ok: false, error: `unknown-state:${String(parsed.state)}` };
  // Presence is not enough: `"attempt": "0"` would pass a presence check and
  // then advance to "01" on the next claim, where every result fails as a
  // non-integer and the operation can never complete. Types are checked here.
  const bad = [];
  for (const field of ['workspace', 'kind', 'targetKey', 'inputDigest', 'policyDigest', 'createdAt', 'updatedAt', 'id']) {
    if (typeof parsed[field] !== 'string' || parsed[field] === '') bad.push(field);
  }
  // Safe, not merely integral: 2^53 and above cannot be incremented reliably,
  // so an epoch there would stop fencing new attempts.
  if (!Number.isSafeInteger(parsed.generation) || parsed.generation < 1) bad.push('generation');
  if (!Number.isSafeInteger(parsed.attempt) || parsed.attempt < 0) bad.push('attempt');
  if (!Number.isSafeInteger(parsed.epoch) || parsed.epoch < 0) bad.push('epoch');
  if (parsed.owner !== null && typeof parsed.owner !== 'string') bad.push('owner');
  if (parsed.reason !== null && typeof parsed.reason !== 'string') bad.push('reason');
  if (parsed.intent !== null && (typeof parsed.intent !== 'object' || Array.isArray(parsed.intent)
    || typeof parsed.intent.resultDigest !== 'string' || parsed.intent.resultDigest === '')) {
    bad.push('intent');
  }
  if (bad.length > 0) return { ok: false, error: `invalid-fields:${bad.join(',')}` };
  // The id is derived from the identity, so a record whose id does not match
  // its own fields was written by something else and is not safe to resume.
  const expected = operationId({ workspace: parsed.workspace, kind: parsed.kind, targetKey: parsed.targetKey, generation: parsed.generation });
  if (parsed.id !== expected) return { ok: false, error: 'identity-mismatch' };
  return { ok: true, operation: parsed };
}

/**
 * Write a record through an injected writer.
 *
 * The caller supplies the write and rename, because the same call has to work
 * against a real data root and against a test's in-memory filesystem that can
 * fail the rename on demand. A failed write leaves the previous manifest in
 * place: the temp file is written first and renamed over it.
 *
 * @param {object} operation - Record to persist.
 * @param {object} io - Injected filesystem.
 * @param {(path: string, text: string) => void} io.writeFile - Write text.
 * @param {(from: string, to: string) => void} io.rename - Atomic replace.
 * @param {string} io.path - Destination manifest path.
 * @returns {{ok: true, path: string}|{ok: false, error: string}}
 */
export function saveOperation(operation, { writeFile, rename, path }) {
  if (typeof writeFile !== 'function' || typeof rename !== 'function' || typeof path !== 'string') {
    return { ok: false, error: 'io-required' };
  }
  const temp = `${path}.tmp`;
  try {
    writeFile(temp, serializeOperation(operation));
    rename(temp, path);
  } catch (error) {
    return { ok: false, error: `write-failed:${error && error.code ? error.code : 'unknown'}` };
  }
  return { ok: true, path };
}

/**
 * Read a record through an injected reader.
 *
 * A missing manifest is `not-found`, which is different from `corrupt`: the
 * caller may start a new operation for a genuinely new target, and must not for
 * a record that exists but cannot be read.
 *
 * @param {object} io - Injected filesystem.
 * @param {(path: string) => string} io.readFile - Read text; throws when absent.
 * @param {string} io.path - Manifest path.
 * @returns {{ok: true, operation: object}|{ok: false, error: string}}
 */
export function loadOperation({ readFile, path }) {
  if (typeof readFile !== 'function' || typeof path !== 'string') return { ok: false, error: 'io-required' };
  let text;
  try {
    text = readFile(path);
  } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: false, error: 'not-found' };
    return { ok: false, error: `read-failed:${error && error.code ? error.code : 'unknown'}` };
  }
  return parseOperation(text);
}

/**
 * What recovery should do with a record after a crash.
 *
 * `replay` means the commit intent exists and its preconditions still hold, so
 * the effects are applied again and reconciled. `verify` means the commit may
 * have completed, so the effects are read back before anything else is written.
 * `none` means the operation is done or stopped and recovery leaves it alone.
 *
 * @param {object} operation - Record loaded from the manifest.
 * @returns {{action: 'none'|'verify'|'replay', reason: string}}
 */
export function recoveryAction(operation) {
  switch (operation.state) {
    case 'committed':
      return { action: 'none', reason: 'already-committed' };
    case 'conflict':
      return { action: 'none', reason: 'needs-human' };
    case 'failed':
    case 'cancelled':
      return { action: 'none', reason: `terminal:${operation.state}` };
    case 'committing':
      return { action: 'verify', reason: 'commit-may-have-landed' };
    case 'prepared':
      // Replay means the intent and its preconditions are on disk. A prepared
      // record with no recorded intent has nothing to replay, so it is verified
      // instead of applied a second time.
      return operation.intent && typeof operation.intent.resultDigest === 'string' && operation.intent.resultDigest !== ''
        ? { action: 'replay', reason: 'intent-persisted' }
        : { action: 'verify', reason: 'intent-missing' };
    case 'claimed':
    case 'running':
      return { action: 'verify', reason: 'attempt-interrupted' };
    case 'unknown':
      return { action: 'verify', reason: 'external-outcome-unknown' };
    default:
      return { action: 'none', reason: `nothing-to-recover:${operation.state}` };
  }
}
