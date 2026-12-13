# claude-connector 13.59.0

WORK-ORDER-2026-12-13-03, "the ceilings, the store and selection", with
Amendment 1 (the memory store, which supersedes Part E0) and Amendment 2
(Part F, the seeded protection problem, which supersedes Part F). Previous
release: 13.58.0. Companion release: Gateway 2.432.0, which must be deployed
first.

Brian's rulings, 2026-12-13:

- `max_compiled_tokens` is 700,000.
- Tokens are charged on DeepSeek's published ratio, 0.3 tokens per English
  character.
- Memory moves to the gateway's Postgres, and the WordPress client is retired.
- Demotion ranks by earned score, then total score.

## What was found before anything changed

These were read in 13.58.0 before any edit was made.

- Only the line budget demoted. `max_compiled_tokens` was reported and never
  enforced, so the order's premise B1, that the token ceiling was binding, did
  not hold.
- Demotion ran in candidate order, not score order, so R6's falsifier fired.
  Part J (the sort) was therefore fixed first.
- The guaranteed seed is 10, as read in skill-modular.js.
- Protection for high confidence already reads only the module's own layer 1
  score, at or above 5. An inherited score never protected anything, so
  Amendment 2's repair P1 already describes the code.
- Adjacency adds a flat 0.7 (co_load) or 0.3 (weak_co_load). It is not a
  multiple of the source's score.
- No code reads four DISPATCH_RULES.json sections: `layer1_scoring`,
  `layer2_tag_web`, `layer3_adjacency` and `layer5_budget`. The numbers are
  constants in skill-modular.js. `session_type_profiles` and
  `mid_session_auto_expansion` are also read by no code, and no
  `detect_session_type` exists.
- `fire_count` on learned linkages was never written. It was set to 0 when a
  linkage was created and never incremented.
- The gateway scores at most 521 characters: the first 400 of the latest
  message as the query, plus the first 120 of those again as the context hint.
  The pasted manifests were never scored, so R24's falsifier fired. R23 is
  corrected in the parent order (R45).
- Owner mode sent `memory_*` to WordPress (`AVA_MEMORY_WP_URL`), which the
  gateway's recall surface does not read. The gateway's `/memory/*` router is a
  drop-in for it.

## Parts C, D and J: one ceiling, tokens

- **The line test is gone** (R2, route (b)). `resolveLineBudget`,
  `budgetLines` and `budgetBasis` are removed. No `budget.*_lines` key and no
  frame lane changes a compile. The keys stay in MANIFEST.json (P4).
  `scripts/wo-2026-12-13-03-budget-update.mjs` reports them as not read.
- **The estimator is named before the ceiling moves** (R8, R10).
  `skill-occupancy.js` charges `ceil(chars x 0.3)` (`TOKENS_PER_CHAR = 0.3`)
  and also reports `ceil(chars / 4)` as `tokens_quarter`, which counts about a
  fifth fewer. Both bases appear on every occupancy line (R9).
- **The ceiling** (R7, R11). `COMPILE_TOKEN_CAP_DEFAULT` is 700,000, with its
  arithmetic in `COMPILE_TOKEN_CAP_ARITHMETIC`: DeepSeek V4's 1,000,000-token
  window, less 300,000 held for the largest reply (maximum output 384,000)
  and system overhead. A manifest figure still wins, and its note is read.
  The fixed assembly is CORE, PERSONALITY and the self-check, now measured.
  What the ceiling leaves after it is the specialists' allowance, and that is
  the only ceiling on specialists. The 40,000 always-load figure
  (`SKILL_ALWAYS_LOAD_TOKEN_CEILING`) is untouched (R12).
- **Demotion by score** (R6, Part J). `rankForAdmission` sorts by earned
  score (descending), then total score (descending), then candidate order.
  Protection is unchanged: always_load, then mandatory, then high confidence
  on the module's own score, then the person prior. A protected set over the
  ceiling is returned whole and flagged; nothing is cut part-way.
- **The demotion line** (R4, R35, R36, R37).
  `[compile] N module(s) demoted by the token ceiling: ...` names the
  ceiling and the occupancy on both bases, and lists no ids. Each demotion is
  logged as data: `skill-modular: demoted <id> {ceiling, score_earned,
  score_total, charge_tokens, used_tokens, allowance_tokens}`.
- `budget_fallbacks` is re-based. A module whose file cannot be measured is
  charged 0 tokens and named with the reason.

## Part E: PROFILES.md and Layer 0

- **The compile reads no profile** (R13, C8, C9). The only thing it took
  from PROFILES.md was the module-frequency table. Layer 0 now reads that
  from the gateway (`/ti-tools/module-frequency`, built from
  `self_model.module_activations`) for the session's tenant and user, which
  Gateway 2.432.0 sends.
