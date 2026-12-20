/** Validate untrusted JSON before the profile route reads or writes user files.
 * @param {unknown} value
 * @returns {string | null} An actionable error, or null for a valid partial patch.
 */
export function profilePatchError(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return "profile update must be an object";
  }
  for (const field of ["name", "email", "location", "currency", "remote"]) {
    if (field in value && typeof value[field] !== "string") {
      return `${field} must be a string`;
    }
  }
  if ("roles" in value && (!Array.isArray(value.roles) || value.roles.some((role) => typeof role !== "string"))) {
    return "roles must be an array of strings";
  }
  // The action can send a lone bound. The writer ignores it while saving
  // other fields, so do not require a pair here.
  for (const field of ["compMin", "compMax"]) {
    if (field in value && (typeof value[field] !== "number" || !Number.isFinite(value[field]) || value[field] <= 0)) {
      return `${field} must be a positive finite number`;
    }
  }
  if (typeof value.compMin === "number" && typeof value.compMax === "number" && value.compMin > value.compMax) {
    return "compMin must not exceed compMax";
  }
  return null;
}

export const KNOWN_STRUCTURED_PROFILE_KEYS = Object.freeze([
  "candidate",
  "target_roles",
  "compensation",
]);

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
];

const COMPENSATION_STRING_FIELDS = [
  "currency",
  "target_range",
  "minimum",
  "location_flexibility",
];

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/**
 * Validate a single known structured top-level profile section.
 * @param {string} key
 * @param {unknown} value
 * @returns {{ valid: boolean, error?: string }}
 */
export function validateStructuredField(key, value) {
  if (value === undefined || value === null) {
    return { valid: false, error: `Invalid '${key}': must not be null or empty` };
  }

  switch (key) {
    case "candidate": {
      if (!isPlainObject(value)) {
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
      if (!isPlainObject(value)) {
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
      if (!isPlainObject(value) && !Array.isArray(value)) {
        return { valid: false, error: `Invalid 'target_roles': expected a list or mapping` };
      }
      if (Array.isArray(value)) {
        if (value.some((role) => typeof role !== "string")) {
          return { valid: false, error: `Invalid 'target_roles': expected an array of strings` };
        }
      } else {
        for (const subKey of Object.keys(value)) {
          if (subKey !== "primary") {
            return { valid: false, error: `Unsupported 'target_roles.${subKey}': only 'primary' is writable here` };
          }
        }
        if ("primary" in value && (!Array.isArray(value.primary) || value.primary.some((role) => typeof role !== "string"))) {
          return { valid: false, error: `Invalid 'target_roles.primary': expected an array of strings` };
        }
      }
      return { valid: true };
    }
    default:
      return { valid: true };
  }
}

/**
 * Validate and extract a structured `/api/profile` update payload.
 * @param {Record<string, unknown>} payloadObj
 * @returns {{ error?: string, proposed?: Record<string, unknown> }}
 */
export function parseStructuredProfilePayload(payloadObj) {
  for (const key of Object.keys(payloadObj)) {
    if (!KNOWN_STRUCTURED_PROFILE_KEYS.includes(key)) {
      return { error: `Unsupported profile key '${key}'` };
    }
  }
  /** @type {Record<string, unknown>} */
  const proposed = {};
  for (const key of KNOWN_STRUCTURED_PROFILE_KEYS) {
    if (key in payloadObj) {
      const val = payloadObj[key];
      const check = validateStructuredField(key, val);
      if (!check.valid) {
        return { error: check.error };
      }
      proposed[key] = key === "target_roles" && Array.isArray(val) ? { primary: val } : val;
    }
  }
  return { proposed };
}
