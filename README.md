# GapGuard

**See your liquidation coming, including the one that happens while the market is closed.**

GapGuard is a liquidation-risk dashboard for [Phoenix](https://phoenix.trade) perpetuals on Solana.
Paste any wallet and see, for every open position, how much room is left before liquidation, the
chance of being liquidated in the next 24 hours, and whether a *market reopen gap* could liquidate
it all at once. Then protect it: one click builds a Phoenix stop-loss that your own wallet signs.
It runs on live Phoenix mainnet data; reading risk needs no wallet connection at all.

**Live demo:** https://gauravrai1704.github.io/comp/ (click "My positions" → "Try an example wallet")
**Demo video:** [demo/gapguard-demo.mp4](demo/gapguard-demo.mp4) · voiceover script: [demo/SCRIPT.md](demo/SCRIPT.md)

Built for the Solana Foundation **Perps & Prediction Markets** hackathon (Dec 2026).

## The problem

Phoenix lists more than 100 perps, including stocks (NVDA, TSLA, SPY), gold, oil and silver, and
they trade 24/7. The real markets behind them don't. When the real market is closed, Phoenix prices
those perps internally and caps moves at `1 / max leverage` from the last real price: ±5% for a 20x
market. When the real market reopens, the price catches up in one jump.

A trader looking at a stock perp on Saturday sees a calm, capped price. What they can't see is
whether Monday's reopen will jump straight through their liquidation price, with no chance to add
margin or close first. Gaps can even exceed the cap: in Phoenix's own data, **SHAZ reopened 12.9%
away from its last price while its cap is ±10%**, and NVDA reopened 4.25% lower on Nov 9, 2026.

No existing trader tool shows this risk.

## What GapGuard does

**Market board.** Every active Phoenix market, ranked by risk:
- hourly volatility (EWMA, reacts to today's moves) and maximum leverage
- chance that a max-leverage position is liquidated within 24h
- the closed-market price cap, and the largest reopen gap in the last 6 months (red when a gap beat the cap)
- whether the real market is open or closed, with a countdown to the next change
- click any stock or commodity row for a chart of every reopen jump in the last 6 months against its cap

**Wallet report.** For any Solana wallet with Phoenix positions:
- a one-sentence verdict on the riskiest position and what to do about it
- liquidation price from Phoenix's own margin engine (or an estimate when Phoenix reports none)
- room left before liquidation, and the chance of liquidation in the next 24h
- for stock and commodity perps: time until the market closes or reopens, whether the position can be
  liquidated even while prices are capped, and how many reopens in the last 6 months would have
  liquidated it
- **safe size:** how much to cut the position to bring 24h liquidation risk under 5%
- **reopen scenario:** drag a slider (−20% to +20%) to see which stock and commodity positions a
  reopen jump of that size would liquidate
- **one-click stop-loss:** connect Solflare or Phantom, accept the suggested stop (60% of the way to
  liquidation) or type your own, and sign. GapGuard asks Phoenix to build the order, your wallet
  shows and signs it; GapGuard never holds keys. It warns that a stop can't save you from a reopen
  jump, which skips over the trigger.
- **alerts:** browser notifications while the tab is open, when a position's risk level rises
  (re-checked every 5 minutes) and an hour before a risky stock or commodity market closes
- **share link:** `?wallet=<address>` opens straight to that wallet's report
- no wallet? "Try an example wallet" loads a live Phoenix trader with dozens of positions

## Does it work? Backtest on Phoenix history

`npm run backtest` replays the last 120 days of Phoenix hourly prices for 109 markets. Every 12 hours it
opens hypothetical isolated long and short positions at 2–50x and max leverage, predicts the 24h
liquidation chance using **only data available at that moment**, then checks whether the price
actually reached the liquidation level. 197,714 positions in total. Live results are on the app's "Does it work?" tab (`?tab=proof`).

| GapGuard predicted | Positions | Actually liquidated | Bell-curve model, same bucket |
|---|---|---|---|
| under 1% | 140,319 | 0.4% | 0.6% |
| 1–5% | 17,930 | 5.1% | 6.6% |
| 5–10% | 9,405 | 9.8% | 10.4% |
| 10–20% | 11,409 | 16.3% | 16.1% |
| 20–35% | 10,768 | 24.8% | 23.6% |
| 35–50% | 5,595 | 34.8% | 31.5% |
| 50–75% | 2,271 | 46.7% | 42.1% |

- When GapGuard called a position safe (<5%), **0.9%** were liquidated within 24h.
- **85%** of positions that did get liquidated were flagged (≥5%) a day ahead.
- Brier skill score 18.5% vs 16.9% for the normal model. Above 35% both overstate risk; GapGuard less so.
- Reopens: 1,328 across 56 markets; 215 jumped more than 2% in one step and 4 broke Phoenix's cap.
  A 10x position held over the close would have been liquidated by the reopen jump 21 times.
- Tested and rejected: the Broadie–Glasserman–Kou continuity correction scored worse (skill 17.0%).

Caveats: test points overlap by 12h, so neighbouring samples are correlated; the outcome uses
hourly candle highs and lows rather than Phoenix's mark price.

## How the numbers are computed

| Number | Method |
|---|---|
| Volatility | RiskMetrics EWMA (λ = 0.94) of hourly log returns from Phoenix candles |
| P(liquidation in 24h) | Filtered historical simulation (Barone-Adesi et al., 1999): 4,000 paths that replay the market's own standardized returns rescaled to today's EWMA volatility, so fat tails are kept; counts paths that touch the liquidation price |
| "Bell curve" comparison | Closed form for a driftless random walk: `2·N(−|ln(L/S)| / (σ·√24))` |
| Closed-period cap | `1 / max leverage`, per Phoenix's [price bounds](https://docs.phoenix.trade/phoenix/real-world-assets/mark-price-and-bounds.md) |
| Closed periods | Phoenix market calendars (`INTERNAL` sessions, New York time, holidays included) |
| Reopen gap | Last hourly close before a closure of 4h+ vs. the first hourly close after it reopens |
| Gap hit rate | Share of past reopen gaps that moved against the position by more than its room |
| Liquidation price | Phoenix trader-state margin engine; otherwise solve `C + q(p − m) = |q|·p·r` for `p` |
| Safe size | Binary search on position size until simulated P(liquidation in 24h) ≤ 5% |
| Stop-loss | Phoenix `place-stop-loss-order` instruction builder; limit 1% past the trigger. Checked by simulating on mainnet for a cross-margin and an isolated position (`scripts/simulate-stop.ts`) |

Limits: the 24h model ignores fees and funding, and cross-margin estimates hold other
positions fixed. Treat the numbers as a warning light, not a guarantee. Not financial advice.

## Why Solana and Phoenix

Phoenix's on-chain order book and fast public API make trader state and prices available in real
time to anyone, so GapGuard can read any wallet's risk without custody or sign-in. Stock and
commodity perps trading 24/7 on Solana are new; GapGuard addresses a risk that only exists because of them.

## Run it

```bash
cd app
npm install
npm run dev      # web app at http://localhost:5173
npm test         # unit tests for the risk math, calendars and gap detection
npm run board    # live market board in the terminal
npm run backtest # replay 6 months of Phoenix history (a few minutes), writes public/backtest.json
```

No API keys needed. Data comes from the public Phoenix API at `perp-api.phoenix.trade`.

## Built during the hackathon

Everything in this repository was written during the hackathon (Dec 4–8, 2026).

Open-source components: React, Vite, TypeScript, `@solana/web3.js` (transactions, loaded only when
placing a stop) and `buffer`. `@ellipsis-labs/rise` (Phoenix SDK) is installed but not yet used; all
data comes from Phoenix's public REST API.

## Code map

| Path | What |
|---|---|
| `app/src/lib/phoenix.ts` | Phoenix REST client with rate-limit retries |
| `app/src/lib/calendar.ts` | Market-hours calendars → closed intervals (New York time, DST-safe) |
| `app/src/lib/gaps.ts` | Reopen-gap detection and adverse-gap frequency |
| `app/src/lib/risk.ts` | EWMA volatility, simulated and closed-form touch probability |
| `app/src/lib/wallet.ts` | Trader state → positions and liquidation prices |
| `app/src/lib/analyze.ts` | Combines everything into board rows and wallet reports |
| `app/src/lib/stops.ts` | Suggested stop, stop validation, wallet detection |
| `app/src/lib/protect.ts` | Builds, signs and sends the Phoenix stop-loss transaction |
| `app/src/GapChart.tsx` | Reopen-gap history chart |
| `app/src/lib/backtest.ts`, `app/scripts/backtest.ts` | Backtest of the 24h model and reopen gaps |
| `app/src/Backtest.tsx` | "Does it work?" page with the calibration chart |
| `app/src/App.tsx` | The web app |
| `docs/` | Built site served by GitHub Pages |
