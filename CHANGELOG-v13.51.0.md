# claude-connector 13.51.0

WORK-ORDER-2026-12-02-04 covers four changes to `src/tools/skill-modular.js`. Brian instructed on 2026-12-03 that the file be changed, which lifts the freeze of 2026-12-02 for these items only. No other compile file is touched: `skill-occupancy.js` is still byte-identical to 13.49.0.

## Changed (`src/tools/skill-modular.js`)

- **D1: standard and restricted compiles crashed.**
  - **The bug:** the module access filter in `compileSkill` read `moduleMap` before its `const` declaration. Every standard and restricted compile threw "Cannot access 'moduleMap' before initialization". Full compiles skip that block, which is why owner and admin sessions never saw it.
  - **The fix:** the declaration and its loop now come before the filter, and the later duplicate is gone. No logic changed.
  - **Evidence:** on the fixture volume, 13.50.0 returns that error for all 12 standard and restricted compiles. 13.51.0 returns a skill for each, filtered by tier.
- **D2, option (a): the false demotion_order claim is removed.**
  - `layer5Budget` assigned `budget.demotion_order` and never read it. Two comments described a sort by score that the function never performed.
  - The assignment and both comments are deleted. A new comment states what the function actually does: candidates are admitted in candidate order while they fit, and `demotion_order` is not read.
  - No behaviour changes. `MANIFEST.json` still carries the field, and nothing reads it.
- **F1: the recompile skipped fragment-registered modules.**
  - `handleSkillRecompile` built its delta from `MANIFEST.json` alone. A module registered by `MANIFEST_APPEND.json` or a fragment could be selected, then skipped without a log line.
  - It now uses `loadMergedManifest(paths, readJsonFile).manifest`, the same call the compile uses.
  - A selected id with no registered module file now logs a warning instead of being skipped silently.
- **F2: tag-web scores were NaN.**
  - **Confirmed before the repair:** on 13.50.0's unmodified function, `layer2TagWeb(manifest, { a: 4 })` returns `{ b: NaN }`. It destructured `{ score }` from a number.
  - The value is now bound directly, so the same call returns `{ b: 2 }`.
  - The modules tag-web adds are unchanged, and nothing downstream selects on the value.
  - `layer2TagWeb` is now exported, for its unit test only.

## The test that matters: criterion 3

A full compile is byte-identical to 13.50.0 for six queries on the fixture volume: the same `modules_loaded`, the same demotions, and the same sha256 of the compiled text. Breaking either the compiled text or the selection makes the test fail.

## Not changed

- **D3:** `budget.specialist_budget_lines` in `MANIFEST.json` is a data edit, not covered by this instruction.
- **D4:** the `line_count_estimate` in `references/manifest/35-meta-orphans.json` is a fragment edit, not covered either.
- **D2 option (b), the demotion order wired in:** not done.

## Found, recorded and left alone

- **The recompile reports skipped modules.** `modules_count` and `new_modules` still include a selected id that wasn't loaded. The new warning names it.
- **The restricted and standard filter keeps a module with no path** ("no path info, keep"). This is unchanged.

## Tests

- **New: `src/tests/wo-2026-12-02-04.test.js`,** 8 tests. They run the real `handleSkillCompile`, `handleSkillRecompile` and `layer2TagWeb` on a throwaway volume.
- **Changed: `src/tests/always-load-census.test.js`.** Its scope pin now names `skill-modular.js` at its 13.51.0 hash, and `skill-occupancy.js` at its 13.49.0 hash.
- **Changed: `scripts/verify-wo-2026-12-02-03-mutations.mjs`,** re-pointed at that pin.
- **New: `scripts/verify-wo-2026-12-02-04-mutations.mjs`.** All 9 deliberate breakages fail the tests, and every control passes.

## Version

- `package.json` goes from 13.50.0 to 13.51.0 and gains one script entry. `package-lock.json` goes from 13.50.0 to 13.51.0.
