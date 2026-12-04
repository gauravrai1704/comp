import { useState } from "react";
import type { Gap } from "./lib/gaps";

/**
 * Every reopen jump for one market, as bars from a zero baseline, with the closed-market
 * cap drawn as dashed lines. Bars that jumped past the cap use the critical color and
 * carry a text label, so the meaning never depends on color alone.
 */
export function GapChart({ gaps, cap, symbol }: { gaps: Gap[]; cap: number; symbol: string }) {
  const [hover, setHover] = useState<number | null>(null);
  if (gaps.length === 0) return <div className="muted">No reopens with price data in the last 6 months.</div>;

  const moves = gaps.map((g) => Math.expm1(g.logMove));
  const maxAbs = Math.max(cap * 1.25, ...moves.map(Math.abs));
  const W = 720, H = 220, padL = 44, padR = 12, padT = 14, padB = 22;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const y = (v: number) => padT + plotH / 2 - (v / maxAbs) * (plotH / 2);
  const step = plotW / gaps.length;
  const barW = Math.max(3, Math.min(14, step - 2)); // 2px surface gap between bars
  const ticks = [-cap, 0, cap];
  const beyond = moves.filter((m) => Math.abs(m) > cap).length;
  const h = hover !== null ? gaps[hover] : null;

  return (
    <div className="gapchart">
      <div className="gapchart-title">
        <b>{symbol}: price jump at each market reopen</b>
        <span className="muted">
          {gaps.length} reopens · cap ±{(cap * 100).toFixed(1)}% · {beyond} jumped past the cap
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${symbol} reopen gaps: ${beyond} of ${gaps.length} exceeded the ±${(cap * 100).toFixed(1)}% cap`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} className={t === 0 ? "axis0" : "capline"} />
            <text x={padL - 6} y={y(t) + 4} textAnchor="end" className="ticklabel">
              {t === 0 ? "0%" : `${t > 0 ? "+" : "−"}${(Math.abs(t) * 100).toFixed(1)}%`}
            </text>
          </g>
        ))}
        <text x={padL - 6} y={y(cap) - 10} textAnchor="end" className="ticklabel">cap</text>
        {moves.map((m, i) => {
          const x = padL + i * step + (step - barW) / 2;
          const top = Math.min(y(m), y(0));
          const hgt = Math.max(1, Math.abs(y(m) - y(0)));
          const over = Math.abs(m) > cap;
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={padL + i * step} y={padT} width={step} height={plotH} fill="transparent" />
              <rect x={x} y={top} width={barW} height={hgt} rx={Math.min(4, barW / 2)} className={over ? "bar over" : "bar"} opacity={hover === null || hover === i ? 1 : 0.45} />
              {over && (
                <text x={x + barW / 2} y={m > 0 ? top - 4 : top + hgt + 12} textAnchor="middle" className="overlabel">
                  {(m * 100).toFixed(1)}%
                </text>
              )}
            </g>
          );
        })}
        <text x={padL} y={H - 4} className="ticklabel">{new Date(gaps[0].reopenedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</text>
        <text x={W - padR} y={H - 4} textAnchor="end" className="ticklabel">{new Date(gaps[gaps.length - 1].reopenedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</text>
      </svg>
      <div className="gapchart-tip">
        {h ? (
          <>
            Reopened {new Date(h.reopenedAt).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })} after {h.hoursClosed.toFixed(0)}h closed:{" "}
            {h.before} → {h.after} (<b>{(Math.expm1(h.logMove) * 100).toFixed(2)}%</b>){Math.abs(Math.expm1(h.logMove)) > cap ? " · past the cap" : ""}
          </>
        ) : (
          <span className="muted">Hover a bar for details.</span>
        )}
      </div>
    </div>
  );
}
