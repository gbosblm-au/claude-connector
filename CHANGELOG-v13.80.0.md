# claude-connector 13.80.0

The assistant's side of the trading desk, WORK-ORDER-2026-12-23-02. Companion releases: Gateway
2.463.0 (deploy it first) and ts-client-gateway 5.314.0. Nothing to set here.

## Added

- `trading_status`, `trading_research`, `trading_order`, `trading_rule`, `trading_kill` and
  `trading_report` (`src/tools/trading-tools.js`). Each hands its request to the gateway for the
  user of the call, and the gateway answers for the desk's owner and refuses anyone else.

This service holds no venue credential, no limit and no engine. `trading_kill` turns the switch on;
there is no tool that turns it off, re-arms a halted sleeve or changes a limit.

## Tests

`src/tests/wo-2026-12-23-02-trading.test.js` (8) and a mutation script (11).
