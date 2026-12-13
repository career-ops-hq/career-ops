import fs from "node:fs";
import { profilePatchError } from "@/lib/profile-patch.mjs";
import path from "node:path";
import * as yaml from "js-yaml";
import { loadYaml } from "@/lib/core/yaml-document.mjs";
import { careerOpsRoot } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { atomicWriteWithBackup, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { getProfilePath } from "@/lib/core/profile-path.mjs";
import { isMapping } from "@/lib/portals-config.mjs";
import { firstProfileText, patchProfileText } from "@/lib/profile-yaml-edit.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Merge-safe writer for config/profile.yml (a USER-LAYER file — DATA_CONTRACT:
// never clobber the user's archetypes/narrative/proof-points). On first create we
// seed from config/profile.example.yml, without the person it describes; on an
// existing file we deep-merge ONLY the proposed keys, write atomically (temp +
// rename), and only ever via the confirm-gated setProfile action. The web
// orchestrates the real file — no parallel store.

type ProfilePatch = {
  name?: string;
  email?: string;
  location?: string;
  roles?: string[];
  compMin?: number;
  compMax?: number;
  currency?: string;
  remote?: string;
};

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Deep-merge src onto dst (objects recurse; arrays/scalars replace). Non-mutating. */
function deepMerge(dst: unknown, src: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = isObj(dst) ? { ...dst } : {};
  for (const [k, v] of Object.entries(src)) {
    out[k] = isObj(v) ? deepMerge(out[k], v) : v;
  }
  return out;
}

function patchToProfile(p: ProfilePatch): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const candidate: Record<string, unknown> = {};
  if (p.name) candidate.full_name = p.name;
  if (p.email) candidate.email = p.email;
  if (p.location) candidate.location = p.location;
  if (Object.keys(candidate).length) out.candidate = candidate;
  if (p.roles?.length) out.target_roles = { primary: p.roles.slice(0, 6) };
  const comp: Record<string, unknown> = {};
  if (p.compMin && p.compMax) comp.target_range = `${p.compMin}-${p.compMax}`;
  if (p.currency) comp.currency = p.currency;
  if (p.remote) comp.location_flexibility = p.remote;
  if (Object.keys(comp).length) out.compensation = comp;
  // seniority intentionally not written (no canonical home in profile.yml);
  // archetypes/narrative live in modes/_profile.md — this writer never touches them.
  return out;
}

const KNOWN_STRUCTURED_PROFILE_KEYS = [
  "candidate",
  "target_roles",
  "compensation",
] as const;

const CANDIDATE_STRING_FIELDS = [
  "full_name",
  "title",
  "email",
  "phone",
  "location",
  "linkedin",
  "github",
  "portfolio_url",
  "twitter",
  "wechat",
  "photo",
  "photo_style",
] as const;

const COMPENSATION_STRING_FIELDS = [
  "currency",
  "target_range",
  "minimum",
  "location_flexibility",
] as const;

function validateStructuredField(key: string, value: unknown): { valid: boolean; error?: string } {
  if (value === undefined || value === null) {
    return { valid: false, error: `Invalid '${key}': must not be null or empty` };
  }

  switch (key) {
    case "candidate": {
      if (!isObj(value)) {
        return { valid: false, error: `Invalid 'candidate': expected a mapping/object` };
      }
      for (const field of CANDIDATE_STRING_FIELDS) {
        if (field in value && typeof value[field] !== "string") {
          return { valid: false, error: `Invalid 'candidate.${field}': expected a string` };
        }
      }
      return { valid: true };
    }
    case "compensation": {
      if (!isObj(value)) {
        return { valid: false, error: `Invalid 'compensation': expected a mapping/object` };
      }
      for (const field of COMPENSATION_STRING_FIELDS) {
        if (field in value && typeof value[field] !== "string") {
          return { valid: false, error: `Invalid 'compensation.${field}': expected a string` };
        }
      }
      return { valid: true };
    }
    case "target_roles": {
      if (!isObj(value) && !Array.isArray(value)) {
        return { valid: false, error: `Invalid 'target_roles': expected a list or mapping` };
      }
      if (Array.isArray(value)) {
        if (value.some((role) => typeof role !== "string")) {
          return { valid: false, error: `Invalid 'target_roles': expected an array of strings` };
        }
      } else if ("primary" in value && (!Array.isArray(value.primary) || value.primary.some((role) => typeof role !== "string"))) {
        return { valid: false, error: `Invalid 'target_roles.primary': expected an array of strings` };
      }
      return { valid: true };
    }
    default:
      return { valid: true };
  }
}

