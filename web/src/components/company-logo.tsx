"use client";

import { useEffect, useState } from "react";
import { companyInitials, monogramHue } from "@/lib/company";
import { cn } from "@/lib/cn";
import { CONFIG_KEY, subscribeConfig } from "@/lib/config-events.mjs";

// A small company mark: the real favicon on a white tile when logos are enabled
// and resolvable, otherwise a deterministic colored monogram. The monogram is
// the always-rendered base layer (SSR-safe + offline floor); the logo fades in
// on top once loaded, and any failure (404/offline/disabled) just leaves the
// monogram showing. See lib/company.ts + /api/logo.
/** Logos are on unless the saved config turns them off (browser only). */
export function readLogosEnabled(): boolean {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    const v = raw ? JSON.parse(raw) : null;
    return v?.logos !== false; // default ON unless explicitly disabled
  } catch {
    return true;
  }
}

/** The one URL a company's mark loads from. */
export function companyLogoSrc(name: string): string {
  return `/api/logo?company=${encodeURIComponent(name)}`;
}

export function CompanyLogo({
  name,
  size = 20,
  className,
}: {
  name: string;
  size?: number;
  className?: string;
}) {
  const [enabled, setEnabled] = useState(false); // monogram-only until config known
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const read = () => setEnabled(readLogosEnabled());
    read();
    return subscribeConfig(window, read);
  }, []);

  const hue = monogramHue(name);
  const radius = Math.max(4, Math.round(size * 0.28));
  // Resolve by NAME, not by a single client-guessed domain: ATS postings carry
  // legal entity names ("Amazon.com Services LLC") that one slug rule cannot
  // resolve, and /api/logo already tries several candidates per name.
  const showImg = enabled && !!name?.trim() && !failed;

  return (
    <span
      className={cn("relative inline-flex shrink-0 items-center justify-center overflow-hidden ring-1 ring-black/5 dark:ring-white/10", className)}
      style={{ width: size, height: size, borderRadius: radius }}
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
      {showImg && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={companyLogoSrc(name)}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className="absolute inset-0 h-full w-full bg-white object-contain transition-opacity duration-200"
          style={{ opacity: loaded ? 1 : 0, padding: Math.max(1, Math.round(size * 0.1)) }}
        />
      )}
    </span>
  );
}
