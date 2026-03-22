export function detectAnomaly(amount: number, history: readonly any[]) {
  const debits = history
    .filter(t => t.type === "debit")
    .map(t => t.amount);

  if (debits.length < 5) return false;

  const avg = debits.reduce((a, b) => a + b, 0) / debits.length;

  const variance =
    debits.reduce((sum, x) => sum + Math.pow(x - avg, 2), 0) / debits.length;

  const std = Math.sqrt(variance);

  // Avoid division by zero if all debits are identical
  if (std === 0) return false;

  const z = (amount - avg) / std;

  return z > 3;
}
