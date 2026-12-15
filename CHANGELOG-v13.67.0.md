# claude-connector 13.67.0

WO-2026-12-14-05 Amendment 1, "the filter that asks a different question",
with three answers from Brian:

- the loaded lists: "Stop listing phantoms anywhere";
- A2: "Keep it and add selfgov";
- the deploy order is unchanged.

Previous release: 13.66.0. The gateway is unchanged: Gateway 2.436.0 stays
the companion release, in front of this connector.

## Part A, read at source first

**Premise not borne out.** The amendment says the compile resolves a
path-less registration by inferring `modules/{category}/{id}.md` while the
filter does not.

- **The inference.** It is real, but it runs inside
  `mergeFragmentsIntoManifest` (`inferModulePath`), for references/manifest
  fragment entries only. It writes the inferred path into the merged entry
  before either the loader or the filter reads it.
- **The resolver.** `resolveModulePath`'s compile form returns `entry.path`
  of the last merged entry, or null. The 13.66.0 filter read the same field
  of the same entry.
- **Probed on 13.65.0, 13.66.0 and 13.67.0.**
  - A path-less fragment entry whose file exists loads at every level.
  - A path-less MANIFEST_APPEND.json entry resolves to nothing, so the
    compile listed it and loaded no text, even at full.
  - B1 removed only such phantom ids. A module whose file resolves was never
    hidden.

### A1-R2: the filter takes the loader's resolution

`moduleAccessDecision(id, resolvedPath, level)` now takes the path the
caller's loader resolves, and `filterModuleAccess(ids, resolvePath, level)` a
resolver.

- **The compile** passes `resolveModulePath(id, { paths, manifest }).resolved_path`,
  the answer its assembly loop uses.
- **`skill_load_specialist`** passes the path of the entry it loads (the
  first entry for the id). That loader has always read the first entry.

The answers are unchanged: a test asserts that resolution equals the
compile's own entry for every case, including a duplicate id.

### Brian's ruling: the loaded lists name only what was assembled

`modules_loaded`, `selection` and `specialist_count` now name only modules
whose file was assembled, at every level including full. The self-check is
named only when its file was appended.

- **`selected_without_file`.** What the compile selected and could not
  assemble is now reported in `selected_without_file` (with reason
  `unregistered`, `no_path` or `file_missing`), in the compile result, the
  `skill_compile` response and the summary line.
- **`skill_recompile`** logs each such id instead of skipping it silently.
- **The always-load census** reads the report too.
- **A1-R4.** This changes full's list wherever a phantom was listed, which
  A1-R4 forbade. That is the ruling's choice.

### A1-R1: `meta-llm-environment`, from resolution

- **On the manifests uploaded on 2026-12-14.** `resolveModulePath` returns
  `resolved_path: null`, `resolved_path_absolute: null`,
  `resolved_by: "unregistered"`. There is no path, so there is no file to
  check.
- **On the live volume.** That can't be read from here. A compile that
  records it as `loaded: true` (the 23:42:21Z log the amendment cites) means
  the live merged manifest gives it a resolvable path. In that case the
  filter classifies it by that path, and B1 does not touch it.
- **To answer on the volume itself:**
  `node scripts/wo-2026-12-14-05-a2-prefix-walk.mjs --resolve meta-llm-environment`
  (new in this release).
- **Correction.** The 13.66.0 delivery stated "has no file" and
  "`loaded: false`" as facts about the module. They were facts about my probe
  volume, built from the uploaded manifests, and that was an overstatement.

## Part B (A2): the restricted allowlist

**A second correction to my 13.66.0 report.** It said both
`modules/frontier/` and `modules/self-governance/` matched nothing. Only
`modules/frontier/` matches nothing. `modules/self-governance/` holds 5
registered modules, among them `selfgov-stewardship`.

Replacing it as A2-R1 asked would have hidden those 5 from restricted users.
Brian ruled instead to keep it and add selfgov:

- `modules/frontier/` is corrected to `modules/frontiers-emotional/`;
- `modules/selfgov/` is added beside `modules/self-governance/`;
- the standard blocklist is unchanged.

`scripts/wo-2026-12-14-05-a2-prefix-walk.mjs` is the walk A2-R1 asks for.

- **What it walks.** The module directories on a volume, using
  `buildModuleSnapshot`'s scan, which is the walk `skill_audit` uses, and the
  directories the merged manifest registers.
- **What it reports for each prefix.** Whether it matches, is a likely
  misspelling (with the nearest directories), or names an absent category.
