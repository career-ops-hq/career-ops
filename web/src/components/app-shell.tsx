"use client";

import { useEffect, useState } from "react";
import { PanelLeftClose, PanelLeftOpen, MoveHorizontal } from "lucide-react";
import { cycleWidth } from "@/lib/appearance"; // same store as the Config page; ignored until saved settings have loaded
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";
import { CoMark } from "@/components/co-mark";
import { AssistantConsole } from "@/components/assistant-console";
import { MobileNav, translateNavChip, translateNavLabel } from "@/components/mobile-nav";
import { ThemeToggle } from "@/components/theme-toggle";
import { useT } from "@/components/i18n-provider";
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
  const t = useT();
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
        {t("Skip to content")}
      </a>
      <MobileNav followupsEnabled={followupsEnabled} />
      <div className="flex min-h-screen">
        <aside className={cn("sticky top-0 hidden print:hidden h-screen w-60 shrink-0 flex-col overflow-y-auto border-r border-border bg-surface/30 p-4", !collapsed && "md:flex")}>
          <Link href="/" className="mb-8 flex items-center gap-2.5 px-1">
            <CoMark size={32} />
            <span className={`${instrumentSerif.className} relative -top-px text-2xl font-normal tracking-tight text-landing`}>
              career-ops
            </span>
          </Link>
          <div className="mb-4 flex items-center gap-1 px-1">
            <button type="button" onClick={toggleSidebar} aria-label={t("Hide sidebar")} title={t("Hide sidebar")} className="rounded-md p-2 text-muted hover:bg-surface-hover hover:text-foreground">
              <PanelLeftClose className="size-4" />
            </button>
            <button type="button" onClick={cycleWidth} aria-label={t("Change page width")} title={t("Page width: small / medium / full")} className="rounded-md p-2 text-muted hover:bg-surface-hover hover:text-foreground">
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
                  {translateNavLabel(t, label)}
                  {chip && (
                    <span className="ml-auto rounded-full border border-brand/30 bg-brand-soft px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-brand-text">
                      {translateNavChip(t, chip)}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>

          <WorkerPills />

          {/* Ask and the version pill sit over the sidebar's foot on tall windows. When
              the usage meter makes the sidebar overflow, keep the footer pinned there
              so its padding still clears them; the sidebar scrolls under it. */}
          <div className="mt-auto space-y-3 pb-16 pt-4 md-tall:pb-40 md-tall:sticky md-tall:bottom-0 md-tall:bg-background md-tall:bg-linear-to-b md-tall:from-surface/30 md-tall:to-surface/30">
            <UsageMeter />
            <ThemeToggle showLabel />
          </div>
        </aside>
        {collapsed && (
          <button type="button" onClick={toggleSidebar} aria-label={t("Show sidebar")} title={t("Show sidebar")}
            className="fixed left-3 top-3 z-30 hidden rounded-md border border-border bg-surface p-2 text-muted hover:text-foreground md:block print:hidden">
            <PanelLeftOpen className="size-4" />
          </button>
        )}
        {/* With no sidebar beside it (below md, or hidden), the version pill and Ask float
            over the main column: leave room under the page so its last rows scroll clear
            of them (#9377). Phones already get it from PageFrame's max-sm:pb-24. */}
        <main id="main-content" tabIndex={-1} className={cn("flex-1 overflow-x-hidden focus:outline-none", collapsed ? "sm:pb-12 md-tall:pb-32" : "sm:max-md:pb-12")}>{children}</main>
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
