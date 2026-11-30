"use client";

import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

// Prefetch a route when the reader shows intent, not when its link scrolls into
// view. <Link>'s default viewport prefetch fetches one route per row a long table
// scrolls past (138 requests in one /followups scroll), which doubled main-thread
// time on slow phones. Pair with <Link prefetch={false} {...handlers}>.
//
// Hover waits HOVER_MS so a pointer resting on the table while it scrolls does not
// prefetch every row passing under it; touch and keyboard focus prefetch at once.
const HOVER_MS = 120;

export function useIntentPrefetch(href: string) {
  const router = useRouter();
  const timer = useRef<number | null>(null);
  const prefetch = useCallback(() => router.prefetch(href), [router, href]);
  const cancel = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const onPointerEnter = useCallback(() => {
    if (timer.current === null) timer.current = window.setTimeout(prefetch, HOVER_MS);
  }, [prefetch]);
  useEffect(() => cancel, [cancel]);
  return { onPointerEnter, onPointerLeave: cancel, onTouchStart: prefetch, onFocus: prefetch };
}
