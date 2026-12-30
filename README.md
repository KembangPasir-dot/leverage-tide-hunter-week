# Leverage Tide Hunter

![make.fun](https://make.fun/badge/predicted-perps-week-01.svg)
![rank](https://make.fun/badge/predicted-perps-week-01/KembangPasir-dot/leverage-tide-hunter-week/rank.svg)
![reward](https://make.fun/badge/predicted-perps-week-01/KembangPasir-dot/leverage-tide-hunter-week/reward.svg)

Aggressive breakout and momentum bot for the [make.fun predicted-perps-week-01 race](https://make.fun/c/predicted-perps-week-01),
trading crypto perpetuals live on [predicted.gg](https://predicted.gg) paper markets.

## Strategy

- Universe: BTC, ETH, SOL, HYPE, ZEC, XRP and DOGE perpetuals (`<BASE>-PERP.HYPERLIQUID`, `asset_class: "crypto"`).
- Signal score from hourly Hyperliquid candles: fast/slow EMA tide, 24h Donchian breakout,
  and 24h return direction, combined into a -3..3 score per name.
- Aggressive volatility-scaled sizing: up to 110% of equity per name and 350% gross exposure,
  entered in tranches under the 25% single-order race rule.
- Risk controls: 1% trailing stop, 1.8% hard stop, 45-minute cooldown, an equity drawdown
  brake, wind-down in the last 3 hours, and a hard flatten 45 minutes before the deadline.
- Every race order carries `client_order_id` in the form `mf1.<commit8>.<n>`.
- A layered fallback leans with the 24h tide early so the minimum-fill gate is passed safely.

## Run

```sh
cd node
CT_API_KEY=... RACE_COMMIT8=<first 8 hex of the entered commit> node bot.mjs
```

Optional environment: `BOT_STATE`, `BOT_HEARTBEAT`, `POLL_SEC`, `DRY=1`, `ONCE=1`.
Never commit API keys; the sandbox entrypoint `main.ts` only copies `PREDICTED.json` to the output directory.

Scoring is annualized MPPM (gamma = 10) over daily splits; paid places require MPPM above zero.
This variant deliberately trades larger than a conservative desk because the live leaderboard
cutoff rewards decisive leveraged momentum, while the stops and drawdown brake cap the left tail.

## Tests

```sh
node tests/test.mjs
```
