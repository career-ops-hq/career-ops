import { randomUUID } from "node:crypto";
import { careerOpsRoot } from "@/lib/career-ops";
import { DEFAULT_FILTERS, parseExplorePatch, type ExploreFilters } from "@/lib/explore";
import {
  isSafeScheduledId,
  readScheduledStore,
  withScheduledStore,
} from "./scheduled-jobs-store.mjs";
import { cadenceReachesWeekdays, cleanEvery as cleanCadence, cleanWeekdays, nextScheduledRun } from "./scheduled-cadence.mjs";
import { assertScheduledJobBody } from "./scheduled-job-input.mjs";
import { cleanPipeline, resolveScope } from "./scheduled-pipeline.mjs";
import { cleanFullScan } from "./scheduled-full-scan.mjs";
import { scheduledStorePath } from "./scheduled-runner-path.mjs";

export type JobStatus = "active" | "paused" | "deleted";
export type ScanEngine = "full" | "portals";
export type ScheduleUnit = "minutes" | "hours" | "days";
/** Saved-company scans only: "broad" also runs portals.yml search_queries (web/src/lib/scheduled-pipeline.mjs). */
export type ScanScope = "broad" | "company-only";

/** Reverse-ATS sweep options of the full-board engine (web/src/lib/scheduled-full-scan.mjs). */
export type ScheduledFullScan = {
  vendors?: string[];
  skipVendors?: string[];
  liveness: boolean;
  report: boolean;
};

/** Steps a job runs after a successful scan (web/src/lib/scheduled-pipeline.mjs). */
export type ScheduledPipeline = {
  verify: boolean;
  detectReposts: boolean;
  liveness: boolean;
  archivePostings: boolean;
  refresh: boolean;
  commute: boolean;
};

/** Reverse-ATS sweep options of the full-board engine (web/src/lib/scheduled-full-scan.mjs). */
export type ScheduledFullScan = {
  vendors?: string[];
  skipVendors?: string[];
  liveness: boolean;
  report: boolean;
};

export type ScheduledJob = {
  id: string;
  name: string;
  status: JobStatus;
  engine: ScanEngine;
  /** Set on saved-company jobs; absent on full-board jobs, which are always broad. */
  scope?: ScanScope;
  filters: ExploreFilters;
  timezone: string;
  startAt: string;
  nextRunAt?: string;
  every: number;
  unit: ScheduleUnit;
  /** Scan time limit in minutes; absent = the runner's default. */
  scanTimeoutMinutes?: number;
  /** Days the job may run, 0 = Sunday, on its timezone's calendar. Absent = every day. */
  weekdays?: number[];
  fullScan?: ScheduledFullScan;
  pipeline?: ScheduledPipeline;
  fullScan?: ScheduledFullScan;
  createdAt: string;
  updatedAt: string;
  lastRunAt?: string;
  lastError?: string;
  rolesFoundCount?: number;
};

export type JobRun = {
  id: string;
  jobId: string;
  at: string;
  durationMs?: number;
  state: "queued" | "running" | "success" | "failed" | "cancelled";
  attempt: number;
  message?: string;
  rolesFound?: number;
  engine?: ScanEngine;
  scope?: ScanScope;
};

type QueueItem = { id: string; jobId: string; queuedAt: string };
type Store = { jobs: ScheduledJob[]; runs: JobRun[]; queue: QueueItem[] };
type JobFields = Pick<ScheduledJob, "name" | "engine" | "scope" | "filters" | "timezone" | "startAt" | "every" | "unit" | "weekdays" | "scanTimeoutMinutes" | "pipeline" | "fullScan">;

export class ScheduledJobValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduledJobValidationError";
  }
}

const storeFile = () => scheduledStorePath(careerOpsRoot());

function read(): Store {
  return readScheduledStore(storeFile()) as Store;
}

function cleanUnit(value: unknown, fallback: ScheduleUnit): ScheduleUnit {
  if (value === undefined) return fallback;
  if (value === "minutes" || value === "hours" || value === "days") return value;
  throw new ScheduledJobValidationError("Invalid schedule unit.");
}

