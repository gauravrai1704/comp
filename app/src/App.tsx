import { useEffect, useMemo, useState } from "react";
import {
  allMarketRisks,
  maxLevP24,
  walletReport,
  TARGET_P24,
  type MarketRisk,
  type PositionRisk,
  type WalletReport,
} from "./lib/analyze";
import { riskLevel, type RiskLevel } from "./lib/risk";

const pct = (x: number, d = 1) => (Number.isFinite(x) ? (x * 100).toFixed(d) + "%" : "–");
const usd = (x: number) =>
  x >= 1000 ? "$" + x.toLocaleString(undefined, { maximumFractionDigits: 0 }) : "$" + x.toPrecision(5).replace(/\.?0+$/, "");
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
                <th title="Largest price jump at a reopen in the last 120 days">Worst reopen gap</th>
                <th>Session</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const p = maxLevP24(r);
                const chg = r.stats.prev_day_mark_price ? r.stats.mark_price / r.stats.prev_day_mark_price - 1 : NaN;
                return (
                  <tr key={r.info.symbol}>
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

function PositionCard({ r, now }: { r: PositionRisk; now: number }) {
  const p = r.position;
  const m = r.market;
  const worst = Math.max(r.p24h, r.reopen && Number.isFinite(r.reopen.gapHitRate) ? r.reopen.gapHitRate : 0);
  return (
    <div className="card">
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
          <span>Chance of liquidation in 24h: <b>{pct(r.p24h)}</b></span>
          <span>from {pct(m.volHourly, 2)}/h volatility</span>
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
              In the last year, <b>{pct(r.reopen.gapHitRate, 0)}</b> of {r.reopen.sampleSize} reopens moved against you by more than your room.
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
    </div>
  );
}

function Wallet() {
  const [input, setInput] = useState(() => new URLSearchParams(location.search).get("wallet") ?? "");
  const [report, setReport] = useState<WalletReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const now = useNow();

  const run = async (w = input) => {
    if (!w.trim()) return;
    setLoading(true);
    setErr(null);
    try {
      const r = await walletReport(w.trim());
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

  const risks = report?.accounts.flatMap((a) => a.risks) ?? [];
  risks.sort((a, b) => Math.max(b.p24h, b.reopen?.gapHitRate || 0) - Math.max(a.p24h, a.reopen?.gapHitRate || 0));
  const atRisk = risks.filter((r) => r.level === "danger" || r.level === "critical").length;
  const gapExposed = risks.filter((r) => r.reopen && (r.reopen.gapHitRate > 0 || r.reopen.canLiquidateWhileClosed)).length;

  return (
    <>
      <form
        className="search"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Paste a Solana wallet address with Phoenix positions" spellCheck={false} />
        <button disabled={loading}>{loading ? "Checking…" : "Check risk"}</button>
      </form>
      <div className="muted" style={{ fontSize: 13 }}>Read-only: GapGuard never asks you to connect or sign anything.</div>
      {err && <div className="err">{err}</div>}
      {report && (
        <>
          <div className="summary">
            <div className="stat"><div className="v">{usd(report.accounts.reduce((t, a) => t + a.collateral, 0))}</div><div className="k">collateral across {report.accounts.length} account(s)</div></div>
            <div className="stat"><div className="v">{risks.length}</div><div className="k">open positions</div></div>
            <div className="stat"><div className="v" style={{ color: atRisk ? "var(--critical)" : "var(--safe)" }}>{atRisk}</div><div className="k">in danger (≥20% chance in 24h)</div></div>
            <div className="stat"><div className="v" style={{ color: gapExposed ? "var(--danger)" : "var(--safe)" }}>{gapExposed}</div><div className="k">exposed to a reopen gap</div></div>
          </div>
          {risks.length === 0 ? (
            <div className="muted">No open positions on Phoenix for this wallet.</div>
          ) : (
            <div className="cards">{risks.map((r) => <PositionCard key={r.position.subaccount + r.position.symbol} r={r} now={now} />)}</div>
          )}
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- App

export default function App() {
  const [tab, setTab] = useState<"wallet" | "board">(() => (new URLSearchParams(location.search).get("wallet") ? "wallet" : "board"));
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
        </nav>
      </header>

      <section className="hero">
        <h2>See your liquidation coming, including the one that happens while the market is closed.</h2>
        <p>
          Phoenix lets you trade stocks, gold and oil 24/7. When the real market is closed, Phoenix caps price moves; when it reopens,
          the price can jump past your liquidation level all at once. GapGuard shows that risk for every position, from live Phoenix data.
        </p>
      </section>

      {tab === "board" ? <Board /> : <Wallet />}

      <footer>
        Data: Phoenix public API (live mainnet). Probabilities assume a random walk at the last two weeks' hourly volatility and ignore
        fees and funding; reopen-gap rates come from Phoenix hourly prices over the past year. Liquidation prices come from Phoenix's own
        margin engine where available, otherwise an estimate. Not financial advice.
      </footer>
    </div>
  );
}
