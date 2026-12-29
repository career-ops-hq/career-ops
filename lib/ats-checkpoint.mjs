import { createHash } from 'node:crypto';

export function validCheckpoint(cp) {
  return cp?.version === 1
    && (cp.current == null || validCheckpointCurrent(cp.current))
    && (cp.parked === undefined || validParkedSources(cp.parked));
}

function validIndexList(value) {
  return Array.isArray(value) && value.every((i) => Number.isInteger(i) && i >= 0);
}

function validCheckpointCurrent(cur) {
  return cur !== null && typeof cur === 'object'
    && typeof cur.name === 'string'
    && Number.isInteger(cur.resumeAt) && cur.resumeAt >= 0
    && Number.isInteger(cur.datasetLen) && cur.datasetLen >= 0
    && (cur.deferred === undefined || validIndexList(cur.deferred))
    && (cur.retries === undefined || validIndexList(cur.retries));
}

// `parked` maps a source name to the same record `current` holds, for each
// source the sweep left behind on a sustained throttle.
function validParkedSources(parked) {
  return parked !== null && typeof parked === 'object' && !Array.isArray(parked)
    && Object.entries(parked).every(([name, cur]) => validCheckpointCurrent(cur) && cur.name === name);
}


// Explains specifically what settings differed between an existing checkpoint and
// the current run options. Returns null when the settings are compatible.
export function checkpointMismatch(cp, opts) {
  if (!cp) return 'missing checkpoint';
  const reasons = [];

  // The interrupted run's shuffle counts as much as this run's: a sweep that
  // sampled a shuffled list cannot be continued in any order (#8723).
  if (cp.shuffle) {
    reasons.push('the checkpoint was written by a --shuffle sweep, which cannot be resumed (order is not reproducible)');
  } else if (opts?.shuffle) {
    reasons.push('--shuffle is set (order is not reproducible)');
  }

  const cpAts = Array.isArray(cp.ats) ? cp.ats : [];
  const optAts = Array.isArray(opts?.ats) ? opts.ats : [];
  const added = optAts.filter((s) => !cpAts.includes(s));
  const removed = cpAts.filter((s) => !optAts.includes(s));
  if (added.length > 0 && removed.length > 0) {
    reasons.push(`ATS sources differ (added: ${added.join(', ')}, removed: ${removed.join(', ')})`);
  } else if (added.length > 0) {
    reasons.push(`ATS sources differ (added: ${added.join(', ')})`);
  } else if (removed.length > 0) {
    reasons.push(`ATS sources differ (removed: ${removed.join(', ')})`);
  } else if (JSON.stringify(cpAts) !== JSON.stringify(optAts)) {
    reasons.push(`ATS sources order differed (was [${cpAts.join(', ')}], now [${optAts.join(', ')}])`);
  }

  const cpLimit = cp.limit ?? null;
  const optLimit = (opts?.limit === Infinity || opts?.limit === undefined) ? null : opts.limit;
  if (cpLimit !== optLimit) {
    reasons.push(`limit changed (was ${cpLimit ?? 'none'}, now ${optLimit ?? 'none'})`);
  }

  const cpUndated = Boolean(cp.includeUndated);
  const optUndated = Boolean(opts?.includeUndated);
  if (cpUndated !== optUndated) {
    reasons.push(`includeUndated changed (was ${cpUndated}, now ${optUndated})`);
  }

  return reasons.length > 0 ? reasons.join('; ') : null;
}

// A checkpoint written under different scan settings must not be resumed —
// silently mixing sources, caps, or undated policy would corrupt the run's
// semantics. --shuffle is never resumable: the sampled order isn't reproducible.
export function checkpointCompatible(cp, opts) {
  return Boolean(cp) && checkpointMismatch(cp, opts) === null;
}

// Flags are not the only settings a resume can mix. The portals.yml filters
// decide which boards and postings the swept part kept, so a filter edited
// between a run and its --resume leaves the checkpointed matches judged by one
// configuration and the rest by another. Each filter is fingerprinted under its
// own key, so the refusal can name what changed. title_filter_full replaces
// title_filter when present, so the pair is recorded under whichever key the
// sweep actually read. Keys are sorted before hashing: reordering a YAML
// mapping changes nothing the sweep does.
export function filterFingerprints(config) {
  const titleKey = config?.title_filter_full ? 'title_filter_full' : 'title_filter';
  const fp = (v) => datasetFingerprint(sortKeys(v ?? null));
  return {
    [titleKey]: fp(resolveTitleFilterConfig(config)),
    title_filter_overrides: fp(config?.title_filter_overrides),
    location_filter: fp(config?.location_filter),
    content_filter: fp(config?.content_filter),
    domain_filter: fp(config?.domain_filter),
    employment_type_filter: fp(config?.employment_type_filter),
  };
}

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  }
  return v;
}

// A checkpoint written before filters were recorded carries no fingerprints, so
// there is nothing to compare and it resumes as it did before.
//
// employment_type_filter joined the fingerprints after checkpoints already
// existed. A checkpoint that lacks the key was written with no such filter, so
// it matches a portals.yml that still has none and differs from one that added it.
export function changedFilterKeys(cp, fingerprints) {
  if (!cp?.filters) return [];
  const none = datasetFingerprint(null);
  return Object.keys(fingerprints).filter((k) => {
    const saved = k === 'employment_type_filter' ? (cp.filters[k] ?? none) : cp.filters[k];
    return saved !== fingerprints[k];
  });
}


export function datasetFingerprint(list) {
  return createHash('sha1').update(JSON.stringify(list)).digest('hex').slice(0, 16);
}

export function resolveTitleFilterConfig(config) {
  return config?.title_filter_full ?? config?.title_filter;
}
