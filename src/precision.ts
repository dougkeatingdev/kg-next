// Scale the binomial mass at its mode to one. Neighbor ratios then decrease
// away from the mode, avoiding factorials and underflow of the starting mass.
function upperTail(k: number, n: number, p: number): number {
  const mode = Math.floor((n + 1) * p);
  const odds = p / (1 - p);
  let sum = 1;
  let tail = mode >= k ? 1 : 0;
  let weight = 1;
  for (let i = mode; i > 0; i--) {
    weight *= i / (n - i + 1) / odds;
    if (sum + weight === sum) break;
    sum += weight;
    if (i - 1 >= k) tail += weight;
  }
  weight = 1;
  for (let i = mode; i < n; i++) {
    weight *= ((n - i) / (i + 1)) * odds;
    if (sum + weight === sum) break;
    sum += weight;
    if (i + 1 >= k) tail += weight;
  }
  return tail / sum;
}

/** One-sided 95% Clopper–Pearson lower bound for binomial precision. */
export function precisionLower(correct: number, total: number): number {
  if (!Number.isSafeInteger(correct) || !Number.isSafeInteger(total) || correct < 0 || correct > total)
    throw new RangeError("Expected integer counts with 0 <= correct <= total");
  if (!correct) return 0;
  if (correct === total) return 0.05 ** (1 / total);
  if (correct === 1) return -Math.expm1(Math.log1p(-0.05) / total);

  // Invert P(X >= correct) = 0.05 on the lower side of the sample proportion.
  let lo = 0;
  let hi = correct / total;
  for (let step = 0; step < 60; step++) {
    const mid = (lo + hi) / 2;
    if (mid === lo || mid === hi) break;
    if (upperTail(correct, total, mid) < 0.05) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
