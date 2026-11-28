/** Exact Poisson tails for the story's balance checks (`story.ts`). */

function logFact(n: number): number {
  let s = 0;
  for (let i = 2; i <= n; i++) s += Math.log(i);
  return s;
}

/** P(X >= k) for X ~ Poisson(mu). */
export function poissonUpper(k: number, mu: number): number {
  if (k <= 0) return 1;
  if (!(mu > 0)) return 0;
  let below = 0;
  for (let i = 0; i < k; i++) below += Math.exp(-mu + i * Math.log(mu) - logFact(i));
  return Math.max(0, 1 - below);
}

/** P(X <= k) for X ~ Poisson(mu). */
export function poissonLower(k: number, mu: number): number {
  if (k < 0) return 0;
  if (!(mu > 0)) return 1;
  let s = 0;
  for (let i = 0; i <= k; i++) s += Math.exp(-mu + i * Math.log(mu) - logFact(i));
  return Math.min(1, s);
}
