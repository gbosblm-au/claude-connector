# claude-connector 13.68.0

WORK-ORDER-2026-12-14-06, the tools that never asked, release 1 of 2 (R1 to
R3, C1, C6, C8). Previous release: 13.67.0. Companion release: Tenax Gateway
2.437.0, which carries R4 and R5.

**No connector source changes.** This release adds the R1 derivation as a
script, its report, a test and a mutation verifier. P5 holds: nothing in
`src/` outside `src/tests/` is changed, and the compiled skill is
byte-identical at every level (C6).

Brian's rulings of 2026-12-15:

- O1 / R4 scope: "All nine, keep scripts".
- C2: "Menu, executor and workflows".
- O3: "Refuse below full" (release 2).
- R7: "Re-align to the shared rule" (release 2).

## R1: the derived search

`scripts/wo-2026-12-14-06-tool-surface-search.mjs` is new. It is read only.

- **The registry.** Every `case "<tool>":` of `dispatchToolCallCore`, plus
  `MEMORY_TOOL_NAMES`.
- **The module tree.** What six path builders build paths to:
  - `getSkillPaths`
  - `getModularPaths`
  - `modularPathsForAvaDir`
  - `moduleFilePaths`
  - `fragmentsDirFor`
  - `getContentPaths`

  A pattern backstop catches code that spells a path out.
- **The search.** It indexes every function in `src/` and follows every name
  a function mentions. A shared name links to every function of that name, so
  the search over-approximates rather than misses.
- **The classification.** Each candidate is classified by reading its
  handler. The search exits 1 in three cases:
  - a candidate has no reading;
  - a reading names a tool the search no longer reaches;
  - a file cannot be parsed.

Run with `--gateway <tree>` it also reports, per tool, whether the gateway
puts it on the chat menu and whether the gateway refuses it.

### Result (C1)

**187 tools are registered:** 180 dispatch cases and 7 memory tools. All 187
are classified and none is unclassified.

32 are candidates. 155 reach no function that touches the tree, so the
derivation classifies them as none.

| Class | Count | Tools |
|---|---|---|
| mutates_modules | 10 | skill_write, skill_write_addition, skill_merge_additions, skill_rollback, module_write, module_delete, module_restore, dispatch_rule_add, reference_write, personality_write |
| reads_module_content | 8 | module_read, skill_read, skill_consistency_audit, module_file_events, module_ledger; skill_compile, skill_recompile and skill_load_specialist (already filtered by level since 13.66.0) |
| leaks_module_enumeration | 6 | skill_audit, module_resolve, reference_list, reference_read, skill_selection_report, store_discipline |
| none | 163 | 8 candidates read and found not to touch it (skill_history, bundle_ingest, archive_list, archive_read, archive_write, script_list, script_read, script_write), plus the 155 |

**12 are not classifiable by any search of the source,** because what they
run is code the caller wrote:

- script_execute
- the four renderers (document_render, pdf_render, xlsx_render, pptx_render)
- the three edit tools (xlsx_edit, docx_edit, pptx_edit)
- homework_render
- the three validators (code_syntax, code_integrity, erp_config_validator)

Each runs a Python file from the scripts directory, which `script_write`
writes. `src/guards/proc_guard_boot.py` interposes on process control only,
not on file access. They are listed apart, with the reading that put them
there.

### Findings against the order's Part A and Part B

- **Tools the order did not name.**
  - **dispatch_rule_add** rewrites DISPATCH_RULES.json.
  - **reference_write** can write `references/manifest/*.json`, which
    `loadManifestFragments` reads as module registrations.
  - **personality_write** (the connector's) rewrites PERSONALITY.md.
  - **reference_list** and **reference_read** expose those registrations.
  - **skill_selection_report** returns every compile's module ids, with that
    compile's person and session_id, across users.
  - **store_discipline** names refused write targets.
- **module_file_events reads content.** With `include_snapshot: true` it
  returns the bodies of quarantined modules.
- **module_ledger reads part of the content.** It returns the intake record,
  whose `commands_referenced` holds command lines taken from the body.
- **skill_load_random is a gateway tool,** not a connector tool
  (Gateway lib/module-draw.js).
  - **It already draws only from a pool filtered by level,** so R7's premise
    is false.
  - **Its copy of the rule has drifted.** Its lists predate 13.67.0; it reads
    the user's level without the tenant default; and it decides on the first
    manifest entry. Brian ruled "Re-align to the shared rule" for release 2.

## R2 and C8: the whitelist and the owner connector

- **The gateway whitelist is one list** for every tenant and level
  (Gateway routes/ti-chat.js `CONNECTOR_TOOL_CHAT_WHITELIST`). It governs
  only what the model is shown.
- **The gateway proxies other names anyway.** It passes any name the model
  returns, and the workflow dispatcher sends any stored step's name. Gateway
  2.437.0 refuses the nine at all three places.
- **The owner connector's MCP path is not behind the gateway.**
  `createMcpServer`'s CallTool handler dispatches any name with no context.
  The `SYSTEM_WRITE_TOOLS` filter hides tools from a non-owner tenant's
  listing only, never from a call.
  - On `GET /tools` that filter applies only when an `X-Tenant-ID` header
    names a tenant other than ava. The gateway sends no such header.
  - **Owner behaviour after this release:** the operator's direct MCP
    connection keeps every tool, deliberately (R4's owner path). A Tenax
    tenant whose connector is the owner connector gets the gateway's
    behaviour, like every other tenant.

## R3: caller paths

The report (`docs/R1-TOOL-SURFACE-13.68.0.txt` and `.json`) marks each tool
with whether it is on the Gateway 2.437.0 menu and whether it is refused
there.

The gateway's own direct calls do not pass through the menu, the executor or
the workflow dispatcher, so the removal leaves them working (P6):

- recalibration: reference_list, reference_read, reference_write,
  module_read, module_write
- social bundles: module_resolve, module_read, reference_read
- reading extraction: script_execute
- the coding context and module draw: `GET /skill-export`

## C6

`handleSkillCompile` was run on the uploaded manifests for 14 queries at each
of full, standard and restricted, in 13.67.0 and in 13.68.0. All 42 compiled
texts (sha256) and loaded-id lists are identical.

## Tests

- `src/tests/wo-2026-12-14-06.test.js` is new and has 13 tests.
  - **On this tree.** Every tool is classified, the readings match the
    derivation exactly, and the three classes are as above.
  - **On fixtures.** The search is driven through a member access, a spread,
    an arrow function, a fall-through case, a regex literal holding a brace,
    the SKILL.md environment default, an unclassified candidate, a stale
    reading, and a gateway's whitelist and refusal set.
- `scripts/verify-wo-2026-12-14-06-mutations.mjs` is new: 16 mutations, all
  red against their probes.
- `package.json` adds `wo-2026-12-14-06:mutations` and
  `wo-2026-12-14-06:search`.

## Deploy

Any order with Gateway 2.437.0. This release changes no runtime behaviour.
