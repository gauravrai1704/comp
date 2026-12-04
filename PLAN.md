# GapGuard: Solana Perps hackathon plan

**Deadline: Dec 8, 4:00 PM ET = Dec 9, 2:30 AM IST.** Submit by Dec 8 evening IST to keep a buffer.
(Confirm on the official page; it blocks automated access, so I couldn't read it.)

## Pitch
"See your liquidation coming, including the one that happens while the stock market is closed."

Phoenix lists 115 perps, including stocks (NVDA, TSLA, SPY), gold, oil and FX, trading 24/7.
When the real market is closed, Phoenix caps price moves at 1/max-leverage (5% at 20x) from the
last real price. When the market reopens, the price can jump past that cap all at once, and
positions liquidate in the gap with no chance to react. No trader tool shows this risk.

## Features (priority order)
1. **Wallet risk report:** paste any Solana wallet → each Phoenix position, its liquidation price
   (Phoenix Rise SDK margin math), distance to liquidation, and **probability of liquidation
   in the next 24h** from realized volatility.
2. **Reopen gap risk:** for stock/commodity/FX positions, time until the market reopens, the
   current price cap, and the probability that the reopen gap alone liquidates the position,
   based on past reopen gaps from Phoenix price history.
3. **Market risk board:** all markets ranked by liquidation risk at max leverage, with their
   next session change.
4. **One-click protection:** suggested stop-loss price that keeps P(liquidation) under the
   user's target, built through Phoenix's stop-loss transaction API and signed in the wallet.

## Why it fits the judges
Phoenix is a judge. GapGuard uses Phoenix's own API, SDK, market calendars and price-bound
rules, and it makes trading on Phoenix's newest product (stock and commodity perps) safer.

## Cost: ₹0
Read-only public API, no wallet funding needed for the demo. Free hosting (Vercel/GitHub Pages).

## Schedule
| When | Goal |
|---|---|
| Dec 4 | ✅ Live data + risk engine + market board working |
| Dec 5 | Wallet lookup + liquidation prices via Rise SDK; reopen-gap model |
| Dec 6 | UI (board + wallet report), stop-loss suggestion |
| Dec 7 | Stop-loss transaction flow, polish, deploy |
| Dec 8 | README, 2–3 min demo video, submit by evening IST |

## Status
- `app/src/lib/risk.ts`: volatility, touch probability, closed-period bound, gap probability
- `app/src/lib/phoenix.ts`: Phoenix REST client
- `app/scripts/board.ts`: live market board (works against mainnet data)
