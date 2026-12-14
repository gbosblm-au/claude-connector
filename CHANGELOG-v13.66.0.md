# claude-connector 13.66.0

WORK-ORDER-2026-12-14-05, the access level that travels with the call, with
three rulings from Brian on 2026-12-14:

- O1: "Keep today's directions, stated";
- O2: "Report both figures first";
- O3: "Unavailable to the model, named in the log".

Previous release: 13.65.0. Companion release: Gateway 2.436.0.

## R1: the claims the order had not read, read at source

| Claim | Found |
|---|---|
| `skill_recompile` has no access argument | True. Its schema is `new_query`, `context_hint`, `person_name`, `current_modules`. |
| The gateway's proxy does not attach a level | True. `callConnectorTool` sends `context: { tenant_id, user_id }` only. |
| Both tools are in the chat tool whitelist | True. `routes/ti-chat.js` line 847, `CONNECTOR_TOOL_CHAT_WHITELIST`. |
| B1 to B4 at 13.65.0 | All four present, unchanged from 13.59.0. |

Ava's prediction (F3) held, so R2 to R5 apply to both tools.

## One access filter (R4, P2)

The rule that lived inline in `compileSkill` is now `moduleAccessDecision`
and `filterModuleAccess`. The compile and `skill_load_specialist` call them,
and `skill_recompile` reaches them through the compile. The category lists
are unchanged (P3).

- **B1 (R6).** A module whose path cannot be resolved is now hidden at
  standard and restricted. It used to be kept at every level.
- **B2 (R7, O1).** The direction for a category on neither list is now a
  stated value, `UNLISTED_CATEGORY_DEFAULT`: visible at standard, hidden at
  restricted. That is today's behaviour, now stated. The tool descriptions
  carry the rule in one sentence, `MODULE_ACCESS_DIRECTION`.
- **An unknown level** is now hidden from everything but the self-check. It
  used to see every module. The gateway's database allows only the three
  levels, so no user is affected.

## The two explicit-load tools (R2, R3, R5, R9, R10, P4)

- **The argument.** Both tools gain `module_access_level`, with the same name
  and enum as `skill_compile`.
- **Proxied calls.** A call that came through the gateway (it carries
  `context`) runs at `context.module_access_level`, which only the gateway
  writes. A level in the tool arguments is the model's and is ignored. A
  proxied call with no level is refused (`MODULE_ACCESS_LEVEL_REQUIRED`), and
  an invalid level is refused (`MODULE_ACCESS_LEVEL_INVALID`).
- **Direct calls.** A call with no context is the owner's direct MCP call. It
  reads the argument, and runs at full when it is absent, as `skill_compile`
  does.
- **`skill_recompile`** compiles at the call's level.
  - Withheld modules are named, with the level, in the connector log.
  - Below full, the answer leaves out the `occupancy` and `summary`
    diagnostics, which name modules the level excludes. It says where they
    went (O3).
- **`skill_load_specialist`** answers a withheld module with exactly the
  not-found answer. That answer's `available_modules` lists only modules the
  level can see (O3). The connector log names the module, the level and the
  reason.

## B3 (R8, O2): both figures

The filter still runs after `layer5Budget`. The compile result's
`access_filter`, and the summary line's new `access` block, report three
figures:

- what the budget charged before the filter;
- the part of that charge spent on modules the filter removed, with their ids;
- the part charged and delivered.

`tokens.charged`, measured at assembly, is unchanged. Selection is unchanged.

## R11: the derived compile-caller search

`scripts/wo-2026-12-14-05-compile-caller-search.mjs` removes comments and
blanks string literals, then finds:

- every `compileSkill` call and whether it passes the level;
- every caller of the functions that hold one, and of the two loaders, and
  whether they pass the call's context;
- every call of the access rule;
- every function that reads a module file.

The full output is in `docs/R11-COMPILE-CALLER-SEARCH-13.66.0.txt` and
`.json`.

**Result.** There are 2 `compileSkill` calls, not the "at least three"
reported, and both pass the level. Both loaders are called with the context.
The third reported caller would have been the scope check, which has used its
own matcher and returned no module text since 13.65.0.

**Module-file readers.** 18 of the 21 functions that read a module file do
not apply the access rule. Most are audits and scripts. The ones that reach
tools the model can call are listed in the delivery record.

## C6: the compile's output

This was measured on the MANIFEST.json and MANIFEST_APPEND.json uploaded on
2026-12-14: 12 queries at each of the three levels, with stub module files.

- **Compiled skill text.** Byte-identical between 13.65.0 and 13.66.0 for all
  18 compiles checked (6 queries at each level).
- **`modules_loaded` at full.** Identical.
- **`modules_loaded` at standard and restricted.** One id less in every
  compile: `meta-llm-environment`. It is not registered in either manifest
  and has no file. It reaches the compile as a co-load of
  `meta-deepseek-counterpull`, and its own selection record says
  `loaded: false`. B1 (R6) now excludes it, which is the behaviour R6
  requires. So C6's id diff is not empty for those two levels, and this is
  the whole of it.

## Files

| File | Change |
|---|---|
| `src/tools/skill-modular.js` | The shared filter; the compile calls it; both tools take and apply the level; the access figures. CRLF line endings kept. |
| `src/server-http.js` | The dispatcher passes the context to `skill_load_specialist`. CRLF line endings kept. |
| `src/tests/wo-2026-12-14-05.test.js` | New: 22 tests. |
| `src/tests/wo-2026-12-14-05-search.test.js` | New: 5 tests. |
| `scripts/wo-2026-12-14-05-compile-caller-search.mjs` | New: the R11 search. |
| `scripts/verify-wo-2026-12-14-05-mutations.mjs` | New: 19 mutations. |
| `docs/R11-COMPILE-CALLER-SEARCH-13.66.0.txt`, `.json` | New: the search's full output on this tree. |
| `src/tests/wo-2026-12-13-03.test.js` | The summary-key pin gains `access` (same test). |
| `src/tests/always-load-census.test.js` | The hash pin now names 13.66.0. |
| `package.json` | Version 13.66.0; `wo-2026-12-14-05:mutations` script added. |

## Deploy order

Deploy Gateway 2.436.0 with this release or before it.

- **The connector refuses a proxied call with no level.** It now refuses any
  proxied `skill_recompile` or `skill_load_specialist` call that carries no
  level.
- **What happens in the meantime.** Until 2.436.0 is live, the model's calls
  to those two tools are refused. This fails closed.
- **The compile is unaffected.** The gateway always sent its level.

## Verification

- **Full suite** (one process per file), against 13.65.0:

  | Run | Files | Tests | Pass | Fail | Skipped |
  |---|---|---|---|---|---|
  | 13.65.0 | 104 | 1,743 | 1,685 | 41 | 17 |
  | 13.66.0 | 106 | 1,770 | 1,712 | 41 | 17 |

  The 27 extra tests are all in the two new files. Every other file has the
  same counts and the same failure names, so there are no new failures. The
  41 failures were already failing and are carried.
- **Mutations:** this order's verifier, 19 of 19 go red; every earlier
  verifier gives the same result as on 13.65.0.
