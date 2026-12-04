// One-click protection: build a Phoenix stop-loss for a position, have the user's wallet
// sign it, and send it. GapGuard never holds keys; the wallet shows the transaction first.
import { Buffer } from "buffer";
import { Connection, PublicKey, Transaction, TransactionInstruction, type Commitment } from "@solana/web3.js";
import { PHOENIX_API } from "./phoenix";
import type { Position } from "./wallet";

export const SOLANA_RPC = "https://api.mainnet-beta.solana.com";

interface ApiInstruction {
  programId: string;
  keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: number[];
}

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

/** Ask Phoenix to build the stop-loss instructions (no auth needed, nothing is sent). */
export async function buildStopLossInstructions(wallet: string, p: Position, trigger: number): Promise<TransactionInstruction[]> {
  const body = {
    authority: wallet,
    traderPdaIndex: 0,
    traderSubaccountIndex: p.subaccount,
    isIsolated: p.subaccount !== 0,
    symbol: p.symbol,
    // Phoenix expects the position's side: "bid" = long (closes by selling when price falls).
    side: p.side === "long" ? "bid" : "ask",
    stopLossTriggerPrice: Number(trigger.toPrecision(8)),
    stopLossExecutionPrice: Number(executionPrice(p, trigger).toPrecision(8)),
  };
  let res: Response;
  let json: unknown;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(`${PHOENIX_API}/v1/ix/place-stop-loss-order`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    json = await res.json().catch(() => null);
    if (res.status !== 429 || attempt >= 6) break;
    await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
  }
  if (!res.ok || !Array.isArray(json)) throw new Error((json as { error?: string } | null)?.error ?? `Phoenix HTTP ${res.status}`);
  return (json as ApiInstruction[]).map(
    (ix) =>
      new TransactionInstruction({
        programId: new PublicKey(ix.programId),
        keys: ix.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })),
        data: Buffer.from(ix.data),
      }),
  );
}

export async function buildStopLossTransaction(
  connection: Connection,
  wallet: string,
  p: Position,
  trigger: number,
  commitment: Commitment = "confirmed",
): Promise<Transaction> {
  const ixs = await buildStopLossInstructions(wallet, p, trigger);
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash(commitment);
  const tx = new Transaction({ feePayer: new PublicKey(wallet), blockhash, lastValidBlockHeight });
  tx.add(...ixs);
  return tx;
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

/** Have the wallet sign and send; falls back to sign-then-send for wallets without signAndSend. */
export async function signAndSend(wallet: InjectedWallet, connection: Connection, tx: Transaction): Promise<string> {
  if (wallet.signAndSendTransaction) {
    const r = await wallet.signAndSendTransaction(tx);
    return typeof r === "string" ? r : r.signature;
  }
  if (!wallet.signTransaction) throw new Error(`${wallet.name} can't sign transactions`);
  const signed = await wallet.signTransaction(tx);
  return connection.sendRawTransaction(signed.serialize());
}
