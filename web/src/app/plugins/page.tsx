"use client";

import { useState, useEffect, useRef } from "react";
import { Blocks, CheckCircle2, Key, Power } from "lucide-react";

type Plugin = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  active: boolean;
  hooks: string[];
  requiredEnv: string[];
  missingEnv: string[];
  configured: boolean;
  approved: boolean;
  blockedReason?: string | null;
};

export default function PluginsPage() {
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latestFetchId = useRef(0);

  const fetchPlugins = async () => {
    const requestId = ++latestFetchId.current;
    const isLatest = () => requestId === latestFetchId.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/plugins");
      const data = await res.json().catch(() => ({}));
      if (!isLatest()) return;
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : `Failed to load plugins (${res.status})`);
        return;
      }
      setPlugins(Array.isArray(data.plugins) ? data.plugins : []);
    } catch (err: unknown) {
      if (isLatest()) {
        setError(err instanceof Error ? err.message : "Failed to load plugins");
      }
    } finally {
      if (isLatest()) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    fetchPlugins();
  }, []);

  const togglePlugin = async (plugin: Plugin) => {
    setToggling(plugin.id);
    setError(null);
    try {
      const res = await fetch("/api/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pluginId: plugin.id, enabled: !plugin.enabled }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.error === "string" ? data.error : "Failed to update plugin state");
        return;
      }
      await fetchPlugins();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to update plugin state");
    } finally {
      setToggling(null);
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6 animate-in fade-in duration-200">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2.5">
            <Blocks className="size-6 text-brand-text" />
            Plugins & Integrations
          </h1>
          <p className="text-xs text-muted mt-1">
            Optional integrations stored in{" "}
            <code className="text-[11px] font-mono bg-surface-hover px-1 py-0.5 rounded">config/plugins.yml</code>.
            Installing and capability approval stay in the command line; toggle already-approved plugins on or off here.
          </p>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-400">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {loading ? (
          <div className="p-12 text-center text-sm text-muted col-span-2">Loading plugins...</div>
        ) : (
          plugins.map((plugin) => (
            <div
              key={plugin.id}
              className={`rounded-xl border p-5 bg-surface flex flex-col justify-between shadow-sm space-y-4 ${
                plugin.enabled ? "border-brand/40 bg-brand-soft/10" : "border-border"
              }`}
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="font-bold text-base text-foreground">{plugin.name}</h2>
                    <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                      {plugin.hooks.map((h) => (
                        <span key={h} className="rounded bg-surface-hover border border-border px-1.5 py-0.5 text-[10px] font-mono text-faint">
                          hook:{h}
                        </span>
                      ))}
                    </div>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide flex items-center gap-1 ${
                      plugin.active
                        ? "bg-emerald-500/10 border border-emerald-500/30 text-emerald-800 dark:text-emerald-400"
                        : plugin.blockedReason
                          ? "bg-red-500/10 border border-red-500/30 text-red-700 dark:text-red-400"
                          : plugin.enabled
                            ? "bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-400"
                            : "bg-surface-hover border border-border text-muted"
                    }`}
                  >
                    {plugin.active ? (
                      <>
                        <CheckCircle2 className="size-3" /> Enabled
                      </>
                    ) : plugin.blockedReason ? (
                      "Integrity blocked"
                    ) : plugin.enabled ? (
                      "Missing env"
                    ) : (
                      "Disabled"
                    )}
                  </span>
                </div>

                <p className="text-xs text-muted leading-relaxed">{plugin.description}</p>

                {plugin.blockedReason && (
                  <div
                    role="alert"
                    className="rounded-lg border border-red-500/30 bg-red-500/10 p-2.5 text-[11px] text-red-700 dark:text-red-400"
                  >
                    {plugin.blockedReason}
                  </div>
                )}

                {plugin.requiredEnv.length > 0 && (
                  <div className="space-y-1 pt-1">
                    <div className="text-[11px] font-semibold text-faint flex items-center gap-1">
                      <Key className="size-3" /> Required Environment Variables:
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {plugin.requiredEnv.map((env) => (
                        <code key={env} className="rounded bg-surface-hover border border-border px-1.5 py-0.5 text-[10px] font-mono text-foreground">
                          {env}
                        </code>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-border/60 flex items-center justify-between gap-2">
                <div className="text-[11px] text-faint">
                  {plugin.configured
                    ? "Credentials detected"
                    : `Missing env: ${(plugin.missingEnv ?? plugin.requiredEnv).join(", ")}`}
                </div>
                {plugin.enabled || plugin.approved ? (
                  <button
                    type="button"
                    disabled={toggling === plugin.id}
                    onClick={() => togglePlugin(plugin)}
                    className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                      plugin.enabled
                        ? "bg-surface-hover border border-border text-foreground hover:bg-surface"
                        : "bg-brand text-brand-foreground hover:opacity-90"
                    }`}
                  >
                    <Power className="size-3.5" />
                    {toggling === plugin.id ? "Updating..." : plugin.enabled ? "Disable" : "Enable"}
                  </button>
                ) : (
                  <span className="text-[11px] text-muted text-right">
                    Needs CLI approval:{" "}
                    <code className="rounded bg-surface-hover border border-border px-1.5 py-0.5 text-[10px] font-mono text-foreground">
                      node plugins.mjs enable {plugin.id}
                    </code>
                  </span>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
