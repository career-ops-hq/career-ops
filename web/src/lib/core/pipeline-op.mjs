import fs from "node:fs";
import path from "node:path";

// Resolves the op name from a /api/pipeline-op request body. The job store
// sends the action kind as `kind`; `op` is the route's original key.
export function resolvePipelineOp(body) {
  return String(body?.op ?? body?.kind ?? "");
}

/**
 * Newest regular cv-*.html file in `dir`, or null when there is none. A folder
 * or a dead link with that name is skipped; any other read error is thrown.
 */
export function newestGeneratedCv(dir) {
  const orNull = (read) => {
    try {
      return read();
    } catch (err) {
      if (err?.code === "ENOENT") return null;
      throw err;
    }
  };
  const files = (orNull(() => fs.readdirSync(dir)) ?? [])
    .filter((f) => /^cv-.*\.html$/i.test(f))
    .flatMap((f) => {
      const full = path.join(dir, f);
      const stat = orNull(() => fs.statSync(full));
      return stat?.isFile() ? [{ full, mtime: stat.mtimeMs }] : [];
    })
    .sort((a, b) => b.mtime - a.mtime);
  return files[0]?.full ?? null;
}
