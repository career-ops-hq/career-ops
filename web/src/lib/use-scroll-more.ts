"use client";

import { useEffect, useState } from "react";

/**
 * Tracks whether a horizontally scrolling element has columns hidden past its
 * right edge, so the caller can fade that edge only while there is more to see.
 * `ref` is a callback ref: the element may mount after the first render.
 */
export function useScrollMore<T extends HTMLElement>() {
  const [el, ref] = useState<T | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (!el) return;
    const update = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [el]);
  return { ref, more };
}
