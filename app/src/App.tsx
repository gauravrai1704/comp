import { useEffect, useMemo, useState } from "react";
import {
  allMarketRisks,
  maxLevP24,
  p24,
  walletReport,
  TARGET_P24,
  type MarketRisk,
  type PositionRisk,
  type WalletReport,
} from "./lib/analyze";
import {
  connectWallet,
  detectWallets,
  executionPrice,
  suggestedStop,
  validStop,
  type InjectedWallet,
} from "./lib/stops";
import type { Position } from "./lib/wallet";
import { Fragment } from "react";
import { GapChart } from "./GapChart";
import { Backtest } from "./Backtest";

/** A real, active Phoenix trader (many small positions across stocks, commodities and crypto). */
const EXAMPLE_WALLET = "BJsbrDPdpxvzP35TYJ7gmrcumqxVSqwDeEb4Gg3aV4Ax";

// web3.js is ~400 kB; load it only when someone actually places a stop.
let protectMod: Promise<typeof import("./lib/protect")> | null = null;
const loadProtect = () => (protectMod ??= import("./lib/protect"));
let connection: import("@solana/web3.js").Connection | null = null;
const rpc = async () => {
  const m = await loadProtect();
  const { Connection } = await import("@solana/web3.js");
  return (connection ??= new Connection(m.SOLANA_RPC, "confirmed"));
};

/** Would a sudden move of `shock` (e.g. -0.08) push this position through its liquidation price? */
export const liquidatedBy = (p: Position, shock: number) =>
  p.liqPrice !== null && (p.side === "long" ? p.mark * (1 + shock) <= p.liqPrice : p.mark * (1 + shock) >= p.liqPrice);

interface Connected {
  wallet: InjectedWallet;
  address: string;
}
import { riskLevel, type RiskLevel } from "./lib/risk";

const pct = (x: number, d = 1) => (Number.isFinite(x) ? (x * 100).toFixed(d) + "%" : "–");
const usd = (x: number) =>
  "$" + x.toLocaleString("en-US", { minimumFractionDigits: x >= 1000 ? 0 : 2, maximumFractionDigits: x >= 1000 ? 0 : x >= 1 ? 2 : 4 });
const price = (x: number | null) => (x === null ? "none" : x >= 100 ? x.toFixed(2) : x.toPrecision(5));

