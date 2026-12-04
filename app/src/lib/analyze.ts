// Combines live Phoenix data with the risk math into what the UI shows.
import { candles, listMarkets, marketCalendar, marketStats, maxLeverage, type MarketInfo, type MarketStats } from "./phoenix";
import { closedIntervals, currentOrNextClosed, type Calendar } from "./calendar";
import { reopenGaps, adverseGapFrequency, type Gap } from "./gaps";
import { closedPeriodBound, distanceToLiquidation, ewmaVol, hourlyVol, logReturns, riskLevel, simulatedTouchProbability, touchProbability, type RiskLevel } from "./risk";
import { estimateLiqPrice, fetchTraderState, parseAccounts, type Account, type Position } from "./wallet";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface MarketRisk {
  info: MarketInfo;
  stats: MarketStats;
  maxLev: number;
  volHourly: number; // sample stdev of hourly returns, last 14 days
  volNow: number; // RiskMetrics EWMA estimate of current hourly volatility
  returns: number[]; // hourly log returns, last 60 days (fuel for historical simulation)
  maxLevRisk: number; // P(liquidation within 24h) for a max-leverage long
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
 * (shared by the board and wallet reports so each market is fetched once).
 */
export const GAP_DAYS = 180;

export function marketRisk(info: MarketInfo, gapDays = GAP_DAYS, now = Date.now()): Promise<MarketRisk> {
  const key = `${info.symbol}:${gapDays}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const job = (async () => {
    const [stats, cal] = await Promise.all([
      marketStats(info.symbol),
      hasHours(info) ? marketCalendar(info.symbol) : Promise.resolve(null),
    ]);
    // Hourly bars: enough history for reopen gaps when the market has hours, else 60 days for simulation.
    const from = cal ? now - Math.max(gapDays, 60) * DAY : now - 60 * DAY;
    const bars = await candles(info.symbol, "1h", from, now);
    const recent = bars.filter((b) => b.time >= now - 14 * DAY);
    const returns = logReturns(bars.filter((b) => b.time >= now - 60 * DAY).map((b) => b.close));
    const mark = stats.mark_price;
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
    const volHourly = hourlyVol(recent.map((b) => b.close));
    const maxLevLiq = mark * (1 - 1 / maxLev); // a max-leverage long sits about 1/maxLev above liquidation
    return {
      info,
      stats,
      maxLev,
      volHourly,
      volNow: ewmaVol(returns).current,
      returns,
      maxLevRisk: p24(mark, maxLevLiq, returns, volHourly, 2000),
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
      return await marketRisk(m);
    } catch {
      return null; // one failing market shouldn't hide the rest
    } finally {
      onProgress?.(++done, ms.length);
    }
  });
  return rows.filter((r): r is MarketRisk => r !== null);
}

/**
 * P(price touches `liq` within 24h): filtered historical simulation when there is enough
 * history, otherwise the closed-form random-walk formula.
 */
export function p24(mark: number, liq: number, returns: number[], fallbackVol: number, paths = 4000): number {
  const sim = simulatedTouchProbability(mark, liq, returns, 24, paths);
  return Number.isFinite(sim) ? sim : touchProbability(mark, liq, fallbackVol, 24);
}

/** Chance a max-leverage long gets liquidated within 24h: a market-level risk score. */
export const maxLevP24 = (r: MarketRisk) => r.maxLevRisk;

export interface PositionRisk {
  position: Position;
  market: MarketRisk;
  distance: number | null; // fraction of price left before liquidation
  p24h: number; // probability of touching liquidation within 24h (historical simulation)
  p24hNormal: number; // same, under a plain normal random walk, for comparison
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
  const p24h = p.liqPrice ? p24(p.mark, p.liqPrice, m.returns, m.volHourly) : 0;
  const p24hNormal = p.liqPrice ? touchProbability(p.mark, p.liqPrice, m.volNow || m.volHourly, 24) : 0;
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
    for (let i = 0; i < 18; i++) {
      const f = (lo + hi) / 2;
      const q = (p.side === "long" ? 1 : -1) * p.size * f;
      const liq = estimateLiqPrice(collateral, q, p.mark, mmRate);
      const risk = liq ? p24(p.mark, liq, m.returns, m.volHourly, 1500) : 0;
      if (risk <= TARGET_P24) lo = f;
      else hi = f;
    }
    safeSizeFraction = lo;
  }
  const worst = Math.max(p24h, reopen && Number.isFinite(reopen.gapHitRate) ? reopen.gapHitRate : 0);
  return { position: p, market: m, distance, p24h, p24hNormal, level: riskLevel(worst), reopen, safeSizeFraction };
}

export interface WalletReport {
  wallet: string;
  accounts: (Account & { risks: PositionRisk[] })[];
}

export async function walletReport(wallet: string): Promise<WalletReport> {
  const [state, ms] = await Promise.all([fetchTraderState(wallet.trim()), markets()]);
  const bySymbol = Object.fromEntries(ms.map((m) => [m.symbol, m]));
  const symbols = [...new Set(state.snapshot.subaccounts.flatMap((s) => (s.positions ?? []).map((p) => p.symbol)))].filter((s) => bySymbol[s]);
  const risks = Object.fromEntries(await pool(symbols, 3, async (s) => [s, await marketRisk(bySymbol[s])] as const));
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
