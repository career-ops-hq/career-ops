// The web's half of doctor.mjs's sample-profile check: a config/profile.yml
// whose candidate.email is still the example's own email (read from
// config/profile.example.yml, never hardcoded) is a copy of the example, not
// the user's profile. The name alone decides nothing, as in doctor.
import { loadYaml } from "./core/yaml-document.mjs";

/**
 * @param {string} profileSource  config/profile.yml text
 * @param {string} exampleSource  config/profile.example.yml text
 * @returns {boolean}
 */
export function carriesSampleEmail(profileSource, exampleSource) {
  try {
    const text = (v) => (typeof v === "string" ? v.trim().toLowerCase() : "");
    const sample = text(loadYaml(exampleSource)?.candidate?.email);
    const email = text(loadYaml(profileSource)?.candidate?.email);
    return Boolean(sample) && email === sample;
  } catch {
    return false; // invalid YAML is the other checks' job
  }
}
