# Pump.fun Paper Sprint bot

[![make.fun bounty](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/tiars837/pumpfun-paper-sprint-14-dec-c/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/tiars837/pumpfun-paper-sprint-14-dec-c/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

Entry for the make.fun bounty
[u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe):
a deterministic paper-trading bot for the pumpfun-replay/v2 harness.

Strategy: buy only coins seen at creation, within 150 slots and within +10%
of the creation price, once at least 3 distinct wallets have bought; size is
the harness cap up to 0.02 SOL, one buy per coin, at most 5 positions. Exit
on a -5% stop, a trailing exit armed at +25% (sell at 90% of peak), or a
time exit for coins that stay flat. If entries fall behind the pace the
20-coin guardrail needs in a 6-hour window, entry rules loosen until it
recovers. Decisions read only harness state (hello, batch events, orders,
slot numbers), so two executions agree byte for byte.

`main.ts` is the entrypoint; `vendor/makefun-bot.ts` is the kit SDK, copied
unchanged as its header instructs.