export async function GET() {
  const file = getProfilePath(careerOpsRoot());
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return Response.json({ exists: false, profile: null });
    }
    return Response.json({ exists: true, error: "Failed to read profile" }, { status: 500 });
  }

  try {
    const parsed = yaml.load(raw);
    if (!isMapping(parsed)) {
      return Response.json(
        { exists: true, error: "config/profile.yml must contain named settings, not a list or single value." },
        { status: 500 },
      );
    }
    return Response.json({ exists: true, profile: parsed });
  } catch {
    return Response.json({ exists: true, error: "Failed to parse YAML" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return Response.json({ error: "bad json" }, { status: 400 });
  }
  if (!isMapping(payload)) {
    return Response.json({ error: "profile update must be an object" }, { status: 400 });
  }

  let proposed: Record<string, unknown> = {};
  const payloadObj = payload as Record<string, unknown>;
  const hasStructuredProfileKey = KNOWN_STRUCTURED_PROFILE_KEYS.some((k) => k in payloadObj);

  if (hasStructuredProfileKey) {
    for (const key of Object.keys(payloadObj)) {
      if (!(KNOWN_STRUCTURED_PROFILE_KEYS as readonly string[]).includes(key)) {
        return Response.json({ error: `Unsupported profile key '${key}'` }, { status: 400 });
      }
    }
    for (const key of KNOWN_STRUCTURED_PROFILE_KEYS) {
      if (key in payloadObj) {
        const val = payloadObj[key];
        const check = validateStructuredField(key, val);
        if (!check.valid) {
          return Response.json({ error: check.error }, { status: 400 });
        }
        proposed[key] = val;
      }
    }
  } else {
    const error = profilePatchError(payload);
    if (error) return Response.json({ error }, { status: 400 });
    proposed = patchToProfile(payload as ProfilePatch);
  }

  if (Object.keys(proposed).length === 0) return Response.json({ error: "nothing to write" }, { status: 400 });

  const root = careerOpsRoot();
  const file = getProfilePath(root);
  let base: Record<string, unknown> = {};
  let source = "";
  let seeded = false;
  // DATA-LOSS GUARD (maintainer, bug-class #649/#704/#920/#958): distinguish
  // "no profile yet" (safe to seed from the example) from "profile EXISTS but is
  // malformed" (NEVER overwrite — that would silently destroy the user's data).
  if (!fs.existsSync(file)) {
    try {
      source = firstProfileText(fs.readFileSync(path.join(resolveCodeRoot(process.cwd(), process.env), "config", "profile.example.yml"), "utf8"));
      base = (loadYaml(source) as Record<string, unknown>) || {};
      seeded = Object.keys(base).length > 0;
    } catch {
      source = "";
      base = {};
    }
  } else {
    let parsed: unknown;
    try {
      source = fs.readFileSync(file, "utf8");
      parsed = loadYaml(source);
    } catch {
      return Response.json({ error: "config/profile.yml exists but is not valid YAML — refusing to overwrite it." }, { status: 409 });
    }
    // Valid YAML can still be a list, scalar, or null. Treating those as an
    // empty profile would discard the existing document on this partial write.
    if (!isMapping(parsed)) {
      return Response.json({ error: "config/profile.yml must contain named settings, not a list or single value. Refusing to overwrite it." }, { status: 409 });
    }
    base = parsed as Record<string, unknown>;
  }

  const merged = deepMerge(base, proposed);
  try {
    // Edit only the proposed keys' lines so the profile keeps its comments
    // (#5662). A shape the line edit cannot place falls back to yaml.dump,
    // which drops comments; the backup holds the prior bytes either way.
    const text =
      patchProfileText(source, proposed as Parameters<typeof patchProfileText>[1], merged) ??
      yaml.dump(merged, { lineWidth: 100, noRefs: true });
    atomicWriteWithBackup(resolveUserFileWriteTarget(file), text);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "write failed" }, { status: 500 });
  }
  return Response.json({ ok: true, seeded, profile: merged });
}
