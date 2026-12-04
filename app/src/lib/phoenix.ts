import type { Calendar } from "./calendar";

// Thin client for Phoenix's public REST API (CORS is open, so this runs in the browser too).

export const PHOENIX_API = "https://perp-api.phoenix.trade";

async function get<T>(path: string): Promise<T> {
  const res = await fetch(PHOENIX_API + path);
  if (!res.ok) throw new Error(`Phoenix ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export interface LeverageTier {
  maxLeverage: number;
  maxSizeBaseLots: number;
}

export interface MarketInfo {
  symbol: string;
  marketStatus: string;
  metadata: { name: string; assetClass: string | null };
  leverageTiers: LeverageTier[];
  takerFee: number;
  fundingIntervalSeconds: number;
  baseLotsDecimals: number;
}

export interface MarketStats {
  symbol: string;
  mark_price: number;
  oracle_price: number;
  prev_day_mark_price: number;
  open_interest: number;
  day_volume_usd: number;
  current_funding_rate: number;
  annualized_funding_rate: number;
}

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  markClose: number;
}

export interface CalendarTransition {
  market: string;
  utcNextTransition: string;
  nextMarketState: string;
  currentState: string;
}

export const listMarkets = () => get<MarketInfo[]>("/v1/view/exchange/markets");

export const marketStats = (symbol: string) =>
  get<MarketStats>(`/v1/market/${encodeURIComponent(symbol)}/stats/latest`);

export async function candles(symbol: string, timeframe: string, fromMs: number, toMs: number): Promise<Candle[]> {
  const q = new URLSearchParams({ timeframe, from: String(fromMs), to: String(toMs), limit: "10000" });
  const r = await get<{ bars: Candle[] }>(`/v1/candles_v2/${encodeURIComponent(symbol)}?${q}`);
  return r.bars ?? [];
}

/** Next session change for markets with trading hours (equities, commodities, FX). */
export async function nextTransition(symbol: string): Promise<CalendarTransition | null> {
  try {
    return await get<CalendarTransition>(`/v1/market/${encodeURIComponent(symbol)}/next-market-calendar-transition`);
  } catch {
    return null; // 24/7 crypto markets have no calendar
  }
}

/** Trading-hours calendar, or null for 24/7 markets. */
export async function marketCalendar(symbol: string): Promise<Calendar | null> {
  try {
    const r = await get<{ calendar?: Calendar }>(`/v1/market/${encodeURIComponent(symbol)}/market-calendar`);
    return r.calendar ?? null;
  } catch {
    return null;
  }
}

/** Highest leverage a market allows (first tier). */
export const maxLeverage = (m: MarketInfo) => Math.max(...m.leverageTiers.map((t) => t.maxLeverage), 0);
