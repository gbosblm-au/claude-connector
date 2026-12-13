# claude-connector 13.60.0

WORK-ORDER-2026-12-14-01, revision 2, "the admission gate and what selection is
actually doing". First pass under R9: R1, R2, R4, R6, R7 and Part L (R10, R11,
R12). R3 and R5 change what is scored and ship separately in 13.61.0, so R1 is
measured alone (P7). Previous release: 13.59.0. No gateway change: Gateway
2.432.0 stays as deployed.

Brian's decisions, 2026-12-14:

- Option 1 on the admission gate: association does not admit. AGREED.
- O1, the R5 wording for book_reading. AGREED (13.61.0).
- O2, co_load and weak_co_load keep admitting. AGREED.
- O4, the 40,000 always-load policy ceiling. REMOVE THE CEILING.

## Read before anything changed

- **F1 holds.** `guaranteed_seed` is 10 in DISPATCH_CONSTANTS, as Part B's
  arithmetic assumes.
- **Part C's implementation note rests on a premise the code does not
  support.** It says a candidate whose `admitting_layer` is layer2 is exactly
  one whose only route was tag web. In 13.59.0 that is not true, for two
  reasons:
  - Layer 3 (`co_load`, `weak_co_load`) and the learned linkages skip any
    module already in the map. Tag web runs first, so a module that is both a
    tag-web arrival and a declared `co_load` of an admitted module was
    recorded only as layer2.
  - Layer 4 (`requires`) does reach modules already in the map, but
    admittingLayerOf ranks layer2 ahead of layer4.

  A filter on `admitting_layer === 'layer2'` would therefore have dropped
  modules that Part C's own table says admit (declared co_load and requires,
  kept by O2). It would also have kept everything that only arrived *through*
  a tag-web arrival's co_load or requires, which is the closure Part B
  describes. What is built is Brian's decision itself rather than that note:
  tag web never creates a candidate.
- **R7 was already met.** The summary line has carried `scored_text`, with
  `query_chars` and `context_hint_chars`, since 13.59.0. This release adds a
  test that pins it.
- **R7, the truncation question, is established.** It was measured only; the
  gateway is not changed.
  - Gateway 2.432.0 `routes/ti-chat.js` sets `compileQuery` to
    `_latestContent.slice( 0, 400 )`: the first 400 characters of the latest
    user message.
  - `fetchCompiledSkill` sends `context_hint: query.slice( 0, 120 )`.
  - So the scorer sees at most 521 characters, and the hint is the first 120
    of those again.
  - The room and dialogue compiles send their hint, or the literal 'room
    conversation' or 'dialogue'.
  - The client gateway (ts-client-gateway 5.304.0) does not call the compile.
    Its `context_hint` is for memory.

## R1 and R2: association does not admit

- **Tag web is computed and not merged.** `layer2TagWeb` runs over the same
  candidates as before (layer 0, layer 1 and the person prior). Its arrivals
  are not added to the map, so none of them seeds an adjacency, a dependency
  or a learned linkage.
- **One gate, in one place.** `applyAdmissionGate` runs once, in
  `compileSkill`, after the candidate map is complete and before
  `layer5Budget` (P3). Each tag-web arrival is either:
  - **raised:** another route admitted it, so its total becomes the larger
    score. Tag web still breaks ties in `rankForAdmission` and still appears in
    `tag_web_sources`.
  - **dropped:** tag web was its only route. It is kept in
    `selection_record.admitted` with `dropped_as: "association_only"`,
    `admitting_layer: null`, `loaded: false`, `demoted: false` and its
    contributions.
- **`ADMISSION_RULES` is exported, frozen, beside DISPATCH_CONSTANTS.**
  - It names six admitting routes in precedence order: layer0, layer1,
    person_prior, layer3, layer4 and learned_linkage.
  - Tag web is listed under `does_not_admit`, with its reason.
  - `admittingLayerOf` reads ADMISSION_RULES and nothing else. It never returns
    layer2, and it returns null for a module that no route admitted.
- **The record shows what the gate did.** It carries
  `selection_record.admission_gate`, with:
  - `pool`;
  - the dropped ids;
  - `not_reached_via_dropped`: modules that 13.59.0 would have pulled in
    through a dropped arrival, each with its source (measurement only, P6);
  - `raised_by_tag_web`.
- **The summary line changes.**
  - `admitted_pool` is the pool past the gate.
  - New fields: `arrived`, `dropped_association_only` (count, ids, why,
    `not_reached_via_dropped`), `protected_by_rule` (R6) and `conditions`
    (R4).
