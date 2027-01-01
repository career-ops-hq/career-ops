import { loadYaml } from './yaml-document.mjs';
import { machineSummaryFence } from './machine-summary-section.mjs';

/**
 * The report's own Machine Summary as a plain object, or null when it has
 * none, its YAML does not parse, or the YAML is not a mapping.
 * web/src/lib/machine-summary.mjs has the web app's copy.
 * @param {string} markdown
 * @returns {Record<string, unknown> | null}
 */
export function loadMachineSummary(markdown) {
  const fence = machineSummaryFence(markdown);
  if (!fence) return null;
  let data;
  try {
    data = loadYaml(fence.body);
  } catch {
    return null;
  }
  return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
}
