// Backtest GapGuard's 24h liquidation model on Phoenix history.
//   npx tsx scripts/backtest.ts            (writes public/backtest.json)
//
// Every 12 hours in the last ~120 days, for every active market, open hypothetical isolated
// long and short positions at several leverages. Predict P(liquidation within 24h) using only
// the 60 days of hourly data available at that moment, then check whether the price actually
// reached the liquidation level in the next 24 hours. Separately, score every market reopen.
import { writeFileSync } from "node:fs";
import { candles, listMarkets, marketCalendar, maxLeverage, type Candle, type MarketInfo } from "../src/lib/phoenix";
import { closedIntervals } from "../src/lib/calendar";
import { reopenGaps } from "../src/lib/gaps";
import { logReturns, closedPeriodBound } from "../src/lib/risk";
import { Calibration, isolatedLiq, normalTouch, simulateExtremes, touchShare } from "../src/lib/backtest";
import { BGK } from "../src/lib/risk";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const HISTORY_DAYS = 180;
const WINDOW = 60 * 24; // hourly returns the model sees (same as the app)
const HORIZON = 24;
const STEP = 12; // hours between test points
const PATHS = 1000;
const LEVERAGES = [2, 3, 5, 10, 20, 50];

const now = Date.now();
const from = now - HISTORY_DAYS * DAY;
const all = (await listMarkets()).filter((m) => m.marketStatus === "active");
const only = process.argv.slice(2);
const markets = only.length ? all.filter((m) => only.includes(m.symbol)) : all;

const fhs = new Calibration();
const normal = new Calibration();
// Tested alternative: Broadie–Glasserman–Kou continuity correction for touches between hourly
// checks. It made the overall score slightly worse, so the app does not use it.
const fhsBgk = new Calibration();
const byClass: Record<string, { fhs: Calibration; normal: Calibration }> = {};
// Warning quality: did the model flag the positions that really got liquidated?
const flags = { liquidated: 0, flaggedDanger: 0, flaggedWatch: 0, saidSafe: 0, saidSafeLiquidated: 0, normalFlaggedDanger: 0 };

interface GapRow { symbol: string; assetClass: string; reopenedAt: number; hoursClosed: number; move: number; cap: number; maxLev: number }
const gapRows: GapRow[] = [];
let tested = 0;
const skipped: string[] = [];

async function load(m: MarketInfo): Promise<{ bars: Candle[]; gaps: GapRow[] }> {
  const bars = (await candles(m.symbol, "1h", from, now)).sort((a, b) => a.time - b.time);
  const gaps: GapRow[] = [];
  if (m.metadata.assetClass !== "crypto") {
    const cal = await marketCalendar(m.symbol);
    if (cal) {
      const cap = closedPeriodBound(maxLeverage(m));
      for (const g of reopenGaps(bars, closedIntervals(cal, from, now))) {
        gaps.push({ symbol: m.symbol, assetClass: m.metadata.assetClass ?? "other", reopenedAt: g.reopenedAt, hoursClosed: g.hoursClosed, move: Math.expm1(g.logMove), cap, maxLev: maxLeverage(m) });
      }
    }
  }
  return { bars, gaps };
}

function evaluate(m: MarketInfo, bars: Candle[]) {
  const maxLev = maxLeverage(m);
  const mm = 1 / (2 * maxLev);
  const levs = [...new Set([...LEVERAGES.filter((l) => l < maxLev), maxLev])];
  const cls = m.metadata.assetClass ?? "other";
  byClass[cls] ??= { fhs: new Calibration(), normal: new Calibration() };
  const closes = bars.map((b) => b.close);
  const rets = logReturns(closes);
  for (let i = WINDOW; i + HORIZON < bars.length; i += STEP) {
    // Require clean hourly data: the lookback window and the next 24h have no big holes.
    if (bars[i].time - bars[i - WINDOW].time > (WINDOW + 48) * HOUR) continue;
    if (bars[i + HORIZON].time - bars[i].time !== HORIZON * HOUR) continue;
    const entry = bars[i].close;
    const window = rets.slice(i - WINDOW, i); // returns up to and including bar i
    const ext = simulateExtremes(window, HORIZON, PATHS, 1000 + i);
    const future = bars.slice(i + 1, i + 1 + HORIZON);
    const low = Math.min(...future.map((b) => b.low));
    const high = Math.max(...future.map((b) => b.high));
    for (const lev of levs) {
      for (const side of ["long", "short"] as const) {
        const liq = isolatedLiq(side, entry, lev, mm);
        const b = Math.log(liq / entry);
        const p = touchShare(ext, b);
        fhsBgk.add(touchShare(ext, b - Math.sign(b) * BGK * ext.vol), side === "long" ? low <= liq : high >= liq);
        const pn = normalTouch(entry, liq, ext.vol, HORIZON);
        const hit = side === "long" ? low <= liq : high >= liq;
        fhs.add(p, hit);
        normal.add(pn, hit);
        byClass[cls].fhs.add(p, hit);
        byClass[cls].normal.add(pn, hit);
        if (hit) {
          flags.liquidated++;
          if (p >= 0.2) flags.flaggedDanger++;
          if (p >= 0.05) flags.flaggedWatch++;
          if (pn >= 0.2) flags.normalFlaggedDanger++;
        }
        if (p < 0.05) {
          flags.saidSafe++;
          if (hit) flags.saidSafeLiquidated++;
        }
        tested++;
      }
    }
  }
}

