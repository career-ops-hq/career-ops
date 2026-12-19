// Budget for the linear-time audit tests in plugin-audit.test.mjs.
//
// A fixed wall-clock budget fails on a loaded runner (CI once took 4881ms for a
// 120ms local run). Linear work stays within a small multiple of the same input
// at a quarter of the size on the same machine; quadratic work grows 16x.
export const AUDIT_LIMIT_MS = 60000;
const LINEAR_RATIO = 10;
const ABSOLUTE_OK_MS = 4000;
const BASELINE_FLOOR_MS = 150;

export function withinLinearBudget(smallMs, bigMs, overheadMs = 0) {
  const small = Math.max(smallMs - overheadMs, 0);
  const big = Math.max(bigMs - overheadMs, 0);
  return big < ABSOLUTE_OK_MS || big < LINEAR_RATIO * Math.max(small, BASELINE_FLOOR_MS);
}
