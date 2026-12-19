// The ONE action registry — the single source of truth for "what can be done".
// Both UI controls and the assistant dispatch the SAME entries via dispatch(),
// so the human UI and the agentic UI can never drift. Pure module (no React
// hooks): the caller assembles `ctx` from its hooks and passes it in.
//
// The model emits intents as a vendor-neutral text envelope (<<act:ID {json}>>),
// parsed CLIENT-SIDE; the registry validates args by hand (no zod dep) and gates
// side-effects. Resolution of "all the Anthropic ones" happens here, off the
// client pipeline snapshot — the model never sees or invents URLs.

import type { Application, InboxJob } from "@/lib/career-ops";
import type { Job } from "@/components/jobs/job-store";
import { normalizeTextKey } from "@/lib/core/normalize-text-key.mjs";
import { normalizeMemoryFact } from "@/lib/memory-fact.mjs";
import { coercePersonalization, SECTIONS } from "@/lib/personalization.mjs";
import { formatBatchSpendConfirmation, requiresBatchSpendConfirmation } from "@/lib/run-cost-estimate.mjs";
import { evaluationNeedsReview } from "@/lib/job-gate.mjs";
import { interpolate, translateStatus, type T, type Vars } from "@/lib/i18n";

/** Tracker numbers compare numerically, so "007" finds row 7. */
function applicationByNumber<T extends { n: string }>(apps: T[], n: string): T | undefined {
  if (!/^\d+$/.test(n)) return undefined;
  const target = Number(n);
  return apps.find((a) => Number(a.n) === target);
}

export const BATCH_CAP = 12; // hard ceiling on a single fan-out

// Canonical states (templates/states.yml) — the web validates against the same set.
const CANON_STATUS = ["Evaluated", "Speculative", "Applied", "Responded", "Assessment", "Interview", "Offer", "Hired", "Rejected", "Discarded", "SKIP"];

const TAB_VALUES = [
  "INBOX", "ALL", "EVALUATED", "SPECULATIVE", "APPLIED", "RESPONDED", "ASSESSMENT", "INTERVIEW", "OFFER", "HIRED", "REJECTED", "DISCARDED", "SKIP", "OTHER",
] as const;
const SORT_VALUES = ["company", "role", "score", "status", "date"] as const;

export type StartJobInput = {
  title: string;
  subtitle?: string;
  kind: string;
  input: string;
  page?: string;
  batchId?: string;
};

/** User-facing copy in the viewer's language (falls back to the English source). */
function tx(ctx: ActionCtx, key: string, vars?: Vars): string {
  return ctx.t ? ctx.t(key, vars) : interpolate(key, vars);
}

export type ActionCtx = {
  push: (path: string) => void; // router.push — section/detail change
  replace: (path: string) => void; // router.replace — incremental filter tweak
  startJob: (opts: StartJobInput) => string | null;
  inbox: InboxJob[];
  applications: Application[]; // tracker snapshot — resolve #n → company/role for confirms
  jobForUrl: (url: string) => Job | undefined; // skip-if-done / retry logic
  estimateCost?: (kind: string, count: number) => { tokens?: number; usd?: number };
  rememberFact: (fact: string) => void;
  writeStatus: (n: string, status: string) => void | Promise<void>; // UPDATE-only writeback via /api/status
  setApplyField: (idOrLabel: string, value: string) => void; // edit an apply-proxy answer
  startApply: (url: string) => void; // open the apply form-proxy for a posting URL
  applyExplore?: (patch: Record<string, unknown>, opts?: { merge?: boolean; run?: boolean }) => void; // build a FREE discovery search
  // These resolve to null once the route confirms the write, else to a sentence saying it was not saved.
  writeProfile?: (patch: Record<string, unknown>) => Promise<string | null>; // merge-safe config/profile.yml write
  writePortals?: (roles: string[], location?: string[]) => Promise<string | null>; // merge-safe portals.yml title_filter write
  writePersonalization?: (patch: Record<string, unknown>) => Promise<string | null>; // section-safe modes/_profile.md write
  t?: T; // viewer's UI language for confirm summaries / notes; English when absent
};

export type ProfilePatch = {
  name?: string;
  email?: string;
  location?: string;
  roles?: string[];
  compMin?: number;
  compMax?: number;
  currency?: string;
  remote?: string;
  seniority?: string;
};

