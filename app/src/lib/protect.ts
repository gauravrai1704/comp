// One-click protection: build a Phoenix stop-loss for a position, have the user's wallet
// sign it, and send it. GapGuard never holds keys; the wallet shows the transaction first.
import { Buffer } from "buffer";
import { Connection, PublicKey, Transaction, TransactionInstruction, type Commitment } from "@solana/web3.js";
import { PHOENIX_API } from "./phoenix";
import type { Position } from "./wallet";
import { executionPrice, type InjectedWallet } from "./stops";

export * from "./stops";

export const SOLANA_RPC = "https://api.mainnet-beta.solana.com";

interface ApiInstruction {
  programId: string;
  keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: number[];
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
