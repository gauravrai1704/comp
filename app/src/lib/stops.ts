// Stop-loss math and wallet detection. Kept free of @solana/web3.js so the first page load
// stays small; the transaction code in protect.ts is loaded only when a user places a stop.
import type { Transaction } from "@solana/web3.js";
import type { Position } from "./wallet";

/**
 * Suggested stop: exit after using `fraction` of the room to liquidation, which leaves a
 * cushion for slippage between the trigger and the fill.
 */
export function suggestedStop(p: Position, fraction = 0.6): number | null {
  if (!p.liqPrice) return null;
  return p.mark + (p.liqPrice - p.mark) * fraction;
}

/** Limit price for the closing order: allow `slippage` past the trigger. */
export const executionPrice = (p: Position, trigger: number, slippage = 0.01) =>
  p.side === "long" ? trigger * (1 - slippage) : trigger * (1 + slippage);

/** Is the trigger between the current price and the liquidation price? */
export function validStop(p: Position, trigger: number): boolean {
  if (!(trigger > 0) || !p.liqPrice) return false;
  return p.side === "long" ? trigger < p.mark && trigger > p.liqPrice : trigger > p.mark && trigger < p.liqPrice;
}

// ---------------------------------------------------------------- Browser wallets

/** Minimal shape shared by Solflare and Phantom's injected providers. */
export interface InjectedWallet {
  name: string;
  connect(): Promise<unknown>;
  disconnect?(): Promise<void>;
  publicKey?: { toString(): string } | null;
  signAndSendTransaction?(tx: Transaction): Promise<{ signature: string } | string>;
  signTransaction?(tx: Transaction): Promise<Transaction>;
}

interface WalletWindow {
  solflare?: InjectedWallet & { isSolflare?: boolean };
  phantom?: { solana?: InjectedWallet & { isPhantom?: boolean } };
  solana?: InjectedWallet & { isPhantom?: boolean };
}

export function detectWallets(): InjectedWallet[] {
  const w = window as unknown as WalletWindow;
  const out: InjectedWallet[] = [];
  if (w.solflare?.isSolflare) out.push(Object.assign(w.solflare, { name: "Solflare" }));
  const phantom = w.phantom?.solana ?? (w.solana?.isPhantom ? w.solana : undefined);
  if (phantom) out.push(Object.assign(phantom, { name: "Phantom" }));
  return out;
}

export async function connectWallet(wallet: InjectedWallet): Promise<string> {
  const r = (await wallet.connect()) as { publicKey?: { toString(): string } } | undefined;
  const key = r?.publicKey ?? wallet.publicKey;
  if (!key) throw new Error(`${wallet.name} did not return an address`);
  return key.toString();
}

