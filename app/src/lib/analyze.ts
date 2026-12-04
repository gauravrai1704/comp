// Combines live Phoenix data with the risk math into what the UI shows.
import { candles, listMarkets, marketCalendar, marketStats, maxLeverage, type MarketInfo, type MarketStats } from "./phoenix";
import { closedIntervals, currentOrNextClosed, type Calendar } from "./calendar";
import { reopenGaps, adverseGapFrequency, type Gap } from "./gaps";
import { closedPeriodBound, distanceToLiquidation, hourlyVol, riskLevel, touchProbability, type RiskLevel } from "./risk";
import { estimateLiqPrice, fetchTraderState, parseAccounts, type Account, type Position } from "./wallet";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface MarketRisk {
  info: MarketInfo;
  stats: MarketStats;
  maxLev: number;
  volHourly: number;
  calendar: Calendar | null;
  closedNow: boolean;
  nextChange: number | null; // ms: reopen time if closed, close time if open
  closedBound: number; // max move while closed (fraction)
  gaps: Gap[];
  worstGap: number; // largest absolute reopen move seen (fraction)
}

/** Run async jobs with limited concurrency (Phoenix rate-limits bursts). */
async function pool<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

const cache = new Map<string, Promise<MarketRisk>>();

/** Crypto trades 24/7 on its home venues, so it has no market-hours calendar. */
const hasHours = (info: MarketInfo) => info.metadata.assetClass !== "crypto";

/**
 * Risk inputs for one market. `gapDays` = how much history to scan for reopen gaps
 * (the board uses less to stay fast; wallet reports use a full year).
 */
export function marketRisk(info: MarketInfo, gapDays = 365, now = Date.now()): Promise<MarketRisk> {
  const key = `${info.symbol}:${gapDays}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const job = (async () => {
    const [stats, cal] = await Promise.all([
      marketStats(info.symbol),
      hasHours(info) ? marketCalendar(info.symbol) : Promise.resolve(null),
    ]);
    // Hourly bars: enough history for reopen gaps when the market has hours; two weeks for volatility.
    const from = cal ? now - gapDays * DAY : now - 14 * DAY;
    const bars = await candles(info.symbol, "1h", from, now);
    const recent = bars.filter((b) => b.time >= now - 14 * DAY);
    const maxLev = maxLeverage(info);
    let closedNow = false;
    let nextChange: number | null = null;
    let gaps: Gap[] = [];
    if (cal) {
      const cn = currentOrNextClosed(cal, now);
      if (cn) {
        closedNow = cn.isClosedNow;
        nextChange = cn.isClosedNow ? cn.interval.end : cn.interval.start;
      }
      gaps = reopenGaps(bars, closedIntervals(cal, from, now));
    }
    return {
      info,
      stats,
      maxLev,
      volHourly: hourlyVol(recent.map((b) => b.close)),
      calendar: cal,
      closedNow,
      nextChange,
      closedBound: closedPeriodBound(maxLev),
      gaps,
      worstGap: gaps.reduce((m, g) => Math.max(m, Math.abs(Math.expm1(g.logMove))), 0),
    };
  })();
  job.catch(() => cache.delete(key));
  cache.set(key, job);
  return job;
}

let marketsPromise: Promise<MarketInfo[]> | null = null;
export const markets = () => (marketsPromise ??= listMarkets().then((ms) => ms.filter((m) => m.marketStatus === "active")));

export async function allMarketRisks(onProgress?: (done: number, total: number) => void): Promise<MarketRisk[]> {
  const ms = await markets();
  let done = 0;
  const rows = await pool(ms, 4, async (m) => {
    try {
      return await marketRisk(m, 120);
    } catch {
      return null; // one failing market shouldn't hide the rest
    } finally {
      onProgress?.(++done, ms.length);
    }
  });
  return rows.filter((r): r is MarketRisk => r !== null);
}

/** Chance a max-leverage position gets liquidated within 24h: a simple market-level risk score. */
export const maxLevP24 = (r: MarketRisk) =>
  touchProbability(r.stats.mark_price, r.stats.mark_price * (1 - 1 / r.maxLev), r.volHourly, 24);

export interface PositionRisk {
  position: Position;
  market: MarketRisk;
  distance: number | null; // fraction of price left before liquidation
  p24h: number; // probability of touching liquidation within 24h
  level: RiskLevel;
  /** Only for markets with trading hours. */
  reopen?: {
    closedNow: boolean;
    nextChange: number | null;
    canLiquidateWhileClosed: boolean; // distance within the closed-period cap
    gapHitRate: number; // share of past reopen gaps that would have liquidated it
    sampleSize: number;
  };
  safeSizeFraction: number | null; // largest fraction of current size with p24h <= target
}

export const TARGET_P24 = 0.05;

export function positionRisk(p: Position, m: MarketRisk, collateral: number): PositionRisk {
  const distance = p.liqPrice ? distanceToLiquidation(p.side, p.mark, p.liqPrice) : null;
  const p24h = p.liqPrice ? touchProbability(p.mark, p.liqPrice, m.volHourly, 24) : 0;
  let reopen: PositionRisk["reopen"];
  if (m.calendar) {
    reopen = {
      closedNow: m.closedNow,
      nextChange: m.nextChange,
      canLiquidateWhileClosed: distance !== null && distance <= m.closedBound,
      gapHitRate: distance === null ? 0 : adverseGapFrequency(m.gaps, p.side, distance),
      sampleSize: m.gaps.length,
    };
  }
  // Safe size: shrink the position (same collateral) until 24h risk is under target.
  let safeSizeFraction: number | null = null;
  if (p.liqPrice && p24h > TARGET_P24 && p.value > 0) {
    const mmRate = m.info.leverageTiers.length ? 1 / (2 * m.maxLev) : 0.02;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 40; i++) {
      const f = (lo + hi) / 2;
      const q = (p.side === "long" ? 1 : -1) * p.size * f;
      const liq = estimateLiqPrice(collateral, q, p.mark, mmRate);
      const risk = liq ? touchProbability(p.mark, liq, m.volHourly, 24) : 0;
      if (risk <= TARGET_P24) lo = f;
      else hi = f;
    }
    safeSizeFraction = lo;
  }
  const worst = Math.max(p24h, reopen && Number.isFinite(reopen.gapHitRate) ? reopen.gapHitRate : 0);
  return { position: p, market: m, distance, p24h, level: riskLevel(worst), reopen, safeSizeFraction };
}

export interface WalletReport {
  wallet: string;
  accounts: (Account & { risks: PositionRisk[] })[];
}

export async function walletReport(wallet: string): Promise<WalletReport> {
  const [state, ms] = await Promise.all([fetchTraderState(wallet.trim()), markets()]);
  const bySymbol = Object.fromEntries(ms.map((m) => [m.symbol, m]));
  const symbols = [...new Set(state.snapshot.subaccounts.flatMap((s) => (s.positions ?? []).map((p) => p.symbol)))].filter((s) => bySymbol[s]);
  const risks = Object.fromEntries(await pool(symbols, 3, async (s) => [s, await marketRisk(bySymbol[s], 365)] as const));
  const marks = Object.fromEntries(symbols.map((s) => [s, risks[s].stats.mark_price]));
  const accounts = parseAccounts(state, marks, (s, lots) => Number(lots) / 10 ** (bySymbol[s]?.baseLotsDecimals ?? 0));
  return {
    wallet,
    accounts: accounts.map((a) => ({
      ...a,
      risks: a.positions.filter((p) => risks[p.symbol]).map((p) => positionRisk(p, risks[p.symbol], a.collateral)),
    })),
  };
}