- **A loaded module never reports the tier `tag_web`.**
- **Unchanged:**
  - every value in DISPATCH_CONSTANTS (P1, C8);
  - what protects (P4, C9). Protection still reads the module's own layer-1
    score, so a total raised by tag web protects nothing;
  - DISPATCH_RULES.json (P2).

## R4: the condition detector names its evidence

- **What it returns.** `detectTriggerConditions` now returns
  `[{ condition, matched }]`, in TRIGGER_CONDITIONS order, where `matched` is
  the span or spans that met the test.
- **The tests are the 13.59.0 tests, unchanged.** "read the file" still fires
  book_reading in this release (R5 is 13.61.0), and now says that "read" did
  it.
- **The log line.** It reads `conditions detected: book_reading on "read";
  ...`, or `none fired`.
- **Where the evidence goes.** `conditions_detected` keeps its shape for its
  consumers (server-http.js, brain-scan-trigger.js, selection-telemetry.js).
  The evidence is `condition_evidence`, which is on the result and in the
  selection record.

## R6: the protected set by rule

- **A new line.** `[compile] protected by rule {...}` follows the summary
  line on every compile and recompile.
- **What it gives.** The count for each rule, with the ids for
  high_confidence and person_prior, the two that are earned rather than
  declared.
- **Nothing protects differently.**

## Part L: the always-load ceiling is removed (R10, R11)

- **In the connector.** `skill_consistency_audit` C-E and the every-run
  `always_load_aggregate` no longer compare to a figure.
  - `token_ceiling`, `headroom_estimated_tokens`,
    `over_ceiling_estimated_tokens`, `ceiling_kind`, `ceiling_basis` and
    `ceiling_source` are removed.
  - `SKILL_ALWAYS_LOAD_TOKEN_CEILING` is no longer read.
  - The summary sentence ends with the estimator.
  - C-E is named "Aggregate always-load size".
- **The measurement stays (R11, P9).** The audit still reports bytes,
  estimated tokens with the estimator named, the module count and each
  module. The every-run aggregate now carries the per-module breakdown too.
- **The scripts.** `wo-2026-12-12-06-live-check.mjs` reports no overage, and
  `wo-2026-12-13-01-remove-module.mjs` drops `token_ceiling`.
- **The prose.** skill-occupancy.js's header no longer describes the figure
  as a live counter.
- **Nothing that loads changes (C13).** Checked by compiling 13.59.0 and
  13.59.0 plus only the R10 files on 14 like-for-like queries: the records
  are identical. In the suite, the compile's loaded set does not change when
  `SKILL_ALWAYS_LOAD_TOKEN_CEILING` is set, and skill-modular.js does not
  import the audit.
- **No new always-load modules (P10).**

### The volume: `scripts/wo-2026-12-14-01-ceiling-search.mjs` (R10, R12)

CORE.md and the module files live on the volume, not in this package. Run it
after deploying:

    npm run wo-2026-12-14-01:ceiling-search -- --volume /data/skill/ava --json ceiling-search.json

**The derived search.**
- **Its patterns.** Every spelling of the figure (40000, 40,000, 40_000,
  40 000 and 40k, matched whole), the environment variable, "headroom", and
  an always-load near ceiling, budget, cap or limit.
- **Its scope:**
  - every text file on the volume, the ledger excepted;
  - the connector's own `src/` and `scripts/`;
  - the C-E audit output;
  - the compile output, on a temporary copy.
- **Each hit is marked.** It is `named` (one of the two places the order
  named) or `finding`. Connector hits are also categorised as runtime, script,
  test, verifier or search_tool. The full set is reported (C11).

**C13 on the live volume.** The loaded set is compared with the variable unset
and set to 1. A non-empty diff exits 5.

**R12 is a dry run by default.**
- **What the dry run shows.** It prints the telemetry paragraph as it is and
  as it would be. It also names any sentence of the replacement that the
  paragraph already holds.
- **`--apply-r12` writes it.**
  - It replaces only the quoted sentence, and only if that sentence occurs
    exactly once (whitespace-normalised).
  - It takes a backup, writes atomically, re-reads and verifies, and restores
    the backup on failure (exit 6).
  - It appends one module ledger line.
- **Nothing on the live volume has been written by this build.**

## Tests

