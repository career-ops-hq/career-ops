"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { reserveHeightKey, shouldRelease } from "@/lib/reserve-height.mjs";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
const RELEASE_AFTER_MS = 4000;

/**
 * Holds the height a block had on the last visit (per width band) while its data
 * loads, so content below it does not jump when the data lands. The reservation
 * lifts once the content reaches that height, or after a few seconds; the first
 * visit has nothing to reserve and behaves as before.
 */
export function ReserveHeight({ id, children }: { id: string; children: ReactNode }) {
  const innerRef = useRef<HTMLDivElement>(null);
  const [minHeight, setMinHeight] = useState<number | undefined>(undefined);

  useIsoLayoutEffect(() => {
    let cached = 0;
    let key = "";
    try {
      key = reserveHeightKey(id, window.innerWidth);
      cached = Number(localStorage.getItem(key)) || 0;
    } catch {
      /* storage blocked: nothing to reserve */
    }
    if (cached > 0) setMinHeight(cached);
    const inner = innerRef.current;
    if (!inner) return;
    let released = cached <= 0;
    const release = () => {
      released = true;
      setMinHeight(undefined);
    };
    const timer = window.setTimeout(release, RELEASE_AFTER_MS);
    const observer = new ResizeObserver(() => {
      const height = Math.round(inner.getBoundingClientRect().height);
      if (!released && shouldRelease(height, cached)) release();
      if (height > 0 && key) {
        try {
          localStorage.setItem(key, String(height));
        } catch {
          /* ignore */
        }
      }
    });
    observer.observe(inner);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [id]);

  return (
    <div style={minHeight ? { minHeight } : undefined}>
      <div ref={innerRef}>{children}</div>
    </div>
  );
}