- **One Layer 0 line** (R14 to R20). `skill-modular: layer0 person prior:
  ...` names one state from a closed set: `active`,
  `no_activations_recorded`, `below_min_sessions`, `none_over_threshold`,
  `disabled_by_env`, `disabled_by_config`, `no_identity`,
  `gateway_unconfigured` or `read_failed`. An empty read says "no activations
  recorded", and a flag that is on with nothing to act on is reported as
  enabled-but-empty. The old "prior injected" line is gone.
- **profile_read reads Postgres only.** If the gateway cannot answer, the
  read says why and returns no content. On a 404 it returns `existing: false`.
  It no longer falls back to PROFILES.md or seeds from it.
- **profile_write_person** refuses with NOT WRITTEN when Postgres is skipped.
  It rewrites PROFILES.md as an export only after a Postgres write succeeds
  (R21). `skill_audit` no longer lists PROFILES.md.

## Amendment 1: the memory store

- `memory_*` always goes to the gateway's `/memory` route (`getGatewayConfig`).
  `getClientMode` and `getWpConfig` are removed.
- The boot lines name the store: `[memory] store=gateway-postgres`, the table,
  the visible row count, and the rows per fold version. When
  `AVA_MEMORY_WP_URL` is still set, a further line marks WordPress DEPRECATED
  (M5). The WordPress ping is gone.
- `src/tools/avaMemorySync.js` and the three `ava_memory_*` tools are removed
  (M4). The WordPress store itself is not touched (M7).
- New `scripts/wordpress-memory-census.mjs` (M2, C-M5) is read-only on both
  stores. It counts what WordPress holds that the gateway does not.
- `MEMORY_ENABLED` is true with `MEMORY_AUTH_TOKEN`, or with both
  `TS_TENANT_GATEWAY_URL` and `TS_CLIENT_API_KEY`.

## Amendment 2 and Part G: the selection record

- **One machine-readable line of the admitted set** (R39, C17). `[compile]
  admitted {...}` gives one record per admitted module: `module_id`,
  `score_total`, `score_earned`, `score_inherited` with each contributor and
  its layer, `admitting_layer`, `protected` with `protection_rule`,
  `reachable_via_co_load` and `tag_web_sources`.
- **One summary line** (C18). `[compile] summary {...}` gives the path, the
  ceiling that bound, tokens on both bases, lines, the admitted pool,
  loaded, demoted, protected, guaranteed and high-confidence counts, the
  scored-text length and sha256 (C13), the seed as read (C20), the F4 query
  count against the protected total, the person-prior state, and the
  DISPATCH_RULES sections that no code reads.
- **fire_count is written** (R30, C16). Each file-rule linkage that fires
  increments `fire_count` and sets `last_fired_at` in DISPATCH_RULES.json,
  with a ledger entry. The write never throws.
- Nothing changes seeding, the seed, a threshold or a multiplier (R38, C27).

## Scripts

- New: `wo-2026-12-13-03-budget-update.mjs` (R1, C1, C5),
  `wordpress-memory-census.mjs` and `verify-wo-2026-12-13-03-mutations.mjs`
  (32 mutations, 32 red, controls green).
- CHANGED: `mandatory-load-gate.mjs` and `wo-2026-12-12-06-live-check.mjs` work
  on the token ceiling and name the line keys they no longer read.
- CHANGED verifiers, each re-targeted at the 13.59.0 code and marked CHANGED:
  tenax-2026-10-24-02 (5 obsolete lane mutations, now 2), wo-2026-12-02-04,
  wo-2026-12-12-04, wo-2026-12-12-05, wo-2026-12-12-06, wo-2026-12-13-01 and
  wo-2026-12-13-02. Each shows every mutation red with controls green.

## Tests

- New: `wo-2026-12-13-03.test.js` (21) and `wo-2026-12-13-03-memory.test.js`
  (6, against stub gateway and WordPress servers).
- CHANGED, each with a CHANGED 13.59.0 comment:
  - always-load-census: the hash pin.
  - compile-occupancy, with a regenerated wire fixture.
  - frame-lane: 4 tests, now 2.
  - mandatory-key, mandatory-load-gate and module-files.
  - profiles-postgres: 17 tests, now 18.
  - skill-budget-guard: same count, now charged in tokens.
  - wo-2026-12-01-04-log-and-budget: 7 tests, now 6. Criteria 5 and 6 are
    reversed by this order and now share one test.
  - wo-2026-12-02-04, wo-2026-12-12-06-live-check, wo-2026-12-13-01-budget
    and wo-2026-12-13-02.

## Known, not fixed here

- `modules_loaded` lists a module whose file is missing. This predates
  13.59.0.
- With the line ceiling gone and the ceiling at 700,000, modules that 13.58.0
  demoted on lines now load. That is the intended consequence of R2 and R7.
- Two compiles finishing at the same moment can lose a `fire_count`
  increment, because there is no file lock.
- The order's confidence ladder is not implemented anywhere.
- The gateway's module-draw `reportCeiling` still reports a line ceiling.
