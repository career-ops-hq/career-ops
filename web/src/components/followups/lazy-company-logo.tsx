"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { companyLogoSrc, readLogosEnabled } from "@/components/company-logo";
import { companyInitials, monogramHue } from "@/lib/company";
import { subscribeConfig } from "@/lib/config-events.mjs";

// The follow-up table can hold hundreds of rows. Native loading="lazy" still
// fetches every logo within Chrome's ~1250-2500px look-ahead, so a long list
// fired ~45 /api/logo requests at once on load. Each row shows the same
// monogram CompanyLogo paints as its base layer, and starts loading the real
// mark once it comes within NEAR_PX of view.
//
// Scrolling cost: swapping the whole monogram for a mounted <CompanyLogo> (and
// then mounting, failing and unmounting an <img> for every company with no
// logo) relaid out and repainted the table on almost every scroll frame. Here
// the box never changes: the logo is fetched and decoded off-DOM, and only a
// logo that decoded is added, as an absolutely positioned layer inside a
// fixed-size `contain: strict` box. A missing logo touches the DOM not at all.

const NEAR_PX = 200;
const callbacks = new WeakMap<Element, () => void>();
let observer: IntersectionObserver | null = null;

function observe(el: Element, onNear: () => void) {
  if (typeof IntersectionObserver === "undefined") {
    onNear();
    return () => {};
  }
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        callbacks.get(entry.target)?.();
        callbacks.delete(entry.target);
        observer?.unobserve(entry.target);
      }
    },
    { rootMargin: `${NEAR_PX}px` },
  );
  callbacks.set(el, onNear);
  observer.observe(el);
  return () => {
    callbacks.delete(el);
    observer?.unobserve(el);
  };
}

// One fetch + decode per company per page load (empty during SSR/hydration), shared by duplicate rows and
// by rows remounted after a sort or tab change.
const decoded = new Map<string, boolean>();
const pending = new Map<string, Promise<boolean>>();

function preload(src: string): Promise<boolean> {
  const known = decoded.get(src);
  if (known !== undefined) return Promise.resolve(known);
  let p = pending.get(src);
  if (!p) {
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    img.src = src;
    p = img.decode().then(
      () => true,
      () => false,
    );
    p.then((ok) => {
      decoded.set(src, ok);
      pending.delete(src);
    });
    pending.set(src, p);
  }
  return p;
}

// Each decoded logo added mid-scroll repainted the table on that frame (on a
// 4x-throttled phone, the logo reveals were most of the scroll's paint time).
// Reveals wait until scrolling has been still for SETTLE_MS, then all land in
// one task, so React commits and the table repaints once.
const SETTLE_MS = 150;
const queued = new Set<() => void>();
let lastScroll = 0;
let flushTimer: number | null = null;
let scrollWatch = false;

function flushReveals() {
  flushTimer = null;
  const wait = lastScroll + SETTLE_MS - performance.now();
  if (wait > 0) {
    flushTimer = window.setTimeout(flushReveals, wait);
    return;
  }
  const batch = [...queued];
  queued.clear();
  for (const reveal of batch) reveal();
}

function revealWhenStill(reveal: () => void) {
  if (!scrollWatch) {
    scrollWatch = true;
    // Capture: the table also scrolls sideways in its own container.
    window.addEventListener("scroll", () => { lastScroll = performance.now(); }, { capture: true, passive: true });
  }
  queued.add(reveal);
  flushTimer ??= window.setTimeout(flushReveals, 0);
  return () => {
    queued.delete(reveal);
  };
}

const subscribeLogos = (onChange: () => void) => subscribeConfig(window, onChange);
const serverOff = () => false;

export function LazyCompanyLogo({ name, size = 20 }: { name: string; size?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const enabled = useSyncExternalStore(subscribeLogos, readLogosEnabled, serverOff);
  const src = name?.trim() ? companyLogoSrc(name) : null;
  const [shown, setShown] = useState<string | null>(null);
  const ready = enabled && src !== null && (shown === src || decoded.get(src) === true);

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled || !src || ready || decoded.get(src) === false) return;
    let live = true;
    let unqueue = () => {};
    const stop = observe(el, () => {
      preload(src).then((ok) => {
        if (ok && live) unqueue = revealWhenStill(() => setShown(src));
      });
    });
    return () => {
      live = false;
      unqueue();
      stop();
    };
  }, [enabled, src, ready]);

  const hue = monogramHue(name);
  return (
    <span
      ref={ref}
      className="relative inline-flex shrink-0 items-center justify-center overflow-hidden ring-1 ring-black/5 dark:ring-white/10"
      style={{ width: size, height: size, borderRadius: Math.max(4, Math.round(size * 0.28)), contain: "strict" }}
      aria-hidden="true"
    >
      <span
        className="absolute inset-0 flex items-center justify-center font-semibold leading-none text-white"
        style={{
          background: `linear-gradient(135deg, hsl(${hue} 55% 48%), hsl(${(hue + 28) % 360} 52% 38%))`,
          fontSize: Math.round(size * 0.42),
          letterSpacing: "-0.02em",
        }}
      >
        {companyInitials(name)}
      </span>
      {ready && (
        // Already fetched and decoded above, so it paints in the same frame.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          width={size}
          height={size}
          decoding="sync"
          referrerPolicy="no-referrer"
          className="absolute inset-0 h-full w-full bg-white object-contain"
          style={{ padding: Math.max(1, Math.round(size * 0.1)) }}
        />
      )}
    </span>
  );
}
