/** Relative change for nonnegative quantities with a positive baseline. */
export function relativeChangePercent(before: number, after: number, delta: number): number | null {
  if (before <= 0 || after < 0) return null;
  const percent = (delta / before) * 100;
  return Number.isFinite(percent) ? percent : null;
}
