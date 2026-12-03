"use client";

import { useEffect, useState } from "react";

/**
 * Tracks whether a scrolling element has content hidden past its far edge
 * (right for "x", bottom for "y"), so the caller can fade that edge only while
 * there is more to see. `ref` is a callback ref: the element may mount after
 * the first render.
 */
export function useScrollMore<T extends HTMLElement>(axis: "x" | "y" = "x") {
  const [el, ref] = useState<T | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (!el) return;
    const update = () =>
      setMore(axis === "x" ? el.scrollLeft + el.clientWidth < el.scrollWidth - 1 : el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [el, axis]);
  return { ref, more };
}
