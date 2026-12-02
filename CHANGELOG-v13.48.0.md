# claude-connector 13.48.0

> **Superseded by 13.49.0.** 13.48.0 was not deployed. Its skill_compile changes are reverted (WORK-ORDER-2026-12-01-04 Amendment 1 and the 2026-12-02 ruling), and its budget figures are wrong (see the gateway's `docs/DEPLOYMENT-2.399.0.md`). Only L1 remains.

The compile budget is now honest (WORK-ORDER-2026-12-01-04 C1 to C5), and log lines go to the stream that matches their level (L1).

Companion: Gateway Service 2.398.0, which sends `budget_override` when `COMPILE_TOKEN_BUDGET` or `COMPILE_LINE_BUDGET` is set, and serves a refused compile as a refusal.

## Behaviour change: a compile the budget cannot hold is refused (ruled "refuse loudly", 2026-12-01)

Until now, the line budget demoted every module it was allowed to demote and then sent the payload anyway, even when it was still over the cap. The order found this happening in production: 135 modules were demoted, and the payload was still dispatched oversize. The 21 always-load modules alone came to 2,990 lines against a 900-line budget, and about 116,000 tokens against a 40,000-token cap. No demotion class touches an always-load module, so the demotions bought nothing.

There are now three outcomes:

- **`budget_unsatisfiable_by_floor`.** The always-load floor alone exceeds a budget. The floor is checked against the line allowance, counting lines as the line budget counts them, and against the token cap together with CORE, PERSONALITY and the self-check. The compile is refused, and nothing is dispatched. The refusal names:
  - the floor (modules, measured lines, budgeted lines, estimated tokens);
  - both budgets and where each came from;
  - the figures against each budget, and their percentages.

  It then says what to raise.
- **`budget_unsatisfiable_by_protected`.** A budget demoted modules, and the protected selection is still over a budget. The protected selection is the mandatory, high-confidence and prior-boosted modules. The compile is refused the same way, and the refusal names the protected selection.
- **Otherwise the compile dispatches.**
  - Over the token cap, demotable modules are now demoted whole, starting from the last one admitted, until the payload fits. Each is recorded with `demoted_by: token_budget`.
  - When nothing could be demoted, the body is still returned whole and flagged `over_cap`, as before. That is the only over-cap shape left: `demoted.length === 0 || tokens_used <= cap` holds for every compile that dispatches (C5).

The production configuration will be refused until the budget is raised. The order puts the figures to clear the floor at about 125,000 tokens and 3,200 lines; it leaves the decision to the operator. The gateway then serves the static skill, and every answer says the compile was refused.

## What changed

- **C1: the budget can come from the gateway.**
  - `skill_compile` and `/ti-skill-compile` accept `budget_override` (`max_compiled_tokens`, `max_compiled_lines`, `source`). The gateway sends it when `COMPILE_TOKEN_BUDGET` or `COMPILE_LINE_BUDGET` is set.
  - `cap_source` and `line_budget.line_source` name the variable that applied. The manifest value is the fallback.
  - With no override, or a null one, the response is byte-identical to the response with no field at all. `effectiveBudget` returns the manifest's own budget object.
- **C2: the floor is printed first.** Both markers lead with the always-load floor ("always-load floor N module(s), L lines, ~T est. tokens"): the line-budget marker and the token-budget marker. So the floor's growth is seen every time. The figures are measured from the text the assembly appends. `occupancy.floor` carries them and the method.
- **C3: refusal by floor,** as described above. `skill_compile` returns `isError` with `{ error, message, refusal }`. `/ti-skill-compile` answers 422 with the same body.
- **C4: every demotion is accounted for.**
  - `truncation.demoted_detail` gives each demoted module with `demoted_by`, either `line_budget` or `token_budget`.
  - `occupancy.selection_accounting` gives considered, selected, demoted and filtered_by_access, with `reconciles`.
  - `priority` is an accepted value, but no path produces it: `demotion_order` is still read and never applied. This was recorded before, and is unchanged.
- **C5: refusal by protected,** and the token stage, as described above.
- **The self-check is measured.** It was appended to the body without a measured part. So `occupancy.tokens_used` undercounted every compile by the self-check's size, and "dispatched within the cap" could not be checked against the occupancy. This is why `compile-occupancy.test.js` "C-OCC-REPORTED" and "C-OCC-PER-MODULE" were red in 13.47.0. Both are green now.
- **The access filter no longer throws.** `moduleMap` was read by the access filter before its `const` declaration, so every `standard` or `restricted` compile threw a ReferenceError. The map is now built before the budget stage.
- **A refusal reports the frame lane.** Its `line_budget` carries `frame_lane_lines` and `frame_lane_problem` when a lane is set or refused, as the occupancy does.
- **L1: a line's stream follows its level.**
  - `src/utils/logger.js` wrote every line to stderr, and the log platform files stderr as severity error. So every routine `[INFO] [/tool-call] dispatching` line read as an error, and the real statement-timeout errors in the same window could not be filtered out.
  - Under the HTTP server, debug and info now go to stdout, and warn and error go to stderr. `src/server-http.js` calls `setLogTransport("http")` at start, and `LOG_TRANSPORT` overrides the transport.
  - The stdio MCP server (`src/index.js`) keeps every line on stderr, because its stdout is the protocol.
  - No other module writes an `[INFO]` line to stderr: searched, `console.error` and `process.stderr.write` outside the tests. `skill-content.js` already routes by level.
- **The truncation policy text** says what the compile now does. The gateway twin fixture `compile-occupancy-wire.json` was regenerated with that one field changed. Its sha256 is now `9d5dfdc49880fdbd890b423763e2d45b367a11641c8f7fed2ffec2cc414e4459` in both repositories.

## Tests

- **New: `src/tests/wo-2026-12-01-04-compile-budget.test.js`,** 20 tests:
  - C1: absent and null are byte-identical; the token and line overrides; `effectiveBudget`.
  - C2: the floor equals a recomputation and leads both markers; a self-check marked always_load is counted once.
  - C3: the line and token refusals, the boundary one token either side, and the override named as the source.
  - C4: `demoted_by` is given, and the reconciliation holds.
  - C5: a grid of 42 budgets; refusal by protected on the lines and on the tokens; the over-cap path dispatched whole when nothing is demotable; `tokenStage`.
  - The access filter, under `standard` and `restricted`.
  - L1: the transport, the streams, and the server's call.
- **`src/tests/compile-occupancy.test.js`.** One case is superseded and split in two. It used a 10-token cap, which the floor plus the fixed parts exceed (46 est. tokens on the fixture), and expected the body whole and flagged. It now expects:
  - a 60-token cap to demote cooking whole by the token budget and dispatch within the cap;
  - a 10-token cap to be refused with the figures.

  9 tests become 10. The two cases that were red in 13.47.0 are green.
- **`src/tests/frame-lane.test.js` C-FLANE-ZERO-DISABLES.** The 200/250 case leaves a negative module allowance, so it is now a refusal by the floor rather than a dispatch over the budget. A lane of 0 or null still gives the identical response, which is the claim. The occupancy-keys assertion applies to the cases that dispatch.
- **Mutations:**
  - New: `scripts/verify-wo-2026-12-01-04-mutations.mjs`, 23 of 23 red.
  - Retargeted, because their target was superseded or moved:
    - `verify-tenax-2026-10-15-mutations.mjs`: the two C-OCC-TRUNCATION-POLICY mutations now run against the new over-cap compile test and the twin fixture. 28 of 47 red, against 27 of 47 in 13.47.0. The 19 non-red are the same control failures as in 13.47.0.
    - `verify-module-files-mutations.mjs`: C-D3's find text now includes the line above it. 74 of 75 red, as in 13.47.0.
  - `verify-tenax-2026-10-24-02-mutations.mjs` is unchanged and all red.

## Per-file suite, against 13.47.0

The per-file runner (`node --test` on each file in `src/tests/`):

| | 13.47.0 | 13.48.0 |
|---|---|---|
| Files | 74 | 75 |
| Tests | 1,398 | 1,419 |
| Passed | 1,354 | 1,377 |
| Failed | 43 | 41 |
| Skipped | 1 | 1 |

Only two files differ:

- `compile-occupancy.test.js` went from 9 tests (7 passed, 2 failed) to 10 tests (10 passed, 0 failed).
- `wo-2026-12-01-04-compile-budget.test.js` is new, with 20 tests (20 passed).

Every other file has the same counts.
