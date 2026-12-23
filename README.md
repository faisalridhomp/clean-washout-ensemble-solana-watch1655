# Clean Washout Ensemble: Capitulation Dip + Broad-Trend Seat

[![make.fun · u-luna-dev-clean-hourly-solana-06360413](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-06360413?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-06360413)
[![rank](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413/faisalridhomp/clean-washout-ensemble-solana-watch1655/rank.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-06360413/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-06360413)
[![reward](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413/faisalridhomp/clean-washout-ensemble-solana-watch1655/reward.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-06360413?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-06360413)

Paper-trading bot for [make.fun](https://make.fun)'s Clean Hourly Solana Paper
Bot Benchmark: cash by default, buys capitulation washouts on hourly bars with
depth-scaled sizing and a ladder add, plus a broad-trend seat so a bullish
final window is not missed. Deterministic, long only, max 25% weight per symbol.

Run: `node main.ts` (speaks the makefun bars-replay protocol on stdin/stdout).
