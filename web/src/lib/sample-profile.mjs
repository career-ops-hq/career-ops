// The web's half of doctor.mjs's sample-profile check: a config/profile.yml
// whose candidate.email is still the example's own email (read from
// config/profile.example.yml, never hardcoded) is a copy of the example, not
// the user's profile. The name alone decides nothing, as in doctor.
import * as yaml from "js-yaml";

/**
 * @param {string} profileSource  config/profile.yml text
 * @param {string} exampleSource  config/profile.example.yml text
 * @returns {boolean}
 */
export function carriesSampleEmail(profileSource, exampleSource) {
  try {
    const text = (v) => (typeof v === "string" ? v.trim().toLowerCase() : "");
    const sample = text(yaml.load(exampleSource)?.candidate?.email);
    const email = text(yaml.load(profileSource)?.candidate?.email);
    return Boolean(sample) && email === sample;
  } catch {
    return false; // invalid YAML is the other checks' job
  }
}