function countdown(to: number | null, now: number) {
  if (to === null) return "–";
  const ms = Math.max(0, to - now);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${m}m`;
}

const LEVEL_TEXT: Record<RiskLevel, string> = { safe: "Safe", watch: "Watch", danger: "Danger", critical: "Critical" };
const LEVEL_COLOR: Record<RiskLevel, string> = {
  safe: "var(--safe)",
  watch: "var(--watch)",
  danger: "var(--danger)",
  critical: "var(--critical)",
};

function useNow(ms = 30_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function SessionPill({ r, now }: { r: MarketRisk; now: number }) {
  if (!r.calendar) return <span className="pill always">24/7</span>;
  return r.closedNow ? (
    <span className="pill closed">Closed · reopens in {countdown(r.nextChange, now)}</span>
  ) : (
    <span className="pill open">Open · closes in {countdown(r.nextChange, now)}</span>
  );
}

// ---------------------------------------------------------------- Market board

type ClassFilter = "all" | "crypto" | "equities" | "commodities";

function Board() {
  const [rows, setRows] = useState<MarketRisk[] | null>(null);
  const [progress, setProgress] = useState<[number, number]>([0, 0]);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<ClassFilter>("all");
  const [open, setOpen] = useState<string | null>(null);
  const now = useNow();

  useEffect(() => {
    allMarketRisks((d, t) => setProgress([d, t]))
      .then(setRows)
      .catch((e) => setErr(String(e)));
  }, []);

  const shown = useMemo(
    () =>
      (rows ?? [])
        .filter((r) => filter === "all" || r.info.metadata.assetClass === filter)
        .sort((a, b) => maxLevP24(b) - maxLevP24(a)),
    [rows, filter],
  );

  const closedCount = (rows ?? []).filter((r) => r.closedNow).length;
  const calendarCount = (rows ?? []).filter((r) => r.calendar).length;

  return (
    <>
      <div className="summary">
        <div className="stat"><div className="v">{rows?.length ?? "…"}</div><div className="k">active Phoenix markets</div></div>
        <div className="stat"><div className="v">{rows ? calendarCount : "…"}</div><div className="k">follow real-world market hours</div></div>
        <div className="stat"><div className="v">{rows ? closedCount : "…"}</div><div className="k">closed right now (capped prices)</div></div>
      </div>
      <div className="muted" style={{ fontSize: 13, marginBottom: 8 }}>Click a stock or commodity row to see every reopen jump against its cap.</div>
      <div className="filters">
        {(["all", "crypto", "equities", "commodities"] as ClassFilter[]).map((f) => (
          <button key={f} className={"chip" + (filter === f ? " on" : "")} onClick={() => setFilter(f)}>
            {f === "all" ? "All" : f[0].toUpperCase() + f.slice(1)}
          </button>
        ))}
      </div>
      {!rows && !err && <div className="progress">Loading live data from Phoenix… {progress[0]}/{progress[1] || "?"} markets</div>}
      {err && <div className="err">{err}</div>}
      {rows && (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Market</th>
                <th>Mark</th>
                <th>24h</th>
                <th>Hourly vol</th>
                <th>Max lev</th>
                <th title="Chance a max-leverage position is liquidated within 24h">P(liq 24h) @ max lev</th>
                <th title="While the real market is closed, Phoenix caps moves at 1/max leverage">Closed cap</th>
                <th title="Largest price jump at a reopen in the last 6 months">Worst reopen gap</th>
                <th>Session</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const p = maxLevP24(r);
                const chg = r.stats.prev_day_mark_price ? r.stats.mark_price / r.stats.prev_day_mark_price - 1 : NaN;
                return (
                  <Fragment key={r.info.symbol}>
                  <tr className={r.calendar ? "clickable" : ""} onClick={() => r.calendar && setOpen(open === r.info.symbol ? null : r.info.symbol)}>
                    <td>
                      <span className="sym">{r.info.symbol}</span> <span className="cls">{r.info.metadata.assetClass ?? "fx"}</span>
                    </td>
                    <td className="num">{price(r.stats.mark_price)}</td>
                    <td className="num" style={{ color: chg >= 0 ? "var(--safe)" : "var(--critical)" }}>{pct(chg, 2)}</td>
                    <td className="num">{pct(r.volHourly, 2)}</td>
                    <td className="num">{r.maxLev}x</td>
                    <td><span className={"pill " + riskLevel(p)}>{pct(p)}</span></td>
                    <td className="num">{r.calendar ? "±" + pct(r.closedBound) : "–"}</td>
                    <td className="num" style={{ color: r.worstGap > r.closedBound ? "var(--critical)" : undefined }}>
                      {r.calendar && r.gaps.length ? pct(r.worstGap, 2) : "–"}
                    </td>
                    <td><SessionPill r={r} now={now} /></td>
                  </tr>
                  {open === r.info.symbol && (
                    <tr className="detail">
                      <td colSpan={9}><GapChart gaps={r.gaps} cap={r.closedBound} symbol={r.info.symbol} /></td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Wallet report

function ProtectPanel({ r, owner, connected }: { r: PositionRisk; owner: string; connected: Connected | null }) {
  const p = r.position;
  const m = r.market;
  const suggested = suggestedStop(p);
  const [trigger, setTrigger] = useState(suggested ? Number(suggested.toPrecision(6)) : 0);
  const [status, setStatus] = useState<{ kind: "idle" | "busy" | "done" | "error"; text?: string; sig?: string }>({ kind: "idle" });
  if (!suggested || !p.liqPrice) return null;
  const ok = validStop(p, trigger);
  const stopChance = ok ? p24(p.mark, trigger, m.returns, m.volHourly, 2000) : NaN;
  const isOwner = connected?.address === owner;

  const place = async () => {
    if (!connected) return;
    setStatus({ kind: "busy", text: "Building the transaction with Phoenix…" });
    try {
      const { buildStopLossTransaction, signAndSend } = await loadProtect();
      const conn = await rpc();
      const tx = await buildStopLossTransaction(conn, connected.address, p, trigger);
      setStatus({ kind: "busy", text: `Approve it in ${connected.wallet.name}…` });
      const sig = await signAndSend(connected.wallet, conn, tx);
      setStatus({ kind: "done", sig, text: "Stop-loss placed." });
    } catch (e) {
      setStatus({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div className="protect">
      <div className="protect-row">
        <label>
          Stop price
          <input type="number" step="any" value={trigger} onChange={(e) => setTrigger(Number(e.target.value))} />
        </label>
        <button className="btn ghost small" onClick={() => setTrigger(Number(suggested.toPrecision(6)))}>Suggested</button>
      </div>
      {ok ? (
        <div className="muted small-text">
          Closes the whole position if the price {p.side === "long" ? "falls to" : "rises to"} {price(trigger)} (fills no worse than {price(executionPrice(p, trigger))}),
          before liquidation at {price(p.liqPrice)}. Chance it triggers in the next 24h: <b>{pct(stopChance)}</b>.
        </div>
      ) : (
        <div className="err small-text">Pick a price between the current price ({price(p.mark)}) and liquidation ({price(p.liqPrice)}).</div>
      )}
      {r.reopen && <div className="muted small-text">A stop can't help if the price jumps past it at a market reopen. To cover that, reduce size before the close.</div>}
      {!connected ? (
        <div className="muted small-text">Connect the wallet that owns this position to place it.</div>
      ) : !isOwner ? (
        <div className="muted small-text">Connected wallet doesn't own this position.</div>
      ) : (
        <button className="btn" disabled={!ok || status.kind === "busy"} onClick={() => void place()}>
          {status.kind === "busy" ? "Working…" : `Place stop-loss with ${connected.wallet.name}`}
        </button>
      )}
      {status.text && (
        <div className={status.kind === "error" ? "err small-text" : "muted small-text"}>
          {status.text}{" "}
          {status.sig && <a href={`https://solscan.io/tx/${status.sig}`} target="_blank" rel="noreferrer">View transaction</a>}
        </div>
      )}
    </div>
  );
}

