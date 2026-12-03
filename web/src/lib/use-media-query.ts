"use client";

import { useSyncExternalStore } from "react";

// True while the media query matches. The server render and the first client
// render read false, so use it only for things that may change after load
// without moving the layout, such as a shorter placeholder on narrow phones.
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", onChange);
      return () => m.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

// Phones about 400px wide or less, where long placeholders get cut off.
export const NARROW = "(max-width: 400px)";
