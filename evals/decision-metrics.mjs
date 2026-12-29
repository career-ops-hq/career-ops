export const DECISIONS = ['apply', 'maybe', 'skip'];

// Rows are human decisions, columns are predictions. The order gives adjacent
// disagreements half the weight of an apply/skip disagreement.
export function decisionMetrics(pairs) {
  const matrix = DECISIONS.map(() => DECISIONS.map(() => 0));
  for (const [actual, predicted] of pairs) {
    matrix[DECISIONS.indexOf(actual)][DECISIONS.indexOf(predicted)]++;
  }
  const sum = values => values.reduce((a, b) => a + b, 0);
  const rows = matrix.map(sum);
  const columns = matrix.map((_, j) => sum(matrix.map(row => row[j])));
  const matches = sum(matrix.map((row, i) => row[i]));
  let observed = 0;
  let expected = 0;
  for (const [i, row] of matrix.entries()) {
    for (const [j, count] of row.entries()) {
      const distance = Math.abs(i - j);
      observed += count * distance;
      expected += rows[i] * columns[j] * distance;
    }
  }
  // Scale both distances by N so the expected counts stay integral.
  const kappa = expected ? (expected - pairs.length * observed) / expected : null;
  return { matrix, rows, columns, matches, kappa };
}
