# claude-connector 13.62.0

WORK-ORDER-2026-12-14-02, "the identity that should not be a variable".
Previous release: 13.61.0. Companion release: Gateway 2.433.0, which changes
no runtime behaviour and can be deployed before or after this one.

This release covers:

- **Part A**, the identity;
- **Part B**, the R12 tool and the residue search;
- **the read-only census for Part C** (C-R6, C-R8);
- **D-R3**, compile timing.

It changes nothing that loads. Part C's one selection change (C-R4) is
13.63.0, which ships after this release is measured (D-R1, Part H).

Brian, 2026-12-14: "CLIENT USER ID should be provided by the gateway not set
as a variable. A single tenant may have multiple users so hardcoding a
variable will break the functionality. We need to fix the logic so the
Tenant-user combination that is pushed from the Gateway is used in this
reference."

## Part A: the identity

### Read before anything changed (A-R3, A.3)

**The derived search.** Every path that reaches the gateway's `/memory`
routes was searched for: importers of `wp-memory.js`, `tools-memory/index.js`
and `utils/callContext.js`; every `wpFetch(` call; every fetch to a `/memory/`
path. It found:

- **Nine memory-tool call sites** in `wp-memory.js`: `memory_write` (three:
  `/stats`, `/list` and `/upsert`), `memory_read`, `memory_search`,
  `memory_delete`, `memory_list`, `memory_get_session_context` and
  `memory_recheck_due`.
  - Each runs inside the scope `dispatchToolCall` opens with
    `runWithCallContext`.
  - On a gateway call (`POST /tool-call`), that scope holds the gateway's
    `{ tenant_id, user_id }`.
  - On a direct MCP call it holds nothing.
- **`getWpMemoryHealthSnapshot`, a tenth call site** (`/stats`). It had two
  callers, neither carrying any per-call context:
  - **the boot** (`initMemorySubsystem`), which skipped it when no account
    resolved;
  - **every `/health` request** (both readers in `server-http.js`).
- **`scripts/wordpress-memory-census.mjs`**, an operator CLI. It takes its
  account as `--user N` or from the variable.

**The falsifier holds.** The logged failure, "[memory] health snapshot failed:
Tenant memory refused: no account is named ...", comes from the `/health`
readers. That is a probe with no legitimate per-call context, not a memory
call. So the repair for it is A-R5 alone, and it is not forced into the A-R4
shape. A-R2 and A-R4 still apply to the nine real call sites.

**Found in the same read (a pre-existing fault).** `server-http.js` wrapped
the snapshot as `async () => ...` and both `/health` readers used the result
as a value. So `/health`'s `memory` field was an unresolved Promise
(serialised as `{}`), its `snapshot.healthy === false` check could never
fire, and each `/health` request also fired the refused stats call.

**The compile path is the working reference and is untouched (A-R6, P2).**
`resolveSessionIdentity` (`src/tools/ti-tools-client.js`) and its use at
compile (`layerZeroFor` in `skill-modular.js`) are unchanged. Memory does not
use it, deliberately:

- **What the two share.** Its first priority is the same gateway context
  memory reads.
- **Where they part.** Its lower priorities (the tool's own arguments, the
  process-wide session user, and `TS_TENANT_ID`) are right for labelling a
  compile and wrong for choosing whose memory rows to read or write.
- **What memory has instead.** The per-call resolver in `callContext.js`
  existed before this order (13.41.0). It is tightened, not duplicated.

### Changed

**A-R1, P1: the account variable is removed.**
- `callContext.js` reads no environment variable.
- The variable is gone from `config.js`, `.env.example`, the boot lines, every
  refusal message and the census script, which now takes `--user N` only.
- The derived search over the connector, Gateway 2.433.0 and ts-client-gateway
  5.304.0 finds it in no live file. It remains only in the versioned
  13.41.0 changelog and delivery record and in the gateway's history records.
- Tests that set it now set it only to prove it is ignored. They assemble its
  name at run time, so the search finds no source line.

