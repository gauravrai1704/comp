// Pure risk math. No network, no framework: easy to unit-test and to explain to judges.

export type Side = "long" | "short";

/** Standard normal CDF (Abramowitz–Stegun 7.1.26, |error| < 1.5e-7). */
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t *
      Math.exp(-(x * x) / 2));
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

/** Log returns of consecutive closes. */
export function logReturns(closes: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i - 1] > 0 && closes[i] > 0) out.push(Math.log(closes[i] / closes[i - 1]));
  }
  return out;
}

/** Sample standard deviation. */
export function stdev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

/** Realized volatility per hour from hourly closes. */
export function hourlyVol(closes: number[]): number {
  return stdev(logReturns(closes));
}

/** Signed fractional distance from mark to liquidation, positive = safe room left. */
export function distanceToLiquidation(side: Side, mark: number, liq: number): number {
  return side === "long" ? (mark - liq) / mark : (liq - mark) / mark;
}

/**
 * Probability the price touches the liquidation level within `hours`,
 * modelling price as driftless geometric Brownian motion (reflection principle):
 *   P(touch) = 2 * N(-|ln(L/S)| / (sigma * sqrt(t)))
 * `sigmaHourly` is the hourly log-return volatility.
 */
export function touchProbability(mark: number, liq: number, sigmaHourly: number, hours: number): number {
  if (mark <= 0 || liq <= 0) return 0;
  if (sigmaHourly <= 0 || hours <= 0) return 0;
  const d = Math.abs(Math.log(liq / mark));
  return Math.min(1, 2 * normCdf(-d / (sigmaHourly * Math.sqrt(hours))));
}

/** Distance to liquidation measured in "typical moves" over the horizon (higher = safer). */
export function sigmaDistance(mark: number, liq: number, sigmaHourly: number, hours: number): number {
  if (sigmaHourly <= 0 || hours <= 0) return Infinity;
  return Math.abs(Math.log(liq / mark)) / (sigmaHourly * Math.sqrt(hours));
}

/**
 * Phoenix caps price moves during closed (internal-pricing) periods at 1/maxLeverage
 * from the last external price. When the real market reopens, the price can jump past
 * that cap at once. This returns the cap as a fraction (e.g. 20x -> 0.05).
 */
export function closedPeriodBound(maxLeverage: number): number {
  return maxLeverage > 0 ? 1 / maxLeverage : 0;
}

/**
 * Probability a reopen gap is at least as large as `distance`, from an empirical
 * sample of past reopen gaps (absolute log moves). Falls back to the normal model
 * when the sample is too small.
 */
export function gapExceedProbability(
  distance: number,
  pastGaps: number[],
  fallbackSigma: number,
): number {
  const d = Math.abs(distance);
  const adverse = pastGaps.map(Math.abs);
  if (adverse.length >= 8) {
    // Adverse direction only: assume symmetric gaps, so halve the two-sided frequency.
    return adverse.filter((g) => g >= d).length / adverse.length / 2;
  }
  if (fallbackSigma <= 0) return 0;
  return normCdf(-d / fallbackSigma);
}

export type RiskLevel = "safe" | "watch" | "danger" | "critical";

export function riskLevel(p24h: number): RiskLevel {
  if (p24h >= 0.5) return "critical";
  if (p24h >= 0.2) return "danger";
  if (p24h >= 0.05) return "watch";
  return "safe";
}
