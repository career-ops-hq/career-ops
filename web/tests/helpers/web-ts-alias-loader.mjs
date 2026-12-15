// Node ESM resolver hook that teaches `node --test` (no ts-node/tsx in this repo)
// to follow the "@/…" import alias web/src TS files use (mirrors web/tsconfig.json's
// `paths: { "@/*": ["./src/*"] }`, which only webpack/SWC understand natively).
// Node 22 already type-strips .ts on import — this hook is ONLY about specifier
// resolution, not transpilation.
//
// Usage: import this module for side effect, THEN reach the aliased module with a
// dynamic import, so the hook is installed before that specifier is resolved:
//
//   import "../helpers/web-ts-alias-loader.mjs";
//   const { thing } = await import("../../src/lib/thing.ts");
//
// A static `import … from "…/thing.ts"` would NOT work: ESM resolves every static
// specifier in a module before any of its bodies run, so the hook would still be
// uninstalled at the moment it is needed.
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import path from "node:path";

// register() re-imports THIS file in a separate loader realm to install the
// resolve() hook below. The flag is an observable, not a guard: that realm gets
// its own globalThis, so it re-enters this branch and calls register() again on
// the hooks thread — harmlessly, the resolve chain gains no second link. Within
// one realm there is nothing to dedupe either; ESM caches this module, so its
// body runs once however many times it is imported.
if (!globalThis.__careerOpsWebAliasRegistered) {
  globalThis.__careerOpsWebAliasRegistered = true;
  register(import.meta.url, import.meta.url);
}

// Anchored to this file, not process.cwd(): `npm test` runs from web/ while a
// root-level `node --test web/tests/…` runs from the repo root, and the alias
// must resolve to the same web/src either way.
const WEB_SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const HAS_EXT = /\.(m?[jt]sx?|json)$/i;

function extensionlessCandidates(base) {
  return [
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mjs`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
    path.join(base, "index.mjs"),
  ];
}

export async function resolve(specifier, context, nextResolve) {
  // Extensionless RELATIVE specifiers ("./portals") are the same TS convention as
  // the alias form, and just as unresolvable by Node; only those from inside
  // web/src are followed, so no other module's resolution changes.
  if (/^\.\.?\//.test(specifier) && !HAS_EXT.test(specifier) && context.parentURL?.startsWith("file:")) {
    const from = path.dirname(fileURLToPath(context.parentURL));
    if (from.startsWith(WEB_SRC)) {
      const hit = extensionlessCandidates(path.resolve(from, specifier)).find((c) => existsSync(c));
      if (hit) return nextResolve(pathToFileURL(hit).href, context);
    }
  }
  if (!specifier.startsWith("@/")) return nextResolve(specifier, context);
  const base = path.join(WEB_SRC, specifier.slice(2));
  // Specifiers that already name an extension (e.g. "@/lib/tracker-table.mjs")
  // resolve as-is; extensionless ones try .ts/.tsx/.mjs and then directory index files.
  const candidates = HAS_EXT.test(specifier) ? [base] : extensionlessCandidates(base);
  // Falling back to the FIRST candidate rather than to the raw specifier keeps
  // Node's own error useful: a miss then reports the file that is actually
  // absent instead of blaming the unresolvable package "@/lib".
  const hit = candidates.find((c) => existsSync(c)) ?? candidates[0];
  return nextResolve(pathToFileURL(hit).href, context);
}