**A-R2: the identity is the gateway's (tenant, user) pair, and nothing else.**
- `resolveMemoryUserId(caller)` needs the call's gateway context to name both
  a tenant and a positive whole-number user.
- `wpFetch(path, options, caller)` resolves the identity first, before the
  gateway configuration is read.
- Each of the nine call sites names its tool as the caller.
- The gateway still checks the user against the api key's tenant (2.277.0).

**A-R4, P6: a call that resolves to no identity is refused here.** Nothing
is sent. There are two named codes:
- `MEMORY_IDENTITY_UNAVAILABLE`: no context, or a context with no tenant or
  no user.
- `MEMORY_IDENTITY_INVALID`: a `user_id` that is not a positive whole number.

The refusal names its caller and ends "Refused in this process before any
request: nothing was sent to the gateway." So it cannot be read as a gateway
fault. `memory_write` reports it as itself, not as `MEMORY_GUARD_UNAVAILABLE`
(it used to be wrapped in that).

**A-R5: the boot check is reclassified.** `getWpMemoryHealthSnapshot` is
replaced by `probeGatewayReachability`:
- **What it does.** It makes one `GET <gateway>/health/live`. That is the
  gateway's unauthenticated liveness route, so it sends no api key and calls
  no memory route (A-R2).
- **What it says it did not verify:** the api key or the tenant it names, any
  account, and any memory row, count or fold version.
- **The boot** logs `[memory] gateway reachability probe (not a memory health
  check: it names no account): ...`. The store line says the account is the
  tenant and user the gateway sends with each call, and that none is
  configured.
- **`/health`** reads the boot probe without a call. The snapshot is
  synchronous, which fixes the Promise. The gateway store's check is named
  `memory_gateway_reachability` and fails (non-critical) only when the probe
  did not get an answer. The SQLite store keeps its `memory` check.
- **A consequence, stated.** The boot no longer reports the visible row count
  and fold versions (13.59.0 M5), because those were read under an account
  and the boot has none. The gateway reports them per account.

## Part B: the residue of WORK-ORDER-2026-12-14-01

### B.1: R12 (`scripts/wo-2026-12-14-01-ceiling-search.mjs`)

**Fault one, as the order states it, is not in the code.**
- The 13.60.0 tool already substituted in place: prefix, then the
  replacement, then suffix, with the quoted sentence cut.
- A new test pins that, and a mutation that inserts the replacement beside
  the sentence turns it red.
- The dry run's duplicates are explained by fault two alone. The 13.60.0
  replacement began with the paragraph's first sentence ("Measurement is
  wanted") and ended with its last ("The report is read-only.").
- **This build cannot see the live printout.** If it shows the quoted
  sentence surviving, that is a different fault, and it should come back
  with the printout.

**What was missing is the safeguard.** 13.60.0 named duplicates and would
still have written. Now:

- **B-R2.** The replacement is the corrected sentence, verbatim from the
  order.
- **B-R1, B-R3, B-R4, P8.** `planR12` returns `safe` and `refusals`.
  - Nothing is written unless `duplicates_after_replacement` is empty, the
    substitution is in place, and the original paragraph's first and last
    sentences would each occur exactly once.
  - Otherwise `--apply-r12` exits 8 and writes nothing.
  - The dry run says whether an apply would be refused, and why.
- **P3, B-R7.** `--apply-r12` also needs `--ruling "<Brian's ruling>"`, and
  the ruling must name `meta-dispatch-immutability`. Without it the tool
  exits 7. The ruling is quoted in the report and the ledger line.
- **B-R3.** After writing, the paragraph is read back from the file, quoted
  in the report (`read_back_paragraph`) and checked again. A failure
  restores the backup (exit 6).

**Not run here.** R12 has not been applied: there is no ruling (O1, P3), and
this build has no access to the volume.

### B.2: the residue search (`scripts/wo-2026-12-14-02-residue-search.mjs`, new, read-only)

**B-R5.**
- **What it searches.** A second derived search for the figure over every
  module body, CORE.md, PERSONALITY.md and every manifest input:
  MANIFEST.json, MANIFEST_APPEND.json, DISPATCH_RULES.json and the
  fragments.
