// Market-wide risk board from live Phoenix data: npx tsx scripts/board.ts [SYMBOL ...]
import { listMarkets, marketStats, candles, nextTransition, maxLeverage } from "../src/lib/phoenix";
import { hourlyVol, closedPeriodBound, touchProbability } from "../src/lib/risk";

const pct = (x: number) => (x * 100).toFixed(2) + "%";

const wanted = process.argv.slice(2);
const markets = (await listMarkets()).filter(
  (m) => m.marketStatus === "active" && (wanted.length === 0 || wanted.includes(m.symbol)),
);
const now = Date.now();

for (const m of markets.slice(0, wanted.length ? undefined : 12)) {
  const [s, bars, tr] = await Promise.all([
    marketStats(m.symbol),
    candles(m.symbol, "1h", now - 14 * 24 * 3600e3, now),
    nextTransition(m.symbol),
  ]);
  const vol = hourlyVol(bars.map((b) => b.close));
  const lev = maxLeverage(m);
  // A max-leverage position sits about 1/lev away from liquidation (ignoring fees/funding).
  const p24 = touchProbability(s.mark_price, s.mark_price * (1 - 1 / lev), vol, 24);
  console.log(
    [
      m.symbol.padEnd(8),
      (m.metadata.assetClass ?? "fx").padEnd(12),
      `mark ${s.mark_price}`.padEnd(16),
      `vol/h ${pct(vol)}`.padEnd(14),
      `maxLev ${lev}x`.padEnd(12),
      `closedBound ${pct(closedPeriodBound(lev))}`.padEnd(20),
      `P(liq 24h @max lev) ${pct(p24)}`.padEnd(28),
      tr ? `${tr.currentState} -> ${tr.nextMarketState} @ ${tr.utcNextTransition}` : "24/7",
    ].join(" "),
  );
}
