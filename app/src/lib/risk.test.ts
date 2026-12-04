// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { normCdf, touchProbability, distanceToLiquidation, closedPeriodBound, hourlyVol, ewmaVol, rng, simulatedTouchProbability } from "./risk";
import { estimateLiqPrice } from "./wallet";
import { reopenGaps, adverseGapFrequency } from "./gaps";
import { closedIntervals, nyToUtc, type Calendar } from "./calendar";

const close = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, `${a} vs ${b}`);

test("normal CDF matches known values", () => {
  close(normCdf(0), 0.5);
  close(normCdf(1.96), 0.975, 1e-4);
  close(normCdf(-1.96), 0.025, 1e-4);
});

test("touch probability: 2 * N(-d / (sigma sqrt t))", () => {
  // 1 sigma away over the horizon -> 2 * N(-1) = 0.3173
  const sigma = 0.01;
  const liq = 100 * Math.exp(-sigma * Math.sqrt(24));
  close(touchProbability(100, liq, sigma, 24), 0.3173, 1e-3);
  assert.equal(touchProbability(100, 90, 0, 24), 0);
  assert.ok(touchProbability(100, 99, 0.01, 24) > touchProbability(100, 90, 0.01, 24));
});

test("distance to liquidation is positive while safe", () => {
  close(distanceToLiquidation("long", 100, 90), 0.1);
  close(distanceToLiquidation("short", 100, 110), 0.1);
});

test("closed-period bound is 1 / max leverage", () => {
  close(closedPeriodBound(20), 0.05);
  close(closedPeriodBound(25), 0.04);
});

test("hourly vol of a constant series is zero", () => {
  assert.equal(hourlyVol([5, 5, 5, 5]), 0);
});

test("liquidation price: equity equals maintenance margin there", () => {
  const C = 100; // collateral
  const r = 0.02; // maintenance rate
  for (const q of [10, -10]) {
    const m = 50;
    const p = estimateLiqPrice(C, q, m, r)!;
    const equity = C + q * (p - m);
    close(equity, Math.abs(q) * p * r, 1e-9);
  }
  // Fully collateralized long can't be liquidated
  assert.equal(estimateLiqPrice(1_000_000, 1, 50, 0.02), null);
});

test("reopen gaps use the last close before and first close after", () => {
  const H = 3_600_000;
  const bars = [0, 1, 2, 3, 50, 51].map((h, i) => ({ time: h * H, close: [100, 100, 100, 100, 90, 91][i] }));
  const gaps = reopenGaps(bars, [{ start: 4 * H, end: 50 * H }]);
  assert.equal(gaps.length, 1);
  close(gaps[0].logMove, Math.log(0.9));
  assert.equal(adverseGapFrequency(gaps, "long", 0.05), 1); // -10% gap beats 5% room
  assert.equal(adverseGapFrequency(gaps, "short", 0.05), 0);
});

test("New York time handles daylight saving", () => {
  assert.equal(new Date(nyToUtc(2026, 1, 15, "20:00:00")).toISOString(), "2026-01-16T01:00:00.000Z"); // EST
  assert.equal(new Date(nyToUtc(2026, 7, 15, "20:00:00")).toISOString(), "2026-07-16T00:00:00.000Z"); // EDT
});

test("weekend closure merges Friday night to Sunday", () => {
  const cal: Calendar = {
    weeklySchedule: {
      Fri: { sessions: [{ start: "20:00:00", end: "00:00:00", mode: "INTERNAL" }] },
      Sat: { sessions: [{ start: "00:00:00", end: "00:00:00", mode: "INTERNAL" }] },
      Sun: { sessions: [{ start: "00:00:00", end: "20:00:00", mode: "INTERNAL" }] },
    },
  };
  const from = Date.UTC(2026, 11, 3);
  const ivs = closedIntervals(cal, from, from + 7 * 86_400_000);
  const weekend = ivs.find((iv) => iv.end - iv.start > 24 * 3_600_000)!;
  assert.equal(new Date(weekend.start).toISOString(), "2026-12-05T01:00:00.000Z"); // Fri 20:00 EST
  assert.equal(new Date(weekend.end).toISOString(), "2026-12-07T01:00:00.000Z"); // Sun 20:00 EST
});



test("EWMA volatility tracks a constant-volatility series", () => {
  const r = rng(1);
  // Box-Muller normal returns with sigma = 1%
  const rets = Array.from({ length: 2000 }, () => 0.01 * Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r()));
  const { current } = ewmaVol(rets);
  assert.ok(current > 0.006 && current < 0.014, `ewma ${current}`);
});

test("historical simulation agrees with the closed form on normal data", () => {
  const r = rng(2);
  const rets = Array.from({ length: 3000 }, () => 0.01 * Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r()));
  const liq = 100 * Math.exp(-0.01 * Math.sqrt(24)); // 1 sigma over 24h
  const sim = simulatedTouchProbability(100, liq, rets, 24, 20000);
  // Discrete hourly checks miss some touches, so the simulation sits a bit below 2N(-1) = 0.317
  assert.ok(sim > 0.2 && sim < 0.33, `sim ${sim}`);
});

test("historical simulation sees fat tails the normal model misses", () => {
  const r = rng(3);
  // Mostly quiet hours with occasional 8% crashes
  const rets = Array.from({ length: 3000 }, () => (r() < 0.004 ? -0.08 : 0.002 * (r() - 0.5)));
  const sd = Math.sqrt(rets.reduce((a, x) => a + x * x, 0) / rets.length);
  const liq = 100 * Math.exp(-0.07);
  const normal = touchProbability(100, liq, sd, 24);
  const sim = simulatedTouchProbability(100, liq, rets, 24, 20000);
  assert.ok(sim > normal, `sim ${sim} vs normal ${normal}`);
});

import { Calibration, isolatedLiq, simulateExtremes, touchShare } from "./backtest";

test("backtest liquidation price matches the margin equation", () => {
  for (const side of ["long", "short"] as const) {
    const q = side === "long" ? 2 : -2;
    const entry = 100, lev = 10, mm = 0.05;
    close(isolatedLiq(side, entry, lev, mm), estimateLiqPrice((Math.abs(q) * entry) / lev, q, entry, mm)!, 1e-9);
  }
});

test("path extremes give the same touch probability as the direct simulation", () => {
  const r = rng(3);
  const rets = Array.from({ length: 1440 }, () => (r() - 0.5) * 0.02);
  const ext = simulateExtremes(rets, 24, 20000, 11);
  for (const liq of [95, 105]) {
    close(touchShare(ext, Math.log(liq / 100)), simulatedTouchProbability(100, liq, rets, 24, 20000), 0.015);
  }
});

test("calibration buckets and Brier score", () => {
  const c = new Calibration();
  for (let i = 0; i < 100; i++) c.add(0.3, i < 30);
  const res = c.result();
  const b = res.buckets.find((x) => x.n > 0)!;
  close(b.predicted, 0.3);
  close(b.realized, 0.3);
  close(res.brier, 0.21, 1e-9); // 0.3·0.7² + 0.7·0.3²
  close(res.skill, 0, 1e-9); // matching the base rate adds no skill
});
