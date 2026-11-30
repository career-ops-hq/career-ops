// Every routable page has a loading state beside it, except the sidebar routes
// named in PROGRESS_BAR_ROUTES below.
//
// #4338 added one per route. Next guarantees what a loading.tsx DOES; what
// nothing guarantees is that the next route added gets one — and the failure is
// silent, because a route without a loading state simply goes back to leaving
// the previous page on screen with no feedback.
//
// Deliberately asserts only EXISTENCE and that the file renders something.
// It does not require a particular component, class or prop: #4338 composes
// page-loading-skeletons.tsx and a `Skeleton` primitive, and a future route may
// reasonably do something else. A test that mandates one spelling fails on a
// correct implementation, which teaches the next person to edit the assertion
// rather than read it.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
// The core's walker, not a private recursion: tests/walk-tree.test.mjs allows
// one recursive directory walk in this checkout, and it applies the
// nested-checkout guard on every descent (#3499, #3762, #3818).
import { walkTree } from "../../../lib/walk-tree.mjs";

const WEB = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const APP = join(WEB, "src", "app");

/**
 * Every directory under src/app that holds a page.tsx.
 *
 * A second checkout parked under src/app is not this app's routes: walkTree
 * does not descend into one, so the walk cannot demand a loading.tsx for
 * someone else's pages and fail naming files that are correct on the branch
 * under test.
 */
function routeDirs(dir) {
  return walkTree(dir, {
    // route handlers, not pages
    skip: (entry) => entry.isDirectory() && entry.name === "api",
  })
    .filter((file) => basename(file) === "page.tsx")
    .map((file) => dirname(file));
}

/**
 * Source with comments and string/template literals blanked out.
 *
 * Crude on purpose — it does not parse TS, it just removes the regions where a
 * phrase is not code. Erring toward blanking is the safe direction: it can only
 * move a file INTO the offender list, which fails loudly, never quietly out of
 * it.
 *
 * @param {string} src
 * @returns {string}
 */
function codeOnly(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ")
    .replace(/`(?:\\.|[^`\\])*`/g, "``")
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''")
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""');
}

const routes = routeDirs(APP);

// Sidebar routes that deliberately have NO loading.tsx. Their server render is
// a few local file reads (well under 150 ms), and any Suspense fallback costs
// more than it saves: once a skeleton commits, React holds the real page back
// for its ~300 ms fallback throttle even when the data arrived in 10 ms.
// Without a boundary the click is a plain transition: the previous page stays
// up under the top route-progress bar (components/route-progress.tsx) until the
// new one commits, which measured ~15-30 ms instead of ~310 ms.
// A route that shells out or can render slowly keeps its loading.tsx.
const PROGRESS_BAR_ROUTES = new Set([
  "/",
  "analytics",
  "config",
  "cv",
  "documents",
  "explore",
  "followups",
  "output",
  "pipeline",
  "portals",
  "scheduled-scans",
]);
const routeName = (d) => relative(APP, d).split(sep).join("/") || "/";

test("the app still has the routes this check is meant to cover", () => {
  // A guard on the guard: if routeDirs() ever stops finding pages — a rename, a
  // move into a route group — every assertion below would pass over an empty
  // list and report as coverage.
  assert.ok(routes.length >= 10, `expected at least 10 routes, found ${routes.length}`);
});

test("every page has a loading state beside it", () => {
  const missing = routes
    .filter((d) => !PROGRESS_BAR_ROUTES.has(routeName(d)))
    .filter((d) => {
      try {
        statSync(join(d, "loading.tsx"));
        return false;
      } catch {
        return true;
      }
    })
    .map((d) => relative(APP, d).split(sep).join("/") || "/");

  assert.deepEqual(
    missing,
    [],
    "these routes have a page.tsx but no loading.tsx, so navigating to them leaves " +
      `the previous page on screen with no feedback:\n    ${missing.join("\n    ")}`,
  );
});

test("the routes without a loading state are real, skeleton-free, and have the progress bar", () => {
  // A stale entry would let a later route slip through without a loading
  // state, and a listed route that grew a loading.tsx again would make the list
  // lie about why it is there.
  const names = new Set(routes.map(routeName));
  const stale = [...PROGRESS_BAR_ROUTES].filter((r) => !names.has(r));
  assert.deepEqual(stale, [], `PROGRESS_BAR_ROUTES names routes that no longer exist: ${stale.join(", ")}`);
  const both = routes
    .filter((d) => PROGRESS_BAR_ROUTES.has(routeName(d)))
    .filter((d) => {
      try {
        statSync(join(d, "loading.tsx"));
        return true;
      } catch {
        return false;
      }
    })
    .map(routeName);
  assert.deepEqual(both, [], `listed as progress-bar routes but still ship a loading.tsx: ${both.join(", ")}`);
  // The feedback these routes rely on instead of a skeleton.
  const shell = readFileSync(join(WEB, "src", "app", "layout.tsx"), "utf8");
  assert.match(shell, /RouteProgressHost/, "the root layout must mount the route-progress bar");
});

test("every loading state exports a component", () => {
  // Existence alone is not enough — an empty file is indistinguishable from
  // having none — but this checks ONLY for a default export.
  //
  // The first version of this also required JSX in the file, and that was wrong:
  // several of these are one-line re-exports
  //
  //     import { AnalyticsPageSkeleton } from "@/components/page-loading-skeletons";
  //     export default AnalyticsPageSkeleton;
  //
  // which is a perfectly good loading state and has no `<` in it. A check that
  // fails on a correct implementation teaches the next person to edit the
  // assertion instead of reading it.
  const empty = [];
  for (const d of routes) {
    const file = join(d, "loading.tsx");
    let src;
    try {
      src = readFileSync(file, "utf8");
    } catch {
      continue; // absence is the previous test's job to report
    }
    const rel = relative(APP, d).split(sep).join("/") || "/";
    // Comments and string literals are blanked first. `/export\s+default/` over
    // raw source matches the phrase in a comment explaining the file, or inside
    // a string — so a loading.tsx that only TALKS about a default export would
    // have passed. Same reasoning as the help-flag ratchet: the match has to
    // come from code.
    if (!/export\s+default/.test(codeOnly(src))) empty.push(`${rel}: no default export`);
  }
  assert.deepEqual(empty, [], `loading states with nothing to render:\n    ${empty.join("\n    ")}`);
});

test("a detail route does not inherit its parent's list skeleton", () => {
  // A loading.tsx covers its segment AND everything nested under it, so without
  // its own, /pipeline/[id] flashes a table skeleton before rendering one report
  // — a skeleton that lies about the shape of what is coming is worse than a
  // plain spinner. Named explicitly so deleting one fails with the reason.
  for (const rel of [join("pipeline", "[id]"), join("jobs", "[id]")]) {
    assert.doesNotThrow(
      () => statSync(join(APP, rel, "loading.tsx")),
      `${rel} must have its own loading.tsx — without it the route inherits the ` +
        "list skeleton from its parent segment",
    );
  }
});
