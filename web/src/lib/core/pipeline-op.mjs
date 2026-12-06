// Resolves the op name from a /api/pipeline-op request body. The job store
// sends the action kind as `kind`; `op` is the route's original key.
export function resolvePipelineOp(body) {
  return String(body?.op ?? body?.kind ?? "");
}
