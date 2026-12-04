import { useEffect, useState } from "react";

interface Bucket { lo: number; hi: number; n: number; predicted: number; realized: number }
interface Cal { n: number; liquidated: number; brier: number; skill: number; buckets: Bucket[] }
interface GapRow { symbol: string; assetClass: string; reopenedAt: number; hoursClosed: number; move: number; cap: number; maxLev: number }
export interface BacktestData {
  generatedAt: number;
  method: { historyDays: number; windowHours: number; horizonHours: number; stepHours: number; paths: number; leverages: number[] };
  markets: number;
  positions: number;
  fhs: Cal;
  normal: Cal;
  fhsBgk: Cal;
  flags: { liquidated: number; flaggedDanger: number; flaggedWatch: number; saidSafe: number; saidSafeLiquidated: number; normalFlaggedDanger: number };
  gaps: { count: number; markets: number; pastCap: number; over2pct: number; byLeverage: { lev: number; positions: number; liquidated: number; liquidatedPastCap: number }[]; largest: GapRow[] };
}

const pct = (x: number, d = 1) => (Number.isFinite(x) ? (x * 100).toFixed(d) + "%" : "–");
const MIN_N = 30; // buckets with fewer samples are too noisy to plot

/** Predicted vs. realized liquidation rate. Points on the diagonal = perfectly calibrated. */
function CalibrationChart({ d }: { d: BacktestData }) {
  const [hover, setHover] = useState<{ s: string; b: Bucket } | null>(null);
  const W = 420, H = 340, padL = 46, padR = 16, padT = 14, padB = 40;
  const pw = W - padL - padR, ph = H - padT - padB;
  const x = (v: number) => padL + v * pw;
  const y = (v: number) => padT + ph - v * ph;
  const series = [
    { key: "gg", name: "GapGuard", cls: "s1", buckets: d.fhs.buckets },
    { key: "nm", name: "Bell curve", cls: "s2", buckets: d.normal.buckets },
  ].map((s) => ({ ...s, pts: s.buckets.filter((b) => b.n >= MIN_N) }));
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <div className="calib">
      <div className="legend">
        <span><i className="dot s1" /> GapGuard (historical simulation)</span>
        <span><i className="dot s2" /> Bell curve (normal model)</span>
        <span><i className="diag" /> Perfect prediction</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Calibration chart: predicted versus actual 24-hour liquidation rate for GapGuard and a normal model">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(0)} x2={x(1)} y1={y(t)} y2={y(t)} className="grid" />
            <text x={padL - 6} y={y(t) + 4} textAnchor="end" className="ticklabel">{t * 100}%</text>
            <text x={x(t)} y={H - padB + 16} textAnchor="middle" className="ticklabel">{t * 100}%</text>
          </g>
        ))}
        <text x={padL + pw / 2} y={H - 4} textAnchor="middle" className="axislabel">Predicted chance of liquidation in 24h</text>
        <text transform={`translate(12 ${padT + ph / 2}) rotate(-90)`} textAnchor="middle" className="axislabel">Actually liquidated</text>
        <line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(1)} className="diagline" />
        {series.map((s) => (
          <g key={s.key}>
            <polyline points={s.pts.map((b) => `${x(b.predicted)},${y(b.realized)}`).join(" ")} className={`line ${s.cls}`} />
            {s.pts.map((b) => (
              <g key={b.lo} onMouseEnter={() => setHover({ s: s.name, b })} onMouseLeave={() => setHover(null)}>
                <circle cx={x(b.predicted)} cy={y(b.realized)} r={12} fill="transparent" />
                <circle cx={x(b.predicted)} cy={y(b.realized)} r={hover?.b === b ? 6 : 4.5} className={`pt ${s.cls}`} />
              </g>
            ))}
          </g>
        ))}
        {(() => {
          // Direct labels at each series' last point.
          return series.map((s, i) => {
            const last = s.pts[s.pts.length - 1];
            if (!last) return null;
            return (
              <text key={s.key} x={x(last.predicted) + (i === 0 ? -8 : 9)} y={y(last.realized) + (i === 0 ? -10 : 4)} textAnchor={i === 0 ? "end" : "start"} className="serieslabel">{s.name}</text>
            );
          });
        })()}
      </svg>
      <div className="gapchart-tip">
        {hover ? (
          <>{hover.s}: predicted {pct(hover.b.lo, 0)}–{pct(hover.b.hi, 0)} (avg <b>{pct(hover.b.predicted)}</b>) → actually liquidated <b>{pct(hover.b.realized)}</b> of {hover.b.n.toLocaleString()} positions</>
        ) : (
          <span className="muted">Hover or tap a point. Closer to the dashed line is better.</span>
        )}
      </div>
    </div>
  );
}

