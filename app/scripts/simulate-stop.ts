// Check a stop-loss transaction against mainnet without signing or sending it.
// npx tsx scripts/simulate-stop.ts <wallet>
import { Connection, VersionedTransaction } from "@solana/web3.js";
import { walletReport } from "../src/lib/analyze";
import { buildStopLossTransaction, suggestedStop, SOLANA_RPC } from "../src/lib/protect";

const wallet = process.argv[2];
const report = await walletReport(wallet);
const target = report.accounts.flatMap((a) => a.risks).filter((r) => r.position.liqPrice).sort((a, b) => b.p24h - a.p24h)[0];
if (!target) throw new Error("no position with a liquidation price");
const p = target.position;
const trigger = suggestedStop(p)!;
console.log(`${p.symbol} ${p.side} sub#${p.subaccount} mark ${p.mark} liq ${p.liqPrice} -> stop ${trigger.toFixed(4)}`);

const conn = new Connection(SOLANA_RPC, "confirmed");
const tx = await buildStopLossTransaction(conn, wallet, p, trigger);
const sim = await conn.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { sigVerify: false, replaceRecentBlockhash: true });
console.log("err:", JSON.stringify(sim.value.err));
console.log((sim.value.logs ?? []).slice(-12).join("\n"));
