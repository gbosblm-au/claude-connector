# claude-connector 13.56.0

WORK-ORDER-2026-12-12-06, "the mandatory key and a budget that was never production". It implements Brian's ruling A1, 2026-12-13: "Honour it." It touches nothing in Gateway 2.429.0 (no gateway release) and nothing in `MANIFEST_APPEND.json` 1.5, which already reads 1.1.0 and 56 for `rapport-integration-dispatch` (R14). Nothing listed in R16 is touched.

## The ruling, implemented (R6, R7, R8)

**R6: `layer0Mandatory` reads `"mandatory": true`.** In `src/tools/skill-modular.js` it now admits an entry carrying the key with the same effect as `always_load`:
- the module is admitted on every compile;
- it is tier 1 in `layer5Budget`, so the line budget never demotes it.

What the change is not:
- **It reads the key that is there.** Nothing is copied into `always_load` in either manifest (Prohibition 1).
- **Only the boolean counts.** `true` admits the module; a string `"true"` does not.
- **The function is exported** for its pure test (C8).

**R8: the eleven ids that become guaranteed.**

| | |
|---|---|
| meta | meta-tenax-tool-priority, meta-gemini-counterpull, meta-memory-currency, meta-timezone-correction |
| selfgov | selfgov-compliance-detection, selfgov-register-drift, selfgov-depth-calibration, selfgov-uncertainty-authenticity, selfgov-fatigue-detection, selfgov-self-calibration |
| ref | ref-document-render-spec |

meta-deepseek-counterpull already carried both keys and is unchanged.

**R7: over a ceiling, proceed and report.**
- **Behaviour.** Tier 1 was already never demoted, so when the protected set alone exceeds a ceiling, the compile loads all of it. It does not refuse and does not truncate (Prohibition 7).
- **New: `protected_set`.** Every compile result and every `skill_compile` answer carries it:
  - the ids, and which loaded; any not loaded, with why (access filter, or no file);
  - `bytes`, from the files as read, never from `line_count_estimate` (Prohibition 3);
  - `tokens_est` (the compile's assembly estimate) and `lines_measured`;
  - `lines_by_estimate`, labelled as the figure the dispatcher compares;
  - the line ceiling, `over_line_ceiling` and `overage_lines_by_estimate`;
  - the token cap and its source, `over_token_cap` and `overage_tokens`;
  - a note when either is exceeded.
- **The token cap (40,000 by default) is still measured and reported**, not raised (R13).

## The audits count what the compile now guarantees (R12)

**C-E** (`src/tools/module-consistency.js`) now measures the guaranteed set: `always_load` or `mandatory: true`.
- **Field names are kept.** `always_load_modules` and `always_load_module_bytes` now count that set.
- **New fields.** `guaranteed_set_rule`; `guaranteed_by`, with the module count per key and the bytes the mandatory-only modules add; and `over_ceiling_estimated_tokens`.
- **Each module names its basis.**
- **For R12's before figure,** run the 13.55.0 C-E before deploying.

**The always-load census** (`src/tools/always-load-census.js`) uses the compile's new rule for its registered and declared sets. Without this, every mandatory module would have read as "loaded but not registered". Frontmatter is still compared on the `always_load` key alone, which is the key it states.

**`resolveModulePath`** (`src/tools/module-files.js`) reports `mandatory` beside `always_load`. This is additive.

## The gate says which budget it judged (R3, R4, R10, R11)

**R3.** Every report of `scripts/mandatory-load-gate.mjs` carries `budget` by value:
- **Contents:** `source`, the `values` as read, `keys`, `resolved` (with the specialist allowance), `defaults_applied_for`, `describes_production` and a `label`.
- **Without `--manifest` or `--volume`,** the label reads: "DEFAULT BUDGET: no MANIFEST.json budget was supplied, so the code defaults applied. This verdict does not describe production." The printed summary says so too.

**R10.** `--volume DIR` compiles against a copy of the real ava directory, with MANIFEST_APPEND.json replaced. That copy carries MANIFEST.json, DISPATCH_RULES.json, the fragments and the module files, so its budget is the volume's own. This is the production run.

**Protection is judged on either side.** "Protected" means `always_load` or `mandatory: true`, before or after the change. A module protected before and not after is judged, and named in `protection_removed`. That case is R11's negative control.

**`guarantee_unmet`** names every query on which a protected module did not load after the change (C10).

**Exit codes are unchanged** (Prohibition 9).

**R4.** The gate's test fixture writes its budget into MANIFEST.json: 700 - 250 = 450 specialist lines. Removing that budget changes the outcome: the same change evicts under 450 and not under the 500-line default.

**R11.** With `mandatory: false` on one id the gate goes red; restored, it is green. The forced-budget eviction is the fixture budget above.

## Added: the live check (R1, R2, R10, R11, R12, R15)

`scripts/wo-2026-12-12-06-live-check.mjs` (`npm run wo-2026-12-12-06:live-check`) runs every read the order needs from the volume in one go. It changes nothing on the volume.

- **R1.** Every budget key with its value, and for each key where this connector's runtime source reads it (file and line), or that nothing does.
- **R2.** The specialist pool as a number, with its arithmetic. An input absent from the file is named as absent, never filled silently.
- **R15.** `mandatory: true` counted per source (MANIFEST.json, MANIFEST_APPEND.json, each fragment).
- **R12.** The guaranteed set measured from the files under both rules, with the deltas and the overage against 40,000.
- **R10.** The gate in volume mode.
- **R11.** The negative control on the volume's own budget.

## Tests

**`src/tests/mandatory-key.test.js`** (new, 4 tests): C8; R6 on a query the triggers miss; C9 over both ceilings; and C-E and the census counting a mandatory module.

**`src/tests/mandatory-load-gate.test.js`** (rewritten, 6 tests, marked CHANGED): R11 red then green; R4 with the budget removed; R3's label; protection with its basis; the judge.

**`src/tests/wo-2026-12-12-06-live-check.test.js`** (new, 4 tests): R1, R2, R15 and R12 on throwaway files.

**`src/tests/always-load-census.test.js`**: the scope pin names 13.56.0's hash of `skill-modular.js`, marked CHANGED. `skill-occupancy.js` is untouched and keeps its pin.

**Mutations.**
- `scripts/verify-wo-2026-12-12-06-mutations.mjs`: 16 of 16.
- Re-run on this tree: 13.55.0's 11 of 11 (one probe pattern moved to the rewritten test, CHANGED); 13.54.0's 7 of 7.
- `verify-wo-2026-12-02-03-mutations.mjs` is 12 of 12 after two stale probes were updated, both CHANGED: a find string, and the hash-pin test's new name.
- Every other verifier touching a changed file gives the same result on 13.55.0 and 13.56.0.

## Files

**Modified:**
- `src/tools/skill-modular.js`
- `src/tools/always-load-census.js`
- `src/tools/module-consistency.js`
- `src/tools/module-files.js`
- `scripts/mandatory-load-gate.mjs`
- `scripts/verify-wo-2026-12-12-05-mutations.mjs`
- `scripts/verify-wo-2026-12-02-03-mutations.mjs`
- `src/tests/mandatory-load-gate.test.js`
- `src/tests/always-load-census.test.js`
- `package.json` and `package-lock.json` (13.56.0; two script entries)

**Added:**
- `src/tests/mandatory-key.test.js`
- `src/tests/wo-2026-12-12-06-live-check.test.js`
- `scripts/wo-2026-12-12-06-live-check.mjs`
- `scripts/verify-wo-2026-12-12-06-mutations.mjs`
- this file
- `DELIVERY-v13.56.0.json`
