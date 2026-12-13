# claude-connector 13.58.0

WORK-ORDER-2026-12-13-02, "R19 resolved, and three instrument fixes". It amends WORK-ORDER-2026-12-13-01 by addition. Everything in 13.57.0 still stands; nothing here touches the gateway (2.430.0 is unchanged).

Brian's instruction, quoted verbatim: "9: selfgov-self-calibration - please make the required edits"

Nothing here was run against the live volume, which this build cannot reach. MANIFEST_APPEND.json is not delivered: R1 is applied on the volume, from the live file, by a script, as 13-01's Prohibition 1 requires.

## Part A: selfgov-self-calibration's entry follows its body (R1, R2, R3, Part G)

**`scripts/wo-2026-12-13-02-entry-update.mjs`** (`npm run wo-2026-12-13-02:entry-update -- --volume /data/skill/ava`) changes three fields of that one entry and nothing else:

| Field | From | To |
|---|---|---|
| `version` | 1.0.0 | the body's frontmatter version, 1.1.0 |
| `line_count_estimate` | 65 | the body's line count, measured from the file (57); never written from expectation |
| `summary` | contains "adaptive activation (always-on vs stakes-triggered)" | that clause becomes "guaranteed every session (mandatory: true), with its activation condition deciding which responses the audit fires on, not whether the module is present"; the rest of the summary is kept |

It also bumps `manifest_append_version` by one minor version and appends a dated note quoting Brian's sentence word for word. `triggers`, `path`, `category`, `mandatory`, `tags` and `adjacency` are untouched, and `always_load` is not added (Prohibition 6).

**Before it writes, it checks:**
- **The live file reads and parses** (Part G, second falsifier). Otherwise exit 3.
- **The entry is in exactly the state the order describes**, or already finished (exit 0, nothing to do). Anything else is a third state and is refused (exit 3).
- **The body reads frontmatter version 1.1.0 and 57 lines** (C5). Otherwise exit 5, with what it measured. The body is read, never written: its sha256 is taken before and after, and must agree (R3, Prohibition 5).
- **Part G, first falsifier.** It searches MANIFEST.json, MANIFEST_APPEND.json, every fragment, DISPATCH_RULES.json and CORE.md for the id, and separately for "stakes-triggered", and names every hit that is not this registration.
  - **A registration of the id outside MANIFEST_APPEND.json is refused (exit 4).** MANIFEST.json and the fragments are merged first, so the compile would read that entry and this edit would change nothing it sees.
  - **Any other reference stops the write (exit 4)** until it has been read and `--accept-references` is passed. None is edited.

**Dry run by default.** `--apply` backs up, writes atomically and re-reads. It checks that the file parses to exactly the planned object, that every other entry and every other top-level key is unchanged (C4, compared entry by entry, not by byte count), and that the body's hash is unchanged. If any check fails, it restores the backup (exit 6).

**What it finds on the 1.5 copy (not the live file).**
- **One reference besides the registration:** `learned_linkages[3]` in MANIFEST_APPEND.json adds selfgov-self-calibration on three trigger patterns.
  - **It is inert.** `loadMergedManifest` (src/tools/manifest-fragments.js, lines 275 to 290) reads MANIFEST_APPEND.json's `modules`, `mandatory_for_triggers` and `tag_web`, and not its `learned_linkages`. The compile's learned linkages come from DISPATCH_RULES.json and the fragments' dispatch rules (skill-modular.js, lines 843 to 856).
  - **It is left as it is.** Brian's sentence authorises this entry, not that rule. It is reported so it can be removed by its own decision.
- **The run itself.** With `--accept-references` it writes 1.6: three fields of entry 15 changed, plus the version and the notes. Formatting is preserved, and the body's hash is unchanged.
- **Where the result is.** That result is in the evidence archive as REVIEW ONLY. It is the 1.5 copy plus R1, not the live file, and it must not be placed on the volume.

**Order with 13-01's removal.** The two scripts touch different entries and each bumps the version once, so they can run in either order.

## Part B: three instrument fixes

**R4. A module whose file cannot be measured.**
- **The fallback order.** It is charged its stated `line_count`, then its `line_count_estimate`, then 20. This has been `budgetLines`'s order since 13.57.0, and is now tested.
- **Every such charge is named in the compile's answer**, not only in a log line:
  - `budget_fallbacks`: one entry per candidate the budget charged without a measured file, with `id`, `basis` (`line_count`, `line_count_estimate` or `default`), `charged_lines` and `why` (file missing, empty or unreadable);
  - `budget_fallback_note`: the same in a sentence.
  - `hydrateLineCounts` returns `unmeasuredDetail`, the structured form of its misses. `budgetBasis` and `budgetFallbacks` are new and exported.
- **Tested both ways.** A missing file with `line_count` 120 and `line_count_estimate` 30, in a 100-line allowance, is charged 120 and demoted. The negative control, without `line_count`, is charged 30 and admitted. Each is named with its basis.

**R5. The gate's header states its blind spot.** Stub modules are written to the lengths their entries state, so in a stub fixture the measured lines equal `line_count_estimate` by construction.
- **What follows.** A stub run cannot detect estimate-versus-file divergence; only `--volume` can. A passing stub run is not evidence about it and must not be reported as such.
- **The output says so too.** Every gate report carries `estimate_divergence_observable` (false for a stub run).

**R6. One figure, with its population.**
- **Gate scope.** Every gate report carries `figures_scope`. A stub run says its protected-set figures are the subset in the MANIFEST_APPEND.json under test, not the live guaranteed set.
- **Notes state the whole figure.** Both over-ceiling notes on `protected_set` now give modules, measured lines, bytes and estimated tokens in the same sentence.
- **Correction.** The "about 1,027 lines" in the 13.56.0 report (DELIVERY-v13.56.0.json C9 and `finding_for_brian`) was that stub subset, counted by `line_count_estimate`. It was not the guaranteed set. The order gives the whole set, measured from the files, as 3,853 lines across 26 modules (15 always-load, 11 mandatory), 514,552 bytes, about 128,638 estimated tokens. That is the order's figure, quoted; this build has not measured the volume. The 13.56.0 record is left as shipped, and this is its correction.

## Changed outside the order's named files

| File | Change | Why |
|---|---|---|
| `scripts/wo-2026-12-13-01-remove-module.mjs` | `writeAtomic` is exported | The entry-update script reuses it rather than writing a second atomic writer |
| `src/tests/always-load-census.test.js` | The hash pin names 13.58.0 | skill-modular.js changed (CHANGED in the file) |
| `scripts/verify-wo-2026-12-02-03-mutations.mjs` | Its pattern names 13.58.0 | Otherwise it matches no test (CHANGED in the file) |

## Verification

**The connector suite** (`tools/cc_suite.mjs`, per file):

| Version | Files | Tests | Pass | Fail | Skipped |
|---|---|---|---|---|---|
| 13.57.0 | 85 | 1476 | 1415 | 44 | 17 |
| 13.58.0 | 86 | 1489 | 1428 | 44 | 17 |

- **+13 executed**, all in the new `src/tests/wo-2026-12-13-02.test.js`.
- **No other file changed its counts.** The 44 failures have the same names before and after.

**`scripts/verify-wo-2026-12-13-02-mutations.mjs`: 19/19 red, controls green.**

**Earlier verifiers:** see DELIVERY-v13.58.0.json.
