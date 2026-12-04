# GapGuard

**See your liquidation coming, including the one that happens while the market is closed.**

GapGuard is a liquidation-risk dashboard for [Phoenix](https://phoenix.trade) perpetuals on Solana.
Paste any wallet and see, for every open position, how much room is left before liquidation, the
chance of being liquidated in the next 24 hours, and whether a *market reopen gap* could liquidate
it all at once. It runs on live Phoenix mainnet data and never asks you to connect or sign anything.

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
- hourly volatility (last 14 days) and maximum leverage
- chance that a max-leverage position is liquidated within 24h
- the closed-market price cap, and the largest reopen gap in the last 6 months (red when a gap beat the cap)
- whether the real market is open or closed, with a countdown to the next change

**Wallet report.** For any Solana wallet with Phoenix positions:
- liquidation price from Phoenix's own margin engine (or an estimate when Phoenix reports none)
- room left before liquidation, and the chance of liquidation in the next 24h
- for stock and commodity perps: time until the market closes or reopens, whether the position can be
  liquidated even while prices are capped, and how many reopens in the last 6 months would have
  liquidated it
- **safe size:** how much to cut the position to bring 24h liquidation risk under 5%

## How the numbers are computed

| Number | Method |
|---|---|
| Volatility | Standard deviation of hourly log returns from Phoenix candles over 14 days |
| P(liquidation in 24h) | Chance a driftless random walk touches the liquidation price: `2·N(−|ln(L/S)| / (σ·√24))` |
| Closed-period cap | `1 / max leverage`, per Phoenix's [price bounds](https://docs.phoenix.trade/phoenix/real-world-assets/mark-price-and-bounds.md) |
| Closed periods | Phoenix market calendars (`INTERNAL` sessions, New York time, holidays included) |
| Reopen gap | Last hourly close before a closure of 4h+ vs. the first hourly close after it reopens |
| Gap hit rate | Share of past reopen gaps that moved against the position by more than its room |
| Liquidation price | Phoenix trader-state margin engine; otherwise solve `C + q(p − m) = |q|·p·r` for `p` |
| Safe size | Binary search on position size until P(liquidation in 24h) ≤ 5% |

Limits: the 24h model ignores fees, funding and fat tails, and cross-margin estimates hold other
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
```

No API keys needed. Data comes from the public Phoenix API at `perp-api.phoenix.trade`.

## Built during the hackathon

Everything in this repository was written during the hackathon (Dec 4–8, 2026).

Open-source components: React, Vite and TypeScript. `@ellipsis-labs/rise` (Phoenix SDK) is installed for
the upcoming live-margin integration; current data comes from Phoenix's public REST API.

## Code map

| Path | What |
|---|---|
| `app/src/lib/phoenix.ts` | Phoenix REST client with rate-limit retries |
| `app/src/lib/calendar.ts` | Market-hours calendars → closed intervals (New York time, DST-safe) |
| `app/src/lib/gaps.ts` | Reopen-gap detection and adverse-gap frequency |
| `app/src/lib/risk.ts` | Volatility, touch probability, distance to liquidation |
| `app/src/lib/wallet.ts` | Trader state → positions and liquidation prices |
| `app/src/lib/analyze.ts` | Combines everything into board rows and wallet reports |
| `app/src/App.tsx` | The web app |
