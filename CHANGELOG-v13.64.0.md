# claude-connector 13.64.0

WORK-ORDER-2026-12-14-03, the defect repairs Brian ruled at 2026-12-14 15:39
(rev 2's Part C withdrawn under its own falsifier; rev 3 to follow). Previous
release: 13.63.0. Companion release: Gateway 2.434.0.

**Built live, as ruled ("Repair as listed").** This release makes the scope
check able to select. Until rev 3's invalidate-and-rebuild replaces it, a
module it selects is added to one turn's prompt, outside the compile's
budget, and the gateway records it as loaded (the known
`meta-derived-state-outlives-source` form 2 defect, accepted at the ruling).
The trigger is not built.

## The scope check reads the manifest the compile reads

POST `/ti-skill-check-scope` now selects through `computeScopeCheck` in
`src/tools/skill-modular.js`. The route keeps its guards and its response
shape. Until 13.63.0 the selection was inline in `src/server-http.js` and:

- **Read the wrong file.** It read `dirname(SKILL_FILE_PATH)/MANIFEST.json`
  (for example `/data/skill/MANIFEST.json`), not the `ava/` directory the
  compile reads through `getModularPaths()`. It was not merged with
  `MANIFEST_APPEND.json` or the `references/manifest` fragments.
- **Named modules by list position.** It walked `modules` with
  `Object.entries` although `modules` is a list. Each module was named by its
  index ("11", not `aml-ctf-legislation-au`), the gateway's loaded list never
  matched, and the file it looked for (`modules/11.md`) did not exist.
- **Read only one trigger shape.** It took `triggers` only when it was a
  list. 97 of the 115 entries in the MANIFEST.json uploaded on 2026-12-14
  carry an object.

Against the uploaded manifest it could add nothing. What it does now:

- **Merged manifest.** It reads `loadMergedManifest`, the compile's merged
  manifest, as a list. One entry per id: the last merged entry wins, the
  compile's rule.
- **Both trigger shapes.** `scopeTriggerTerms` reads a list, or an object's
  `keywords`, `phrases` and `subjects` lists (the lists layer 1 reads).
  `dispatch_triggers` still wins when it is a non-empty list. A term that is
  not a non-empty string is dropped.
- **The compile's module file.** It loads the file the compile would
  assemble, through `resolveModulePath(id, { paths, manifest })`. A selected
  module with no file is logged and not added, as before.

**The matcher is unchanged.** The scoring formula, the 0.3 threshold, at most
three modules per check, and the six always-loaded ids are all as before.
Replacing the matcher with the layer-1 scorer is rev 3's trigger.

**Measured against the uploaded manifests** (MANIFEST.json and
MANIFEST_APPEND.json, merged into 135 modules; 106 have scope terms):

| Text | Selected |
|---|---|
| An AML program for AUSTRAC | `aml-ctf-legislation-au` (0.32) |
| "how do you feel ... what do you think" | `pipeline-real-mode` (0.42) |
| A question about the recompile contract | none |

## Files

| File | Change |
|---|---|
| `src/tools/skill-modular.js` | New: `computeScopeCheck`, `selectScopeModules`, `scopeTriggerTerms`, `SCOPE_CHECK_*` constants. The compile is untouched. CRLF line endings kept. |
| `src/server-http.js` | The route delegates to `computeScopeCheck`, and the import is added. CRLF line endings kept. |
| `src/tests/wo-2026-12-14-03.test.js` | New: 12 tests that drive the real function on a temporary volume. |
| `scripts/verify-wo-2026-12-14-03-mutations.mjs` | New: 12 mutations. |
| `src/tests/always-load-census.test.js` | The hash pin now names 13.64.0. |
| `package.json` | Version 13.64.0; `wo-2026-12-14-03:mutations` script added. |

## Verification

- **Full suite** (one process per file), against 13.63.0:

  | Run | Files | Tests | Pass | Fail | Skipped |
  |---|---|---|---|---|---|
  | 13.63.0 | 102 | 1,726 | 1,668 | 41 | 17 |
  | 13.64.0 | 103 | 1,738 | 1,680 | 41 | 17 |

  The 12 extra tests are all in the new file. Every other file has the same
  counts and the same failure names, so there are no new failures. The 41
  failures were already failing in 13.63.0 and are carried.
- **Mutations:** all 12 go red; the unmutated controls stay green.