- **The counts.** The restricted-visible count by category under 13.66.0's
  list and this one, every newly visible module, and whether standard blocks
  it (A2-R4).

**Its output on the uploaded manifests** (`docs/A2-PREFIX-WALK-13.67.0.txt`
and `.json`):

| Prefix | Verdict |
|---|---|
| `modules/frontier/` (replaced) | Misspelling of `frontiers-emotional` |
| `modules/skill-creator/`, `modules/appforge/` (standard blocklist) | Absent category. No directory looks like either, so they were kept, as A2-R2 requires. |
| Every other prefix in both lists | Matches |

| Restricted-visible | Count |
|---|---|
| 13.66.0 | 76 modules |
| 13.67.0 | 90 modules |
| Change | `frontiers-emotional` 0 to 8, `selfgov` 0 to 6; every other category unchanged |
| No longer visible | None |
| Newly visible and blocked at standard (A2-R4) | None |

That volume was built from the registrations, so files on disk equal
registrations there by construction. It is not a walk of the live disk. Run
the script there for that.

## C6, both comparisons (A1-R5)

Measured on the uploaded manifests: 14 queries at each level, compiled text
hashed and loaded ids compared.

| Level | Compiled text vs 13.66.0 | Loaded ids vs 13.66.0 | vs 13.65.0 |
|---|---|---|---|
| full | identical, 14 of 14 | differ in 14 of 14: `meta-llm-environment` removed (the ruling) | same as against 13.66.0 |
| standard | identical, 14 of 14 | identical, 14 of 14 | text identical; ids differ only by `meta-llm-environment` |
| restricted | differs in 14 of 14 | differ in 14 of 14: 9 ids added, all from `frontiers-emotional` and `selfgov` (A2); nothing removed | as against 13.66.0, plus `meta-llm-environment` removed |

At 13.67.0, `meta-llm-environment` is the only id reported in
`selected_without_file`, as `unregistered`.

## Files

| File | Change |
|---|---|
| `src/tools/skill-modular.js` | A1-R2; the loaded lists and `selected_without_file`; the recompile's warning; A2's two list changes. CRLF line endings kept. |
| `src/tools/always-load-census.js` | Reads `selected_without_file`. CRLF line endings kept. |
| `scripts/wo-2026-12-14-05-a2-prefix-walk.mjs` | New: the A2 walk and `--resolve`. |
| `docs/A2-PREFIX-WALK-13.67.0.txt`, `.json` | New: its output on the uploaded manifests. |
| `src/tests/wo-2026-12-14-05-a1.test.js` | New: 11 tests. |
| `scripts/verify-wo-2026-12-14-05-a1-mutations.mjs` | New: 18 mutations. |
| `src/tests/wo-2026-12-14-05.test.js` | The decision takes a path, the restricted list, and the filter call (same 22 tests). |
| `src/tests/wo-2026-12-02-04.test.js` | `soil compost`'s full list loses `ghost-module`, and criterion 9 checks it is not listed but still logged (same 8 tests). |
| `src/tests/wo-2026-12-13-03.test.js` | The summary-key pin gains `selected_without_file`. |
| `src/tests/always-load-census.test.js` | The hash pin now names 13.67.0. |
| `scripts/verify-wo-2026-12-14-05-mutations.mjs` | One target line updated (the filter call). |
| `scripts/verify-wo-2026-12-02-03-mutations.mjs`, `scripts/verify-wo-2026-12-02-04-mutations.mjs` | One mutation each re-targeted. The code each mutated is redundant now that the list names only assembled modules, so each mutates the whole guard. Both are red again. |
| `package.json` | Version 13.67.0; `wo-2026-12-14-05-a1:mutations` script added. |

## Verification

- **Full suite** (one process per file), against 13.66.0:

  | Run | Files | Tests | Pass | Fail | Skipped |
  |---|---|---|---|---|---|
  | 13.66.0 | 106 | 1,770 | 1,712 | 41 | 17 |
  | 13.67.0 | 107 | 1,781 | 1,723 | 41 | 17 |

  The 11 extra tests are all in the new file. Every other file has the same
  counts and the same failure names, so there are no new failures.
- **An intermediate run** had 5 failures. Each is accounted for under
  "Files" above: the census, the two 2026-12-02-04 criteria, the summary pin,
  and a script entry run before its verifier existed.
- **Mutations:**
  - this amendment's verifier: 18 of 18 go red;
  - every earlier verifier gives the same result as on 13.66.0, once the two
    re-targeted mutations are counted. Before re-targeting they went green.
    The amendment's acceptance forbids that, so they were re-targeted, not
    left.
