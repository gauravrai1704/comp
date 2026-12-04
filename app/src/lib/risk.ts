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
/**
 * Broadie–Glasserman–Kou (1997) continuity correction: a price checked once an hour misses
 * touches that happen between checks. Moving the barrier 0.5826·σ·√Δt closer corrects for it.
 */
export const BGK = 0.5826;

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

/**
 * RiskMetrics EWMA volatility (J.P. Morgan, 1996): sigma^2_t = lambda*sigma^2_{t-1} + (1-lambda)*r^2_{t-1}.
 * Returns the per-step volatility series (sigma before each return) and the latest estimate.
 */
export function ewmaVol(returns: number[], lambda = 0.94): { series: number[]; current: number } {
  if (returns.length === 0) return { series: [], current: 0 };
  const warm = returns.slice(0, Math.min(24, returns.length));
  let v = warm.reduce((a, r) => a + r * r, 0) / warm.length || 1e-8;
  const series: number[] = [];
  for (const r of returns) {
    series.push(Math.sqrt(v));
    v = lambda * v + (1 - lambda) * r * r;
  }
  return { series, current: Math.sqrt(v) };
}

/** Small deterministic PRNG (mulberry32) so results are stable between renders. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Filtered historical simulation (Barone-Adesi, Giannopoulos & Vosper, 1999).
 * Standardize past hourly returns by their EWMA volatility, resample those shocks,
 * and rescale them by today's volatility. Keeps the fat tails and jumps of the real
 * market that a normal model misses. Returns the share of simulated paths whose price
 * touches the liquidation level within `hours`.
 */
export function simulatedTouchProbability(
  mark: number,
  liq: number,
  returns: number[],
  hours: number,
  paths = 4000,
  seed = 7,
): number {
  if (mark <= 0 || liq <= 0 || returns.length < 48) return NaN;
  const { series, current } = ewmaVol(returns);
  const shocks = returns.map((r, i) => (series[i] > 0 ? r / series[i] : 0));
  const barrier = Math.log(liq / mark); // negative for a long, positive for a short
  const down = barrier < 0;
  const steps = Math.max(1, Math.round(hours));
  const rand = rng(seed);
  let hits = 0;
  for (let p = 0; p < paths; p++) {
    let x = 0;
    for (let s = 0; s < steps; s++) {
      x += current * shocks[(rand() * shocks.length) | 0];
      if (down ? x <= barrier : x >= barrier) {
        hits++;
        break;
      }
    }
  }
  return hits / paths;
}

export type RiskLevel = "safe" | "watch" | "danger" | "critical";

export function riskLevel(p24h: number): RiskLevel {
  if (p24h >= 0.5) return "critical";
  if (p24h >= 0.2) return "danger";
  if (p24h >= 0.05) return "watch";
  return "safe";
}