function PositionCard({ r, now, owner, connected, shock }: { r: PositionRisk; now: number; owner: string; connected: Connected | null; shock: number }) {
  const p = r.position;
  const m = r.market;
  const worst = Math.max(r.p24h, r.reopen && Number.isFinite(r.reopen.gapHitRate) ? r.reopen.gapHitRate : 0);
  const [protecting, setProtecting] = useState(false);
  const hitByShock = r.reopen !== undefined && shock !== 0 && liquidatedBy(p, shock);
  return (
    <div className={"card" + (hitByShock ? " hit" : "")}>
      {hitByShock && <div className="hit-tag">Liquidated if the market reopens {shock > 0 ? "+" : ""}{pct(shock, 0)}</div>}
      <h3>
        <span>
          {p.symbol} <span className={"side " + p.side}>{p.side.toUpperCase()}</span>
        </span>
        <span className={"pill " + r.level}>{LEVEL_TEXT[r.level]}</span>
      </h3>
      <div className="kv">
        <span>Size</span><span>{p.size} ({usd(p.value)})</span>
        <span>Entry → mark</span><span>{price(p.entry)} → {price(p.mark)}</span>
        <span>Liquidation price</span>
        <span>{price(p.liqPrice)}{p.liqSource === "estimate" && p.liqPrice ? " (est.)" : ""}</span>
        <span>Room before liquidation</span><span>{r.distance === null ? "no liquidation price" : pct(r.distance, 2)}</span>
        <span>Session</span><span><SessionPill r={m} now={now} /></span>
      </div>

      <div className="gauge">
        <div className="bar">
          <div className="fill" style={{ width: Math.max(2, Math.min(100, worst * 100)) + "%", background: LEVEL_COLOR[r.level] }} />
        </div>
        <div className="label">
          <span>24h liquidation chance: <b>{pct(r.p24h)}</b></span>
          <span title="Normal-distribution model, for comparison. GapGuard uses historical simulation, which keeps fat tails and jumps.">
            bell curve: {pct(r.p24hNormal)}
          </span>
        </div>
      </div>

      {r.reopen && r.distance !== null && (
        <div className={"callout " + (r.reopen.gapHitRate > 0 || r.reopen.canLiquidateWhileClosed ? "warn" : "info")}>
          {r.reopen.closedNow ? (
            <>The real {m.info.metadata.assetClass === "equities" ? "stock" : ""} market is <b>closed</b>. Phoenix caps moves at ±{pct(m.closedBound)} until it reopens in <b>{countdown(r.reopen.nextChange, now)}</b>, then the price can jump at once. </>
          ) : (
            <>The real market closes in <b>{countdown(r.reopen.nextChange, now)}</b>. While closed, moves are capped at ±{pct(m.closedBound)}; at reopen the price can jump at once. </>
          )}
          {r.reopen.canLiquidateWhileClosed && <>Your room ({pct(r.distance, 2)}) is inside the cap, so you can be liquidated even while it's closed. </>}
          {r.reopen.sampleSize > 0 && (
            <>
              In the last 6 months, <b>{pct(r.reopen.gapHitRate, 0)}</b> of {r.reopen.sampleSize} reopens moved against you by more than your room.
            </>
          )}
        </div>
      )}

      {r.safeSizeFraction !== null && (
        <div className="callout warn">
          To bring 24h liquidation risk under {pct(TARGET_P24, 0)}, cut this position to about <b>{pct(r.safeSizeFraction, 0)}</b> of its size
          (≈ {(p.size * r.safeSizeFraction).toPrecision(4)}), or add collateral.
        </div>
      )}
      {r.safeSizeFraction === null && r.level === "safe" && (
        <div className="callout ok">Comfortable: less than {pct(TARGET_P24, 0)} chance of liquidation in the next 24h at today's volatility.</div>
      )}
      {p.liqPrice !== null && (
        <>
          <button className="btn ghost full" onClick={() => setProtecting((v) => !v)}>{protecting ? "Hide" : "🛡 Protect with a stop-loss"}</button>
          {protecting && <ProtectPanel r={r} owner={owner} connected={connected} />}
        </>
      )}
    </div>
  );
}

const alerted = new Set<string>();
function notify(title: string, body: string) {
  try {
    new Notification(title, { body, icon: "./favicon.svg" });
  } catch {
    /* notifications unavailable */
  }
}

/** Notify when a position's risk level rises between two checks. */
function notifyChanges(prev: WalletReport | null, next: WalletReport) {
  if (!prev) return;
  const order: RiskLevel[] = ["safe", "watch", "danger", "critical"];
  const before = new Map(prev.accounts.flatMap((a) => a.risks).map((r) => [r.position.subaccount + r.position.symbol, r.level]));
  for (const r of next.accounts.flatMap((a) => a.risks)) {
    const was = before.get(r.position.subaccount + r.position.symbol);
    if (was && order.indexOf(r.level) > order.indexOf(was) && order.indexOf(r.level) >= 2) {
      notify(`${r.position.symbol} ${r.position.side} is now ${r.level}`, `${pct(r.p24h, 0)} chance of liquidation in the next 24h.`);
    }
  }
}

/** One sentence that tells a non-expert what matters most right now. */
function Verdict({ r, total, now }: { r: PositionRisk; total: number; now: number }) {
  const p = r.position;
  const bad = r.level === "danger" || r.level === "critical";
  const gap = r.reopen && (r.reopen.gapHitRate > 0 || r.reopen.canLiquidateWhileClosed);
  return (
    <div className={`callout ${bad ? "warn" : gap ? "info" : "ok"}`} style={{ fontSize: 15 }}>
      {bad || gap ? (
        <>
          <b>Biggest risk: {p.symbol} {p.side}.</b> {pct(r.p24h, 0)} chance it's liquidated in the next 24h
          {gap && r.reopen ? <>, and {r.reopen.closedNow ? "its market reopens" : "its market closes"} in {countdown(r.reopen.nextChange, now)}</> : null}.{" "}
          {r.safeSizeFraction !== null && r.safeSizeFraction < 1 ? <>Cutting it to about {pct(r.safeSizeFraction, 0)} of its size brings that under 5%.</> : <>Consider a stop-loss below.</>}
        </>
      ) : (
        <><b>All {total} position(s) look safe for the next 24h.</b> None has more than a 5% chance of liquidation, and none is exposed to a reopen jump.</>
      )}
    </div>
  );
}

function Wallet() {
  const [input, setInput] = useState(() => new URLSearchParams(location.search).get("wallet") ?? "");
  const [report, setReport] = useState<WalletReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [connected, setConnected] = useState<Connected | null>(null);
  const [shock, setShock] = useState(0);
  const [alerts, setAlerts] = useState(false);
  const [copied, setCopied] = useState(false);
  const now = useNow();
  const [wallets, setWallets] = useState<InjectedWallet[]>([]);
  useEffect(() => {
    // Wallet extensions inject themselves shortly after page load.
    const t = setTimeout(() => setWallets(detectWallets()), 400);
    return () => clearTimeout(t);
  }, []);

  const connect = async (w: InjectedWallet) => {
    setErr(null);
    try {
      const address = await connectWallet(w);
      setConnected({ wallet: w, address });
      setInput(address);
      void run(address);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const run = async (w = input, quiet = false) => {
    if (!w.trim()) return;
    if (!quiet) setLoading(true);
    setErr(null);
    try {
      const r = await walletReport(w.trim());
      if (quiet) notifyChanges(report, r);
      setReport(r);
      const u = new URL(location.href);
      u.searchParams.set("wallet", w.trim());
      history.replaceState(null, "", u);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setReport(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (input) void run(input);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // While alerts are on, re-check every 5 minutes and warn about closes within the hour.
  useEffect(() => {
    if (!alerts || !report) return;
    const t = setInterval(() => void run(report.wallet, true), 5 * 60_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alerts, report]);
  useEffect(() => {
    if (!alerts || !report) return;
    for (const r of report.accounts.flatMap((a) => a.risks)) {
      const re = r.reopen;
      if (!re || re.closedNow || !re.nextChange || !(re.gapHitRate > 0 || re.canLiquidateWhileClosed)) continue;
      const mins = (re.nextChange - now) / 60_000;
      const key = `${r.position.symbol}:${re.nextChange}`;
      if (mins > 0 && mins <= 60 && !alerted.has(key)) {
        alerted.add(key);
        notify(`${r.position.symbol} market closes in ${Math.round(mins)} min`, `Your ${r.position.side} could be hit by the reopen jump. Reduce it or add margin before the close.`);
      }
    }
  }, [alerts, report, now]);

  const toggleAlerts = async () => {
    if (alerts) return setAlerts(false);
    if (!("Notification" in window)) return setErr("This browser doesn't support notifications.");
    const perm = await Notification.requestPermission();
    if (perm !== "granted") return setErr("Notifications are blocked for this site. Allow them in your browser settings to get alerts.");
    setAlerts(true);
    notify("GapGuard alerts are on", "We'll warn you while this tab is open: when a position turns dangerous, and an hour before a risky market closes.");
  };

  const share = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setErr("Couldn't copy. Copy the address bar instead.");
    }
  };

  const risks = report?.accounts.flatMap((a) => a.risks) ?? [];
  risks.sort((a, b) => Math.max(b.p24h, b.reopen?.gapHitRate || 0) - Math.max(a.p24h, a.reopen?.gapHitRate || 0));
  const atRisk = risks.filter((r) => r.level === "danger" || r.level === "critical").length;
  const gapExposed = risks.filter((r) => r.reopen && (r.reopen.gapHitRate > 0 || r.reopen.canLiquidateWhileClosed)).length;
  const gapPositions = risks.filter((r) => r.reopen);
  const shockHits = shock === 0 ? [] : gapPositions.filter((r) => liquidatedBy(r.position, shock));
  const worstSeen = gapPositions.reduce((mx, r) => Math.max(mx, r.market.worstGap), 0);

  return (
    <>
      <form
        className="search"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Paste any Solana wallet address" spellCheck={false} />
        <button disabled={loading}>{loading ? "Checking…" : "Check risk"}</button>
      </form>
      <div className="actions">
        {connected ? (
          <span className="muted">Connected: {connected.wallet.name} {connected.address.slice(0, 4)}…{connected.address.slice(-4)}</span>
        ) : wallets.length ? (
          wallets.map((w) => (
            <button key={w.name} className="btn ghost" onClick={() => void connect(w)}>Connect {w.name}</button>
          ))
        ) : (
          <span className="muted">No wallet extension found. Install <a href="https://solflare.com" target="_blank" rel="noreferrer">Solflare</a> to connect, or paste an address.</span>
        )}
        <button className="btn ghost" onClick={() => { setInput(EXAMPLE_WALLET); void run(EXAMPLE_WALLET); }}>Try an example wallet</button>
      </div>
      <div className="muted" style={{ fontSize: 13 }}>Checking is read-only. You only sign something if you choose to place a stop-loss, and your wallet shows it to you first.</div>
      {err && <div className="err">{err}</div>}
      {report && (
        <>
          {risks.length > 0 && <Verdict r={risks[0]} total={risks.length} now={now} />}
          <div className="actions">
            <button className="btn ghost small" onClick={() => void toggleAlerts()}>{alerts ? "🔔 Alerts on (tap to stop)" : "🔔 Alert me"}</button>
            <button className="btn ghost small" onClick={() => void share()}>{copied ? "Link copied" : "Copy share link"}</button>
          </div>
          <div className="summary">
            <div className="stat"><div className="v">{usd(report.accounts.reduce((t, a) => t + a.collateral, 0))}</div><div className="k">collateral across {report.accounts.length} account(s)</div></div>
            <div className="stat"><div className="v">{risks.length}</div><div className="k">open positions</div></div>
            <div className="stat"><div className="v" style={{ color: atRisk ? "var(--critical)" : "var(--safe)" }}>{atRisk}</div><div className="k">in danger (≥20% chance in 24h)</div></div>
            <div className="stat"><div className="v" style={{ color: gapExposed ? "var(--danger)" : "var(--safe)" }}>{gapExposed}</div><div className="k">exposed to a reopen gap</div></div>
          </div>
          {gapPositions.length > 0 && (
            <div className="scenario">
              <div className="scenario-head">
                <b>What if the market reopens with a jump?</b>
                <span className="muted">Stock and commodity positions only ({gapPositions.length})</span>
              </div>
              <input type="range" min={-20} max={20} step={1} value={shock * 100} onChange={(e) => setShock(Number(e.target.value) / 100)} />
              <div className="scenario-scale"><span>−20%</span><span>no change</span><span>+20%</span></div>
              <div className={shockHits.length ? "err" : "muted"}>
                {shock === 0
                  ? "Drag to test a reopen gap."
                  : shockHits.length
                    ? `A ${shock > 0 ? "+" : ""}${pct(shock, 0)} reopen would liquidate ${shockHits.length} position(s) worth ${usd(shockHits.reduce((t, r) => t + r.position.value, 0))}. Largest jump seen in their markets in 6 months: ${pct(worstSeen, 1)}.`
                    : `A ${shock > 0 ? "+" : ""}${pct(shock, 0)} reopen would liquidate none of them.`}
              </div>
            </div>
          )}
          {risks.length === 0 ? (
            <div className="muted">No open positions on Phoenix for this wallet.</div>
          ) : (
            <div className="cards">
              {risks.map((r) => (
                <PositionCard key={r.position.subaccount + r.position.symbol} r={r} now={now} owner={report.wallet} connected={connected} shock={shock} />
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- App

export default function App() {
  const [tab, setTab] = useState<"wallet" | "board" | "proof">(() => {
    const q = new URLSearchParams(location.search);
    return q.get("tab") === "proof" ? "proof" : q.get("wallet") ? "wallet" : "board";
  });
  return (
    <div className="wrap">
      <header className="top">
        <div className="brand">
          <img src={import.meta.env.BASE_URL + "favicon.svg"} width={34} height={34} alt="" />
          <div>
            <h1>GapGuard</h1>
            <small>Liquidation risk for Phoenix perps on Solana</small>
          </div>
        </div>
        <nav className="tabs">
          <button className={tab === "board" ? "on" : ""} onClick={() => setTab("board")}>Market board</button>
          <button className={tab === "wallet" ? "on" : ""} onClick={() => setTab("wallet")}>My positions</button>
          <button className={tab === "proof" ? "on" : ""} onClick={() => setTab("proof")}>Does it work?</button>
        </nav>
      </header>

      <section className="hero">
        <h2>See your liquidation coming, including the one that happens while the market is closed.</h2>
        <p>
          Phoenix lets you trade stocks, gold and oil 24/7. When the real market is closed, Phoenix caps price moves; when it reopens,
          the price can jump past your liquidation level all at once. GapGuard shows that risk for every position, from live Phoenix data.
        </p>
      </section>

      {tab === "board" ? <Board /> : tab === "wallet" ? <Wallet /> : <Backtest />}

      <footer>
        Data: Phoenix public API (live mainnet). 24h probabilities come from 1,000s of simulated price paths that replay
        each market's own last 60 days of hourly moves, scaled to today's volatility (backtested on ~200,000 positions, see "Does it work?"). They ignore
        fees and funding; reopen-gap rates come from Phoenix hourly prices over the past 6 months. Liquidation prices come from Phoenix's own
        margin engine where available, otherwise an estimate. Not financial advice.
      </footer>
    </div>
  );
}
