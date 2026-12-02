# claude-connector 13.50.0

WORK-ORDER-2026-12-02-03, items A and C. Companion release: Gateway Service 2.401.0.

skill_compile is untouched: `src/tools/skill-modular.js` and `src/tools/skill-occupancy.js` are byte-identical to 13.49.0, and a test pins both hashes.

## Added

- **`src/tools/always-load-census.js`.** The always-load reconciliation (A4) and the floor (A5). It reads only.
  - It walks every surface: `MANIFEST.json` `meta_always_load`, every registration in `MANIFEST.json`, `MANIFEST_APPEND.json` and `references/manifest/*.json`, and every registered module's frontmatter.
  - It compares three derived sets in both directions:
    - **declared:** the array plus registrations with `always_load: true`.
    - **registered:** the merged manifest, by the compile's own rule.
    - **loaded:** what a real compile with no specialist actually assembled.
  - It fails on any difference, and on `meta_always_load` being present at all.
  - A frontmatter `always_load` that disagrees with its registration fails, unless the governing registration records an `always_load_reconciliation` with both values, a reason and a date (A3).
  - The floor is CORE.md plus every assembled module's file, in bytes, lines and `ceil(chars / 4)` tokens.
- **`scripts/always-load-reconcile.mjs`** (`npm run always-load:check`). The operator's check. It prints the three lists, every problem and the floor. It exits 0 when the sets reconcile and 1 when they don't.
- **`scripts/criterion8-check.mjs`** (`npm run criterion8:check`). Criterion 8 of WORK-ORDER-2026-12-02-02, restated, checked per query:
  - no always_load module is demoted;
  - the operator-supplied expected specialist is in `modules_loaded`;
  - `over_cap` is absent.

  Every demoted module is reported.
- **`src/tests/always-load-census.test.js`.** 11 tests, driven through the real `handleSkillCompile` on throwaway volumes.
- **`scripts/verify-wo-2026-12-02-03-mutations.mjs`.** 12 of 12 red.

## Found, not changed (the compile is frozen)

- `modules_loaded` names a module whose file the compile could not find and skipped. The check counts only what was assembled and reports the difference.

## Version

- `package.json`: 13.49.0 to 13.50.0, plus three script entries.
- `package-lock.json`: 13.49.0 to 13.50.0.
