// Market-hours handling for Phoenix markets that follow real-world sessions
// (US equities, CME commodities). Phoenix calendars are written in New York time.
// During INTERNAL sessions the real market is closed and Phoenix prices internally,
// with moves capped at 1/maxLeverage from the last external price.

export interface Session {
  start: string; // "HH:MM:SS", New York time
  end: string; // "00:00:00" means end of day
  mode: string; // INTERNAL = real market closed
}

export interface Calendar {
  weeklySchedule: Record<string, { sessions: Session[] }>;
  dateOverrides?: Record<string, { sessions: Session[] }>;
}

export interface Interval {
  start: number; // ms UTC
  end: number; // ms UTC
}

const TZ = "America/New_York";
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Offset (ms) of New York from UTC at a given instant, e.g. -5h in winter. */
function nyOffsetMs(utcMs: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - utcMs;
}

/** UTC instant of a New York wall-clock time on a given NY date (y, m 1-12, d). */
export function nyToUtc(y: number, m: number, d: number, hms: string): number {
  const [hh, mm, ss] = hms.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm, ss);
  // Two passes handle the DST boundary.
  let utc = guess - nyOffsetMs(guess);
  utc = guess - nyOffsetMs(utc);
  return utc;
}

/** NY calendar date (y, m, d, weekday) for a UTC instant. */
function nyDate(utcMs: number) {
  const local = new Date(utcMs + nyOffsetMs(utcMs));
  return {
    y: local.getUTCFullYear(),
    m: local.getUTCMonth() + 1,
    d: local.getUTCDate(),
    dow: DAYS[local.getUTCDay()],
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Closed (INTERNAL) intervals between fromMs and toMs, merged across midnight. */
export function closedIntervals(cal: Calendar, fromMs: number, toMs: number): Interval[] {
  const raw: Interval[] = [];
  for (let t = fromMs - 86_400_000; t <= toMs + 86_400_000; t += 86_400_000) {
    const { y, m, d, dow } = nyDate(t);
    const key = `${y}-${pad(m)}-${pad(d)}`;
    const day = cal.dateOverrides?.[key] ?? cal.weeklySchedule[dow];
    if (!day) continue;
    for (const s of day.sessions) {
      if (s.mode !== "INTERNAL") continue;
      const start = nyToUtc(y, m, d, s.start);
      let end = nyToUtc(y, m, d, s.end);
      if (end <= start) end = nyToUtc(y, m, d + 1, "00:00:00"); // "00:00:00" = midnight next day
      raw.push({ start, end });
    }
  }
  raw.sort((a, b) => a.start - b.start);
  const merged: Interval[] = [];
  for (const iv of raw) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end) last.end = Math.max(last.end, iv.end);
    else merged.push({ ...iv });
  }
  // De-duplicate days visited twice by the loop around DST changes.
  return merged.filter((iv) => iv.end > fromMs && iv.start < toMs);
}

/** The closed interval containing `now`, or the next one after it. */
export function currentOrNextClosed(cal: Calendar, now: number): { interval: Interval; isClosedNow: boolean } | null {
  const ivs = closedIntervals(cal, now - 7 * 86_400_000, now + 14 * 86_400_000);
  const cur = ivs.find((iv) => iv.start <= now && now < iv.end);
  if (cur) return { interval: cur, isClosedNow: true };
  const next = ivs.find((iv) => iv.start > now);
  return next ? { interval: next, isClosedNow: false } : null;
}
