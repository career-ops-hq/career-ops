"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { PanelLeftClose, PanelLeftOpen, MoveHorizontal } from "lucide-react";
import { cycleWidth } from "@/lib/appearance"; // same store as the Config page; ignored until saved settings have loaded
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";
import { CoMark } from "@/components/co-mark";
import { MobileNav } from "@/components/mobile-nav";
import { ThemeToggle } from "@/components/theme-toggle";
import { BackToTop } from "@/components/back-to-top";
import { JobsProvider } from "@/components/jobs/job-store";
import { PipelineProvider } from "@/components/pipeline/pipeline-provider";
import { ApplyProvider } from "@/components/apply/apply-provider";
import { ExploreProvider } from "@/components/explore/explore-provider";
import { WorkerPills } from "@/components/jobs/worker-pills";
import { UsageMeter } from "@/components/usage-meter";
import { instrumentSerif } from "@/lib/fonts";
import { visibleNavItems, isActivePath } from "@/lib/nav-items";
// Installed here, not by the lazily loaded BetaBanner, so the client error
// ring-buffer still catches errors from the very first render.
import "@/lib/report/logbuf";

// Shell widgets that are closed or idle on first paint get their own chunks, so
// every route's entry JS no longer carries the assistant console (~1.4k lines),
// the command palette, the first-score overlay and the beta reporter. They still
// render on the server; only their client code is split out of the route entry.
const AssistantConsole = dynamic(() => import("@/components/assistant-console").then((m) => m.AssistantConsole));
const CommandPalette = dynamic(() => import("@/components/command-palette").then((m) => m.CommandPalette));
const FirstScoreView = dynamic(() => import("@/components/explore/first-score-view").then((m) => m.FirstScoreView));
const BetaBanner = dynamic(() => import("@/components/beta/beta-banner").then((m) => m.BetaBanner));

// The console's chunk can arrive after the buttons that open it have hydrated.
// Keep the last "co-assistant" request made before it mounts; the console
// replays it on mount (see assistant-console.tsx), so an early click is not lost.
if (typeof window !== "undefined") {
  const w = window as Window & { __coAssistantReady?: boolean; __coAssistantPending?: unknown };
  window.addEventListener("co-assistant", (e) => {
    if (!w.__coAssistantReady) w.__coAssistantPending = (e as CustomEvent).detail ?? {};
  });
}

export function AppShell({ children, followupsEnabled }: { children: React.ReactNode; followupsEnabled: boolean }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem("career-ops:sidebar") === "hidden");
    } catch {
      /* ignore */
    }
  }, []);
  const toggleSidebar = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem("career-ops:sidebar", next ? "hidden" : "shown");
    } catch {
      /* ignore */
    }
  };
  return (
    <JobsProvider>
      <PipelineProvider>
      <ApplyProvider>
      <ExploreProvider>
      <a
        href="#main-content"
        className="sr-only rounded-md bg-brand text-sm font-medium text-brand-foreground focus:not-sr-only focus:fixed focus:px-3 focus:py-2 focus:left-3 focus:top-3 focus:z-[100] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
      >
        Skip to content
      </a>
      <MobileNav followupsEnabled={followupsEnabled} />
      <div className="flex md:min-h-screen">
        <aside className={cn("sticky top-0 hidden print:hidden h-screen w-60 shrink-0 flex-col overflow-y-auto border-r border-border bg-surface/30 p-4", !collapsed && "md:flex")}>
          <Link href="/" className="mb-8 flex items-center gap-2.5 px-1">
            <CoMark size={32} />
            <span className={`${instrumentSerif.className} relative -top-px text-2xl font-normal tracking-tight text-landing`}>
              career-ops
            </span>
          </Link>
          <div className="mb-4 flex items-center gap-1 px-1">
            <button type="button" onClick={toggleSidebar} aria-label="Hide sidebar" title="Hide sidebar" className="rounded-md p-2 text-muted hover:bg-surface-hover hover:text-foreground">
              <PanelLeftClose className="size-4" />
            </button>
            <button type="button" onClick={cycleWidth} aria-label="Change page width" title="Page width: small / medium / full" className="rounded-md p-2 text-muted hover:bg-surface-hover hover:text-foreground">
              <MoveHorizontal className="size-4" />
            </button>
          </div>
          <CommandPalette followupsEnabled={followupsEnabled} />
          <nav className="flex flex-col gap-1">
            {visibleNavItems(followupsEnabled).map(({ href, label, icon: Icon, chip }) => {
              const active = isActivePath(href, pathname);
              return (
                <Link
                  key={href}
                  href={href}
                  className={cn(
                    "flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors",
                    active
                      ? "bg-brand-soft text-brand-text"
                      : "text-muted hover:bg-surface-hover hover:text-foreground",
                  )}
                >
                  <Icon className="size-4" />
                  {label}
                  {chip && (
                    <span className="ml-auto rounded-full border border-brand/30 bg-brand-soft px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-brand-text">
                      {chip}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>

          <WorkerPills />

          <div className="mt-auto space-y-3 pb-20 pt-4 md-tall:pb-40">
            <UsageMeter />
            <ThemeToggle showLabel />
          </div>
        </aside>
        {collapsed && (
          <button type="button" onClick={toggleSidebar} aria-label="Show sidebar" title="Show sidebar"
            className="fixed left-3 top-3 z-30 hidden rounded-md border border-border bg-surface p-2 text-muted hover:text-foreground md:block print:hidden">
            <PanelLeftOpen className="size-4" />
          </button>
        )}
        {/* With the sidebar hidden, the fixed "Show sidebar" button sits in the
            page's top-left corner; the gutter keeps it off full-width page titles. */}
        <main id="main-content" tabIndex={-1} className={cn(collapsed && "md:pl-12 print:pl-0", "min-w-0 flex-1 overflow-x-hidden pb-[calc(1.5rem+env(safe-area-inset-bottom))] focus:outline-none md:pb-8 md-tall:pb-0 [[data-long-page]_&]:pb-[calc(4.75rem+env(safe-area-inset-bottom))] md:[[data-long-page]_&]:pb-24")}>{children}</main>
        <div className="print:hidden">
          <AssistantConsole />
          <BackToTop />
          <FirstScoreView />
          <BetaBanner />
        </div>
      </div>
      </ExploreProvider>
      </ApplyProvider>
      </PipelineProvider>
    </JobsProvider>
  );
}
