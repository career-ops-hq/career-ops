"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

type ProgressState = "idle" | "loading" | "slow" | "done";

const START_EVENT = "career-ops:route-progress:start";

/** When the bar stops creeping and says the page is still on its way. */
export const ROUTE_PROGRESS_SLOW_MS = 8_000;

/**
 * Last resort for a start that never becomes a navigation (a link whose own
 * handler cancels it, say). A real render that takes this long has failed in
 * some other way; until then the bar stays up, because hiding it while the
 * page is still loading leaves the user with no feedback at all (#8095).
 */
export const ROUTE_PROGRESS_GIVE_UP_MS = 60_000;

/** Path without a trailing slash, so `/cv/` and `/cv` count as one location. */
function samePath(a: string, b: string) {
  const trim = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);
  return trim(a) === trim(b);
}

/** Start the navigation indicator before a route transition begins. */
export function startRouteProgress() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(START_EVENT));
  }
}

/**
 * App Router does not expose the old router event API. This small client
 * indicator listens for internal link clicks and completes when the committed
 * pathname or query string changes. Sidebar routes have no `loading.tsx`
 * (see tests/lib/route-loading-coverage.test.mjs), so this bar is their only
 * pending feedback: it stays up until the new page commits. After
 * ROUTE_PROGRESS_SLOW_MS it stops creeping, pulses and tells screen readers
 * the page is still loading, rather than disappearing mid-wait.
 */
export function RouteProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const locationKey = `${pathname}?${searchParams.toString()}`;
  const [state, setState] = useState<ProgressState>("idle");
  const doneTimer = useRef<number | undefined>(undefined);
  const slowTimer = useRef<number | undefined>(undefined);
  const giveUpTimer = useRef<number | undefined>(undefined);
  const activeLocation = useRef(locationKey);

  useEffect(() => {
    const onStart = () => {
      window.clearTimeout(doneTimer.current);
      window.clearTimeout(slowTimer.current);
      window.clearTimeout(giveUpTimer.current);
      setState("loading");
      slowTimer.current = window.setTimeout(() => setState((current) => (current === "loading" ? "slow" : current)), ROUTE_PROGRESS_SLOW_MS);
      // Same-route clicks are filtered below; this only catches a start that
      // never turned into a navigation.
      giveUpTimer.current = window.setTimeout(() => setState("idle"), ROUTE_PROGRESS_GIVE_UP_MS);
    };

    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a");
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#")) return;

      let url: URL;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      if (samePath(url.pathname, window.location.pathname) && url.search === window.location.search) return;
      startRouteProgress();
    };

    window.addEventListener(START_EVENT, onStart);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener(START_EVENT, onStart);
      document.removeEventListener("click", onClick, true);
      window.clearTimeout(slowTimer.current);
      window.clearTimeout(giveUpTimer.current);
    };
  }, []);

  useEffect(() => {
    if (locationKey === activeLocation.current) return;
    activeLocation.current = locationKey;
    window.clearTimeout(slowTimer.current);
    window.clearTimeout(giveUpTimer.current);
    setState((current) => (current === "loading" || current === "slow" ? "done" : current));
    doneTimer.current = window.setTimeout(() => setState("idle"), 500);
    return () => window.clearTimeout(doneTimer.current);
  }, [locationKey]);

  return (
    <>
      <div className="sr-only" role="status" aria-live="polite">
        {state === "loading" ? "Loading page" : state === "slow" ? "Still loading page" : ""}
      </div>
      <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 z-[100] h-0.5">
        <div data-state={state} className="route-bar h-full w-full rounded-r-full" />
      </div>
    </>
  );
}
