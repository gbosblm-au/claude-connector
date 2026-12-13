# claude-connector 13.57.0

WORK-ORDER-2026-12-13-01, Parts A, B and C (the connector's share). Part D, the profile record, ships separately as Gateway 2.430.0 and is not in this release (D14).

Brian's standing decisions, 2026-12-13, quoted:
- "Honour it. The budget is not as critical as originally written"
- "the 500 line specialist budget should be ignored. This is an artefact that is not relevant"
- "remove the meta-gemini-counterpul - gemini will not be needed"

Nothing here was run against the live volume, which this build cannot reach. Every figure below was measured on throwaway volumes built by the tests. The live steps are operator steps; each is listed with its command in `WO-2026-12-13-01-REPORT.md`.

## Part B: the budget charges what is concatenated (R5, R6, R8)

**R5. `budgetLines(module)`** (new, exported, `src/tools/skill-modular.js`) is the one place the budget reads a line count.
- **Order:** `line_count_measured`, then `line_count`, then `line_count_estimate`, then 20.
- **The three charges in `layer5Budget` call it:** the candidate total, the protected tier's running total, and each demotable module's charge. These are the three sites the order read at lines 597, 618 and 624.
- **`protectedSetReport` also charges by it.** Its `lines_by_estimate` and `overage_lines_by_estimate` are renamed `lines_budgeted` and `overage_lines_budgeted`, because they no longer report the estimate.

**`hydrateLineCounts` now measures every module that has a path.**
- **What changed.** It used to skip any entry that stated `line_count_estimate` or `line_count`. That is the "fill function" the order did not read and inferred, and the inference was right.
- **Where the measurement goes.** It is written to `line_count_measured`; a stated figure is kept as written.
- **When nothing is measured.** An empty file is never written as zero. A missing or unreadable file is reported, and the stated figure (or 20) is charged.
- **Cost.** The read is memoised by mtime and size (`cachedLineCount`). With the skill file cache on (the default), a compile after the first costs one stat per module.

**R8.** The comment on `budgetLines` records the direction of the drift:
- the estimates under-count, so the budget crossed its ceiling later than it should and demoted less than it should;
- it was permissive, and its verdicts about what fits were optimistic.

**R6, the discriminating tests** (`src/tests/wo-2026-12-13-01-budget.test.js`):

| Test | 13.56.0 | 13.57.0 |
|---|---|---|
| A module estimating 10 lines whose file is 201 lines, in a 50-line allowance | admitted | demoted, and named in `occupancy.truncation.demoted` |
| Its control: the same module with a 10-line file | admitted | admitted |
| A mandatory module estimating 1 line with a 61-line file (the second charge) | its neighbour fits | its neighbour is demoted |

**The gate's stub mode** (`scripts/mandatory-load-gate.mjs`) now writes each stub module with as many lines as its entry states (`stubBody`).
- **Why.** A fixed three-line stub would make every module cost three measured lines, and stub mode would test no budget.
- **Volume mode is unaffected.** It measures the real files.

## R7: the guaranteed set, stated with its population

**C-E** (`src/tools/module-consistency.js`) carries two new fields:
- `always_load_module_lines`, measured from the files (`skill_audit`'s scan);
- `summary`, one sentence naming the population (counts by basis, the three manifest sources merged, the unresolved count) beside the lines, bytes and estimated tokens, and the 40,000-token ceiling (R20: reported, not raised).

The every-run `always_load_aggregate` carries both.

**`protected_set`** on every compile carries a `summary` sentence that names its population in the same way.

**`measureGuaranteed`** (`scripts/wo-2026-12-12-06-live-check.mjs`) adds per-module `lines`, `module_lines` and the same `summary`. None of these figures is taken from `line_count_estimate`.

## R10: the budget keys, located

`budgetKeyLines` (live check) gives the MANIFEST.json line of each key of the top-level `budget` object, or null when the key is not set there. The keys are:
- `max_compiled_lines`
- `core_reserve_lines`
- `max_compiled_tokens`
- `specialist_budget_lines`
- `demotion_order`
- `frame_lane_lines`

The live check reports these as `r1_budget.defined_at`, beside where the source reads each key.

## R11: the move guard honours `mandatory: true`

`compileIntegrity` (`src/tools/module-files.js`) now protects `always_load` OR `mandatory: true`, the compile's own rule since 13.56.0.
- **Each entry carries `basis`.** The field keeps its name, `always_load`, because the refusal code (`always_load_floor`) and its consumers read it under that name.
- **The refusal names the floor as "guaranteed".**
- **Negative control:** without the key, or with `mandatory: "true"` (a string) or `false`, the same move is still refused (`live_copy_no_replacement`, the module would stop loading at all), but not at the floor.

Stated plainly: in the paths this guard covers, a module that would stop resolving was already refused as a live copy. What R11 adds is the floor's own refusal and its id list for `mandatory: true` modules. It does not add a refusal where none existed.

## Part A: the removal of meta-gemini-counterpull

**Step (c) needed a change to `module_delete`.** D4.4 (`last_file_for_id`) refused the only file of an id unconditionally, so after steps (a) and (b) the quarantine would still have been refused. It is now admitted when all three hold:
1. no registration of the id remains in MANIFEST.json, MANIFEST_APPEND.json or any fragment;
2. nothing else names it: another entry's fields (co_load and the rest, searched as JSON with whole-token matching), DISPATCH_RULES.json, or CORE.md (`referencesToId`, new);
3. a `reason` is given.

The quarantine event records `unregistered_last_file: true`. A registered last file is refused exactly as before, and the refusal now names where it is registered. The file is restorable byte for byte with `module_restore` (tested).

**Steps (a) and (b): `scripts/wo-2026-12-13-01-remove-module.mjs`.** It is run on the volume (`npm run wo-2026-12-13-01:remove-module -- --volume /data/skill/ava`) and is a dry run by default.
- **It reads the live MANIFEST_APPEND.json first.** If the file is missing or does not parse, it stops: exit 3, R1(a) does not proceed (Part H).
- **R2: it derives the reference set** by searching MANIFEST.json, MANIFEST_APPEND.json, every fragment, DISPATCH_RULES.json and CORE.md for the id (whole token), and separately for "gemini" as a keyword or phrase trigger. Every hit is named with its file and JSON pointer (or line).
- **The falsifier.** The expected references are exactly one registration in MANIFEST_APPEND.json and the id in meta-tenax-tool-priority's co_load there. Anything else is a third reference: exit 4 and nothing is written. The top-level `notes` history is reported as history and is not counted as a reference.
- **R3.** "gemini" triggers outside the removed entry (provider detection) are reported and left alone.
- **R4.** The guaranteed set is measured from the files before and after, with its population.
- **D4.** It compiles the default gate queries, plus one carrying `[TENAX-PROVIDER: gemini]`, on a temporary copy of the volume, before and after. Every module loaded before must load after, except the removed id; modules gained are listed. A failure is exit 5, with nothing written.
- **What `--apply` writes.** It backs up the original beside the file and writes atomically (temp, fsync, rename). It then re-reads the file, checks that it parses to exactly the planned object, and searches again; if that check fails, it restores the backup (exit 6). The plan is:
  - delete the entry;
  - remove the id from the co_load;
  - bump `manifest_append_version` by one minor version (a version that is not `major.minor` is refused, not guessed);
  - append a dated note quoting Brian's sentence. No other entry changes.
- **It prints the two `module_delete` calls for step (c)**, dry run and confirmed, with the hash read from the volume and whether it matches the order's (d590ccb6...).

## Tests changed (each marked CHANGED in the file)

| File | Change | Why |
|---|---|---|
| `src/tests/skill-budget-guard.test.js` | `budgetFor` now calls the exported `budgetLines`; "a manifest that already carries counts is untouched" is replaced by the R5 behaviour; three assertions read `line_count_measured` | R5 reverses what that test pinned |
| `src/tests/mandatory-key.test.js` | C9 asserts `lines_budgeted` and `overage_lines_budgeted` from the measured files (305 lines, not the 800 the entries estimate) and the population sentence | R5, R7 |
| `src/tests/always-load-census.test.js` | the criterion-8 fixture budget goes from 262 to 280 lines; the hash pin names 13.57.0 | its always-load files measure 13 lines against 9 estimated |
| `src/tests/wo-2026-12-01-04-log-and-budget.test.js` | the boundary reserve goes from 245 to 244, and the 245 edge is asserted demoted | the fixture's cooking module is 401 lines on disk, estimated 400 |
| `scripts/verify-wo-2026-12-02-03-mutations.mjs` | the hash-pin pattern names 13.57.0 | otherwise the pattern matches no test |

## Verification

**The connector suite** (`tools/cc_suite.mjs`, per file):

| Version | Files | Tests | Pass | Fail | Skipped |
|---|---|---|---|---|---|
| 13.56.0 | 83 | 1457 | 1396 | 44 | 17 |
| 13.57.0 | 85 | 1476 | 1415 | 44 | 17 |

- **+19 executed:** module-files 38 to 43 (R11 two, R1(c) three), the new budget test file 6, the new removal test file 8.
- **No file lost a test.** The 44 failures are the same names before and after.

**`scripts/verify-wo-2026-12-13-01-mutations.mjs`: 27/27 red, controls green.**

**Every other verifier in `scripts/` gives the same result on 13.57.0 as on 13.56.0**, including the pre-existing non-greens:
- module-files WO-R5;
- tenax-2026-10-15 at 27/47;
- tenax-2026-10-17-03;
- the 11-30-02 and 12-01-01 controls, which skip without their fixtures.