- **What it reports.** The full set of hits, each with:
  - `compile_input`: CORE.md, PERSONALITY.md, a manifest input, or an
    `always_load` or `mandatory: true` module body;
  - `named_by_order`: the four modules and MANIFEST_APPEND.json the order
    named (P7).
- **What it counts.** The named and not-named totals.

**B-R6.** Each hit is classified as constraint, history or unclassified, by
a stated rule. The rule is heuristic and by line. Every hit is listed, so a
person reads each before anything is corrected. Nothing is corrected by this
script:
- B-R6's corrections wait for O1;
- meta-dispatch-immutability waits for Brian's separate ruling (B-R7, P3).

**B-R8.** It passes only when no constraint or unclassified hit of the figure
is in a compile input. On the live volume it is NOT MET until the
corrections are made.

**A-R1 on the volume.** The same run searches every text file on the volume,
this connector, and any `--also` tree (the gateway, the client gateway) for
the removed identifier. It reports live hits and history hits separately.

## Part C census and D-R3 (measurement only)

- **C-R6.** `scripts/wo-2026-12-14-02-selection-census.mjs` (new, read-only)
  reads the `[compile] admitted` lines the connector has logged since
  13.59.0.
  - Per compile it reports the earned-score histogram of the admitted set
    (dropped arrivals apart), the count by admitting layer, and the lexical
    admissions at exactly `lexical_admit`.
  - It reports whether at least five compiles were read.
  - Because the lines come from logs, the census runs on compiles that carry
    none of Part C's changes (Part H).
- **C-R8, C-R9.** The same script counts the merged manifest's declarations
  of `triggers.regex`, `triggers.subjects` and `task_class`. It reads from
  `layer1Score`'s own source which of them the scorer reads: regex and
  subjects yes, task_class no. Nothing is scored differently.
- **D-R3.** The compile result and the summary line carry
  `timing: { compile_ms, not_reached_measure_ms }`.
  - **What the second figure is.** The share of the compile taken by the
    not-reached measurement (WORK-ORDER-2026-12-14-01). It is 0 when
    nothing was dropped.
  - **A local reading.** On a synthetic 287-module volume (37 guaranteed,
    a dense tag web; 10 compiles), the median `compile_ms` was 14.2 and the
    median `not_reached_measure_ms` was 0.46 (3.8%).
  - **That is not the live figure.** The live one is on every summary line
    from this release. Nothing is optimised speculatively.
- **C-R7, P4.** No threshold, multiplier or seed moves.

## Tests

- **New: `src/tests/wo-2026-12-14-02.test.js` (22).**
- **CHANGED, reconciled by name** (the counts per file are unchanged, and
  every name below maps one to one):
  - **memory-user-forwarding (14 names, 7 renamed or replaced):**
    - "with no per-call user, [variable] names the account" becomes
      C-CONN-USER-NO-VARIABLE (inverted: refused);
    - "the per-call user wins over [variable]" becomes "the gateway
      context's tenant and user name the account";
    - C-CONN-USER-REFUSE, -MALFORMED and -GATEWAY-NO-USER keep their ids
      with new expectations;
    - "a malformed [variable] is refused" becomes C-CONN-USER-NO-TENANT;
    - "outside any call scope ..." is renamed.
  - **wo-2026-12-13-03-memory (8 names, 2 renamed).** The boot lines and the
    boot init test, now for the reachability probe.
  - **memory-tiered-passthrough, memory-capacity, memory-write-guard.** The
    calls run inside a gateway context; no names change.
    - memory-capacity and memory-write-guard cannot run in this build, where
      `better-sqlite3` is missing. That is baseline-red, carried.
    - With `better-sqlite3` installed in scratch copies only (not shipped),
      they and `tools-memory/memory.test.js` ran 5, 19 and 19 tests, all
      passing, on both 13.61.0 and 13.62.0, with identical names.
  - **wo-2026-12-14-01.** The R12 expectations use the corrected sentence and
    a ruling.
  - **wo-2026-12-13-03.** The summary keys gain `timing`.
  - **always-load-census.** The hash pin names 13.62.0.

