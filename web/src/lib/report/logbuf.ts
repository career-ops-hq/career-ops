// A tiny client-side ring buffer of recent ERRORS (not arbitrary logs → far less
// PII surface) for the in-app bug reporter. Installed once on first import.
import { apiFailureLine } from "./api-line.mjs";

const MAX = 20;
const BUF: string[] = [];

function push(s: string) {
  BUF.push(s.replace(/\s+/g, " ").slice(0, 300));
  if (BUF.length > MAX) BUF.shift();
}

declare global {
  interface Window {
    __coLogBufInstalled?: boolean;
  }
}

if (typeof window !== "undefined" && !window.__coLogBufInstalled) {
  window.__coLogBufInstalled = true;
  const orig = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    try {
      push("[error] " + args.map((a) => (a instanceof Error ? `${a.message}` : String(a))).join(" "));
    } catch {
      /* never break logging */
    }
    orig(...args);
  };
  window.addEventListener("error", (e) => push(`[onerror] ${e.message || ""} @ ${e.filename || ""}:${e.lineno || ""}`));
  // Server-side failures are invisible to console.error — wrap fetch so a
  // degraded API (500, or a route that answered but couldn't do its job) lands
  // in the ring too, with the method (api-line.mjs has the format). Pathname
  // only: query strings can carry company names.
  const origFetch = window.fetch.bind(window);
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const res = await origFetch(...args);
    try {
      const line = apiFailureLine(args[0], args[1], res, location.origin);
      if (line) push(line);
    } catch {
      /* never break fetch */
    }
    return res;
  };
  window.addEventListener("unhandledrejection", (e) => push(`[rejection] ${String((e as PromiseRejectionEvent).reason)}`));
}

export function recentLogs(): string[] {
  return BUF.slice();
}

export function recordWorkerStreamFailure(): void {
  push("[error] /api/run worker-stream-failure");
}
