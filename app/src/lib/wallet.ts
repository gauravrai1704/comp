// Turn a Phoenix trader-state snapshot into positions with liquidation prices.
import { PHOENIX_API } from "./phoenix";

interface UiNum {
  ui: string;
}

interface RawPosition {
  symbol: string;
  basePositionLots: string;
  entryPriceUsd: string;
}

interface RawSubaccount {
  subaccountIndex: number;
  positions?: RawPosition[];
  margin: {
    effectiveCollateral: UiNum;
    maintenanceMargin: UiNum;
    unrealizedPnl: UiNum;
    riskTier: string;
    positions?: Record<string, { positionValue: UiNum; maintenanceMargin: UiNum; liquidationPrice: UiNum }>;
  };
}

export interface TraderState {
  authority: string;
  snapshot: { subaccounts: RawSubaccount[] };
}

export interface Position {
  subaccount: number;
  symbol: string;
  side: "long" | "short";
  size: number; // base units, positive
  entry: number;
  mark: number;
  value: number; // USD notional at mark
  liqPrice: number | null; // null = no liquidation price (overcollateralized)
  liqSource: "phoenix" | "estimate";
}

export interface Account {
  subaccount: number;
  collateral: number; // effective collateral, USD
  maintenance: number;
  riskTier: string;
  positions: Position[];
}

export async function fetchTraderState(wallet: string): Promise<TraderState> {
  const res = await fetch(`${PHOENIX_API}/v1/trader/state/${encodeURIComponent(wallet)}`);
  if (!res.ok) throw new Error(res.status === 404 ? "No Phoenix account for this wallet" : `Phoenix HTTP ${res.status}`);
  return (await res.json()) as TraderState;
}

/**
 * Liquidation price for one position, holding the rest of the account fixed:
 * solve  C + q (p - m) = |q| p r  for p, where C is effective collateral now,
 * q the signed size, m the mark and r = maintenance margin / position value.
 */
export function estimateLiqPrice(collateral: number, q: number, mark: number, mmRate: number): number | null {
  const denom = q - Math.abs(q) * mmRate;
  if (denom === 0) return null;
  const p = (q * mark - collateral) / denom;
  return p > 0 && Number.isFinite(p) ? p : null;
}

export function parseAccounts(state: TraderState, marks: Record<string, number>, sizeOf: (symbol: string, lots: bigint) => number): Account[] {
  return state.snapshot.subaccounts.map((s) => {
    const collateral = Number(s.margin.effectiveCollateral.ui);
    const positions: Position[] = (s.positions ?? [])
      .filter((p) => BigInt(p.basePositionLots) !== 0n)
      .map((p) => {
        const lots = BigInt(p.basePositionLots);
        const size = sizeOf(p.symbol, lots < 0n ? -lots : lots);
        const side = lots > 0n ? "long" : "short";
        const mark = marks[p.symbol] ?? Number(p.entryPriceUsd);
        const pm = s.margin.positions?.[p.symbol];
        const value = Math.abs(pm ? Number(pm.positionValue.ui) : size * mark);
        const phoenixLiq = pm ? Number(pm.liquidationPrice.ui) : -1;
        let liqPrice: number | null = phoenixLiq > 0 ? phoenixLiq : null;
        let liqSource: Position["liqSource"] = "phoenix";
        if (liqPrice === null && pm && value > 0) {
          const mmRate = Number(pm.maintenanceMargin.ui) / value;
          liqPrice = estimateLiqPrice(collateral, side === "long" ? size : -size, mark, mmRate);
          liqSource = "estimate";
        }
        return { subaccount: s.subaccountIndex, symbol: p.symbol, side, size, entry: Number(p.entryPriceUsd), mark, value, liqPrice, liqSource };
      });
    return {
      subaccount: s.subaccountIndex,
      collateral,
      maintenance: Number(s.margin.maintenanceMargin.ui),
      riskTier: s.margin.riskTier,
      positions,
    };
  });
}
