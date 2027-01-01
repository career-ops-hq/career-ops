export const DECISIONS = ['apply', 'maybe', 'skip'];

export function decisionMetrics(pairs) {
  const matrix = DECISIONS.map(() => DECISIONS.map(() => 0));
  for (const [actual, predicted] of pairs) {
    matrix[DECISIONS.indexOf(actual)][DECISIONS.indexOf(predicted)]++;
  }
  const sum = values => values.reduce((a, b) => a + b, 0);
  const rows = matrix.map(sum);
  const columns = matrix.map((_, j) => sum(matrix.map(row => row[j])));
  const matches = sum(matrix.map((row, i) => row[i]));
  let observedDistance = 0;
  let expectedDistance = 0;
  for (const [i, row] of matrix.entries()) {
    for (const [j, count] of row.entries()) {
      const distance = Math.abs(i - j);
      observedDistance += count * distance;
      expectedDistance += rows[i] * columns[j] * distance;
    }
  }
  const kappa = expectedDistance ? (expectedDistance - pairs.length * observedDistance) / expectedDistance : null;
  return { matrix, rows, columns, matches, kappa };
}

const BOOTSTRAP_SEED = 6780;

export function bootstrapKappa(pairs) {
  const draws = 2000;
  let seed = BOOTSTRAP_SEED;
  const estimates = [];
  for (let i = 0; i < draws; i++) {
    const sample = pairs.map(() => {
      seed = (seed * 48271) % 2147483647;
      return pairs[Math.floor(seed / 2147483647 * pairs.length)];
    });
    const { kappa } = decisionMetrics(sample);
    if (kappa !== null) estimates.push(kappa);
  }
  if (!estimates.length) return null;
  estimates.sort((a, b) => a - b);
  const percentile = p => estimates[Math.ceil(p * estimates.length) - 1];
  return { low: percentile(0.025), high: percentile(0.975), defined: estimates.length, draws };
}
