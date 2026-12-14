# claude-connector 13.65.0

WORK-ORDER-2026-12-14-04, invalidate and rebuild, R1 on the connector side.
Previous release: 13.64.0. Companion release: Gateway 2.435.0.

## The scope check answers with an invalidation, never module text

When registered modules that are not loaded match the text, POST
`/ti-skill-check-scope` returns `{ invalidate: true, triggered_by: [ids],
trigger_matches, checked_at }`. With no match it returns `invalidate: false`
and an empty `triggered_by`.

- **What it no longer returns.** It no longer returns `delta_content` (the
  modules' text), `new_modules` or `modules_loaded`, and it reads no module
  file. The route's error answer carries no module text either.
- **What the gateway does with it.** From 2.435.0 the gateway drops the
  session's cached skill. The next compile selects from its own turn's
  message, inside the access filter and layer5Budget.
- **What it fixes.** Until 13.64.0 the returned text was appended to one
  turn's prompt by the gateway. That text was outside the budget, and with no
  access filter, because the scope check applies none.
- **A selected module with no file does not trigger an invalidation.** No
  compile could load it.

**Unchanged:**

- the matcher (score, 0.3 threshold, at most three, the six always-loaded
  ids);
- the merged-manifest read, the directory and the module-file resolver
  (13.64.0);
- the compile.

**Deploy order.** The two releases are safe in either order. Gateway 2.434.0
sees no `delta_content` from this connector, so it appends nothing. Gateway
2.435.0 ignores a 13.64.0 answer, because that answer is not an invalidation.

## `skill_recompile` and access (found, not changed here)

`handleSkillRecompile` compiles at full access: it calls `compileSkill`
without `module_access_level`, and the tool takes no access-level argument.
Gateway 2.435.0 no longer calls it. It is still in the gateway's chat tool
whitelist, so the model can call it in any user's session. This is recorded
in the delivery record and not changed by this order.

## Files

| File | Change |
|---|---|
| `src/tools/skill-modular.js` | `computeScopeCheck` returns the invalidation; the scope-check header note. CRLF line endings kept. |
| `src/server-http.js` | The route comment; the error answer's shape. CRLF line endings kept. |
| `src/tests/wo-2026-12-14-03.test.js` | The 12 tests read `triggered_by` (same names). The two assertions on module text and on the loaded list are removed. |
| `src/tests/wo-2026-12-14-04.test.js` | New: 5 tests (C1). |
| `scripts/verify-wo-2026-12-14-04-mutations.mjs` | New: 5 mutations. |
| `src/tests/always-load-census.test.js` | The hash pin now names 13.65.0. |
| `package.json` | Version 13.65.0; `wo-2026-12-14-04:mutations` script added. |

## Verification

- **Full suite** (one process per file), against 13.64.0:

  | Run | Files | Tests | Pass | Fail | Skipped |
  |---|---|---|---|---|---|
  | 13.64.0 | 103 | 1,738 | 1,680 | 41 | 17 |
  | 13.65.0 | 104 | 1,743 | 1,685 | 41 | 17 |

  The 5 extra tests are all in the new file. Every other file has the same
  counts and the same failure names, so there are no new failures. The 41
  failures were already failing and are carried.
- **Mutations:**
  - this order's verifier: 5 of 5 go red;
  - the 2026-12-14-03 verifier: 12 of 12 go red;
  - every earlier verifier gives the same result as on 13.63.0.