// House-style hand validation (no zod). Keeps only well-formed, confident fields.
function coerceProfile(raw: Record<string, unknown>): ProfilePatch {
  const out: ProfilePatch = {};
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : undefined);
  out.name = str(raw.name);
  out.email = str(raw.email);
  out.location = str(raw.location);
  out.currency = str(raw.currency);
  out.remote = str(raw.remote);
  out.seniority = str(raw.seniority);
  out.compMin = num(raw.compMin);
  out.compMax = num(raw.compMax);
  if (Array.isArray(raw.roles)) out.roles = raw.roles.filter((r): r is string => typeof r === "string" && r.trim().length > 0).map((r) => r.trim()).slice(0, 6);
  return out;
}

// `failure` settles after a confirmed write: null when it saved, otherwise the
// reason, which the console shows on that write's own confirmation card.
export type DoneInfo = { jobIds?: string[]; batchId?: string; note?: string; failure?: Promise<string | null> };
export type DispatchResult =
  | ({ status: "done" } & DoneInfo)
  | { status: "ignored"; note?: string }
  | { status: "confirm"; summary: string; statusChange?: undefined; run: () => DoneInfo }
  | { status: "confirm"; summary: string; statusChange: { n: string; status: string }; run: () => Promise<DoneInfo> };

// ── helpers ──────────────────────────────────────────────────────────────
const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
// Same shape as core normalizeTextKey(s, " ") — keeps accents/CJK, strips punct (#2666).
const normCompany = (s: string) => normalizeTextKey(s, " ");