- **New: `src/tests/wo-2026-12-14-01.test.js` (26).**
- **CHANGED, each marked in the file:**
  - **wo-2026-12-13-03.** Four tests: the tag-web neighbour is dropped, not
    admitted or demoted; F4 counts 0; the summary keys; "none fired".
  - **wo-2026-12-02-04.** `FULL_13_60_0_CHANGED`, measured by running both
    versions on that volume:
    - three queries lose exactly their tag-web-only module, and each names it
      as dropped;
    - the other three are byte-identical to 13.50.0.
  - **The ceiling pins:** mandatory-key, module-files,
    module-integrity-wo-2026-11-21-01 (R17), wo-2026-12-12-06-live-check and
    wo-2026-12-13-01-budget.
  - **always-load-census.** The hash pin names 13.60.0's hashes for
    skill-modular.js and skill-occupancy.js.

## Mutation verifiers

- **New.** `scripts/verify-wo-2026-12-14-01-mutations.mjs`: 25 of 25 red,
  controls green.
- **CHANGED, re-targeted:**
  - **wo-2026-12-02-04 D1, "a full compile's selection changes".** The old
    mutation removed the tag-web merge, which 13.60.0 removes by design. The
    new mutation merges the arrivals back in at the gate.
  - **wo-2026-12-13-03 R6.** The probe is now the pure rankForAdmission check
    (wo-2026-12-02-04 criterion 5).
  - **wo-2026-12-13-03 C19.** The probe is now a module admitted by co_load
    whose total tag web raised to 5.
  - **wo-2026-12-13-03 C18 and R31.** The anchor texts follow the new lines.
- **The rest match 13.59.0 exactly.** Every other verifier's output is
  identical to the 13.59.0 run, including module-files at 74 of 75 (WO-R5 was
  red before and is red after) and tenax-2026-10-15 at 28 of 47.

## Verification

**The full suite** (node --test, per file, on every `*.test.js` and
`*.test.mjs` in the tree):

| | Files | Tests | Pass | Fail | Skipped |
|---|---|---|---|---|---|
| 13.59.0 | 98 | 1661 | 1603 | 41 | 17 |
| 13.60.0 | 99 | 1687 | 1629 | 41 | 17 |

- **+26 executed**, all in the new file. Every other file has identical
  counts and identical failure names.
- **The 41 failures are 13.59.0's, carried.** Their file-level causes
  include missing native modules and environment assumptions in memory,
  voice and self-model tests.

**Cross-version (C9, C13).** On 14 compiles (7 queries, with and without a
token ceiling) the protected set and the conditions are identical to
13.59.0's.

## Acceptance criteria (first pass)

| | Status |
|---|---|
| **C1** f4_query.count is 0 | Pinned. It is structural: no admitted record can carry layer2. |
| **C2** no candidate admitted on tag web alone | Pinned |
| **C3** layer1 and tag web: admitted at layer1 | Pinned, with the co_load and requires cases the premise missed |
| **C4** pool reported with dropped ids and contributions | Pinned |
| **C5** keyword substrings | 13.61.0 |
| **C6** each condition names its span | Pinned |
| **C7** the five witness strings | 13.61.0 |
| **C8** DISPATCH_CONSTANTS unchanged | Pinned |
| **C9** protected set unchanged | Cross-version probe and test |
| **C10** seed, constants, dispatch_rules_unread | Pinned |
| **C11** the figure appears nowhere as a constraint | Pinned in the connector. **The volume is UNVERIFIED** until the search script is run there. |
| **C12** the aggregate is reported without headroom | Pinned |
| **C13** zero loaded-set diff | Cross-version on fixtures. **The volume is UNVERIFIED** until the script's C13 is run there. |

## Not done here

- **R8, the census, is not code.** Each loaded module is judged against a
  specific sentence of the session's work. It is Ava's to run on the current
  compile as the baseline, and again on the first compile after 13.60.0.
- **F2, F3 and F5 are live measurements.**
  - **F2.** The pool after R1 on the live volume is in the first compile's
    summary line (`admitted_pool`, `arrived`, `dropped_association_only`).
  - If the pool is still above 100, co_load comes back to Brian (O2).
- **R12 is not applied.** Brian sees the dry run first.
- **Queued, knowing: `layer2TagWeb` gives an arrival the score of its first
  source, not its highest.** It skips a module already added by an earlier
  source, so the arrival's score depends on candidate order. This predates
  13.60.0. After R1, tag web only raises the totals of admitted modules, so
  this affects tie-breaking only.