function cleanEvery(value: unknown, unit: ScheduleUnit, fallback: number): number {
  try {
    return cleanCadence(value, unit, fallback);
  } catch (error) {
    throw new ScheduledJobValidationError(error instanceof Error ? error.message : "Invalid cadence.");
  }
}

function cleanStartAt(value: unknown, fallback: string): string {
  if (value !== undefined && typeof value !== "string" && typeof value !== "number") throw new ScheduledJobValidationError("Invalid start time.");
  const parsed = new Date(typeof value === "string" || typeof value === "number" ? value : fallback);
  if (Number.isNaN(parsed.getTime())) throw new ScheduledJobValidationError("Invalid start time.");
  return parsed.toISOString();
}

function validateTimezone(value: string): string {
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }).format(); } catch { throw new ScheduledJobValidationError("Invalid timezone."); }
  return value;
}

export function parseScheduledJobInput(raw: unknown, base?: ScheduledJob): JobFields {
  let input: Record<string, unknown>;
  try {
    input = assertScheduledJobBody(raw) as Record<string, unknown>;
  } catch (error) {
    throw new ScheduledJobValidationError(error instanceof Error ? error.message : "Scheduled job body must be an object.");
  }
  const fallbackName = base?.name || "Scheduled scan";
  const name = String(input.name ?? fallbackName).trim().slice(0, 80) || fallbackName;
  if (input.engine !== undefined && input.engine !== "portals" && input.engine !== "full") throw new ScheduledJobValidationError("Invalid scan engine.");
  const engine: ScanEngine = input.engine === "portals" || input.engine === "full" ? input.engine : base?.engine || "full";
  const unit = cleanUnit(input.unit, base?.unit || "hours");
  const every = cleanEvery(input.every, unit, base?.every || 1);
  const timezone = validateTimezone(String(input.timezone ?? base?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC")
    .trim()
    .slice(0, 80) || "UTC");
  const startAt = cleanStartAt(input.startAt, base?.startAt || new Date().toISOString());
  const filters = parseExplorePatch(
    (input.filters && typeof input.filters === "object" ? input.filters : {}) as Record<string, unknown>,
    base?.filters || DEFAULT_FILTERS,
  );
  let scanTimeoutMinutes: number | undefined = base?.scanTimeoutMinutes;
  if (input.scanTimeoutMinutes === null) scanTimeoutMinutes = undefined;
  else if (input.scanTimeoutMinutes !== undefined) {
    const minutes = Number(input.scanTimeoutMinutes);
    if (!Number.isFinite(minutes) || minutes <= 0) throw new ScheduledJobValidationError("Invalid scan time limit.");
    scanTimeoutMinutes = Math.min(600, Math.max(5, Math.round(minutes)));
  }
  let weekdays: number[] | undefined;
  try {
    weekdays = input.weekdays === undefined ? base?.weekdays : cleanWeekdays(input.weekdays);
  } catch (error) {
    throw new ScheduledJobValidationError(error instanceof Error ? error.message : "Invalid weekdays.");
  }
  let pipeline: ScheduledPipeline | undefined;
  try {
    pipeline = cleanPipeline(input.pipeline, base?.pipeline, { create: !base }) as ScheduledPipeline | undefined;
  } catch (error) {
    throw new ScheduledJobValidationError(error instanceof Error ? error.message : "Invalid pipeline steps.");
  }
  let scope: ScanScope | undefined;
  if (engine === "portals") {
    try {
      scope = resolveScope(input.scope, base) as ScanScope;
    } catch (error) {
      throw new ScheduledJobValidationError(error instanceof Error ? error.message : "Invalid search scope.");
    }
  }
  let fullScan: ScheduledFullScan | undefined;
  try {
    fullScan = cleanFullScan(input.fullScan, base?.fullScan) as ScheduledFullScan | undefined;
  } catch (error) {
    throw new ScheduledJobValidationError(error instanceof Error ? error.message : "Invalid full scan options.");
  }

  let fullScan: ScheduledFullScan | undefined;
  try {
    fullScan = cleanFullScan(input.fullScan, base?.fullScan) as ScheduledFullScan | undefined;
  } catch (error) {
    throw new ScheduledJobValidationError(error instanceof Error ? error.message : "Invalid full scan options.");
  }

  if (!cadenceReachesWeekdays(startAt, every, unit, timezone, weekdays)) {
    throw new ScheduledJobValidationError("No run of this schedule falls on a selected day. Change the days or the repeat interval.");
  }

  return { name, engine, ...(scope ? { scope } : {}), unit, every, timezone, startAt, filters, ...(weekdays ? { weekdays } : {}),
    ...(scanTimeoutMinutes ? { scanTimeoutMinutes } : {}), ...(pipeline ? { pipeline } : {}),
    ...(fullScan ? { fullScan } : {}) };
}

export function listScheduledJobs(): Pick<Store, "jobs" | "runs"> {
  const store = read();
  return { jobs: store.jobs, runs: store.runs };
}

export function getScheduledJob(id: string): ScheduledJob | undefined {
  if (!isSafeScheduledId(id)) return undefined;
  return read().jobs.find((job) => job.id === id);
}

export async function createScheduledJob(fields: JobFields): Promise<ScheduledJob> {
  return withScheduledStore(storeFile(), (store: Store) => {
    const now = new Date().toISOString();
    const job: ScheduledJob = {
      ...fields,
      id: randomUUID(),
      status: "active",
      nextRunAt: fields.startAt,
      createdAt: now,
      updatedAt: now,
    };
    store.jobs.push(job);
    return job;
  });
}

export async function patchScheduledJob(id: string, raw: unknown): Promise<ScheduledJob | null> {
  if (!isSafeScheduledId(id)) return null;
  return withScheduledStore(storeFile(), (store: Store) => {
    const current = store.jobs.find((item) => item.id === id && item.status !== "deleted");
    if (!current) return null;
    let input: Record<string, unknown>;
    try { input = assertScheduledJobBody(raw) as Record<string, unknown>; }
    catch (error) { throw new ScheduledJobValidationError(error instanceof Error ? error.message : "Scheduled job body must be an object."); }
    if (input.status !== undefined && input.status !== "active" && input.status !== "paused") {
      throw new ScheduledJobValidationError("Invalid status.");
    }
    const fields = parseScheduledJobInput(input, current);
    const startChanged = fields.startAt !== current.startAt;
    const cadenceChanged = fields.every !== current.every || fields.unit !== current.unit || fields.timezone !== current.timezone
      || String(fields.weekdays ?? "") !== String(current.weekdays ?? "");
    Object.assign(current, fields, input.status ? { status: input.status } : {}, { updatedAt: new Date().toISOString() });
    if (!fields.scanTimeoutMinutes) delete current.scanTimeoutMinutes;
    if (!fields.weekdays) delete current.weekdays;
    if (!fields.fullScan) delete current.fullScan;
    if (!fields.pipeline) delete current.pipeline;
    if (!fields.scope) delete current.scope;
    if (!fields.fullScan) delete current.fullScan;
    if (startChanged) current.nextRunAt = fields.startAt;
    else if (cadenceChanged) current.nextRunAt = nextScheduledRun(current.startAt, fields.every, fields.unit, Date.now(), fields.timezone, fields.weekdays) || current.nextRunAt;
    return current;
  });
}

export async function deleteScheduledJob(id: string): Promise<ScheduledJob | null> {
  return withScheduledStore(storeFile(), (store: Store) => {
    const job = store.jobs.find((item) => item.id === id && item.status !== "deleted");
    if (!job) return null;
    job.status = "deleted";
    job.updatedAt = new Date().toISOString();
    store.queue = store.queue.filter((item) => item.jobId !== id);
    return job;
  });
}
