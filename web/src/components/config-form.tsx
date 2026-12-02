"use client";

import { ReserveHeight } from "@/components/ui/reserve-height";
import { useEffect, useState } from "react";
import {
  Check,
  Terminal,
  Loader2,
  CircleDashed,
  ExternalLink,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { CadenceSettings } from "@/components/followups/cadence-settings";
import { PageFormatSettings } from "@/components/page-format-settings";
import { TemplatesSection } from "@/components/templates/templates-section";
import { persistCliId, readSavedCliId } from "@/lib/saved-cli";
import { keepIfInstalled, pickDefaultInstalled } from "@/lib/cli-pick.mjs";
import { CONFIG_KEY as STORAGE_KEY, writeConfig } from "@/lib/config-events.mjs";

type Cli = {
  id: string;
  name: string;
  run: string;
  url: string;
  installed: boolean;
  path: string | null;
};

type Mode = "cli" | "key" | "manual";

const PROVIDERS = [
  { id: "anthropic", label: "Anthropic (Claude)" },
  { id: "openai", label: "OpenAI" },
  { id: "google", label: "Google (Gemini)" },
  { id: "openrouter", label: "OpenRouter" },
] as const;


// The page detects installed CLIs on the server (a PATH lookup, ~15ms) and passes
// them in, so the list is in the first paint instead of landing ~2s later and
// pushing every section below it down the page.
export function ConfigForm({ initialClis = null, initialRemembered = null }: { initialClis?: Cli[] | null; initialRemembered?: string | null } = {}) {
  const [mode, setMode] = useState<Mode>("cli");
  const [clis, setClis] = useState<Cli[] | null>(initialClis);
  const [cliId, setCliId] = useState<string>("");
  const [provider, setProvider] = useState("anthropic");
  const [apiKey, setApiKey] = useState("");
  const [logos, setLogos] = useState(true);
  const [saved, setSaved] = useState(false);

  // Load saved prefs
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const v = JSON.parse(raw);
        // key/manual are not wired yet (nothing reads them) → never restore into
        // those dead panels; only the Installed-CLI path is functional.
        if (v.mode === "cli") setMode("cli");
        if (v.cliId) setCliId(v.cliId);
        if (v.provider) setProvider(v.provider);
        if (typeof v.logos === "boolean") setLogos(v.logos);
      }
    } catch {
      /* ignore */
    }
  }, []);

  // Detect installed CLIs (server-provided on first render; fetched otherwise).
  useEffect(() => {
    const apply = (list: Cli[], remembered: unknown) => {
      setClis(list);
      setCliId((prev) => {
        // A restored id whose CLI is no longer installed must not stick: it
        // would stay selected and save() would write it straight back, so
        // "open Config and click Save config" could never clear it (#4012).
        if (keepIfInstalled(prev, list)) return prev;
        return pickDefaultInstalled(list, typeof remembered === "string" ? remembered : null) ?? "";
      });
    };
    if (initialClis) {
      apply(initialClis, initialRemembered);
      return;
    }
    fetch("/api/clis")
      .then((r) => r.json())
      .then((d) => apply(d.clis ?? [], d.remembered))
      .catch(() => setClis([]));
  }, [initialClis, initialRemembered]);

  // Persist the highlighted CLI when Config was never saved. Highlight-only
  // looks configured while jobs still read empty localStorage, so whatever is
  // rendered as selected must be written, at ANY installed count. The write
  // lives here and not in the setCliId updater: React runs updaters during
  // render, and the config-changed event it fires makes AssistantConsole set
  // state mid-render.
  useEffect(() => {
    if (clis && cliId && !readSavedCliId()) persistCliId(cliId);
  }, [clis, cliId]);

  function save() {
    // The API key is deliberately NOT persisted: nothing reads it yet (the
    // key/manual panel is unwired) and a secret must never sit in clear-text
    // localStorage. Keys belong in the user's own CLI/provider config.
    writeConfig(localStorage, window, { mode, cliId, provider, logos });
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  const installed = clis?.filter((c) => c.installed) ?? [];

  return (
    <div className="mx-auto max-w-2xl px-6 py-10">
      <h1 className="font-display text-2xl tracking-tight text-landing">Config</h1>
      <p className="mt-1 text-sm text-muted">
        Run career-ops on your own AI, right on your computer. Your CV and data never leave your machine.
      </p>

      {/* Engine mode */}
      <label className="mt-8 mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted">
        AI Engine
      </label>
      <div>
        <ModeCard
          active={mode === "cli"}
          onClick={() => setMode("cli")}
          icon={Terminal}
          title="Use an AI tool you have"
          hint="Recommended"
        />
      </div>

      <div className="mt-6">
        {mode === "cli" && (
          <div>
            <p className="mb-1 text-sm text-muted">
              career-ops uses an AI tool you already have — signed in, your own usage, nothing to paste.
            </p>
            <p className="mb-3 text-xs text-faint">Works with Claude Code, Codex, OpenCode and more — free ones work great.</p>
            <ReserveHeight id="config-cli-list">
            {clis === null ? (
              // Holds roughly one detected-tool row's height so the list or the
              // "No AI tool yet" card does not shove the form down when it lands.
              <div className="flex min-h-[3.25rem] items-center gap-2 text-sm text-muted" role="status">
                <Loader2 className="size-4 motion-safe:animate-spin" /> Checking what&apos;s on your computer…
              </div>
            ) : installed.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border bg-surface/30 p-4 text-sm text-muted">
                No AI tool yet? Free options like <span className="text-foreground">OpenCode</span> with Qwen or GLM work great.{" "}
                <a href="https://career-ops.org/docs/free-ai-engine" target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-brand-text hover:underline">
                  Get one free <ExternalLink className="size-3" />
                </a>
              </div>
            ) : (
              <div className="space-y-2">
                {clis.map((c) => {
                  const selected = c.id === cliId;
                  const rowClassName = cn(
                    "flex items-center gap-3 rounded-xl border px-4 py-3 text-sm transition-colors",
                    selected
                      ? "border-brand/50 bg-brand-soft"
                      : c.installed
                        ? "border-border bg-surface/50"
                        : "border-border/60 bg-surface/20",
                  );

                  if (c.installed) {
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setCliId(c.id)}
                        aria-pressed={selected}
                        className={cn(rowClassName, "w-full cursor-pointer text-left")}
                      >
                        <Check className="size-4 shrink-0 text-emerald-400" />
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          <span className={cn("font-medium", selected ? "text-foreground" : "")}>
                            {c.name}
                          </span>
                          <span className="font-mono text-xs text-faint">{c.run}</span>
                        </span>
                        <span className="hidden max-w-[40%] shrink-0 truncate text-xs text-faint sm:block">
                          {c.path}
                        </span>
                      </button>
                    );
                  }

                  return (
                    <div
                      key={c.id}
                      className={rowClassName}
                    >
                      <CircleDashed className="size-4 shrink-0 text-faint" />
                      <button
                        type="button"
                        disabled
                        className="flex flex-1 items-center gap-2 text-left max-sm:min-h-[44px] cursor-default"
                      >
                        <span className="font-medium text-muted">
                          {c.name}
                        </span>
                        <span className="font-mono text-xs text-faint">{c.run}</span>
                      </button>
                      <a
                        href={c.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex shrink-0 items-center justify-center gap-1 text-xs text-brand-text hover:underline max-sm:min-h-[44px]"
                      >
                        Install <ExternalLink className="size-3" />
                      </a>
                    </div>
                  );
                })}
                {installed.length === 0 && (
                  <p className="rounded-xl border border-dashed border-border bg-surface/30 p-4 text-xs text-muted">
                    No supported CLI found on your PATH. Install one (e.g. Claude Code, Gemini CLI, OpenCode) to get started.
                  </p>
                )}
                <p className="mt-2 text-[11px] leading-relaxed text-faint">
                  Best on <span className="text-muted">Claude Code</span> (live progress, the agentic apply + AI search,
                  reliable evaluation persistence). Other CLIs work for the core flows with reduced features.
                </p>
              </div>
            )}
            </ReserveHeight>
          </div>
        )}

        {mode === "key" && (
          <div className="space-y-5">
            <div>
              <label className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted">
                Provider
              </label>
              <div className="grid gap-2 sm:grid-cols-2">
                {PROVIDERS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setProvider(p.id)}
                    className={cn(
                      "rounded-xl border px-4 py-2.5 text-left text-sm transition-colors",
                      provider === p.id
                        ? "border-brand/50 bg-brand-soft text-foreground"
                        : "border-border bg-surface/50 text-muted hover:bg-surface-hover hover:text-foreground",
                    )}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-[0.18em] text-muted">
                Paste an AI key
              </label>
              <p className="mb-2 text-xs text-faint">Bring a key from OpenAI, Anthropic, and others.</p>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-…"
                autoComplete="off"
                className="w-full rounded-xl border border-border bg-surface/60 px-4 py-2.5 font-mono text-sm outline-none transition-colors placeholder:text-faint focus:border-brand/50"
              />
              <p className="mt-2 text-xs text-faint">
                Stored only in this browser — never sent anywhere but your chosen provider.
              </p>
            </div>
          </div>
        )}

        {mode === "manual" && (
          <div className="rounded-xl border border-dashed border-border bg-surface/30 p-4 text-sm text-muted">
            The easiest way in — no keys, nothing to set up. On the roadmap.
          </div>
        )}
      </div>

      {/* Appearance / privacy */}
      <label className="mt-8 mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted">
        Appearance
      </label>
      <button
        type="button"
        onClick={() => setLogos((v) => !v)}
        className="flex w-full items-center justify-between gap-4 rounded-xl border border-border bg-surface/50 px-4 py-3 text-left transition-colors hover:bg-surface-hover"
      >
        <span className="min-w-0">
          <span className="block text-sm font-medium text-foreground">Company logos</span>
          <span className="mt-0.5 block text-xs text-faint">
            Show each company&apos;s real logo. Fetched once through your local server and cached on
            disk — only the employer domain is sent to a third party. Off = colored monograms only.
          </span>
        </span>
        <span
          className={cn(
            "relative h-6 w-11 shrink-0 rounded-full transition-colors",
            logos ? "bg-brand" : "bg-surface-hover",
          )}
        >
          <span
            className={cn(
              "absolute top-0.5 size-5 rounded-full bg-white shadow transition-transform",
              logos ? "translate-x-[1.375rem]" : "translate-x-0.5",
            )}
          />
        </span>
      </button>

      {/* Each of these loads its data after first paint; reserving last visit's
          height keeps everything below from jumping when it lands. */}
      <ReserveHeight id="config-cadence"><CadenceSettings /></ReserveHeight>

      <ReserveHeight id="config-page-format"><PageFormatSettings /></ReserveHeight>

      <ReserveHeight id="config-templates-cv"><TemplatesSection kind="cv" /></ReserveHeight>

      <ReserveHeight id="config-templates-cover"><TemplatesSection kind="cover" /></ReserveHeight>

      <div className="mt-8 flex items-center gap-3">
        <button
          type="button"
          onClick={save}
          className="inline-flex items-center justify-center gap-2 rounded-full bg-brand px-5 py-2 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-200 max-sm:min-h-[44px]"
        >
          {saved ? <Check className="size-4" /> : null}
          {saved ? "Saved" : "Save config"}
        </button>
        <span className="text-xs text-faint">Local-first · on our roadmap</span>
      </div>
    </div>
  );
}

function ModeCard({
  active,
  onClick,
  icon: Icon,
  title,
  hint,
  disabled,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  hint: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      className={cn(
        "flex w-full flex-col gap-1.5 rounded-xl border px-4 py-3 text-left transition-colors",
        disabled
          ? "cursor-not-allowed border-border bg-surface/30 opacity-55"
          : active
            ? "border-brand/50 bg-brand-soft"
            : "border-border bg-surface/50 hover:bg-surface-hover",
      )}
    >
      <Icon className={cn("size-4", active && !disabled ? "text-brand-text" : "text-muted")} />
      <span className="text-sm font-medium text-foreground">{title}</span>
      <span className="text-xs text-faint">{hint}</span>
    </button>
  );
}
