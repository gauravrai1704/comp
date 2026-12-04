// Reopen gaps: how far the price jumped between the last real-market price before a
// closed period and the first hour after the real market reopened.
import type { Interval } from "./calendar";

export interface Bar {
  time: number; // bar start, ms
  close: number;
}

export interface Gap {
  closedAt: number;
  reopenedAt: number;
  hoursClosed: number;
  before: number;
  after: number;
  logMove: number; // ln(after / before), signed
}

const HOUR = 3_600_000;

/**
 * Measure gaps from hourly bars. `before` = close of the last bar that finished by the
 * time the market closed; `after` = close of the first bar after reopening.
 * Only closures of at least `minHours` are kept (the 1h daily CME halt is noise).
 */
export function reopenGaps(bars: Bar[], closed: Interval[], minHours = 4): Gap[] {
  const sorted = [...bars].sort((a, b) => a.time - b.time);
  const out: Gap[] = [];
  for (const iv of closed) {
    const hours = (iv.end - iv.start) / HOUR;
    if (hours < minHours) continue;
    let before: Bar | undefined;
    let after: Bar | undefined;
    for (const b of sorted) {
      if (b.time + HOUR <= iv.start) before = b;
      else if (b.time >= iv.end) {
        after = b;
        break;
      }
    }
    if (!before || !after || before.close <= 0 || after.close <= 0) continue;
    if (after.time - iv.end > 2 * HOUR) continue; // data hole, skip
    out.push({
      closedAt: iv.start,
      reopenedAt: iv.end,
      hoursClosed: hours,
      before: before.close,
      after: after.close,
      logMove: Math.log(after.close / before.close),
    });
  }
  return out;
}

/** Fraction of past gaps that moved against the position by at least `distance`. */
export function adverseGapFrequency(gaps: Gap[], side: "long" | "short", distance: number): number {
  if (gaps.length === 0) return NaN;
  const threshold = Math.log(1 - Math.min(Math.abs(distance), 0.99));
  const hits = gaps.filter((g) =>
    side === "long" ? g.logMove <= threshold : -g.logMove <= threshold,
  ).length;
  return hits / gaps.length;
}
