"use client";

import { useEffect, useState } from "react";
import { ArrowUp } from "lucide-react";
import { cn } from "@/lib/cn";
import { BACK_TO_TOP_THRESHOLD, shouldShowBackToTop, scrollBehaviorFor } from "@/lib/scroll-to-top.mjs";

// Floating control that returns the window to the top of long pages. Rendered
// once from the app shell. The window is the scroll container here (main has no
// own overflow-y), so it listens on window scroll and calls window.scrollTo.
//
// From md up it sits one row above bottom-5 right-5, which the assistant
// launcher owns on short windows (on tall desktop windows the launcher moves into
// the sidebar). Phones have no floating launchers, so there it takes that corner. A lower z-index lets an open assistant panel cover it. When hidden it's removed from the tab order
// and hidden from assistive tech, so there's nothing to land on until it shows.
export function BackToTop() {
  const [visible, setVisible] = useState(false);

  // Only a page that scrolls far enough to show this button needs room under its
  // last row for it: <main> reads data-long-page and adds that clearance, so a
  // page that fits the window does not gain a scrollbar for a button it never shows.
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => {
      const long = root.hasAttribute("data-long-page");
      // Adding the clearance only grows the page, so it cannot flip the flag back.
      const isLong = root.scrollHeight - window.innerHeight > BACK_TO_TOP_THRESHOLD;
      if (isLong !== long) root.toggleAttribute("data-long-page", isLong);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(document.body);
    window.addEventListener("resize", sync);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", sync);
      root.removeAttribute("data-long-page");
    };
  }, []);

  useEffect(() => {
    const onScroll = () => setVisible(shouldShowBackToTop(window.scrollY));
    onScroll(); // sync once in case we mount already scrolled (restored position)
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const toTop = () => {
    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // From deep in a long list, a smooth scroll took over a second and painted
    // every row on the way. Jump to one screen from the top, then glide the rest.
    if (!prefersReducedMotion && window.scrollY > window.innerHeight * 2) {
      window.scrollTo({ top: window.innerHeight, behavior: "instant" });
    }
    window.scrollTo({ top: 0, behavior: scrollBehaviorFor(prefersReducedMotion) });
  };

  return (
    <button
      type="button"
      onClick={toTop}
      aria-label="Back to top"
      aria-hidden={!visible}
      tabIndex={visible ? 0 : -1}
      className={cn(
        "fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom))] right-5 z-40 md:bottom-[calc(5rem+env(safe-area-inset-bottom))] flex size-11 items-center justify-center rounded-full",
        "border border-border bg-surface/90 text-muted shadow-lg",
        "transition-[opacity,transform,color,background-color] duration-150 ease-out",
        "hover:bg-surface-hover hover:text-foreground",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50",
        visible ? "opacity-100 translate-y-0" : "pointer-events-none translate-y-2 opacity-0",
      )}
    >
      <ArrowUp className="size-5" aria-hidden />
    </button>
  );
}
