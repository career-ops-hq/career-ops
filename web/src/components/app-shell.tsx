"use client";

import { useEffect, useState } from "react";
import { PanelLeftClose, PanelLeftOpen, MoveHorizontal } from "lucide-react";
import { cycleWidth } from "@/lib/appearance"; // same store as the Config page; ignored until saved settings have loaded
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";
import { useScrollMore } from "@/lib/use-scroll-more";
import { CoMark } from "@/components/co-mark";
import { AssistantConsole } from "@/components/assistant-console";
import { MobileNav } from "@/components/mobile-nav";
import { ThemeToggle } from "@/components/theme-toggle";
import { BackToTop } from "@/components/back-to-top";
import { CommandPalette } from "@/components/command-palette";
import { JobsProvider } from "@/components/jobs/job-store";
import { PipelineProvider } from "@/components/pipeline/pipeline-provider";
import { ApplyProvider } from "@/components/apply/apply-provider";
import { ExploreProvider } from "@/components/explore/explore-provider";
import { FirstScoreView } from "@/components/explore/first-score-view";
import { BetaBanner } from "@/components/beta/beta-banner";
import { WorkerPills } from "@/components/jobs/worker-pills";
import { UsageMeter } from "@/components/usage-meter";
import { instrumentSerif } from "@/lib/fonts";
import { visibleNavItems, isActivePath } from "@/lib/nav-items";

export function AppShell({ children, followupsEnabled }: { children: React.ReactNode; followupsEnabled: boolean }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const navScroll = useScrollMore<HTMLDivElement>("y");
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
      <div className="flex min-h-[calc(100vh/var(--co-z,1))]">
        <aside className={cn("sticky top-0 hidden print:hidden h-[calc(100vh/var(--co-z,1))] w-60 shrink-0 flex-col border-r border-border bg-surface/30", !collapsed && "desk:flex")}>
          {/* The nav scrolls in its own region; the strip below it stays clear for the
              fixed pre-release pill (and the Ask button on tall screens), so neither
              can sit on top of a nav link on a short screen. */}
          {/* On a short screen the bottom edge fades while links sit below it. */}
          <div ref={navScroll.ref} data-scroll-more={navScroll.more ? "" : undefined} className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 pb-2 [@media(max-height:640px)]:pb-0 [&[data-scroll-more]]:[mask-image:linear-gradient(to_bottom,black_calc(100%-2.5rem),transparent)]">
          <Link href="/" className="mb-8 flex items-center gap-2.5 px-1 [@media(min-height:561px)_and_(max-height:800px)]:mb-3 [@media(max-height:560px)]:mb-1">
            <CoMark size={32} />
            <span className={`${instrumentSerif.className} relative -top-px text-2xl font-normal tracking-tight text-landing`}>
              career-ops
            </span>
          </Link>
          <div className="mb-4 flex items-center gap-1 px-1 [@media(max-height:800px)]:mb-1">
            <button type="button" onClick={toggleSidebar} aria-label="Hide sidebar" title="Hide sidebar" className="rounded-md p-2 text-muted hover:bg-surface-hover hover:text-foreground [@media(max-height:560px)]:p-1.5">
              <PanelLeftClose className="size-4" />
            </button>
            <button type="button" onClick={cycleWidth} aria-label="Change page width" title="Page width: small / medium / full" className="rounded-md p-2 text-muted hover:bg-surface-hover hover:text-foreground [@media(max-height:560px)]:p-1.5">
              <MoveHorizontal className="size-4" />
            </button>
          </div>
          <CommandPalette followupsEnabled={followupsEnabled} />
          <nav className="flex flex-col gap-1 [@media(max-height:800px)]:gap-0">
            {visibleNavItems(followupsEnabled).map(({ href, label, icon: Icon, chip }) => {
              const active = isActivePath(href, pathname);
              return (
                <Link
                  key={href}
                  href={href}
                  className={cn(
                    "flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors [@media(min-height:561px)_and_(max-height:800px)]:py-1 [@media(max-height:560px)]:py-0.5",
                    active
                      ? "bg-brand-soft text-brand-text"
                      : "text-muted hover:bg-surface-hover hover:text-foreground",
                  )}
                >
                  <Icon className="size-4" />
                  {label}
                  {chip && (
                    <span className="ml-auto rounded-full border border-brand/30 bg-brand-soft px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-brand-text">
                      {chip}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>

          <WorkerPills />

          <div className="mt-auto space-y-3 pt-4 [@media(max-height:640px)]:space-y-1 [@media(max-height:640px)]:pt-1">
            <UsageMeter />
            <ThemeToggle showLabel />
          </div>
          </div>
          {/* Room for the pre-release pill: one line (about 3rem with its margin) on a short screen. */}
          <div aria-hidden className="h-24 shrink-0 md-tall:h-40 [@media(max-height:800px)]:h-14" />
        </aside>
        {collapsed && (
          <button type="button" onClick={toggleSidebar} aria-label="Show sidebar" title="Show sidebar"
            className="fixed left-3 top-3 z-30 hidden rounded-md border border-border bg-surface p-2 text-muted hover:text-foreground desk:block print:hidden">
            <PanelLeftOpen className="size-4" />
          </button>
        )}
        <main id="main-content" tabIndex={-1} className={cn("flex-1 overflow-x-hidden focus:outline-none", collapsed && "desk:pl-12")}>{children}</main>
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
