// Backtest helpers: replay history, compare what the model predicted with what happened.
// Pure functions only; scripts/backtest.ts fetches the data and writes the results.
import { ewmaVol, normCdf, rng, touchProbability } from "./risk";

/**
 * Filtered historical simulation, same model as `simulatedTouchProbability`, but records the
 * lowest and highest log-price each path reaches. Any number of liquidation levels can then
 * be scored from one set of paths.
 */
export function simulateExtremes(returns: number[], hours: number, paths: number, seed: number) {
  const { series, current } = ewmaVol(returns);
  const shocks = returns.map((r, i) => (series[i] > 0 ? r / series[i] : 0));
  const rand = rng(seed);
  const lo = new Float64Array(paths);
  const hi = new Float64Array(paths);
  for (let p = 0; p < paths; p++) {
    let x = 0;
    let mn = 0;
    let mx = 0;
    for (let s = 0; s < hours; s++) {
      x += current * shocks[(rand() * shocks.length) | 0];
      if (x < mn) mn = x;
      if (x > mx) mx = x;
    }
    lo[p] = mn;
    hi[p] = mx;
  }
  return { lo, hi, vol: current };
}

/** Share of simulated paths that reach `barrier` (log distance; < 0 = below, > 0 = above). */
export function touchShare(ext: { lo: Float64Array; hi: Float64Array }, barrier: number): number {
  let n = 0;
  if (barrier < 0) for (const v of ext.lo) n += v <= barrier ? 1 : 0;
  else for (const v of ext.hi) n += v >= barrier ? 1 : 0;
  return n / ext.lo.length;
}

/** Isolated-margin liquidation price for a position opened at `entry` with leverage `lev`. */
export function isolatedLiq(side: "long" | "short", entry: number, lev: number, mmRate: number): number {
  return side === "long" ? (entry * (1 - 1 / lev)) / (1 - mmRate) : (entry * (1 + 1 / lev)) / (1 + mmRate);
}

export interface Bucket {
  lo: number;
  hi: number;
  n: number;
  predicted: number; // mean predicted probability
  realized: number; // share actually liquidated
}

export const BUCKET_EDGES = [0, 0.01, 0.05, 0.1, 0.2, 0.35, 0.5, 0.75, 1.000001];

/** Calibration table plus Brier score for a list of (prediction, outcome) pairs. */
export class Calibration {
  private sumP = new Array(BUCKET_EDGES.length - 1).fill(0);
  private sumY = new Array(BUCKET_EDGES.length - 1).fill(0);
  private cnt = new Array(BUCKET_EDGES.length - 1).fill(0);
  private brier = 0;
  private n = 0;
  private base = 0;

  add(p: number, hit: boolean) {
    const y = hit ? 1 : 0;
    const k = Math.max(0, BUCKET_EDGES.findIndex((e, i) => p >= e && p < BUCKET_EDGES[i + 1]));
    this.sumP[k] += p;
    this.sumY[k] += y;
    this.cnt[k]++;
    this.brier += (p - y) ** 2;
    this.base += y;
    this.n++;
  }

  result() {
    const rate = this.n ? this.base / this.n : 0;
    const buckets: Bucket[] = this.cnt.map((c, i) => ({
      lo: BUCKET_EDGES[i],
      hi: Math.min(1, BUCKET_EDGES[i + 1]),
      n: c,
      predicted: c ? this.sumP[i] / c : NaN,
      realized: c ? this.sumY[i] / c : NaN,
    }));
    const brier = this.n ? this.brier / this.n : NaN;
    // Skill vs. always predicting the overall base rate (> 0 means the model adds information).
    const refBrier = rate * (1 - rate);
    return { n: this.n, liquidated: this.base, brier, skill: refBrier > 0 ? 1 - brier / refBrier : NaN, buckets };
  }
}

/** Closed-form comparison model: normal random walk at the same EWMA volatility. */
export const normalTouch = (entry: number, liq: number, vol: number, hours: number) => touchProbability(entry, liq, vol, hours);

/** Probability a normal model assigns to a one-step move at least `z` standard deviations (either way). */
export const normalTail = (z: number) => 2 * normCdf(-Math.abs(z));
