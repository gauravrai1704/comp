import { Connection, VersionedTransaction } from "@solana/web3.js";
import { fetchTraderState, parseAccounts } from "../src/lib/wallet";
import { listMarkets, marketStats } from "../src/lib/phoenix";
import { buildStopLossTransaction, suggestedStop, SOLANA_RPC } from "../src/lib/protect";
const wallet = process.argv[2];
const ms = await listMarkets(); const dec = Object.fromEntries(ms.map((m) => [m.symbol, m.baseLotsDecimals]));
const st = await fetchTraderState(wallet);
const accts = parseAccounts(st, {}, (s, l) => Number(l) / 10 ** (dec[s] ?? 0));
const conn = new Connection(SOLANA_RPC, "confirmed");
const picks = [accts.find((a) => a.subaccount === 0)?.positions.find((p) => p.liqPrice), accts.find((a) => a.subaccount > 0 && a.positions.some((p) => p.liqPrice))?.positions[0]];
for (const p0 of picks) {
  if (!p0) continue;
  const mark = (await marketStats(p0.symbol)).mark_price; const p = { ...p0, mark };
  const trig = suggestedStop(p)!;
  const tx = await buildStopLossTransaction(conn, wallet, p, trig);
  const sim = await conn.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { sigVerify: false, replaceRecentBlockhash: true });
  console.log(p.symbol, p.side, "sub", p.subaccount, "mark", mark, "liq", p.liqPrice, "stop", trig.toPrecision(6), "->", JSON.stringify(sim.value.err));
  console.log("  " + (sim.value.logs ?? []).filter((l) => l.startsWith("Program log")).slice(-3).join("\n  "));
}