export function Backtest() {
  const [d, setD] = useState<BacktestData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showTable, setShowTable] = useState(false);
  useEffect(() => {
    fetch("./backtest.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setD)
      .catch((e) => setErr(String(e)));
  }, []);
  if (err) return <div className="err">Couldn't load backtest results: {err}</div>;
  if (!d) return <div className="progress">Loading backtest…</div>;

  const f = d.flags;
  const days = Math.round((d.method.historyDays * 24 - d.method.windowHours) / 24);
  const lev10 = d.gaps.byLeverage.find((g) => g.lev === 10);
  return (
    <>
      <div className="callout info" style={{ fontSize: 15, marginTop: 0 }}>
        <b>Does GapGuard's number mean anything?</b> We replayed the last {days} days of Phoenix prices. Every {d.method.stepHours} hours, in every
        market, we opened make-believe long and short positions at {d.method.leverages.join(", ")}x and max leverage, asked GapGuard for the 24h
        liquidation chance using only data available at that moment, and then checked what really happened.
      </div>
      <div className="summary">
        <div className="stat"><div className="v">{d.positions.toLocaleString()}</div><div className="k">positions tested in {d.markets} markets</div></div>
        <div className="stat"><div className="v" style={{ color: "var(--safe)" }}>{pct(f.saidSafeLiquidated / f.saidSafe)}</div><div className="k">liquidated when GapGuard said "safe" (&lt;5%)</div></div>
        <div className="stat"><div className="v">{pct(f.flaggedWatch / f.liquidated, 0)}</div><div className="k">of liquidations flagged ≥5% a day ahead</div></div>
        <div className="stat"><div className="v">{d.gaps.over2pct}</div><div className="k">market reopens jumped more than 2%</div></div>
      </div>

      <div className="panel">
        <h3>Predicted vs. what actually happened</h3>
        <p className="muted small-text">
          Each point groups positions by their predicted chance. When the prediction is right, the point sits on the dashed line. GapGuard
          is closer to the line than the bell-curve model most traders' intuition (and most risk calculators) use, and it scores better overall
          (Brier skill {pct(d.fhs.skill)} vs {pct(d.normal.skill)}). Above 35%, both models overstate the risk, GapGuard by less: the bell curve calls some positions {">"}75% likely to be liquidated when only {pct(d.normal.buckets[7].realized, 0)} were. For a warning light, erring high is the safer mistake.
        </p>
        <CalibrationChart d={d} />
        <button className="btn ghost small" onClick={() => setShowTable((v) => !v)}>{showTable ? "Hide table" : "Show as table"}</button>
        {showTable && (
          <div className="table-scroll" style={{ marginTop: 10 }}>
            <table style={{ minWidth: 520 }}>
              <thead><tr><th>Predicted</th><th>Positions</th><th>GapGuard avg → actual</th><th>Bell curve positions</th><th>Bell curve avg → actual</th></tr></thead>
              <tbody>
                {d.fhs.buckets.map((b, i) => {
                  const nb = d.normal.buckets[i];
                  return (
                    <tr key={b.lo}>
                      <td>{pct(b.lo, 0)}–{pct(b.hi, 0)}</td>
                      <td className="num">{b.n.toLocaleString()}</td>
                      <td className="num">{pct(b.predicted)} → <b>{pct(b.realized)}</b></td>
                      <td className="num">{nb.n.toLocaleString()}</td>
                      <td className="num">{pct(nb.predicted)} → <b>{pct(nb.realized)}</b></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="panel">
        <h3>Market reopens</h3>
        <p className="muted small-text">
          {d.gaps.count.toLocaleString()} reopens across {d.gaps.markets} stock, commodity and FX markets. {d.gaps.over2pct} jumped more than 2% in one go,
          and {d.gaps.pastCap} jumped further than Phoenix's closed-market cap allows.
          {lev10 && lev10.liquidated > 0 && <> A 10x position opened just before the close would have been liquidated at the reopen {lev10.liquidated} times, with no chance to react.</>}
        </p>
        <div className="table-scroll">
          <table style={{ minWidth: 420 }}>
            <thead><tr><th>Leverage</th><th>Positions held over a close</th><th>Liquidated by the reopen jump</th></tr></thead>
            <tbody>
              {d.gaps.byLeverage.map((g) => (
                <tr key={g.lev}><td>{g.lev}x</td><td className="num">{g.positions.toLocaleString()}</td><td className="num">{g.liquidated} ({pct(g.liquidated / g.positions, 2)})</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <h4 style={{ margin: "16px 0 6px" }}>Biggest reopen jumps</h4>
        <div className="table-scroll">
          <table style={{ minWidth: 480 }}>
            <thead><tr><th>Market</th><th>Reopened</th><th>Closed for</th><th>Jump</th><th>Cap</th></tr></thead>
            <tbody>
              {d.gaps.largest.slice(0, 8).map((g) => (
                <tr key={g.symbol + g.reopenedAt}>
                  <td><span className="sym">{g.symbol}</span> <span className="cls">{g.assetClass}</span></td>
                  <td>{new Date(g.reopenedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</td>
                  <td className="num">{g.hoursClosed.toFixed(0)}h</td>
                  <td className="num" style={{ color: Math.abs(g.move) > g.cap ? "var(--critical)" : undefined }}>{g.move > 0 ? "+" : ""}{pct(g.move, 2)}{Math.abs(g.move) > g.cap ? " · past cap" : ""}</td>
                  <td className="num">±{pct(g.cap)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="muted small-text">
        Method: isolated margin, maintenance = 1/(2 × max leverage); liquidated = the hourly candle low (longs) or high (shorts) reached the
        liquidation price within 24h. Test points overlap by 12h, so neighbouring samples are correlated. We also tried the Broadie–Glasserman–Kou
        correction for price spikes between hourly checks; it scored worse (Brier skill {pct(d.fhsBgk.skill)}), so the app doesn't use it.
        Reproduce it yourself with <code>npm run backtest</code>. Results generated {new Date(d.generatedAt).toLocaleDateString()}.
      </div>
    </>
  );
}