## Mutation verifiers

- **New: `scripts/verify-wo-2026-12-14-02-mutations.mjs`.** 26 of 26 red,
  controls green.
- **CHANGED: `verify-wo-iso-276-001-mutations.mjs`.** 12 of 12 red (it was 10
  of 10). The mutations that disabled or preferred the variable now
  re-introduce it, and each goes red. The refusal anchors follow the new
  resolver.
- **CHANGED: `verify-wo-2026-12-13-03-mutations.mjs` C-M3, "the fold versions
  are dropped".** It is replaced by "the reachability line stops saying what
  it did not verify", because the boot no longer reads fold versions (A-R5).
  32 of 32 red.
- **Every other verifier's output is identical to 13.61.0's.**

## Verification

**The full suite** (one process per test file):

| | Files | Tests | Pass | Fail | Skipped |
|---|---|---|---|---|---|
| 13.61.0 | 100 | 1698 | 1640 | 41 | 17 |
| 13.62.0 | 101 | 1720 | 1662 | 41 | 17 |

- **+22 executed**, all in the new file.
- **Every other file** has identical counts and identical failure names. The
  41 failures are carried.

## Acceptance, Parts A to D

| ID | Status | Evidence |
|---|---|---|
| A-R1 | **Met in source.** **Volume UNVERIFIED** | The derived search over the connector, Gateway 2.433.0 and ts-client-gateway: 0 live hits, 19 in versioned history. Run `residue-search` on the volume for its documentation |
| A-R2 | Met | The 9 call sites name their caller; identity is resolved before configuration; tests and mutations |
| A-R3 | Met | The search above. The two call sites the logs show (boot and `/health`) plus nine more, reported in full |
| A-R4 | Met | `MEMORY_IDENTITY_UNAVAILABLE` and `MEMORY_IDENTITY_INVALID`; caller named; "nothing was sent" |
| A-R5 | Met | Reachability probe with `not_verified`; `/health` check renamed; Promise fixed |
| A-R6 | Met | `resolveSessionIdentity` and its compile use are unchanged and pinned |
| A.3 | Reported | The falsifier held for the failing call: it was the `/health` probe |
| B-R1 | Met (it was already in place) | Test and mutation |
| B-R2 | Met in the tool. **Not applied** | Verbatim sentence; awaits Brian's ruling |
| B-R3 | Met in the tool. **Not applied** | Read-back quoted, ends checked |
| B-R4 | Met | Exit 8, tested |
| B-R5 | Tool met. **Live run pending** | `residue-search` |
| B-R6 | **Not met** | Classification is delivered; corrections await O1 |
| B-R7 | Met (gated) | `--ruling` naming the module, exit 7 |
| B-R8 | **Not met** until the corrections are made | The check is delivered |
| C-R1, C-R2, C-R3 | Not applicable to this build | Ava's audit; awaits O3 |
| C-R4, C-R5 | 13.63.0 | |
| C-R6 | Tool met. **Live run pending** | `selection-census --log` (five compiles or more) |
| C-R7 | Met | No constant moved; tested |
| C-R8 | Tool met. **Live run pending** | `selection-census --volume` |
| C-R9 | Met | Nothing scored differently |
| D-R1 | Met | C-R4 ships alone in 13.63.0 |
| D-R2 | Met | Wherever this record cites the live compile, it is marked confounded |
| D-R3 | Met (instrumented) | `timing` on every summary line |
| D-R4 | Recorded | A tag-web arrival takes its first source's score, not its highest. Unchanged |
| D-R5 | Stated | The person prior is honest and inert: `module_frequency` is not fed, so it reports `no_activations_recorded`, and nothing here changes that |

## Context, marked confounded (D-R2)

The order cites the first live compile on 13.61.0: 87 arrivals dropped,
loaded set 153 to 40, 195,164 tokens. That compile carried R1, R3 and R5 at
once, so its figures cannot be attributed to any one of them.
