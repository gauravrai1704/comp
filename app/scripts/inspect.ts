// Dev check: npx tsx scripts/inspect.ts <wallet> | --gaps SYMBOL
import { listMarkets, marketStats, candles, marketCalendar } from "../src/lib/phoenix";
import { closedIntervals, currentOrNextClosed } from "../src/lib/calendar";
import { reopenGaps } from "../src/lib/gaps";
import { fetchTraderState, parseAccounts } from "../src/lib/wallet";

const arg = process.argv[2];
if (arg === "--gaps") {
  const sym = process.argv[3];
  const now = Date.now();
  const cal = await marketCalendar(sym);
  if (!cal) throw new Error("24/7 market");
  const from = now - 365 * 86_400_000;
  const bars = await candles(sym, "1h", from, now);
  const gaps = reopenGaps(bars, closedIntervals(cal, from, now));
  console.log(sym, "bars", bars.length, "first", new Date(bars[0]?.time).toISOString(), "gaps", gaps.length);
  for (const g of gaps.slice(-8)) console.log(new Date(g.closedAt).toISOString(), "->", new Date(g.reopenedAt).toISOString(), g.hoursClosed.toFixed(0) + "h", g.before, "->", g.after, (g.logMove * 100).toFixed(2) + "%");
  const n = currentOrNextClosed(cal, now);
  console.log("next/current closed:", n && new Date(n.interval.start).toISOString(), "->", n && new Date(n.interval.end).toISOString(), n?.isClosedNow);
} else {
  const markets = await listMarkets();
  const dec = Object.fromEntries(markets.map((m) => [m.symbol, m.baseLotsDecimals]));
  const st = await fetchTraderState(arg);
  const syms = [...new Set(st.snapshot.subaccounts.flatMap((s) => s.positions.map((p) => p.symbol)))];
  const marks = Object.fromEntries(await Promise.all(syms.map(async (s) => [s, (await marketStats(s)).mark_price])));
  const accts = parseAccounts(st, marks, (s, lots) => Number(lots) / 10 ** (dec[s] ?? 0));
  console.log(JSON.stringify(accts, null, 1));
}
