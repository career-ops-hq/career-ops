import fs from "node:fs";
import path from "node:path";

// Resolves the op name from a /api/pipeline-op request body. The job store
// sends the action kind as `kind`; `op` is the route's original key.
export function resolvePipelineOp(body) {
  return String(body?.op ?? body?.kind ?? "");
}

/**
 * Newest generated CV under `dir`, or null when there is none: a flat
 * cv-*.html, a report-numbered {NNN}-{company}-cv-{candidate}-{date}.html, or
 * an application bundle's {key}/cv/tailored/vNNN/cv.html. A folder or a dead
 * link with such a name is skipped, and so is a link that leaves `dir`; any
 * other read error is thrown.
 */
export function newestGeneratedCv(dir) {
  const orNull = (read, ...codes) => {
    try {
      return read();
    } catch (err) {
      if (codes.includes(err?.code)) return null;
      throw err;
    }
  };
  const realDir = orNull(() => fs.realpathSync(dir), "ENOENT");
  if (realDir === null) return null;
  // The real path when it is inside `dir`, else null. Checked before a folder is read.
  const inside = (full) => {
    let real;
    try {
      real = orNull(() => fs.realpathSync(full), "ENOENT", "ENOTDIR");
    } catch (err) {
      // A link out of `dir` may lead where this account cannot look. It is skipped like any other.
      const entry = path.join(dir, path.relative(dir, full).split(path.sep)[0]);
      const leaves = fs.lstatSync(entry).isSymbolicLink()
        && !path.resolve(realDir, fs.readlinkSync(entry)).startsWith(realDir + path.sep);
      if (err?.code !== "EACCES" || !leaves) throw err;
      return null;
    }
    return real?.startsWith(realDir + path.sep) ? real : null;
  };
  const files = fs.readdirSync(dir)
    .flatMap((name) => {
      if (/^(?:cv-|\d+-.+-cv-).*\.html$/i.test(name)) return [path.join(dir, name)];
      const tailored = path.join(dir, name, "cv", "tailored");
      if (!inside(tailored)) return [];
      return (orNull(() => fs.readdirSync(tailored), "ENOENT", "ENOTDIR") ?? []).map((version) => path.join(tailored, version, "cv.html"));
    })
    .flatMap((full) => {
      const real = inside(full);
      const stat = real && orNull(() => fs.statSync(real), "ENOENT");
      return stat?.isFile() ? [{ full, mtime: stat.mtimeMs }] : [];
    })
    .sort((a, b) => b.mtime - a.mtime);
  return files[0]?.full ?? null;
}