// Allow only in-app routes (with optional :segment and ?query). Blocks anything
// that isn't one of the app's own sections — the model can't navigate offsite.
function isAllowedPath(p: string): boolean {
  if (!p.startsWith("/")) return false;
  if (/^(https?:)?\/\//i.test(p)) return false;
  const path = p.split(/[?#]/)[0];
  if (path === "/") return true;
  // The apply checklist is the one two-segment route. A wider pattern would
  // also allow /explore/:x/apply and similar paths this app does not have.
  if (/^\/pipeline\/[^/]+\/apply$/.test(path)) return true;
  return /^\/(explore|pipeline|portals|analytics|cv|config|apply|jobs)(\/[^/]+)?$/.test(path);
}

function genBatchId(): string {
  return `batch-${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
}

type EvaluationBlock = "review" | "running" | "evaluated" | null;

function evaluationBlock(job: Job | undefined, rerun: boolean): EvaluationBlock {
  if (evaluationNeedsReview(job)) return "review";
  if (job?.status === "running") return "running";
  if (job?.status === "done" && !rerun) return "evaluated";
  return null;
}

function evaluationBatchNote(company: string, blocks: EvaluationBlock[]) {
  const stopped = blocks.filter((block) => block === "review").length;
  const running = blocks.filter((block) => block === "running").length;
  return [
    stopped ? `${stopped} ${company} ${stopped === 1 ? "posting needs" : "postings need"} review. Open the stopped evaluations in Workers to see why.` : "",
    running ? `${running} ${company} ${running === 1 ? "evaluation is" : "evaluations are"} already running.` : "",
  ].filter(Boolean).join(" ");
}

// ── actions ──────────────────────────────────────────────────────────────
type ActionDef = {
  sideEffect: "none" | "spend" | "write";
  // parse returns typed args or null (invalid → envelope ignored)
  run: (raw: Record<string, unknown>, ctx: ActionCtx) => DispatchResult;
};

const ACTIONS: Record<string, ActionDef> = {
  navigate: {
    sideEffect: "none",
    run: (raw, ctx) => {
      const path = raw.path;
      if (!isStr(path) || !isAllowedPath(path)) return { status: "ignored", note: "blocked navigation" };
      ctx.push(path);
      return { status: "done" };
    },
  },

  filterPipeline: {
    sideEffect: "none",
    run: (raw, ctx) => {
      const sp = new URLSearchParams();
      const tab = typeof raw.tab === "string" ? raw.tab.toUpperCase() : "";
      if ((TAB_VALUES as readonly string[]).includes(tab)) sp.set("tab", tab);
      const min = typeof raw.min === "number" ? raw.min : parseFloat(String(raw.min ?? ""));
      if (Number.isFinite(min) && min >= 0 && min <= 5) sp.set("min", String(min));
      if (isStr(raw.q)) sp.set("q", String(raw.q).slice(0, 80));
      const sort = typeof raw.sort === "string" ? raw.sort : "";
      if ((SORT_VALUES as readonly string[]).includes(sort)) sp.set("sort", sort);
      const dir = Number(raw.dir);
      if (dir === 1 || dir === -1) sp.set("dir", String(dir));
      const qs = sp.toString();
      ctx.replace(`/pipeline${qs ? `?${qs}` : ""}`);
      return { status: "done" };
    },
  },

  evaluate: {
    sideEffect: "spend",
    run: (raw, ctx) => {
      const url = raw.url;
      if (!isStr(url) || !/^https?:\/\//i.test(url)) return { status: "ignored", note: "invalid url" };
      const ex = ctx.jobForUrl(url);
      const block = evaluationBlock(ex, raw.rerun === true);
      if (block === "review") return { status: "ignored", note: tx(ctx, "The evaluation stopped at a condition. Open its Needs review worker to see what stopped it.") };
      if (block === "running") return { status: "ignored", note: tx(ctx, "An evaluation is already running for this posting.") };
      if (block === "evaluated") return { status: "ignored", note: tx(ctx, "This posting was already evaluated.") };
      const id = ctx.startJob({
        title: isStr(raw.title) ? String(raw.title) : tx(ctx, "Evaluate"),
        subtitle: isStr(raw.subtitle) ? String(raw.subtitle) : undefined,
        kind: "evaluate",
        input: url,
        page: "/pipeline",
      });
      return { status: "done", jobIds: id ? [id] : [] };
    },
  },

  evaluateCompany: {
    sideEffect: "spend",
    run: (raw, ctx) => {
      const company = raw.company;
      if (!isStr(company)) return { status: "ignored", note: "missing company" };
      const target = normCompany(company);
      const rerun = raw.rerun === true;
      const cap = Number.isFinite(Number(raw.max)) ? Math.min(BATCH_CAP, Number(raw.max)) : BATCH_CAP;

      // statusScope: only 'inbox' is supported (Application rows carry no URL).
      const matches = ctx.inbox.filter((j) => {
        if (j.done) return false;
        const c = normCompany(j.company);
        return c === target || c.includes(target) || target.includes(c);
      });
      const postings = [...new Map(matches.map((j) => [j.url, j])).values()];
      const candidates = postings.map((job) => ({ job, block: evaluationBlock(ctx.jobForUrl(job.url), rerun) }));
      const pending = candidates.filter(({ block }) => block === null).map(({ job }) => job).slice(0, cap);
      if (pending.length === 0) {
        return {
          status: "ignored",
          note: evaluationBatchNote(company, candidates.map(({ block }) => block)) || (matches.length > 0
            ? tx(ctx, "Already evaluated every {company} posting.", { company })
            : tx(ctx, "No pending {company} postings in your inbox.", { company })),
        };
      }

      const fire = (): DoneInfo => {
        // Reclassify every posting before any launch, but only spend on workers
        // that were selected when the confirmation card opened.
        const selected = new Set(pending);
        const current = postings.map((job) => ({ job, block: evaluationBlock(ctx.jobForUrl(job.url), rerun) }));
        const eligible = current.filter(({ job, block }) => selected.has(job) && block === null).map(({ job }) => job);
        const note = evaluationBatchNote(company, current.map(({ block }) => block));
        const batchId = eligible.length > 1 ? genBatchId() : undefined;
        const ids = eligible
          .map((j) =>
            ctx.startJob({
              title: tx(ctx, "Evaluate · {company}", { company: j.company }),
              subtitle: j.role,
              kind: "evaluate",
              input: j.url,
              page: "/pipeline",
              batchId,
            }),
          )
          .filter((x): x is string => !!x);
        return { jobIds: ids, batchId, note: note || (!eligible.length ? "These postings were already evaluated." : undefined) };
      };

      if (!requiresBatchSpendConfirmation(pending.length)) return { status: "done", ...fire() };
      const estimate = ctx.estimateCost?.("evaluate", pending.length) ?? {};
      return {
        status: "confirm",
        summary: formatBatchSpendConfirmation(
          tx(ctx, "Evaluate {n} {company} postings", { n: pending.length, company }),
          pending.length,
          estimate,
        ),
        run: fire,
      };
    },
  },

  explore: {
    // FREE: opens the Explorer and builds a discovery search. Zero tokens — it
    // never spends, so it bypasses the confirm gate. The provider clamps/validates.
    sideEffect: "none",
    run: (raw, ctx) => {
      if (!ctx.applyExplore) return { status: "ignored", note: "explore unavailable here" };
      const run = raw.run === true;
      const merge = raw.merge === true;
      ctx.push("/explore");
      ctx.applyExplore(raw, { merge, run });
      return { status: "done", note: run ? tx(ctx, "Scanning the ATS network for fresh roles (free)…") : tx(ctx, "Opened Explore with your filters.") };
    },
  },

  research: {
    sideEffect: "spend",
    run: (raw, ctx) => {
      const target = raw.target;
      if (!isStr(target)) return { status: "ignored", note: "missing target" };
      const id = ctx.startJob({
        title: isStr(raw.title) ? String(raw.title) : tx(ctx, "Research"),
        kind: "research",
        input: target,
        page: "/pipeline",
      });
      return { status: "done", jobIds: id ? [id] : [] };
    },
  },

  generatePdf: {
    sideEffect: "spend",
    run: (raw, ctx) => {
      const n = String(raw.n ?? "").trim();
      if (!n) return { status: "ignored", note: "need an application #" };
      const app = applicationByNumber(ctx.applications, n);
      const id = ctx.startJob({ title: tx(ctx, "CV PDF · {company}", { company: app?.company ?? `#${n}` }), subtitle: tx(ctx, "tailored CV"), kind: "pdf", input: n, page: `/pipeline/${n}` });
      return { status: "done", jobIds: id ? [id] : [] };
    },
  },

  setStatus: {
    sideEffect: "write",
    run: (raw, ctx) => {
      const n = String(raw.n ?? "").trim();
      const status = String(raw.status ?? "").trim();
      const canon = CANON_STATUS.find((s) => s.toLowerCase() === status.toLowerCase());
      if (!n || !canon) return { status: "ignored", note: "need an application # and a canonical status" };
      const app = applicationByNumber(ctx.applications, n);
      const label = app ? `${app.company} · ${app.role}` : `#${n}`;
      const statusLabel = translateStatus((key) => tx(ctx, key), canon);
      return {
        status: "confirm",
        summary: tx(ctx, "Mark {label} → {status}?", { label, status: statusLabel }),
        statusChange: { n, status: canon },
        run: async () => {
          await ctx.writeStatus(n, canon);
          return { note: tx(ctx, "Marked #{n} as {status}.", { n, status: statusLabel }) };
        },
      };
    },
  },

  apply: {
    sideEffect: "none",
    run: (raw, ctx) => {
      const url = raw.url;
      if (!isStr(url) || !/^https?:\/\//i.test(url)) return { status: "ignored", note: "need an application form URL" };
      ctx.startApply(url);
      return { status: "done", note: tx(ctx, "Opening the application form…") };
    },
  },

  setApplyField: {
    sideEffect: "none",
    run: (raw, ctx) => {
      const field = (raw.field ?? raw.label) as unknown;
      const value = raw.value;
      if (!isStr(field) || typeof value !== "string") return { status: "ignored", note: "need a field and a value" };
      ctx.setApplyField(String(field), value);
      return { status: "done", note: tx(ctx, "Updated \"{field}\".", { field: String(field) }) };
    },
  },

  remember: {
    sideEffect: "write",
    run: (raw, ctx) => {
      const fact = isStr(raw.fact) ? normalizeMemoryFact(raw.fact) : "";
      if (!fact) return { status: "ignored" };
      return {
        status: "confirm",
        summary: tx(ctx, "Save to your profile (modes/_profile.md): \"{fact}\"?", { fact }),
        run: () => {
          ctx.rememberFact(fact);
          return {};
        },
      };
    },
  },

  // Propose the user's profile → on confirm, merge-safe write to config/profile.yml
  // AND seed the scanner (portals.yml title_filter) so the very first scan has roles.
  // DATA_CONTRACT: deep-merge only proposed keys; never clobber archetypes/narrative.
  setProfile: {
    sideEffect: "write",
    run: (raw, ctx) => {
      if (!ctx.writeProfile) return { status: "ignored", note: "profile write unavailable here" };
      const p = coerceProfile(raw);
      const has = Object.values(p).some((v) => (Array.isArray(v) ? v.length : v !== undefined));
      if (!has) return { status: "ignored", note: "nothing to save" };
      const bits = [p.roles?.length ? `roles: ${p.roles.join(", ")}` : "", p.location ? `in ${p.location}` : "", p.compMin && p.compMax ? `comp ${p.compMin}–${p.compMax}` : ""].filter(Boolean).join(" · ");
      return {
        status: "confirm",
        summary: tx(ctx, "Save your profile?") + (bits ? ` (${bits})` : ""),
        run: () => {
          const profile = ctx.writeProfile!(p as Record<string, unknown>);
          const portals = p.roles?.length && ctx.writePortals ? ctx.writePortals(p.roles, p.location ? [p.location] : undefined) : null;
          // Two writes, one card: when only one of them fails, the card also
          // says the other one was saved.
          const failure = Promise.all([profile, portals]).then(([profileFailure, portalsFailure]) => {
            if (profileFailure && portalsFailure) return `${profileFailure} ${portalsFailure}`;
            if (profileFailure) return portals ? `${profileFailure} ${tx(ctx, "Your scan targets were saved.")}` : profileFailure;
            return portalsFailure ? `${tx(ctx, "Your profile was saved.")} ${portalsFailure}` : null;
          });
          return { note: tx(ctx, "Profile saved — your matches will sharpen."), failure };
        },
      };
    },
  },

  // Propose the user's PERSONALIZATION (modes/_profile.md: archetypes, framing,
  // natural level, exit narrative, comp/location policy) → on confirm, section-safe write.
  // This is the fourth onboarding prerequisite; without it doctor keeps warning
  // that evaluations score against the template author's targeting.
  setPersonalization: {
    sideEffect: "write",
    run: (raw, ctx) => {
      if (!ctx.writePersonalization) return { status: "ignored", note: "personalization write unavailable here" };
      const p = coercePersonalization(raw) as Record<string, unknown>;
      const ids = Object.keys(p);
      if (ids.length === 0) return { status: "ignored", note: "nothing to save" };
      const labels = SECTIONS.filter((s) => ids.includes(s.id)).map((s) => s.heading.replace(/^## Your /, "").toLowerCase());
      return {
        status: "confirm",
        summary: tx(ctx, "Save your personalization? ({sections})", { sections: labels.join(", ") }),
        run: () => ({
          note: tx(ctx, "Personalization saved — evaluations now score against YOUR targeting."),
          failure: ctx.writePersonalization!(p),
        }),
      };
    },
  },

  setPortals: {
    sideEffect: "write",
    run: (raw, ctx) => {
      if (!ctx.writePortals) return { status: "ignored", note: "portals write unavailable here" };
      const roles = Array.isArray(raw.roles) ? raw.roles.filter((r): r is string => typeof r === "string" && r.trim().length > 0).map((r) => r.trim()) : [];
      if (roles.length === 0) return { status: "ignored", note: "no roles" };
      const location = Array.isArray(raw.location) ? raw.location.filter((l): l is string => typeof l === "string") : undefined;
      return {
        status: "confirm",
        summary: tx(ctx, "Set your scan targets to: {roles}?", { roles: roles.join(", ") }),
        run: () => {
          return { note: tx(ctx, "Scan targets updated."), failure: ctx.writePortals!(roles, location) };
        },
      };
    },
  },

  // ── Pipeline operations (the "Actions" panel) ────────────────────────────
  // Deterministic ops (sideEffect "none") run plain-Node scripts via
  // /api/pipeline-op — zero tokens, safe to run unattended. The job store routes
  // their kind to that endpoint (PIPELINE_OP_KINDS). Gated ops (sideEffect
  // "spend") drive the LLM CLI and pass through the confirm gate first.

  // Rebuild features → rescore → shortlist (the `npm run refresh` chain).
  refresh: {
    sideEffect: "none",
    run: (_raw, ctx) => {
      const id = ctx.startJob({ title: "Refresh pipeline", subtitle: "features · rescore · shortlist", kind: "refresh", input: "", page: "/" });
      return { status: "done", jobIds: id ? [id] : [] };
    },
  },

  // Archive every pending posting in data/pipeline.md (archive-posting --pipeline).
  archivePostings: {
    sideEffect: "none",
    run: (_raw, ctx) => {
      const id = ctx.startJob({ title: "Archive postings", subtitle: "pending pipeline URLs", kind: "archive", input: "", page: "/" });
      return { status: "done", jobIds: id ? [id] : [] };
    },
  },

  // Compensation-market roll-up → documents/comp-market-analysis-<date>.md.
  compReport: {
    sideEffect: "none",
    run: (_raw, ctx) => {
      const id = ctx.startJob({ title: "Comp analysis", subtitle: "market roll-up + floor check", kind: "comp-report", input: "", page: "/" });
      return { status: "done", jobIds: id ? [id] : [] };
    },
  },

  // Batch-evaluate every pending pipeline role (reuses the verified `evaluate`
  // path, one worker per role). Spends LLM → gated behind a confirm.
  backfillScores: {
    sideEffect: "spend",
    run: (_raw, ctx) => {
      const pending = ctx.inbox
        .filter((j) => !j.done)
        .filter((j) => {
          const ex = ctx.jobForUrl(j.url);
          return !ex || ex.status === "error";
        })
        .slice(0, BATCH_CAP);
      if (pending.length === 0) return { status: "ignored", note: "No pending pipeline roles left to score." };
      const fire = (): DoneInfo => {
        const batchId = pending.length > 1 ? genBatchId() : undefined;
        const ids = pending
          .map((j) => ctx.startJob({ title: `Evaluate · ${j.company}`, subtitle: j.role, kind: "evaluate", input: j.url, page: "/pipeline", batchId }))
          .filter((x): x is string => !!x);
        return { jobIds: ids, batchId };
      };
      return {
        status: "confirm",
        summary: `Backfill scores for ${pending.length} pending role${pending.length > 1 ? "s" : ""}? (~${pending.length} evaluation${pending.length > 1 ? "s" : ""} on your own AI — spends tokens)`,
        run: fire,
      };
    },
  },

  // ATS structural scan (verify-ats.mjs, deterministic) + an LLM CV-review pass.
  // The scan is zero-token but the review spends, so the whole button is gated.
  cvReview: {
    sideEffect: "spend",
    run: (_raw, ctx) => ({
      status: "confirm",
      summary: "Run a CV review? (deterministic ATS scan + an LLM review pass — the review spends tokens)",
      run: (): DoneInfo => {
        const ids: string[] = [];
        const scan = ctx.startJob({ title: "CV ATS scan", subtitle: "verify-ats.mjs · deterministic", kind: "cv-ats", input: "", page: "/cv" });
        if (scan) ids.push(scan);
        const review = ctx.startJob({ title: "CV review", subtitle: "ATS + content pass", kind: "cv-review", input: "cv", page: "/cv" });
        if (review) ids.push(review);
        return { jobIds: ids };
      },
    }),
  },

  // Review the LinkedIn profile against the CV (modes/linkedin-review.md). Spends.
  linkedinReview: {
    sideEffect: "spend",
    run: (_raw, ctx) => ({
      status: "confirm",
      summary: "Review your LinkedIn profile against your CV? (runs on your own AI — spends tokens)",
      run: (): DoneInfo => {
        const id = ctx.startJob({ title: "LinkedIn review", subtitle: "profile vs CV", kind: "linkedin-review", input: "linkedin", page: "/cv" });
        return { jobIds: id ? [id] : [] };
      },
    }),
  },

};

export function actionExists(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(ACTIONS, id);
}

export function dispatch(id: string, rawArgs: Record<string, unknown>, ctx: ActionCtx): DispatchResult {
  const def = ACTIONS[id];
  if (!def) return { status: "ignored", note: `unknown action: ${id}` };
  try {
    return def.run(rawArgs ?? {}, ctx);
  } catch {
    return { status: "ignored", note: `could not run ${id}` };
  }
}
