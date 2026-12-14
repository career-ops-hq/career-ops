/**
 * Pure form hydration and diff-patch builder for /profile (plain .mjs so Node
 * unit tests can exercise first-profile defaults and partial-save behavior
 * directly without React or TSX loaders).
 */

/** @typedef {{
 *   fullName: string,
 *   title: string,
 *   email: string,
 *   phone: string,
 *   location: string,
 *   linkedin: string,
 *   github: string,
 *   targetRoles: string[],
 *   currency: string,
 *   targetRange: string,
 *   locationFlexibility: string,
 *   isNew?: boolean,
 * }} ProfileFormState */

/** @param {unknown} value @param {string} [fallback] */
export function asText(value, fallback = "") {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

/** @returns {ProfileFormState} */
export function emptyProfileBaseline() {
  return {
    fullName: "",
    title: "",
    email: "",
    phone: "",
    location: "",
    linkedin: "",
    github: "",
    targetRoles: [],
    currency: "",
    targetRange: "",
    locationFlexibility: "",
  };
}

/** @returns {ProfileFormState} */
export function defaultDisplayedProfile() {
  return {
    ...emptyProfileBaseline(),
    currency: "USD",
    locationFlexibility: "remote",
  };
}

/**
 * Derive initial displayed form fields and the persisted server baseline from
 * `GET /api/profile`. When no profile exists (or saved defaults like
 * `currency` / `location_flexibility` are blank), the baseline stays blank so
 * creating/saving persists the displayed defaults alongside edited fields.
 *
 * @param {{ exists?: boolean, profile?: Record<string, unknown> | null } | null | undefined} data
 * @returns {{ profileExists: boolean, display: ProfileFormState, baseline: ProfileFormState }}
 */
export function hydrateProfileForm(data) {
  if (!data?.exists || !data.profile || typeof data.profile !== "object") {
    return {
      profileExists: false,
      display: defaultDisplayedProfile(),
      baseline: { ...emptyProfileBaseline(), isNew: true },
    };
  }

  const p = /** @type {Record<string, any>} */ (data.profile);
  const c = p.candidate && typeof p.candidate === "object" ? p.candidate : {};
  const rawRoles = Array.isArray(p.target_roles?.primary)
    ? p.target_roles.primary
    : Array.isArray(p.target_roles)
      ? p.target_roles
      : [];
  const roles = rawRoles
    .map((r) => asText(r).trim())
    .filter((r) => r.length > 0);
  const comp = p.compensation && typeof p.compensation === "object" ? p.compensation : {};

  const savedCurrency = asText(comp.currency);
  const savedFlex = asText(comp.location_flexibility);

  /** @type {ProfileFormState} */
  const baseline = {
    fullName: asText(c.full_name),
    title: asText(c.title),
    email: asText(c.email),
    phone: asText(c.phone),
    location: asText(c.location),
    linkedin: asText(c.linkedin),
    github: asText(c.github),
    targetRoles: roles,
    currency: savedCurrency,
    targetRange: asText(comp.target_range),
    locationFlexibility: savedFlex,
  };

  /** @type {ProfileFormState} */
  const display = {
    ...baseline,
    targetRoles: [...roles],
    currency: savedCurrency.trim() ? savedCurrency : "USD",
    locationFlexibility: savedFlex.trim() ? savedFlex : "remote",
  };

  return { profileExists: true, display, baseline };
}

/**
 * Normalize raw UI inputs into trimmed form state before diffing.
 * @param {ProfileFormState} state
 * @returns {ProfileFormState}
 */
export function normalizeProfileFormState(state) {
  return {
    fullName: asText(state.fullName).trim(),
    title: asText(state.title).trim(),
    email: asText(state.email).trim(),
    phone: asText(state.phone).trim(),
    location: asText(state.location).trim(),
    linkedin: asText(state.linkedin).trim(),
    github: asText(state.github).trim(),
    targetRoles: Array.isArray(state.targetRoles) ? [...state.targetRoles] : [],
    currency: asText(state.currency).trim(),
    targetRange: asText(state.targetRange).trim(),
    locationFlexibility: asText(state.locationFlexibility),
  };
}

/**
 * Build a minimal structured patch containing only fields changed from the
 * persisted baseline.
 *
 * @param {ProfileFormState} rawCurrent
 * @param {ProfileFormState} baseline
 * @returns {{ normalized: ProfileFormState, payload: Record<string, unknown> }}
 */
export function buildProfileSavePayload(rawCurrent, baseline) {
  const current = normalizeProfileFormState(rawCurrent);

  /** @type {Record<string, string>} */
  const candidatePatch = {};
  if (current.fullName !== asText(baseline.fullName).trim()) candidatePatch.full_name = current.fullName;
  if (current.title !== asText(baseline.title).trim()) candidatePatch.title = current.title;
  if (current.email !== asText(baseline.email).trim()) candidatePatch.email = current.email;
  if (current.phone !== asText(baseline.phone).trim()) candidatePatch.phone = current.phone;
  if (current.location !== asText(baseline.location).trim()) candidatePatch.location = current.location;
  if (current.linkedin !== asText(baseline.linkedin).trim()) candidatePatch.linkedin = current.linkedin;
  if (current.github !== asText(baseline.github).trim()) candidatePatch.github = current.github;

  const baseRoles = Array.isArray(baseline.targetRoles) ? baseline.targetRoles : [];
  const rolesChanged =
    current.targetRoles.length !== baseRoles.length ||
    current.targetRoles.some((r, idx) => r !== baseRoles[idx]);

  const isFirstProfileSave = baseline?.isNew === true;

  /** @type {Record<string, string>} */
  const compensationPatch = {};
  if (isFirstProfileSave || current.currency !== asText(baseline.currency).trim()) {
    compensationPatch.currency = current.currency;
  }
  if (current.targetRange !== asText(baseline.targetRange).trim()) compensationPatch.target_range = current.targetRange;
  if (isFirstProfileSave || current.locationFlexibility !== asText(baseline.locationFlexibility)) {
    compensationPatch.location_flexibility = current.locationFlexibility;
  }

  /** @type {Record<string, unknown>} */
  const payload = {};
  if (Object.keys(candidatePatch).length > 0) payload.candidate = candidatePatch;
  if (rolesChanged) payload.target_roles = { primary: current.targetRoles };
  if (Object.keys(compensationPatch).length > 0) payload.compensation = compensationPatch;

  return { normalized: current, payload };
}