// Fetch a few markets at a time (Phoenix rate-limits bursts), evaluate as they arrive.
let next = 0;
let done = 0;
await Promise.all(
  Array.from({ length: 3 }, async () => {
    while (next < markets.length) {
      const m = markets[next++];
      try {
        const { bars, gaps } = await load(m);
        if (bars.length < WINDOW + HORIZON + 1) skipped.push(m.symbol);
        else evaluate(m, bars);
        gapRows.push(...gaps);
      } catch (e) {
        skipped.push(m.symbol);
        console.error(m.symbol, String(e));
      }
      process.stderr.write(`\r${++done}/${markets.length} markets, ${tested.toLocaleString()} positions`);
    }
  }),
);
process.stderr.write("\n");

// Reopen gaps: how often would a position opened at the last pre-close price be liquidated
// at the reopen, by leverage? And how often did the jump exceed Phoenix's closed-market cap?
const gapByLev = [3, 5, 10, 15, 20].map((lev) => {
  let n = 0;
  let liq = 0;
  let pastCap = 0; // liquidated although the position was beyond the cap (looked untouchable while closed)
  for (const g of gapRows) {
    if (lev > g.maxLev) continue;
    const mm = 1 / (2 * g.maxLev);
    for (const side of ["long", "short"] as const) {
      const d = side === "long" ? 1 - isolatedLiq("long", 1, lev, mm) : isolatedLiq("short", 1, lev, mm) - 1;
      const adverse = side === "long" ? -g.move : g.move;
      n++;
      if (adverse >= d) {
        liq++;
        if (d > g.cap) pastCap++;
      }
    }
  }
  return { lev, positions: n, liquidated: liq, liquidatedPastCap: pastCap };
});

const sortedGaps = [...gapRows].sort((a, b) => Math.abs(b.move) - Math.abs(a.move));
const out = {
  generatedAt: now,
  method: { historyDays: HISTORY_DAYS, windowHours: WINDOW, horizonHours: HORIZON, stepHours: STEP, paths: PATHS, leverages: LEVERAGES, margin: "isolated, maintenance = 1/(2·max leverage)", outcome: "hourly candle low (longs) / high (shorts) reached the liquidation price within 24h" },
  markets: markets.length - skipped.length,
  skipped,
  positions: tested,
  fhs: fhs.result(),
  fhsBgk: fhsBgk.result(),
  normal: normal.result(),
  byClass: Object.fromEntries(Object.entries(byClass).map(([k, v]) => [k, { fhs: v.fhs.result(), normal: v.normal.result() }])),
  flags,
  gaps: {
    count: gapRows.length,
    markets: new Set(gapRows.map((g) => g.symbol)).size,
    pastCap: gapRows.filter((g) => Math.abs(g.move) > g.cap).length,
    over2pct: gapRows.filter((g) => Math.abs(g.move) > 0.02).length,
    byLeverage: gapByLev,
    largest: sortedGaps.slice(0, 12),
  },
};
writeFileSync(new URL("../public/backtest.json", import.meta.url), JSON.stringify(out));

const pct = (x: number) => (x * 100).toFixed(1) + "%";
console.log(`${out.markets} markets, ${tested.toLocaleString()} hypothetical positions, ${pct(out.fhs.liquidated / tested)} liquidated within 24h`);
console.log(`Brier: GapGuard ${out.fhs.brier.toFixed(4)} (skill ${pct(out.fhs.skill)}) vs normal ${out.normal.brier.toFixed(4)} (skill ${pct(out.normal.skill)})`);
console.log(`With the BGK intra-hour correction: Brier ${out.fhsBgk.brier.toFixed(4)} (skill ${pct(out.fhsBgk.skill)})`);
console.log("bucket          n      GapGuard pred→real     normal pred→real");
out.fhs.buckets.forEach((b, i) => {
  const nb = out.normal.buckets[i];
  console.log(`${pct(b.lo).padStart(6)}–${pct(b.hi).padEnd(7)} ${String(b.n).padStart(7)}   ${pct(b.predicted).padStart(6)} → ${pct(b.realized).padEnd(8)}   ${String(nb.n).padStart(7)} ${pct(nb.predicted).padStart(6)} → ${pct(nb.realized)}`);
});
console.log(`Of liquidated positions: ${pct(flags.flaggedDanger / flags.liquidated)} flagged ≥20% by GapGuard (normal model: ${pct(flags.normalFlaggedDanger / flags.liquidated)}), ${pct(flags.flaggedWatch / flags.liquidated)} flagged ≥5%`);
console.log(`Called safe (<5%): ${flags.saidSafe}, of which ${pct(flags.saidSafeLiquidated / flags.saidSafe)} liquidated`);
console.log(`Reopen gaps: ${out.gaps.count} in ${out.gaps.markets} markets, ${out.gaps.pastCap} past the cap, ${out.gaps.over2pct} over 2%`);
console.table(gapByLev);
