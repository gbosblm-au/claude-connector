# claude-connector 13.49.0

skill_compile is back to 13.47.0 exactly. Only the log-level routing (WORK-ORDER-2026-12-01-04 L1) remains from 13.48.0.

Companion: Gateway Service 2.399.0. 13.48.0 was delivered and not deployed. 13.49.0 replaces it, and is a change against 13.47.0 (13.45.0 is the deployed connector).

## Why

Two rulings of 2026-12-02 govern this release:

- **WORK-ORDER-2026-12-01-04 Amendment 1, section 4,** reverts the token-stage demotion: "skill_compile returns to 2.397.0 behaviour".
- **Brian's instruction:** nothing in module load or skill_compile is touched from the original archives unless the deployment needs it.

Amendment 1's arithmetic (section 1) is what settled the rest:

- The DeepSeek input ceiling is 128,000 tokens. The observed session overhead is about 17,000, an estimate from one turn. That leaves about 111,000 for the compile.
- The always-load floor is about 115,974 estimated tokens.
- So no budget setting lets the floor through. A refusal by the floor would refuse every compile, which is worse than 13.47.0's over-cap dispatch (Amendment 1 section 1.5).

The deployment does not need any 13.48.0 change to skill_compile, so all of them are reverted. The gateway works against 13.47.0's compile unchanged.

## Reverted to 13.47.0, byte for byte

- **`src/tools/skill-modular.js`.** Gone: the budget override, the floor, both refusals, the token stage, `demoted_detail`, `selection_accounting`, the measured self-check part and the access-filter reordering.
- **`src/tools/skill-occupancy.js`.** Gone: `DEMOTED_BY`, `floorPhrase`, `buildRefusal`, the floor in the markers, and the revised truncation policy text.
- **`src/server-http.js`'s `/ti-skill-compile`.** Gone: the `budget_override` and the 422 refusal. The only change left in this file is the two L1 lines, and the file keeps its CRLF line endings.
- **Tests, the fixture and mutation scripts:**
  - `src/tests/compile-occupancy.test.js`, `src/tests/frame-lane.test.js` and `src/tests/fixtures/compile-occupancy-wire.json`, so the twin fixture's sha256 is `1b5a25ac…94c9` again;
  - `scripts/verify-tenax-2026-10-15-mutations.mjs` and `scripts/verify-module-files-mutations.mjs`.

## Kept from 13.48.0

- **L1.** `src/utils/logger.js` routes a line by its level under the HTTP server: debug and info to stdout, warn and error to stderr. `src/server-http.js` calls `setLogTransport("http")` at start. The stdio server keeps every line on stderr, because its stdout is the protocol.

## Known, and left alone under the ruling

- **Standard and restricted compiles fail.** Every `standard` or `restricted` compile throws "Cannot access 'moduleMap' before initialization": the access filter reads `moduleMap` before its declaration.
  - This happens in 13.45.0 (deployed) and 13.47.0 alike; it was run on both.
  - The gateway falls back to the last good compile or the static skill for those users.
  - 13.48.0 fixed it. The fix is reverted here, because this deployment does not need it.
  - It is queued as its own change.
- **The self-check part is not measured** in the occupancy, so `tokens_used` undercounts each compile by its size. `compile-occupancy.test.js` "C-OCC-REPORTED" and "C-OCC-PER-MODULE" stay red, as in 13.47.0.

## Tests

- **New: `src/tests/wo-2026-12-01-04-log-and-budget.test.js`,** 7 tests:
  - Amendment 1 criterion 5. Over the token cap every selected module is dispatched whole and flagged, and none is demoted. Comment lines removed, the compile source names no token stage.
  - Criterion 6. `resolveLineBudget` is maxLines minus coreLines minus lane: 3,200 / 250 gives 2,950. On the fixture, 652 / 250 demotes the 400-line module, and 652 / 245 loads it.
  - L1.

  All seven pin the unchanged 13.47.0 compile, plus the logger.
- **Mutations:** `scripts/verify-wo-2026-12-01-04-mutations.mjs`, 9 of 9 red.
  - Each A5 and A6 mutation puts back into the unchanged compile the behaviour the pin excludes: a token-side demotion, or a budget without the reserve or the lane.
- **Per-file suite against 13.47.0:** one file added, the new test, with 7 passed. Every other file has the same counts.
